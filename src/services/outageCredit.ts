import { Prisma, type PrismaClient } from "@prisma/client";
import { config } from "../config.js";
import { probeRouterOutageHealth, type RouterOutageProbe } from "./routeros.js";
import { applyRadiusProjectionRows } from "./radiusSqlApply.js";
import { buildRadiusProjection } from "./radiusProjection.js";

type HeartbeatRow = { lastSeenAt: Date };

type CreditInsertRow = { id: string };
type RestorationAudit = {
  targetEntitlementId: string;
  restoredSeconds: number;
  expiryBaseAt: string;
  resultingExpiresAt: string;
  radiusProjectionStatus: "applied";
};

type PauseSummary = {
  paused: boolean;
  pausedCount: number;
  outageSeconds: number;
};

type ResumeSummary = {
  resumed: number;
  expired: number;
  totalCreditedSeconds: number;
};

type EntitlementForCredit = {
  id: string;
  customerPhone: string;
  username: string;
  cleartextSecret: string;
  deviceMac: string | null;
  siteId: string;
  planId: string;
  expiresAt: Date;
  rateLimit: string | null;
  deviceLimit: number;
  outagePausedAt: Date | null;
  outagePauseCause: string | null;
  outageEvidence: Prisma.JsonValue | null;
};

export const ACCOUNTING_OUTAGE_SERVICE = "captyn-wifi-radius-accounting";
const LEGACY_OUTAGE_CREDIT_PREFIX = "outage-recovery-2026-11-03:";

export type AccountingOutageDecision =
  | { type: "advance"; checkpoint: Date }
  | { type: "healthy" }
  | { type: "credit"; creditedSeconds: number; outageStartedAt: Date };

export type ResumeDecision =
  | { type: "still-paused" }
  | { type: "resume"; creditedSeconds: number; reconnectedAt: Date };

export type AccountingSessionObservation = { username: string; lastActivityAt: Date };
export type AccountingOutageCohort = {
  confirmed: boolean;
  outageStartedAt: Date | null;
  sessionCount: number;
  cohortSessionCount: number;
  usernames: string[];
};

// Infer a shared outage from a cluster of sessions that were recently active
// and then all stopped reporting. Requiring both a minimum cohort and a high
// share avoids turning one or two idle devices into a fleet incident.
export function assessAccountingOutageCohort(
  sessions: AccountingSessionObservation[],
  now: Date,
  graceSeconds: number,
  minimumSessions = 3,
  minimumShare = 0.7
): AccountingOutageCohort {
  const stale = sessions.filter((session) => secondsBetween(session.lastActivityAt, now) > graceSeconds);
  if (!stale.length) {
    return { confirmed: false, outageStartedAt: null, sessionCount: sessions.length, cohortSessionCount: 0, usernames: [] };
  }
  const latestStaleActivity = stale.reduce((latest, session) =>
    session.lastActivityAt > latest ? session.lastActivityAt : latest, stale[0]!.lastActivityAt);
  const clusterFloor = latestStaleActivity.getTime() - graceSeconds * 1000;
  const cohort = stale.filter((session) => session.lastActivityAt.getTime() >= clusterFloor);
  const confirmed = cohort.length >= minimumSessions && cohort.length / Math.max(1, sessions.length) >= minimumShare;
  return {
    confirmed,
    outageStartedAt: confirmed ? latestStaleActivity : null,
    sessionCount: sessions.length,
    cohortSessionCount: cohort.length,
    usernames: confirmed ? [...new Set(cohort.map((session) => session.username))] : []
  };
}

export function confirmsCustomerPathOutage(accountingSilent: boolean, probe: RouterOutageProbe) {
  if (!accountingSilent || !probe.configured || !probe.routerReachable) return false;
  return probe.wanLinkUp === false || probe.internetReachable === false;
}

let routerProbeCache: { checkedAt: number; result: RouterOutageProbe } | null = null;
async function getRouterProbeCached(): Promise<RouterOutageProbe> {
  const now = Date.now();
  if (routerProbeCache && now - routerProbeCache.checkedAt < 30_000) return routerProbeCache.result;
  const result = await probeRouterOutageHealth();
  routerProbeCache = { checkedAt: Date.now(), result };
  return result;
}

function secondsBetween(start: Date, end: Date) {
  return Math.max(0, Math.floor((end.getTime() - start.getTime()) / 1000));
}

export function expiryFromFrozenBalance(resumedAt: Date, remainingSeconds: number) {
  return new Date(resumedAt.getTime() + Math.max(0, remainingSeconds) * 1000);
}

// Pure decision function for the accounting-activity outage lane. Unlike the
// self-heartbeat lane (touched every tick just for being called), this
// checkpoint only moves forward on real evidence: fresh radacct activity
// somewhere in the fleet. If it hasn't moved and is older than the grace
// window, the network path to customers has been silent that whole time.
export function decideAccountingOutageAction(
  checkpoint: Date,
  lastActivity: Date,
  now: Date,
  graceSeconds: number
): AccountingOutageDecision {
  if (lastActivity.getTime() > checkpoint.getTime()) {
    return { type: "advance", checkpoint: lastActivity };
  }

  const staleSeconds = secondsBetween(checkpoint, now);
  if (staleSeconds <= graceSeconds) {
    return { type: "healthy" };
  }

  return { type: "credit", creditedSeconds: staleSeconds, outageStartedAt: checkpoint };
}

// Pure decision function for the per-entitlement resume sweep. `reconnectedAt`
// is that specific username's own next radacct session start after it was
// paused -- not any fleet-wide signal.
//
// A paused package keeps its remaining time only if the customer reconnects
// within the reconnect window: then the clock resumes exactly where it
// stopped (credit = the frozen gap). If the window closes first, the
// remaining time is forfeited (credit 0, so the already-past expiry ends it).
// It used to credit the whole window instead, quietly handing the
// remaining time back a day later to someone who never came back.
// When a paused package's clock starts again: when the customer came back,
// if within the reconnect window; otherwise when the window closed -- never
// later (a week away doesn't add a week), and the balance is always kept.
export function outageResumeAt(pausedAt: Date, reconnectedAt: Date | null, reconnectWindowSeconds: number): Date {
  const windowClosesAt = new Date(pausedAt.getTime() + reconnectWindowSeconds * 1000);
  return reconnectedAt && reconnectedAt <= windowClosesAt ? reconnectedAt : windowClosesAt;
}

export function decideResumeAction(
  pausedAt: Date,
  reconnectedAt: Date | null,
  now: Date,
  reconnectWindowSeconds: number
): ResumeDecision {
  if (reconnectedAt) {
    const gap = secondsBetween(pausedAt, reconnectedAt);
    return { type: "resume", creditedSeconds: gap <= reconnectWindowSeconds ? gap : 0, reconnectedAt };
  }

  if (secondsBetween(pausedAt, now) > reconnectWindowSeconds) {
    return { type: "resume", creditedSeconds: 0, reconnectedAt: now };
  }

  return { type: "still-paused" };
}

async function upsertHeartbeat(tx: Prisma.TransactionClient, service: string, now: Date) {
  await tx.$executeRaw`
    INSERT INTO "WifiServiceHeartbeat" ("service", "lastSeenAt", "updatedAt")
    VALUES (${service}, ${now}, ${now})
    ON CONFLICT ("service") DO UPDATE
      SET "lastSeenAt" = EXCLUDED."lastSeenAt", "updatedAt" = EXCLUDED."updatedAt"
  `;
}

function creditDurationLabel(totalSeconds: number) {
  const totalMinutes = Math.round(totalSeconds / 60);
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  if (hours > 0 && minutes > 0) return `${hours}h ${minutes}m`;
  if (hours > 0) return `${hours}h`;
  return `${minutes}m`;
}

async function creditEntitlement(
  tx: Prisma.TransactionClient,
  entitlement: EntitlementForCredit,
  remainingSeconds: number,
  recoveredAt: Date,
  now: Date
): Promise<RestorationAudit> {
  if (!Number.isFinite(remainingSeconds) || remainingSeconds <= 0) {
    throw new Error(`Refusing to restore a zero or invalid WiFi balance for entitlement ${entitlement.id}`);
  }
  const pausedAt = entitlement.outagePausedAt ?? now;
  // Keep the paid entitlement and credentials in place. Restore the frozen
  // balance at the observed recovery timestamp so only the actual outage
  // interval extends access; worker polling delay must not add extra time.
  const currentPaidSibling = await tx.wifiEntitlement.findFirst({
    where: {
      username: entitlement.username,
      id: { not: entitlement.id },
      status: "active",
      expiresAt: { gt: now },
      outagePausedAt: null,
      promoPausedAt: null
    },
    orderBy: { expiresAt: "desc" }
  });
  const target = currentPaidSibling ?? entitlement;
  // For the paused entitlement itself, expiresAt already stores its original
  // paid endpoint. Reuse the frozen balance exactly once, starting at the
  // observed recovery time. Adding it to the old endpoint would double the
  // package on every outage cycle; starting at worker poll time would grant
  // extra time for polling delay. If an active sibling receives the balance,
  // append it there as before.
  const timeBase = target.id === entitlement.id
    ? recoveredAt
    : target.expiresAt > recoveredAt ? target.expiresAt : recoveredAt;
  const expiresAt = expiryFromFrozenBalance(timeBase, remainingSeconds);
  const resumed = await tx.wifiEntitlement.update({
    where: { id: target.id },
    data: { status: "active", expiresAt, outagePausedAt: null, outagePauseCause: null, outageRemainingSeconds: null }
  });
  if (target.id !== entitlement.id) {
    await tx.wifiEntitlement.update({
      where: { id: entitlement.id },
      data: { status: "expired", expiresAt: pausedAt, outagePausedAt: null, outagePauseCause: null, outageRemainingSeconds: null }
    });
  }
  const projection = buildRadiusProjection({
    entitlementId: resumed.id,
    phone: resumed.customerPhone,
    username: resumed.username,
    password: resumed.cleartextSecret,
    deviceMac: resumed.deviceMac,
    expiresAt,
    durationSeconds: Math.max(60, remainingSeconds),
    rateLimit: resumed.rateLimit,
    deviceLimit: resumed.deviceLimit
  });
  await applyRadiusProjectionRows(tx, projection.username, projection.checkItems, projection.replyItems);
  const existingProjection = await tx.wifiRadiusProjection.findUnique({ where: { entitlementId: resumed.id } });
  if (existingProjection) {
    await tx.wifiRadiusProjection.update({
      where: { id: existingProjection.id },
      data: {
        username: projection.username,
        checkItems: projection.checkItems,
        replyItems: projection.replyItems,
        status: "applied",
        appliedAt: now,
        lastError: null
      }
    });
  } else {
    await tx.wifiRadiusProjection.create({
      data: {
        entitlementId: resumed.id,
        username: projection.username,
        checkItems: projection.checkItems,
        replyItems: projection.replyItems,
        status: "applied",
        appliedAt: now
      }
    });
  }

  await tx.wifiNotification.create({
    data: {
      customerPhone: entitlement.customerPhone || entitlement.username,
      type: "outage_resolved",
      title: "Your WiFi time is restored",
      body: `Your connection is ready again. We restored the ${creditDurationLabel(remainingSeconds)} remaining on your package when the outage began.`,
      data: {
        entitlementId: entitlement.id,
        durationSeconds: remainingSeconds,
        reason: "OUTAGE_COMPENSATION",
        outageStartedAt: pausedAt.toISOString(),
        deviceMac: entitlement.deviceMac,
        planId: entitlement.planId
      }
    }
  });

  return {
    targetEntitlementId: target.id,
    restoredSeconds: remainingSeconds,
    expiryBaseAt: timeBase.toISOString(),
    resultingExpiresAt: expiresAt.toISOString(),
    radiusProjectionStatus: "applied"
  };
}

// Marks every currently-active, not-already-paused entitlement as paused as
// of `outageStartedAt`. Entitlements already paused are left untouched so the
// original outage start time is preserved even if a detector re-fires while
// the same outage is still ongoing. Doesn't touch RADIUS state -- that only
// changes once the entitlement actually resumes (see resumePausedEntitlements).
async function pauseActiveEntitlements(
  tx: Prisma.TransactionClient,
  outageStartedAt: Date,
  cause: string,
  evidence: Prisma.InputJsonValue,
  usernames: string[]
): Promise<number> {
  if (!usernames.length) return 0;
  const paused = await tx.$queryRaw<Array<{ id: string }>>`
    UPDATE "WifiEntitlement"
    SET "outagePausedAt" = GREATEST(${outageStartedAt}, "startsAt"),
        "outagePauseCause" = ${cause},
        "outageEvidence" = ${JSON.stringify(evidence)}::jsonb,
        "outageRemainingSeconds" = GREATEST(
          0,
          EXTRACT(EPOCH FROM ("expiresAt" - GREATEST(${outageStartedAt}, "startsAt")))::DOUBLE PRECISION
        ),
        "updatedAt" = now()
    WHERE status = 'active'
      AND "outagePausedAt" IS NULL
      AND "expiresAt" > GREATEST(${outageStartedAt}, "startsAt")
      AND username IN (${Prisma.join(usernames)})
    RETURNING id
  `;
  return paused.length;
}

// Lane A: self-heartbeat, checked once at worker startup. A running loop's
// own heartbeat can't go stale while the loop is running, so this only ever
// catches the worker process itself having been down (crash/restart/VPS
// down) between the last time it ran and now.
export async function applyOutageCredit(prisma: PrismaClient): Promise<PauseSummary> {
  const now = new Date();
  const service = config.outageCredit.serviceName;

  if (!config.outageCredit.enabled) {
    await prisma.$transaction((tx) => upsertHeartbeat(tx, service, now));
    return { paused: false, pausedCount: 0, outageSeconds: 0 };
  }

  return prisma.$transaction(async (tx) => {
    const heartbeatRows = await tx.$queryRaw<HeartbeatRow[]>`
      SELECT "lastSeenAt" FROM "WifiServiceHeartbeat" WHERE "service" = ${service} LIMIT 1
    `;

    const lastSeenAt = heartbeatRows[0]?.lastSeenAt ?? null;
    if (!lastSeenAt) {
      await upsertHeartbeat(tx, service, now);
      return { paused: false, pausedCount: 0, outageSeconds: 0 };
    }

    const outageSeconds = secondsBetween(lastSeenAt, now);
    if (outageSeconds <= config.outageCredit.graceSeconds) {
      await upsertHeartbeat(tx, service, now);
      return { paused: false, pausedCount: 0, outageSeconds };
    }

    // Worker downtime alone is not customer downtime. Infer customer impact
    // from a clustered loss of active accounting sessions. The router probe
    // remains useful evidence, but cannot be required because a powered-off
    // router is itself unreachable.
    const cohort = await accountingOutageCohort(tx, now, config.outageCredit.graceSeconds);
    if (!cohort.confirmed || !cohort.outageStartedAt) {
      await upsertHeartbeat(tx, service, now);
      return { paused: false, pausedCount: 0, outageSeconds };
    }
    const probe = await getRouterProbeCached();

    const pausedCount = await pauseActiveEntitlements(tx, cohort.outageStartedAt, service, {
      accountingSessionCohort: {
        sessionCount: cohort.sessionCount,
        affectedSessions: cohort.cohortSessionCount,
        affectedUsernames: cohort.usernames
      },
      outageCheckpointAt: cohort.outageStartedAt.toISOString(),
      routerProbe: probe
    }, cohort.usernames);
    await upsertHeartbeat(tx, service, now);

    return { paused: pausedCount > 0, pausedCount, outageSeconds: secondsBetween(cohort.outageStartedAt, now) };
  }, { maxWait: 10_000, timeout: 30_000 });
}

export async function touchOutageHeartbeat(prisma: PrismaClient) {
  await prisma.$transaction((tx) => upsertHeartbeat(tx, config.outageCredit.serviceName, new Date()), {
    maxWait: 10_000,
    timeout: 30_000
  });
}

async function accountingOutageCohort(
  tx: Prisma.TransactionClient,
  now: Date,
  graceSeconds: number
): Promise<AccountingOutageCohort> {
  // Sessions the stale sweep closed count too (radiusSqlWorker closes a row
  // the router no longer lists after two minutes, so a reboot doesn't lock
  // customers out of their own package). The sweep stops a row at its last
  // activity, so it still shows when the customer went silent; looking back
  // twice the grace keeps the window the old ten-minute sweep gave.
  const recentlySwept = new Date(now.getTime() - 2 * graceSeconds * 1000);
  const rows = await tx.$queryRaw<AccountingSessionObservation[]>`
    SELECT r.username, coalesce(r.acctupdatetime, r.acctstarttime) as "lastActivityAt"
    FROM radacct r
    WHERE (
        r.acctstoptime IS NULL
        OR (r.acctterminatecause = 'Stale-Session' AND r.acctstoptime > ${recentlySwept})
      )
      AND EXISTS (
        SELECT 1 FROM "WifiEntitlement" e
        WHERE e.username = r.username AND e.status = 'active'
          AND e."expiresAt" > ${new Date(now.getTime() - graceSeconds * 1000)}
          AND e."outagePausedAt" IS NULL AND e."promoPausedAt" IS NULL
      )
  `;
  return assessAccountingOutageCohort(rows, now, graceSeconds);
}

// Lane B checks the live-session cohort every tick. It catches a shared loss
// of client sessions even when the worker itself is healthy and the router is
// unreachable, as happens when the site loses power.
export async function evaluateAccountingOutage(prisma: PrismaClient): Promise<PauseSummary> {
  return prisma.$transaction(async (tx) => {
    const now = new Date();
    await upsertHeartbeat(tx, ACCOUNTING_OUTAGE_SERVICE, now);
    if (!config.outageCredit.enabled) {
      return { paused: false, pausedCount: 0, outageSeconds: 0 };
    }

    const cohort = await accountingOutageCohort(tx, now, config.outageCredit.accountingGraceSeconds);
    if (!cohort.confirmed || !cohort.outageStartedAt) {
      return { paused: false, pausedCount: 0, outageSeconds: 0 };
    }
    const probe = await getRouterProbeCached();
    const pausedCount = await pauseActiveEntitlements(tx, cohort.outageStartedAt, ACCOUNTING_OUTAGE_SERVICE, {
      accountingSessionCohort: {
        sessionCount: cohort.sessionCount,
        affectedSessions: cohort.cohortSessionCount,
        affectedUsernames: cohort.usernames
      },
      outageCheckpointAt: cohort.outageStartedAt.toISOString(),
      routerProbe: probe
    }, cohort.usernames);

    return { paused: pausedCount > 0, pausedCount, outageSeconds: secondsBetween(cohort.outageStartedAt, now) };
  }, { maxWait: 10_000, timeout: 30_000 });
}

// Resolve each paused package from that customer's own RADIUS reconnect event.
// Restore the frozen balance only when a registered device reconnects within
// the configured window; otherwise expire it and remove stale RADIUS access.
export async function resumePausedEntitlements(prisma: PrismaClient): Promise<ResumeSummary> {
  return prisma.$transaction(async (tx) => {
    const now = new Date();

    const paused = await tx.wifiEntitlement.findMany({
      where: { outagePausedAt: { not: null } },
      take: config.outageCredit.batchSize,
      select: {
        id: true,
        customerPhone: true,
        username: true,
        cleartextSecret: true,
        deviceMac: true,
        siteId: true,
        planId: true,
        expiresAt: true,
        rateLimit: true,
        deviceLimit: true,
        outagePausedAt: true,
        outagePauseCause: true,
        outageRemainingSeconds: true,
        outageEvidence: true
      }
    });

    let resumed = 0;
    let expired = 0;
    let totalCreditedSeconds = 0;

    // Repair the one-time conversion deployed for the Nov 3 outage. Restore
    // unactivated wallet rows to their original paid entitlement; consumed
    // credits already created a working replacement entitlement and are left
    // alone. Expiring the wallet row makes this safe to rerun after restarts.
    const legacyCredits = await tx.wifiCredit.findMany({
      where: {
        sourceReference: { startsWith: LEGACY_OUTAGE_CREDIT_PREFIX },
        consumedAt: null,
        OR: [{ expiresAt: null }, { expiresAt: { gt: now } }]
      },
      take: config.outageCredit.batchSize,
      orderBy: { createdAt: "asc" }
    });
    for (const credit of legacyCredits) {
      const entitlementId = credit.sourceReference
        ?.slice(LEGACY_OUTAGE_CREDIT_PREFIX.length)
        .replace(/:remaining-at-outage$/, "");
      if (!entitlementId) continue;
      const entitlement = await tx.wifiEntitlement.findUnique({ where: { id: entitlementId } });
      if (!entitlement || entitlement.status !== "expired" || entitlement.outagePausedAt !== null) continue;
      const audit = await tx.wifiOutageCredit.findFirst({
        where: { entitlementId },
        orderBy: { createdAt: "desc" }
      });
      const remainingSeconds = audit?.remainingSeconds ?? audit?.creditedSeconds ?? 0;
      if (!audit || remainingSeconds <= 0) continue;

      const restoration = await creditEntitlement(tx, {
        id: entitlement.id,
        customerPhone: entitlement.customerPhone,
        username: entitlement.username,
        cleartextSecret: entitlement.cleartextSecret,
        deviceMac: entitlement.deviceMac,
        siteId: entitlement.siteId,
        planId: entitlement.planId,
        expiresAt: entitlement.expiresAt,
        rateLimit: entitlement.rateLimit,
        deviceLimit: entitlement.deviceLimit,
        outagePausedAt: audit.outageStartedAt,
        outagePauseCause: audit.service,
        outageEvidence: audit.evidence
      }, remainingSeconds, audit.outageEndedAt, now);
      await tx.$executeRaw`
        UPDATE "WifiOutageCredit"
        SET evidence = COALESCE(evidence, '{}'::jsonb) || ${JSON.stringify({ resolution: "legacy_wallet_credit_redeemed", restoration })}::jsonb
        WHERE id = ${audit.id}
      `;
      await tx.wifiCredit.update({ where: { id: credit.id }, data: { expiresAt: now } });
      resumed += 1;
      totalCreditedSeconds += remainingSeconds;
    }

    for (const entitlement of paused) {
      const pausedAt = entitlement.outagePausedAt;
      if (!pausedAt) continue;

      const reconnectRows = await tx.$queryRaw<{ reconnectedAt: Date | null }[]>`
        SELECT min(reconnected_at) as "reconnectedAt" FROM (
          SELECT acctstarttime as reconnected_at FROM radacct
          WHERE username = ${entitlement.username} AND acctstarttime > ${pausedAt}
            AND (
              ${entitlement.deviceMac}::text IS NULL
              OR regexp_replace(upper(coalesce(callingstationid, '')), '[^A-F0-9]', '', 'g')
                = regexp_replace(upper(${entitlement.deviceMac}::text), '[^A-F0-9]', '', 'g')
              OR EXISTS (
                SELECT 1 FROM "WifiEntitlementDevice" d
                WHERE d."entitlementId" = ${entitlement.id}
                  AND d."signedOutAt" IS NULL
                  AND regexp_replace(upper(d."deviceMac"), '[^A-F0-9]', '', 'g')
                    = regexp_replace(upper(coalesce(callingstationid, '')), '[^A-F0-9]', '', 'g')
              )
            )
          UNION ALL
          SELECT acctupdatetime as reconnected_at FROM radacct
          WHERE username = ${entitlement.username} AND acctupdatetime > ${pausedAt}
            AND acctstarttime <= ${pausedAt} AND acctstoptime IS NULL
            AND (
              ${entitlement.deviceMac}::text IS NULL
              OR regexp_replace(upper(coalesce(callingstationid, '')), '[^A-F0-9]', '', 'g')
                = regexp_replace(upper(${entitlement.deviceMac}::text), '[^A-F0-9]', '', 'g')
              OR EXISTS (
                SELECT 1 FROM "WifiEntitlementDevice" d
                WHERE d."entitlementId" = ${entitlement.id}
                  AND d."signedOutAt" IS NULL
                  AND regexp_replace(upper(d."deviceMac"), '[^A-F0-9]', '', 'g')
                    = regexp_replace(upper(coalesce(callingstationid, '')), '[^A-F0-9]', '', 'g')
              )
            )
        ) recovery_events
      `;
      const reconnectedAt = reconnectRows[0]?.reconnectedAt ?? null;
      const decision = decideResumeAction(
        pausedAt,
        reconnectedAt,
        now,
        config.outageCredit.reconnectWindowSeconds
      );
      if (decision.type === "still-paused") continue;

      const remainingSeconds = Math.max(
        0,
        entitlement.outageRemainingSeconds ?? secondsBetween(pausedAt, entitlement.expiresAt)
      );
      const service = entitlement.outagePauseCause ?? "unknown";
      const recoveredAt = outageResumeAt(pausedAt, reconnectedAt, config.outageCredit.reconnectWindowSeconds);
      const reconnectedWithinWindow = Boolean(
        reconnectedAt && reconnectedAt.getTime() - pausedAt.getTime() <= config.outageCredit.reconnectWindowSeconds * 1000
      );
      const outageSeconds = secondsBetween(pausedAt, recoveredAt);
      // Paid time is never written off. Reconnected within the window: the
      // clock resumes when they came back. Not back within it: it resumes when
      // the window closed (pausedAt + window), with the full balance. Until
      // 5 Dec 2026 that second case expired the package -- two monthly
      // customers lost 14.9 and 6.3 days after a 4.5-hour ISP outage.
      const balanceRestorable = Number.isFinite(remainingSeconds) && remainingSeconds > 0;
      const evidence = {
        original: entitlement.outageEvidence,
        reconnectWindowSeconds: config.outageCredit.reconnectWindowSeconds,
        reconnectObservedAt: reconnectedAt?.toISOString() ?? null,
        frozenPackageSeconds: remainingSeconds,
        forfeitedRemainingSeconds: balanceRestorable ? 0 : remainingSeconds,
        resolution: reconnectedWithinWindow
          ? balanceRestorable ? "reconnected_within_window" : "reconnected_with_no_remaining_balance"
          : balanceRestorable ? "window_expired_balance_resumed" : "reconnect_window_expired"
      };
      const inserted = await tx.$queryRaw<CreditInsertRow[]>`
        INSERT INTO "WifiOutageCredit" ("service", "outageStartedAt", "outageEndedAt", "creditedSeconds", "remainingSeconds", "evidence", "affectedEntitlements", "entitlementId")
        VALUES (${service}, ${pausedAt}, ${recoveredAt}, ${outageSeconds}, ${balanceRestorable ? remainingSeconds : 0}, ${JSON.stringify(evidence)}::jsonb, 1, ${entitlement.id})
        ON CONFLICT ("service", "outageStartedAt", "outageEndedAt", "entitlementId") DO NOTHING
        RETURNING "id"
      `;
      if (!inserted[0]?.id) continue;

      if (balanceRestorable) {
        const restoration = await creditEntitlement(tx, entitlement, remainingSeconds, recoveredAt, now);
        await tx.$executeRaw`
          UPDATE "WifiOutageCredit"
          SET evidence = COALESCE(evidence, '{}'::jsonb) || ${JSON.stringify({ restoration })}::jsonb
          WHERE id = ${inserted[0].id}
        `;
        totalCreditedSeconds += remainingSeconds;
        resumed += 1;
      } else {
        const closedAt = reconnectedWithinWindow
          ? pausedAt
          : new Date(pausedAt.getTime() + config.outageCredit.reconnectWindowSeconds * 1000);
        await tx.wifiEntitlement.update({
          where: { id: entitlement.id },
          data: {
            status: "expired",
            expiresAt: closedAt,
            outagePausedAt: null,
            outagePauseCause: null,
            outageRemainingSeconds: null
          }
        });

        // A username may have a newer active purchase. Re-project that access;
        // otherwise remove expired credentials so a late reconnect cannot pass RADIUS.
        const replacement = await tx.wifiEntitlement.findFirst({
          where: {
            username: entitlement.username,
            status: "active",
            expiresAt: { gt: now },
            outagePausedAt: null,
            promoPausedAt: null
          },
          orderBy: { expiresAt: "desc" }
        });
        if (replacement) {
          const projection = buildRadiusProjection({
            entitlementId: replacement.id,
            phone: replacement.customerPhone,
            username: replacement.username,
            password: replacement.cleartextSecret,
            deviceMac: replacement.deviceMac,
            expiresAt: replacement.expiresAt,
            durationSeconds: Math.max(60, Math.floor((replacement.expiresAt.getTime() - now.getTime()) / 1000)),
            rateLimit: replacement.rateLimit,
            deviceLimit: replacement.deviceLimit
          });
          await applyRadiusProjectionRows(tx, projection.username, projection.checkItems, projection.replyItems);
          await tx.wifiRadiusProjection.upsert({
            where: { entitlementId: replacement.id },
            create: {
              entitlementId: replacement.id,
              username: projection.username,
              checkItems: projection.checkItems,
              replyItems: projection.replyItems,
              status: "applied",
              appliedAt: now
            },
            update: {
              username: projection.username,
              checkItems: projection.checkItems,
              replyItems: projection.replyItems,
              status: "applied",
              appliedAt: now,
              lastError: null
            }
          });
        } else {
          const anotherEntitlement = await tx.wifiEntitlement.findFirst({
            where: {
              username: entitlement.username,
              status: "active",
              OR: [{ outagePausedAt: { not: null } }, { promoPausedAt: { not: null } }]
            },
            select: { id: true }
          });
          if (!anotherEntitlement) {
            await tx.$executeRaw`DELETE FROM radcheck WHERE username = ${entitlement.username}`;
            await tx.$executeRaw`DELETE FROM radreply WHERE username = ${entitlement.username}`;
          }
        }
        expired += 1;
      }
    }

    return { resumed, expired, totalCreditedSeconds };
  }, { maxWait: 10_000, timeout: 30_000 });
}

// How long the NETWORK was down, from the per-customer outage rows. Each row
// ends when that customer reconnected, so one outage at 19:49 that was fixed
// by 22:12 had rows ending at 07:50 and 09:03 the next morning (people who
// were asleep) -- and analytics counted those as a 13-hour outage. Rows that
// start within 10 minutes of each other are one outage; it ended when half
// of its customers were back (the median), which ignores the stragglers and
// the odd instant reconnect alike.
export function networkOutageIntervals(rows: Array<{ outageStartedAt: Date; outageEndedAt: Date }>): Array<{ startedAt: Date; endedAt: Date; customers: number }> {
  const GROUP_MS = 10 * 60 * 1000;
  const sorted = rows
    .filter((row) => row.outageEndedAt.getTime() > row.outageStartedAt.getTime())
    .sort((a, b) => a.outageStartedAt.getTime() - b.outageStartedAt.getTime());
  const groups: Array<typeof sorted> = [];
  for (const row of sorted) {
    const current = groups[groups.length - 1];
    if (current && row.outageStartedAt.getTime() - current[0].outageStartedAt.getTime() <= GROUP_MS) current.push(row);
    else groups.push([row]);
  }
  return groups.map((group) => {
    const ends = group.map((row) => row.outageEndedAt.getTime()).sort((a, b) => a - b);
    const mid = Math.floor(ends.length / 2);
    const medianEnd = ends.length % 2 ? ends[mid] : Math.round((ends[mid - 1] + ends[mid]) / 2);
    const startedAt = group[0].outageStartedAt;
    return { startedAt, endedAt: new Date(Math.max(startedAt.getTime(), medianEnd)), customers: group.length };
  });
}
