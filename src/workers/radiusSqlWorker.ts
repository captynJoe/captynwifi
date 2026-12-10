import "dotenv/config";
import { Prisma } from "@prisma/client";
import { config } from "../config.js";
import { prisma } from "../prisma.js";
import { applyRadiusProjectionRows, hasOtherActiveEntitlement } from "../services/radiusSqlApply.js";
import { applyOutageCredit, evaluateAccountingOutage, resumePausedEntitlements, touchOutageHeartbeat } from "../services/outageCredit.js";
import { activateDuePromos, endPromo, getActivePromo } from "../services/promo.js";
import { kickHotspotUser, kickPppoeUser, listActiveHotspotSessions } from "../services/routeros.js";
import { sweepExpiredSessions, sweepHotspotCookies } from "../services/cookieSweep.js";
import { runAutoReconnect } from "../services/autoReconnect.js";
import { collectDevices, pruneDeviceHistory } from "../services/deviceCollector.js";
import { pruneIspProbes, runFairShareGuard, runIspProbe } from "../services/ispProbe.js";
import { startVouchersOnFirstUse } from "../services/voucherIssuance.js";
import { runIntelAlerts } from "../services/intelAlerts.js";

async function applyProjection(id: string) {
  await prisma.$transaction(async (tx) => {
    const projection = await tx.wifiRadiusProjection.findUnique({
      where: { id },
      include: { entitlement: true }
    });
    if (!projection) return;

    const now = new Date();
    const isActive = projection.entitlement.status === "active" && projection.entitlement.expiresAt > now;
    if (!isActive) {
      const keepRows = await hasOtherActiveEntitlement(tx, projection.username, projection.entitlement.id, now);
      if (!keepRows) {
        await tx.$executeRaw`DELETE FROM radcheck WHERE username = ${projection.username}`;
        await tx.$executeRaw`DELETE FROM radreply WHERE username = ${projection.username}`;
      }
      await tx.wifiRadiusProjection.update({
        where: { id: projection.id },
        data: { status: "applied", lastError: null, appliedAt: now }
      });
      return;
    }

    await applyRadiusProjectionRows(tx, projection.username, projection.checkItems, projection.replyItems);
    await tx.wifiRadiusProjection.update({
      where: { id: projection.id },
      data: { status: "applied", lastError: null, appliedAt: now }
    });
  });
}

async function expireEntitlements() {
  const now = new Date();
  const expired = await prisma.wifiEntitlement.findMany({
    // Paused entitlements (outage OR promo) are excluded -- they keep their
    // RADIUS credentials until the relevant resume sweep processes them,
    // even if their frozen expiresAt has already passed real time while
    // paused. See resumePausedEntitlements / endPromo for the resume paths.
    where: { status: "active", expiresAt: { lte: now }, outagePausedAt: null, promoPausedAt: null },
    select: { id: true, username: true, projection: { select: { id: true, status: true } } },
    take: config.radiusSql.batchSize
  });

  for (const entitlement of expired) {
    const shouldDisconnect = await prisma.$transaction(async (tx) => {
      // A payment can extend this entitlement after the initial scan above.
      // Claim expiry only if it is still due and unpaused inside this
      // transaction; an unconditional update-by-id could revoke that renewal.
      const claimed = await tx.wifiEntitlement.updateMany({
        where: {
          id: entitlement.id,
          status: "active",
          expiresAt: { lte: now },
          outagePausedAt: null,
          promoPausedAt: null
        },
        data: { status: "expired" }
      });
      if (claimed.count !== 1) return false;

      // Shared usernames can have a separate paused entitlement whose
      // credentials must remain in place until its resume path runs.
      const anotherAccess = await tx.wifiEntitlement.findFirst({
        where: {
          username: entitlement.username,
          id: { not: entitlement.id },
          status: "active",
          OR: [
            { expiresAt: { gt: now } },
            { outagePausedAt: { not: null } },
            { promoPausedAt: { not: null } }
          ]
        },
        select: { id: true }
      });
      if (!anotherAccess) {
        await tx.$executeRaw`DELETE FROM radcheck WHERE username = ${entitlement.username}`;
        await tx.$executeRaw`DELETE FROM radreply WHERE username = ${entitlement.username}`;
      }
      // Only stamp status/appliedAt if the projection was never actually applied
      // (still pending/failed at expiry). Otherwise this would overwrite the
      // real apply time with the expiry time, making it look like every grant
      // was delayed until expiry even when it was applied promptly.
      if (entitlement.projection && entitlement.projection.status !== "applied") {
        await tx.wifiRadiusProjection.update({
          where: { id: entitlement.projection.id },
          data: { status: "applied", lastError: null, appliedAt: now }
        });
      }
      return !anotherAccess;
    });

    // RADIUS row deletion prevents new logins, but does not terminate an
    // already authenticated MikroTik hotspot session. Disconnect only this
    // expired username, and only when no active or paused access shares it.
    if (shouldDisconnect) {
      const kicked = await kickHotspotUser(entitlement.username);
      if (kicked.error) {
        console.error(`Could not disconnect expired hotspot user ${entitlement.username}: ${kicked.error}`);
      } else if (kicked.removed > 0) {
        console.log(`Disconnected ${kicked.removed} expired hotspot session(s) for ${entitlement.username}`);
      }
    }
  }
}

// M-PESA callbacks aren't guaranteed delivery -- if Safaricom's callback never
// arrives (dropped, customer's phone unreachable, etc.) a payment intent
// would otherwise sit in pending_confirmation forever with no entitlement
// ever created. updatedAt is what moves this window: the STK-initiate step
// touches it once right after creation, so this only counts idle time since
// then, not time since the customer first tapped Pay.
async function removeStaleExpiredRadiusCredentials() {
  const usernames = await prisma.$queryRaw<Array<{ username: string }>>`
    SELECT DISTINCT e.username
    FROM "WifiEntitlement" e
    WHERE e.status IN ('expired', 'revoked', 'suspended')
      AND NOT EXISTS (
        SELECT 1 FROM "WifiEntitlement" active
        WHERE active.username = e.username
          AND active.status = 'active'
          AND active."expiresAt" > now()
      )
      AND (
        EXISTS (SELECT 1 FROM radcheck c WHERE c.username = e.username)
        OR EXISTS (SELECT 1 FROM radreply r WHERE r.username = e.username)
      )
    ORDER BY e.username
    LIMIT ${config.radiusSql.batchSize}
  `;

  for (const { username } of usernames) {
    await prisma.$transaction(async (tx) => {
      const usable = await tx.wifiEntitlement.findFirst({
        where: { username, status: "active", expiresAt: { gt: new Date() } },
        select: { id: true }
      });
      if (usable) return;
      await tx.$executeRaw`DELETE FROM radcheck WHERE username = ${username}`;
      await tx.$executeRaw`DELETE FROM radreply WHERE username = ${username}`;
    });
  }
  return usernames.length;
}

async function expirePppoeAccounts() {
  const now = new Date();
  const expired = await prisma.wifiPppoeAccount.findMany({
    where: { status: "active", expiresAt: { lte: now } },
    select: { id: true, username: true },
    take: config.radiusSql.batchSize
  });

  for (const account of expired) {
    const claimed = await prisma.$transaction(async (tx) => {
      const updated = await tx.wifiPppoeAccount.updateMany({
        where: { id: account.id, status: "active", expiresAt: { lte: now } },
        data: { status: "expired" }
      });
      if (!updated.count) return false;
      await tx.$executeRaw`DELETE FROM radcheck WHERE username = ${account.username}`;
      await tx.$executeRaw`DELETE FROM radreply WHERE username = ${account.username}`;
      return true;
    });

    // Removing credentials blocks a new login but leaves a live PPP session
    // authenticated until the router drops it. End it at the paid expiry.
    if (claimed) {
      const kicked = await kickPppoeUser(account.username);
      if (kicked.error) {
        console.error(`Could not disconnect expired PPPoE account ${account.username}: ${kicked.error}`);
      } else if (kicked.removed > 0) {
        console.log(`Disconnected ${kicked.removed} expired PPPoE session(s) for ${account.username}`);
      }
    }
  }
  return expired.length;
}

async function expireStalePaymentIntents() {
  // A prompt M-PESA never accepted (no checkout reference) can't be answered
  // or queried: close it after 3 minutes instead of leaving it "pending" for
  // the full timeout.
  const unsent = await prisma.wifiPaymentIntent.updateMany({
    where: { status: "pending_confirmation", provider: "mpesa", providerReference: null, createdAt: { lt: new Date(Date.now() - 3 * 60 * 1000) } },
    data: { status: "failed", rawPayload: { source: "not-sent", ResultDesc: "The M-PESA prompt couldn't be sent." } }
  });
  const cutoff = new Date(Date.now() - config.mpesa.pendingTimeoutSeconds * 1000);
  const result = await prisma.wifiPaymentIntent.updateMany({
    where: {
      status: "pending_confirmation",
      updatedAt: { lt: cutoff },
      OR: [
        { rawPayload: { equals: Prisma.DbNull } },
        { NOT: { rawPayload: { path: ["_callbackVerificationPending"], equals: true } } }
      ]
    },
    data: { status: "failed" }
  });
  return unsent.count + result.count;
}

async function applyPendingBatch() {
  const projections = await prisma.wifiRadiusProjection.findMany({
    where: { status: "pending" },
    orderBy: { updatedAt: "asc" },
    select: { id: true },
    take: config.radiusSql.batchSize
  });

  for (const projection of projections) {
    try {
      await applyProjection(projection.id);
    } catch (error) {
      await prisma.wifiRadiusProjection.update({
        where: { id: projection.id },
        data: {
          status: "failed",
          lastError: error instanceof Error ? error.message.slice(0, 1000) : "Unknown RADIUS projection failure"
        }
      });
    }
  }

  return projections.length;
}

async function activateScheduledPromo() {
  const result = await activateDuePromos(prisma);
  if (result.activated > 0) console.log(`Promo started: paused ${result.paused} active entitlement(s)`);
}

async function endExpiredPromo() {
  const promo = await getActivePromo(prisma);
  if (!promo || Date.now() < promo.endsAt.getTime()) return;
  const result = await endPromo(prisma, promo.id);
  console.log(`Promo ended: resumed ${result.resumed} paused entitlement(s)`);
}

// Do not disconnect live RouterOS sessions just because a RADIUS credential
// row is temporarily absent. RADIUS rows govern new authentications; broad
// CoA kicks here previously logged out customers during outage recovery.

// Simultaneous-Use counts radacct rows with no stop time, so a session the
// router never closed (power cut, no Accounting-Stop) would hold a device
// slot for good. Compare stale CAPTYN WiFi rows with RouterOS's current
// active list. This also handles a router restart, where every session is
// stale and there is no newly reporting customer to trigger cleanup. Do
// nothing if RouterOS cannot be queried: accounting silence alone is not
// enough evidence that sessions ended.
async function closeStaleSessions() {
  const activeSessions = await listActiveHotspotSessions();
  if (!activeSessions) return 0;

  const activePairs = activeSessions.map(({ user, deviceMac }) => Prisma.sql`(
    radacct.username = ${user}
    AND upper(radacct.callingstationid) = ${deviceMac}
  )`);
  const activeFilter = activePairs.length
    ? Prisma.sql`AND NOT (${Prisma.join(activePairs, " OR ")})`
    : Prisma.empty;

  return prisma.$executeRaw`
    UPDATE radacct
    SET acctstoptime = coalesce(radacct.acctupdatetime, radacct.acctstarttime), acctterminatecause = 'Stale-Session'
    FROM "WifiEntitlement" entitlement
    WHERE radacct.username = entitlement.username
      AND radacct.acctstoptime IS NULL
      AND coalesce(radacct.acctupdatetime, radacct.acctstarttime) < now() - interval '2 minutes'
      ${activeFilter}
  `;
}

async function tick() {
  const startedVouchers = await startVouchersOnFirstUse(prisma).catch((error) => { console.error("Voucher first-use start error:", error); return 0; });
  if (startedVouchers > 0) console.log(`Started ${startedVouchers} voucher(s) on first use`);
  await expireEntitlements();
  const staleRadiusCredentials = await removeStaleExpiredRadiusCredentials();
  if (staleRadiusCredentials > 0) console.log(`Removed stale RADIUS credentials for ${staleRadiusCredentials} expired or suspended WiFi username(s)`);
  const expiredPppoe = await expirePppoeAccounts();
  if (expiredPppoe > 0) console.log(`Expired ${expiredPppoe} PPPoE subscription(s)`);
  const timedOutPayments = await expireStalePaymentIntents();
  if (timedOutPayments > 0) console.log(`Marked ${timedOutPayments} stale pending WiFi payment(s) as failed`);
  const applied = await applyPendingBatch();
  await touchOutageHeartbeat(prisma);
  await activateScheduledPromo();
  await endExpiredPromo();
  // Detect and snapshot a silent-session outage before stale-session cleanup.
  // Cleanup closes rows the router no longer lists after two minutes, well
  // before the outage grace; the outage check also counts rows it closed
  // recently (see accountingOutageCohort), so a reboot still restores time.
  const accounting = await evaluateAccountingOutage(prisma);
  if (accounting.paused) {
    console.log(`Paused ${accounting.pausedCount} active WiFi entitlement(s): a shared customer-path outage was inferred from the RADIUS session cohort; router probe status is recorded separately`);
  }

  const staleClosed = await closeStaleSessions();
  if (staleClosed > 0) console.log(`Closed ${staleClosed} stale RADIUS session(s)`);

  const resumed = await resumePausedEntitlements(prisma);
  if (resumed.resumed > 0 || resumed.expired > 0) {
    console.log(`Outage recovery resolved ${resumed.resumed} entitlement(s) with ${resumed.totalCreditedSeconds}s of remaining package time restored and expired ${resumed.expired} entitlement(s) that missed the reconnect window`);
  }

  if (applied > 0) console.log(`Applied ${applied} RADIUS projection(s)`);
}

async function main() {
  if (!config.radiusSql.enabled) {
    console.log("CAPTYN WiFi RADIUS SQL worker disabled");
    return;
  }

  console.log("CAPTYN WiFi RADIUS SQL worker running");
  const startupCheck = await applyOutageCredit(prisma);
  if (startupCheck.paused) {
    console.log(`Paused ${startupCheck.pausedCount} active WiFi entitlement(s): worker was down for ${startupCheck.outageSeconds}s and a shared customer-path outage was inferred from the RADIUS session cohort`);
  }

  // Router hygiene (see cookieSweep.ts): ended packages still online, then
  // mac-cookies. On its own timer so a slow RouterOS read never delays
  // expiry or credential work in tick().
  let sweeping = false;
  setInterval(() => {
    if (sweeping) return;
    sweeping = true;
    // Sessions first: logging an ended package off before its cookie goes
    // means the device can't sign itself straight back in.
    sweepExpiredSessions(prisma)
      .then((result) => {
        if (result && result.planned > 0) console.log(`Session sweep (${result.mode}): ${result.planned} ended package(s) still online, ${result.kicked} session(s) logged off`);
      })
      .catch((error) => console.error("Session sweep error:", error))
      .then(() => sweepHotspotCookies(prisma))
      .then((result) => {
        if (result && result.planned > 0) console.log(`Cookie sweep (${result.mode}): ${result.planned} of ${result.cookies} cookie(s) flagged, ${result.removed} removed`);
      })
      .catch((error) => console.error("Cookie sweep error:", error))
      .finally(() => { sweeping = false; });
  }, 3 * 60 * 1000);

  // Client Intelligence device collector (see deviceCollector.ts): every 2
  // minutes, plus the 12-month history prune once a day. A run that never
  // finishes is given up on after 90 s: on 5 Dec 2026 one hung at 09:43 and
  // left "collecting" stuck, so no signal or roaming was recorded for 7.5 h.
  let collecting = false;
  setInterval(() => {
    if (collecting) return;
    collecting = true;
    Promise.race([
      collectDevices(prisma),
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error("run took over 90 s; skipped")), 90_000).unref())
    ])
      .then((result) => { if (result && "eventsWritten" in result && (result.eventsWritten ?? 0) > 0) console.log(`Device collector: ${result.hosts} on network, Omada ${result.omada ?? "unavailable"}, ${result.eventsWritten} event(s)`); })
      .catch((error) => console.error("Device collector error:", error))
      .finally(() => { collecting = false; });
  }, 2 * 60 * 1000);
  setInterval(() => {
    pruneDeviceHistory(prisma).catch((error) => console.error("Device history prune error:", error));
  }, 24 * 3600 * 1000);

  // ISP probe (see ispProbe.ts): checked every minute, runs once per slot
  // (30 min by day, 15 min from 18:00 to 01:00).
  let probing = false;
  setInterval(() => {
    if (probing) return;
    probing = true;
    runIspProbe(prisma)
      .then((probe) => { if (probe) console.log(`ISP probe: ${probe.error ? `failed (${probe.error})` : `${probe.probeMbps} Mbps download, ${probe.customerMbps} Mbps customer traffic`}`); })
      .catch((error) => console.error("ISP probe error:", error))
      .finally(() => { probing = false; });
  }, 60 * 1000);
  setInterval(() => {
    pruneIspProbes(prisma).catch((error) => console.error("ISP probe prune error:", error));
  }, 24 * 3600 * 1000);

  // Fair queue guard (see ispProbe.ts): every 30 s, raise the limit at once
  // if the queue is full while the ISP line still has room.
  let guarding = false;
  setInterval(() => {
    if (guarding) return;
    guarding = true;
    runFairShareGuard(prisma).catch((error) => console.error("Fair share guard error:", error)).finally(() => { guarding = false; });
  }, 30 * 1000);

  // Client Intelligence alerts (see intelAlerts.ts), hourly.
  setInterval(() => {
    runIntelAlerts(prisma)
      .then((result) => { if (result && (result.opened > 0 || result.resolved > 0)) console.log(`Intel alerts: ${result.opened} opened, ${result.resolved} resolved, ${result.stillOpen} still open`); })
      .catch((error) => console.error("Intel alerts error:", error));
  }, 60 * 60 * 1000);

  // Paid devices that dropped off the hotspot get signed back in (see
  // autoReconnect.ts). Its own 30s timer: a dropped customer shouldn't wait
  // for the 3-minute sweep.
  let reconnecting = false;
  setInterval(() => {
    if (reconnecting) return;
    reconnecting = true;
    runAutoReconnect(prisma)
      .then((result) => {
        if (result && (result.planned ?? 0) > 0) console.log(`Auto-reconnect (${result.mode}): ${result.planned} of ${result.waiting} waiting device(s), ${result.signedIn} signed in, ${result.failed} failed`);
      })
      .catch((error) => console.error("Auto-reconnect error:", error))
      .finally(() => { reconnecting = false; });
  }, 30 * 1000);

  for (;;) {
    try {
      await tick();
    } catch (error) {
      console.error("CAPTYN WiFi RADIUS SQL worker error:", error);
    }
    await new Promise((resolve) => setTimeout(resolve, config.radiusSql.pollIntervalMs));
  }
}

process.on("SIGTERM", async () => {
  await prisma.$disconnect();
  process.exit(0);
});

void main();
