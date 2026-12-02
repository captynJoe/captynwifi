import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Prisma } from "@prisma/client";
import { Router } from "express";
import multer from "multer";
import sharp from "sharp";
import { z } from "zod";
import { prisma } from "../prisma.js";
import { config } from "../config.js";
import { getMpesaStatus } from "../services/mpesa.js";
import { buildRadiusProjection, normalizeDeviceMac, normalizeWifiUsername } from "../services/radiusProjection.js";
import { applyRadiusProjectionRows, hasOtherActiveEntitlement } from "../services/radiusSqlApply.js";
import { getRouterCapacityStatus, kickHotspotUser, probeRouterOutageHealth } from "../services/routeros.js";
import { issueVoucher } from "../services/voucherIssuance.js";
import { normalizeKenyaPhone } from "../lib/phone.js";
import { PROMO_PLAN_SOURCE, endPromo, getActivePromo, startPromo } from "../services/promo.js";
import { housingConfigured } from "../services/housingStanding.js";
import { planGiveaway } from "../services/promoPlanner.js";
import { networkOutageIntervals } from "../services/outageCredit.js";
import { lineSummaries, runIspProbe } from "../services/ispProbe.js";
import { getFairShareLimit, routerSetupHealth } from "../services/routeros.js";
import { closeUnappliedPayment, creditUnappliedPayment, listUnappliedPayments } from "../services/unappliedPayments.js";
import { getLoyaltySetting, monthStandings, pickLoyaltyRound, releaseLoyaltyRound, tierForRank } from "../services/loyalty.js";
import { getSellerRewardSettings, sellerRewardsConfigured } from "../services/sellerRewards.js";
import { DYNAMIC_PLAN_SOURCE, refreshMirrorForBaseline } from "../services/dynamicPlanEngine.js";
import { ensureConnectCode } from "../services/connectCode.js";
import { deviceCap } from "../services/deviceLedger.js";
import { CREDIT_REASONS, availableCreditSeconds, grantWifiCredit } from "../services/credits.js";
import { activatePppoePayment, extendPppoeAccount, publicPppoeAccount } from "../services/pppoe.js";
import { traceClient } from "../services/clientTrace.js";

export const adminRouter = Router();

// src/routes/admin.ts -> dist/routes/admin.js at runtime, so public/ is two
// levels up, same computation server.ts uses for its own publicDir.
const publicDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "public");
const planImagesDir = path.join(publicDir, "uploads", "plan-images");
const ACCEPTED_IMAGE_FORMATS = ["jpeg", "png", "webp"] as const;
const planImageUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 8 * 1024 * 1024 }
});

const optionalText = z.preprocess(
  (value) => (typeof value === "string" && value.trim() === "" ? undefined : value),
  z.string().trim().min(1).optional()
);

const mikrotikRateLimit = z.preprocess(
  (value) => (typeof value === "string" && value.trim() === "" ? undefined : value),
  z
    .string()
    .trim()
    // Unit is required: MikroTik reads a bare number as bits/sec, so "10/10"
    // silently becomes 10 bps (and our governor floors it to 1M/1M).
    .regex(/^\d+[kKmM]\/\d+[kKmM]$/, "Use MikroTik upload/download format with units, for example 5M/10M or 512k/2M.")
    .optional()
);

const siteCreateSchema = z.object({
  name: z.string().trim().min(1),
  externalId: optionalText,
  source: optionalText.default("captyn_admin")
});

const siteUpdateSchema = z.object({
  name: z.string().trim().min(1).optional(),
  externalId: optionalText,
  source: optionalText
});

const planCategorySchema = z.enum(["standard", "limited"]);

const planCreateSchema = z.object({
  siteId: z.string().trim().min(1),
  name: z.string().trim().min(1),
  externalPackageId: optionalText,
  durationSeconds: z.coerce.number().int().positive(),
  priceKsh: z.coerce.number().int().nonnegative(),
  category: planCategorySchema.default("standard"),
  rateLimit: mikrotikRateLimit,
  pppoeEnabled: z.coerce.boolean().default(false),
  deviceLimit: z.coerce.number().int().positive().default(1),
  maxDevices: z.coerce.number().int().min(1).max(3).default(3),
  enabled: z.coerce.boolean().default(true),
  source: optionalText.default("captyn_admin"),
  featured: z.coerce.boolean().default(false),
  manualPricing: z.coerce.boolean().default(false)
});

const planUpdateSchema = planCreateSchema.partial().extend({ enabled: z.coerce.boolean().optional() });
const MIN_PPPOE_MONTH_SECONDS = 28 * 24 * 60 * 60;

const voucherCreateSchema = z.object({
  planId: z.string().trim().min(1),
  customerPhone: optionalText,
  deviceMac: optionalText.nullable().optional()
});

const nullableMikrotikRateLimit = z.preprocess(
  (value) => (typeof value === "string" && value.trim() === "" ? null : value),
  z
    .string()
    .trim()
    // Unit is required: MikroTik reads a bare number as bits/sec, so "10/10"
    // silently becomes 10 bps (and our governor floors it to 1M/1M).
    .regex(/^\d+[kKmM]\/\d+[kKmM]$/, "Use MikroTik upload/download format with units, for example 5M/10M or 512k/2M.")
    .nullable()
    .optional()
);

const entitlementActionSchema = z.object({
  action: z.enum(["sync_package_settings", "update_limits", "reapply_radius", "extend", "suspend", "reactivate", "expire"]),
  extensionSeconds: z.coerce.number().int().positive().max(366 * 24 * 60 * 60).optional(),
  rateLimit: nullableMikrotikRateLimit,
  deviceLimit: z.coerce.number().int().positive().max(50).optional()
});

const MAX_BULK_VOUCHER_RECIPIENTS = 200;

const bulkVoucherCreateSchema = z.object({
  planId: z.string().trim().min(1),
  phones: z.array(z.string().trim().min(1)).min(1).max(MAX_BULK_VOUCHER_RECIPIENTS),
  deviceMac: optionalText.nullable().optional()
});

function toJsonSafe<T>(value: T): T {
  return JSON.parse(
    JSON.stringify(value, (_key, nestedValue) =>
      typeof nestedValue === "bigint" ? nestedValue.toString() : nestedValue
    )
  );
}

function sendData(res: import("express").Response, data: unknown) {
  return res.json({ data: toJsonSafe(data) });
}

function slugify(value: string) {
  return value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
}

function externalPackageIdFor(input: { name: string; durationSeconds: number; priceKsh: number }) {
  const base = slugify(input.name) || "wifi-plan";
  return `${base}-${input.durationSeconds}s-${input.priceKsh}kes`;
}


type NetworkState = "ok" | "warn" | "bad" | "idle";

function countValue(rows: Array<{ count: bigint | number | string }>) {
  const value = rows[0]?.count ?? 0;
  return Number(value);
}

async function rawCount(query: Prisma.Sql) {
  try {
    const rows = await prisma.$queryRaw<Array<{ count: bigint | number | string }>>(query);
    return { ok: true, count: countValue(rows), error: null };
  } catch (error) {
    const message = error instanceof Error ? error.message : "SQL check failed";
    return { ok: false, count: 0, error: message };
  }
}

function pipelineItem(id: string, label: string, state: NetworkState, detail: string) {
  return { id, label, state, detail };
}

async function applyEntitlementRadius(
  tx: Prisma.TransactionClient,
  entitlement: {
    id: string;
    customerPhone: string;
    username: string;
    cleartextSecret: string;
    deviceMac: string | null;
    status: string;
    expiresAt: Date;
    rateLimit: string | null;
    deviceLimit: number;
    projection: { id: string } | null;
  },
  at = new Date()
) {
  const isActive = entitlement.status === "active" && entitlement.expiresAt > at;
  if (!isActive) {
    const keepRows = await hasOtherActiveEntitlement(tx, entitlement.username, entitlement.id, at);
    if (!keepRows) {
      await tx.$executeRaw`DELETE FROM radcheck WHERE username = ${entitlement.username}`;
      await tx.$executeRaw`DELETE FROM radreply WHERE username = ${entitlement.username}`;
    }
    if (entitlement.projection) {
      await tx.wifiRadiusProjection.update({
        where: { id: entitlement.projection.id },
        data: { status: "applied", lastError: null, appliedAt: at }
      });
    }
    return entitlement.projection;
  }

  const durationSeconds = Math.max(60, Math.round((entitlement.expiresAt.getTime() - at.getTime()) / 1000));
  const projection = buildRadiusProjection({
    entitlementId: entitlement.id,
    phone: entitlement.customerPhone,
    username: entitlement.username,
    password: entitlement.cleartextSecret,
    deviceMac: entitlement.deviceMac,
    expiresAt: entitlement.expiresAt,
    durationSeconds,
    rateLimit: entitlement.rateLimit,
    deviceLimit: entitlement.deviceLimit
  });

  await applyRadiusProjectionRows(tx, projection.username, projection.checkItems, projection.replyItems);
  if (entitlement.projection) {
    return tx.wifiRadiusProjection.update({
      where: { id: entitlement.projection.id },
      data: {
        username: projection.username,
        checkItems: projection.checkItems,
        replyItems: projection.replyItems,
        status: "applied",
        lastError: null,
        appliedAt: at
      }
    });
  }

  return tx.wifiRadiusProjection.create({
    data: {
      entitlementId: entitlement.id,
      username: projection.username,
      checkItems: projection.checkItems,
      replyItems: projection.replyItems,
      status: "applied",
      appliedAt: at
    }
  });
}

const NAIROBI_OFFSET_MS = 3 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

// Nairobi is UTC+3 year-round. Return its local calendar boundary as a UTC instant.
function startOfNairobiDay(now: Date): Date {
  const local = new Date(now.getTime() + NAIROBI_OFFSET_MS);
  return new Date(Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate()) - NAIROBI_OFFSET_MS);
}
function startOfNairobiMonth(now: Date, monthsBack = 0): Date {
  const local = new Date(now.getTime() + NAIROBI_OFFSET_MS);
  return new Date(Date.UTC(local.getUTCFullYear(), local.getUTCMonth() - monthsBack, 1) - NAIROBI_OFFSET_MS);
}

// Month-end estimate: what's booked so far plus the last 7 days' daily
// average for every day left, using Nairobi's calendar month.
function projectMonth(now: Date, monthToDateKsh: number, last7DaysKsh: number): number {
  const daysLeft = Math.max(0, (startOfNairobiMonth(now, -1).getTime() - now.getTime()) / DAY_MS);
  return Math.round(monthToDateKsh + (last7DaysKsh / 7) * daysLeft);
}

const BOOKED_PAYMENT_STATUSES = Prisma.sql`('confirmed', 'paid_pending_activation', 'activated')`;

// Trace Any Client (see services/clientTrace.ts). Phone numbers come back
// masked; revealing one is a separate, audited request.
adminRouter.get("/trace", async (req, res, next) => {
  try {
    const q = typeof req.query.q === "string" ? req.query.q.trim() : "";
    if (q.length < 3) return res.status(400).json({ error: "Enter a MAC, IP, username, voucher, receipt, phone or device name." });
    return sendData(res, await traceClient(prisma, q));
  } catch (error) {
    return next(error);
  }
});

// Auto-reconnect over the last 24 hours: devices signed back in / failed.
adminRouter.get("/trace/auto-reconnect", async (_req, res, next) => {
  try {
    const since = new Date(Date.now() - 24 * 3600 * 1000);
    const events = await prisma.wifiAuditEvent.findMany({
      where: { actorId: "auto-reconnect", createdAt: { gte: since } },
      select: { action: true, target: true }
    });
    const devices = (action: string) => new Set(events.filter((e) => e.action === action).map((e) => e.target)).size;
    return sendData(res, {
      signedIn: events.filter((e) => e.action === "auto_reconnect.signed_in").length,
      signedInDevices: devices("auto_reconnect.signed_in"),
      failed: events.filter((e) => e.action === "auto_reconnect.failed").length,
      failedDevices: devices("auto_reconnect.failed"),
      mode: config.routeros.autoReconnect
    });
  } catch (error) {
    return next(error);
  }
});

// Client Intelligence alerts: open ones, plus anything resolved in the last day.
adminRouter.get("/trace/alerts", async (_req, res, next) => {
  try {
    const alerts = await prisma.wifiIntelAlert.findMany({
      where: { OR: [{ resolvedAt: null }, { resolvedAt: { gte: new Date(Date.now() - 24 * 3600 * 1000) } }] },
      orderBy: [{ lastSeenAt: "desc" }],
      take: 100
    });
    return sendData(res, alerts);
  } catch (error) {
    return next(error);
  }
});

adminRouter.post("/trace/reveal", async (req, res, next) => {
  try {
    const paymentIntentId = typeof req.body?.paymentIntentId === "string" ? req.body.paymentIntentId : "";
    const intent = paymentIntentId
      ? await prisma.wifiPaymentIntent.findUnique({ where: { id: paymentIntentId }, select: { id: true, customerPhone: true, provider: true, status: true } })
      : null;
    if (!intent) return res.status(404).json({ error: "Payment not found" });
    if (intent.provider !== "mpesa" || !["activated", "confirmed"].includes(intent.status)) {
      return res.status(400).json({ error: "Only completed M-PESA payments have a verified phone number." });
    }
    const actor = req.wifiAdminSession;
    await prisma.wifiAuditEvent.create({
      data: { actorId: actor?.sub ?? "unknown", actorName: actor?.name ?? actor?.email ?? null, action: "trace.phone.revealed", target: intent.id, detail: { reason: typeof req.body?.reason === "string" ? req.body.reason.slice(0, 200) : null } }
    });
    return sendData(res, { phone: intent.customerPhone });
  } catch (error) {
    return next(error);
  }
});

// Payments → Needs attention: paid but never applied (see unappliedPayments.ts).
const adminActor = (req: { wifiAdminSession?: { sub?: string; name?: string | null; email?: string | null } }) =>
  ({ id: req.wifiAdminSession?.sub ?? "admin", name: req.wifiAdminSession?.name ?? req.wifiAdminSession?.email ?? null });

adminRouter.get("/payments/attention", async (_req, res, next) => {
  try {
    return sendData(res, await listUnappliedPayments(prisma));
  } catch (error) {
    return next(error);
  }
});

const creditUnappliedSchema = z.object({
  hours: z.coerce.number().min(0.25).max(24 * 30),
  title: z.string().trim().min(1).max(80),
  message: z.string().trim().min(1).max(300)
});
adminRouter.post("/payments/:id/credit", async (req, res, next) => {
  try {
    const input = creditUnappliedSchema.parse(req.body ?? {});
    return sendData(res, await creditUnappliedPayment(prisma, req.params.id, { ...input, actor: adminActor(req) }));
  } catch (error) {
    if ((error as { status?: number }).status === 409) return res.status(409).json({ error: (error as Error).message });
    return next(error);
  }
});

adminRouter.post("/payments/:id/close", async (req, res, next) => {
  try {
    const note = z.string().trim().min(1).max(300).parse(req.body?.note);
    await closeUnappliedPayment(prisma, req.params.id, { note, actor: adminActor(req) });
    return sendData(res, { closed: true });
  } catch (error) {
    if ((error as { status?: number }).status === 409) return res.status(409).json({ error: (error as Error).message });
    return next(error);
  }
});

adminRouter.get("/summary", async (_req, res, next) => {
  try {
    const now = new Date();
    const monthStart = startOfNairobiMonth(now);
    const previousMonthStart = startOfNairobiMonth(now, 1);
    const previousMonthToDateEnd = new Date(previousMonthStart.getTime() + now.getTime() - monthStart.getTime());
    const [
      siteCount,
      planCount,
      activeEntitlementCount,
      expiredEntitlementCount,
      pendingProjectionCount,
      failedProjectionCount,
      paymentCount,
      revenue,
      bookedThisMonth,
      bookedToday,
      bookedLastMonthToDate,
      bookedLast7Days,
      monthlyBookingsRaw,
      recentPayments,
      recentEntitlements,
      recentProjections
    ] = await Promise.all([
      prisma.wifiSite.count(),
      prisma.wifiPlan.count(),
      prisma.wifiEntitlement.count({
        where: { status: "active", expiresAt: { gt: now } }
      }),
      prisma.wifiEntitlement.count({
        where: { OR: [{ status: "expired" }, { expiresAt: { lte: now } }] }
      }),
      prisma.wifiRadiusProjection.count({ where: { status: "pending" } }),
      prisma.wifiRadiusProjection.count({ where: { status: "failed" } }),
      prisma.wifiPaymentIntent.count(),
      prisma.wifiPaymentIntent.aggregate({
        where: { status: { in: ["confirmed", "paid_pending_activation", "activated"] } },
        _sum: { amountKsh: true }
      }),
      // "Booked this month" mirrors the all-time revenue aggregate above,
      // scoped to the current calendar month, so the two numbers are always
      // computed the same way (same status set) and stay comparable.
      prisma.wifiPaymentIntent.aggregate({
        where: {
          status: { in: ["confirmed", "paid_pending_activation", "activated"] },
          createdAt: { gte: monthStart }
        },
        _sum: { amountKsh: true },
        _count: true
      }),
      prisma.wifiPaymentIntent.aggregate({
        where: { status: { in: ["confirmed", "paid_pending_activation", "activated"] }, createdAt: { gte: startOfNairobiDay(now) } },
        _sum: { amountKsh: true }
      }),
      prisma.wifiPaymentIntent.aggregate({
        where: { status: { in: ["confirmed", "paid_pending_activation", "activated"] }, createdAt: { gte: new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000) } },
        _sum: { amountKsh: true }
      }),
      // The same days of last month, so a month that just started isn't
      // compared with a finished one.
      prisma.wifiPaymentIntent.aggregate({
        where: {
          status: { in: ["confirmed", "paid_pending_activation", "activated"] },
          createdAt: {
            gte: previousMonthStart,
            lt: previousMonthToDateEnd
          }
        },
        _sum: { amountKsh: true }
      }),
      prisma.$queryRaw<Array<{ month: Date; bookedKsh: number; count: number }>>(
        Prisma.sql`
          SELECT date_trunc('month', "createdAt" + INTERVAL '3 hours') as month,
                 COALESCE(SUM("amountKsh"), 0)::int as "bookedKsh",
                 COUNT(*)::int as count
          FROM "WifiPaymentIntent"
          WHERE status IN ${BOOKED_PAYMENT_STATUSES}
            AND "createdAt" >= ${startOfNairobiMonth(now, 11)}
          GROUP BY 1
          ORDER BY 1 DESC
        `
      ),
      prisma.wifiPaymentIntent.findMany({
        orderBy: { createdAt: "desc" },
        take: 8,
        include: { site: true, plan: true }
      }),
      prisma.wifiEntitlement.findMany({
        orderBy: { createdAt: "desc" },
        take: 8,
        include: { site: true, plan: true, projection: true }
      }),
      prisma.wifiRadiusProjection.findMany({
        orderBy: { updatedAt: "desc" },
        take: 8,
        include: { entitlement: { include: { site: true, plan: true } } }
      })
    ]);

    const monthlyBookings = monthlyBookingsRaw.map((row) => ({
      month: row.month.toISOString().slice(0, 7),
      bookedKsh: row.bookedKsh,
      count: row.count
    }));

    return sendData(res, {
      generatedAt: now.toISOString(),
      metrics: {
        siteCount,
        planCount,
        activeEntitlementCount,
        expiredEntitlementCount,
        pendingProjectionCount,
        failedProjectionCount,
        paymentCount,
        revenueKsh: revenue._sum.amountKsh ?? 0,
        bookedThisMonthKsh: bookedThisMonth._sum.amountKsh ?? 0,
        bookedThisMonthCount: bookedThisMonth._count ?? 0,
        bookedTodayKsh: bookedToday._sum.amountKsh ?? 0,
        bookedLastMonthToDateKsh: bookedLastMonthToDate._sum.amountKsh ?? 0,
        projectedMonthKsh: projectMonth(now, bookedThisMonth._sum.amountKsh ?? 0, bookedLast7Days._sum.amountKsh ?? 0)
      },
      monthlyBookings,
      recentPayments,
      recentEntitlements,
      recentProjections
    });
  } catch (error) {
    return next(error);
  }
});


const DEFAULT_SPEED_COLOR_TIERS = [
  { maxMbps: 10, color: "#e5484d" },
  { maxMbps: 20, color: "#d69e2e" },
  { maxMbps: 30, color: "#64748b" },
  { maxMbps: null, color: "#0891b2" }
];
const speedColorTiersSchema = z.array(z.object({
  maxMbps: z.number().positive().max(10000).nullable(),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/)
})).length(4).superRefine((tiers, ctx) => {
  if (tiers[3]?.maxMbps !== null) ctx.addIssue({ code: z.ZodIssueCode.custom, message: "The last speed band must be open-ended." });
  for (let index = 0; index < 3; index += 1) {
    if (tiers[index]?.maxMbps === null || (index > 0 && Number(tiers[index]?.maxMbps) <= Number(tiers[index - 1]?.maxMbps))) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: "Speed cutoffs must increase from one band to the next." });
      break;
    }
  }
});

adminRouter.get("/speed-colors", async (_req, res, next) => {
  try {
    const setting = await prisma.wifiSpeedColorSetting.findUnique({ where: { id: "default" } });
    return sendData(res, setting?.tiers ?? DEFAULT_SPEED_COLOR_TIERS);
  } catch (error) { return next(error); }
});
adminRouter.put("/speed-colors", async (req, res, next) => {
  try {
    const tiers = speedColorTiersSchema.parse(req.body?.tiers);
    const setting = await prisma.wifiSpeedColorSetting.upsert({
      where: { id: "default" },
      create: { id: "default", tiers },
      update: { tiers }
    });
    return sendData(res, setting.tiers);
  } catch (error) { return next(error); }
});

adminRouter.get("/capacity-status", async (_req, res, next) => {
  try {
    return sendData(res, await getRouterCapacityStatus());
  } catch (error) {
    return next(error);
  }
});

// Evening ISP probes, newest first, for the last 7 days.
adminRouter.get("/isp-probes", async (_req, res, next) => {
  try {
    const probes = await prisma.wifiIspProbe.findMany({
      where: { at: { gte: new Date(Date.now() - 7 * 86400 * 1000) } },
      orderBy: { at: "desc" },
      take: 200
    });
    const [fairShareLimit, lines, setup] = await Promise.all([
      config.routeros.fairShare ? getFairShareLimit() : Promise.resolve(null),
      lineSummaries(prisma),
      routerSetupHealth()
    ]);
    return sendData(res, { enabled: config.routeros.ispProbe, probes, lines, setup, fairShare: { enabled: config.routeros.fairShare, limit: fairShareLimit } });
  } catch (error) {
    return next(error);
  }
});

// Capacity → ISP line speed → Test now: measure the line now and move the
// fair queue to match, without waiting for the 30-minute schedule.
adminRouter.post("/isp-probes/run", async (_req, res, next) => {
  try {
    const last = await prisma.wifiIspProbe.findFirst({ orderBy: { at: "desc" }, select: { at: true } });
    if (last && Date.now() - last.at.getTime() < 2 * 60 * 1000) {
      return res.status(429).json({ error: "The line was tested less than 2 minutes ago. Try again shortly." });
    }
    const probe = await runIspProbe(prisma, new Date(), { force: true });
    const fairShareLimit = config.routeros.fairShare ? await getFairShareLimit() : null;
    return sendData(res, { probe, fairShareLimit });
  } catch (error) {
    return next(error);
  }
});

adminRouter.get("/capacity-history", async (req, res, next) => {
  try {
    const requestedHours = String(req.query.hours || "24");
    const hours = requestedHours === "168" ? 168 : requestedHours === "24" ? 24 : null;
    if (!hours) return res.status(400).json({ error: "Choose a 24-hour or 7-day range." });

    const rows = await prisma.$queryRaw<Array<{
      hour: Date;
      samples: number;
      avgDownloadMbps: number | null;
      peakDownloadMbps: number | null;
      avgUploadMbps: number | null;
      peakUploadMbps: number | null;
      unavailableSamples: number;
      overcommittedSamples: number;
      slowPortSamples: number;
      minPppoeSessions: number | null;
      maxPppoeSessions: number | null;
      pppoeReconnects: number;
    }>>(Prisma.sql`
      WITH pppoe_sessions AS (
        SELECT sample."createdAt",
               date_trunc('hour', sample."createdAt") AS hour,
               item->>'name' AS username,
               item->>'callerId' AS caller_id,
               item->>'sessionId' AS session_id
        FROM "WifiNetworkCapacitySample" sample
        CROSS JOIN LATERAL jsonb_array_elements(COALESCE(sample."pppoeSessions", '[]'::jsonb)) AS item
        WHERE sample."createdAt" >= now() - (${hours} * interval '1 hour')
      ),
      pppoe_reconnects AS (
        SELECT current.hour
        FROM pppoe_sessions current
        JOIN LATERAL (
          SELECT previous.session_id
          FROM pppoe_sessions previous
          WHERE previous.username = current.username
            AND previous.caller_id IS NOT DISTINCT FROM current.caller_id
            AND previous."createdAt" < current."createdAt"
          ORDER BY previous."createdAt" DESC
          LIMIT 1
        ) previous ON true
        WHERE current.session_id IS NOT NULL AND current.session_id <> ''
          AND previous.session_id IS NOT NULL
          AND previous.session_id <> current.session_id
      ),

      hourly AS (
      SELECT date_trunc('hour', "createdAt") AS hour,
             count(*)::int AS samples,
             round(avg("wanDownloadMbps")::numeric, 1)::float AS "avgDownloadMbps",
             round(max("wanDownloadMbps")::numeric, 1)::float AS "peakDownloadMbps",
             round(avg("wanUploadMbps")::numeric, 1)::float AS "avgUploadMbps",
             round(max("wanUploadMbps")::numeric, 1)::float AS "peakUploadMbps",
             count(*) FILTER (WHERE NOT connected)::int AS "unavailableSamples",
             count(*) FILTER (WHERE overcommitted)::int AS "overcommittedSamples",
             count(*) FILTER (WHERE EXISTS (
               SELECT 1
               FROM jsonb_array_elements("ethernetLinks") AS port
               WHERE port->>'name' <> 'ether1'
                 AND port->>'status' = 'link-ok'
                 AND nullif(port->>'rateMbps', 'null')::float < 1000
             ))::int AS "slowPortSamples",
             min(jsonb_array_length("pppoeSessions")) FILTER (WHERE "pppoeSessions" IS NOT NULL)::int AS "minPppoeSessions",
             max(jsonb_array_length("pppoeSessions")) FILTER (WHERE "pppoeSessions" IS NOT NULL)::int AS "maxPppoeSessions"
      FROM "WifiNetworkCapacitySample"
      WHERE "createdAt" >= now() - (${hours} * interval '1 hour')
      GROUP BY 1
      )
      SELECT hourly.*, count(pppoe_reconnects.hour)::int AS "pppoeReconnects"
      FROM hourly
      LEFT JOIN pppoe_reconnects USING (hour)
      GROUP BY hourly.hour, hourly.samples, hourly."avgDownloadMbps", hourly."peakDownloadMbps",
               hourly."avgUploadMbps", hourly."peakUploadMbps", hourly."unavailableSamples",
               hourly."overcommittedSamples", hourly."slowPortSamples", hourly."minPppoeSessions", hourly."maxPppoeSessions"
      ORDER BY hourly.hour DESC
    `);
    return sendData(res, { generatedAt: new Date(), hours, rows });
  } catch (error) {
    return next(error);
  }
});

adminRouter.get("/network-status", async (_req, res, next) => {
  try {
    const now = new Date();
    const stalePaymentCutoff = new Date(now.getTime() - 15 * 60 * 1000);
    const recentAccountingCutoff = new Date(now.getTime() - 30 * 60 * 1000);
    const mpesa = getMpesaStatus();

    const [
      siteCount,
      publishedPlanCount,
      paymentCount,
      pendingPaymentCount,
      stalePendingPaymentCount,
      confirmedPaymentCount,
      staleConfirmedPaymentCount,
      queuedPaymentActivationCount,
      processingPaymentActivationCount,
      stalePaymentActivationCount,
      manualReviewPaymentActivationCount,
      activeEntitlementCount,
      activeWithoutProjectionCount,
      pendingProjectionCount,
      failedProjectionCount,
      appliedProjectionCount,
      accountingSessionCount,
      recentAccountingCount,
      radcheck,
      radreply,
      activeAppliedMissingRadiusRows,
      activeWithAccountingCount,
      activeWithRecentAccountingCount,
      radacctCount,
      recentRadacctCount,
      activeWithRadacctCount,
      activeWithRecentRadacctCount,
      activePppoeAccounts,
      activePppoeWithRecentRadacctCount
    ] = await Promise.all([
      prisma.wifiSite.count(),
      prisma.wifiPlan.count({ where: { enabled: true } }),
      prisma.wifiPaymentIntent.count(),
      prisma.wifiPaymentIntent.count({ where: { status: "pending_confirmation" } }),
      prisma.wifiPaymentIntent.count({ where: { status: "pending_confirmation", updatedAt: { lt: stalePaymentCutoff } } }),
      prisma.wifiPaymentIntent.count({ where: { status: "confirmed" } }),
      prisma.wifiPaymentIntent.count({ where: { status: "confirmed", updatedAt: { lt: stalePaymentCutoff } } }),
      prisma.wifiPaymentActivationJob.count({ where: { status: "queued" } }),
      prisma.wifiPaymentActivationJob.count({ where: { status: "processing" } }),
      prisma.wifiPaymentActivationJob.count({
        where: { OR: [
          { status: "queued", createdAt: { lt: stalePaymentCutoff } },
          { status: "processing", lockedAt: { lt: stalePaymentCutoff } }
        ] }
      }),
      prisma.wifiPaymentActivationJob.count({ where: { status: "manual_review" } }),
      prisma.wifiEntitlement.count({ where: { status: "active", expiresAt: { gt: now } } }),
      prisma.wifiEntitlement.count({ where: { status: "active", expiresAt: { gt: now }, projection: null } }),
      prisma.wifiRadiusProjection.count({ where: { status: "pending" } }),
      prisma.wifiRadiusProjection.count({ where: { status: "failed" } }),
      prisma.wifiRadiusProjection.count({ where: { status: "applied" } }),
      prisma.wifiAccountingSession.count(),
      prisma.wifiAccountingSession.count({
        where: { OR: [{ updatedAt: { gt: recentAccountingCutoff } }, { lastInterimAt: { gt: recentAccountingCutoff } }] }
      }),
      rawCount(Prisma.sql`select count(*)::bigint as count from radcheck`),
      rawCount(Prisma.sql`select count(*)::bigint as count from radreply`),
      rawCount(Prisma.sql`
        select count(*)::bigint as count
        from "WifiEntitlement" entitlement
        join "WifiRadiusProjection" projection on projection."entitlementId" = entitlement.id
        left join radcheck check_row on check_row.username = projection.username
        where entitlement.status = 'active'
          and entitlement."expiresAt" > ${now}
          and projection.status = 'applied'
          and check_row.id is null
      `),
      rawCount(Prisma.sql`
        select count(distinct entitlement.username)::bigint as count
        from "WifiEntitlement" entitlement
        join "WifiAccountingSession" accounting on accounting.username = entitlement.username
        where entitlement.status = 'active'
          and entitlement."expiresAt" > ${now}
      `),
      rawCount(Prisma.sql`
        select count(distinct entitlement.username)::bigint as count
        from "WifiEntitlement" entitlement
        join "WifiAccountingSession" accounting on accounting.username = entitlement.username
        where entitlement.status = 'active'
          and entitlement."expiresAt" > ${now}
          and (accounting."updatedAt" > ${recentAccountingCutoff} or accounting."lastInterimAt" > ${recentAccountingCutoff})
      `),
      rawCount(Prisma.sql`select count(*)::bigint as count from radacct`),
      rawCount(Prisma.sql`
        select count(*)::bigint as count
        from radacct
        where coalesce(acctupdatetime, acctstarttime) > ${recentAccountingCutoff}
      `),
      rawCount(Prisma.sql`
        select count(distinct entitlement.username)::bigint as count
        from "WifiEntitlement" entitlement
        join radacct accounting on accounting.username = entitlement.username
        where entitlement.status = 'active'
          and entitlement."expiresAt" > ${now}
      `),
      rawCount(Prisma.sql`
        select count(distinct entitlement.username)::bigint as count
        from "WifiEntitlement" entitlement
        join radacct accounting on accounting.username = entitlement.username
        where entitlement.status = 'active'
          and entitlement."expiresAt" > ${now}
          and (coalesce(accounting.acctupdatetime, accounting.acctstarttime) > ${recentAccountingCutoff} or accounting.acctstoptime is null)
      `),
      prisma.wifiPppoeAccount.count({ where: { status: "active", expiresAt: { gt: now } } }),
      rawCount(Prisma.sql`
        select count(distinct account.username)::bigint as count
        from "WifiPppoeAccount" account
        join radacct accounting on accounting.username = account.username
        where account.status = 'active'
          and account."expiresAt" > ${now}
          and accounting.acctstoptime is null
          and coalesce(accounting.acctupdatetime, accounting.acctstarttime) > ${recentAccountingCutoff}
      `)
    ]);

    const radiusSqlHealthy = radcheck.ok && radreply.ok && activeAppliedMissingRadiusRows.ok;
    const accountingHealthy = activeWithAccountingCount.ok && activeWithRecentAccountingCount.ok && radacctCount.ok && recentRadacctCount.ok && activeWithRadacctCount.ok && activeWithRecentRadacctCount.ok;
    const activeAccountingCount = Math.max(activeWithRadacctCount.count, activeWithAccountingCount.count);
    const activeRecentAccountingCount = Math.max(activeWithRecentRadacctCount.count, activeWithRecentAccountingCount.count);
    const pipeline = [
      pipelineItem(
        "portal",
        "Client portal",
        publishedPlanCount > 0 ? "ok" : "warn",
        publishedPlanCount > 0
          ? `${publishedPlanCount} package${publishedPlanCount === 1 ? "" : "s"} published for customers.`
          : "No enabled package is visible to customers."
      ),
      pipelineItem(
        "mpesa",
        "M-PESA checkout",
        mpesa.configured ? "ok" : mpesa.enabled ? "warn" : "bad",
        mpesa.configured
          ? "Checkout configuration is present."
          : mpesa.enabled
            ? `Missing ${mpesa.missing.join(", ")}.`
            : "Checkout is disabled in configuration."
      ),
      pipelineItem(
        "payments",
        "Payment confirmations",
        manualReviewPaymentActivationCount > 0 || staleConfirmedPaymentCount > 0 || stalePaymentActivationCount > 0 ? "bad" : stalePendingPaymentCount > 0 ? "warn" : "ok",
        manualReviewPaymentActivationCount > 0
          ? `${manualReviewPaymentActivationCount} confirmed payment${manualReviewPaymentActivationCount === 1 ? "" : "s"} need manual activation review.`
          : staleConfirmedPaymentCount > 0 || stalePaymentActivationCount > 0
          ? `${staleConfirmedPaymentCount} confirmed payment${staleConfirmedPaymentCount === 1 ? "" : "s"} and ${stalePaymentActivationCount} stale activation job${stalePaymentActivationCount === 1 ? "" : "s"} older than 15 minutes need attention.`
          : stalePendingPaymentCount > 0
            ? `${stalePendingPaymentCount} payment${stalePendingPaymentCount === 1 ? "" : "s"} awaiting confirmation for over 15 minutes.`
            : `${pendingPaymentCount} payment${pendingPaymentCount === 1 ? "" : "s"} awaiting confirmation; ${confirmedPaymentCount} confirmed.`
      ),
      pipelineItem(
        "entitlements",
        "Access creation",
        activeWithoutProjectionCount > 0 ? "warn" : activeEntitlementCount > 0 || paymentCount === 0 ? "ok" : "idle",
        activeWithoutProjectionCount > 0
          ? `${activeWithoutProjectionCount} active access record${activeWithoutProjectionCount === 1 ? "" : "s"} missing RADIUS projection.`
          : `${activeEntitlementCount} active access record${activeEntitlementCount === 1 ? "" : "s"}.`
      ),
      pipelineItem(
        "projection",
        "RADIUS worker",
        failedProjectionCount > 0 ? "bad" : pendingProjectionCount > 0 ? "warn" : appliedProjectionCount > 0 || activeEntitlementCount === 0 ? "ok" : "idle",
        failedProjectionCount > 0
          ? `${failedProjectionCount} RADIUS projection${failedProjectionCount === 1 ? "" : "s"} failed.`
          : pendingProjectionCount > 0
            ? `${pendingProjectionCount} projection${pendingProjectionCount === 1 ? "" : "s"} waiting for worker.`
            : `${appliedProjectionCount} projection${appliedProjectionCount === 1 ? "" : "s"} applied.`
      ),
      pipelineItem(
        "radius_sql",
        "FreeRADIUS SQL rows",
        !radiusSqlHealthy ? "bad" : activeAppliedMissingRadiusRows.count > 0 ? "bad" : radcheck.count > 0 || activeEntitlementCount === 0 ? "ok" : "warn",
        !radiusSqlHealthy
          ? "RADIUS SQL tables could not be read."
          : activeAppliedMissingRadiusRows.count > 0
            ? `${activeAppliedMissingRadiusRows.count} active access projection${activeAppliedMissingRadiusRows.count === 1 ? "" : "s"} missing radcheck rows.`
            : `${radcheck.count} check row${radcheck.count === 1 ? "" : "s"}, ${radreply.count} reply row${radreply.count === 1 ? "" : "s"}.`
      ),
      pipelineItem(
        "pppoe_accounting",
        "PPPoE session monitoring",
        activePppoeAccounts === 0 ? "idle" : !activePppoeWithRecentRadacctCount.ok ? "bad" : activePppoeWithRecentRadacctCount.count === 0 ? "warn" : "ok",
        activePppoeAccounts === 0
          ? "No active PPPoE subscriptions."
          : !activePppoeWithRecentRadacctCount.ok
            ? "Could not query live PPPoE RADIUS accounting records."
            : `${activePppoeWithRecentRadacctCount.count} of ${activePppoeAccounts} active PPPoE subscription(s) have a live RADIUS session with an interim update in the last 30 minutes.`
      ),
      pipelineItem(
        "router_accounting",
        "MikroTik accounting",
        !accountingHealthy ? "bad" : activeRecentAccountingCount > 0 ? "ok" : activeEntitlementCount > 0 ? "warn" : "idle",
        !accountingHealthy
          ? "Router accounting tables could not be read."
          : activeRecentAccountingCount > 0
            ? `${activeRecentAccountingCount} active user${activeRecentAccountingCount === 1 ? "" : "s"} with recent router accounting.`
            : activeAccountingCount > 0
              ? `${activeAccountingCount} active user${activeAccountingCount === 1 ? "" : "s"} with router accounting, none recent.`
              : activeEntitlementCount > 0
                ? "No router accounting received for current active access."
                : "No active access waiting for accounting."
      )
    ];

    return sendData(res, {
      generatedAt: now.toISOString(),
      metrics: {
        siteCount,
        publishedPlanCount,
        paymentCount,
        pendingPaymentCount,
        stalePendingPaymentCount,
        confirmedPaymentCount,
        staleConfirmedPaymentCount,
        queuedPaymentActivationCount,
        processingPaymentActivationCount,
        stalePaymentActivationCount,
        manualReviewPaymentActivationCount,
        activeEntitlementCount,
        activeWithoutProjectionCount,
        pendingProjectionCount,
        failedProjectionCount,
        appliedProjectionCount,
        radcheckCount: radcheck.count,
        radreplyCount: radreply.count,
        appliedMissingRadiusRowsCount: activeAppliedMissingRadiusRows.count,
        accountingSessionCount,
        recentAccountingCount,
        radacctCount: radacctCount.count,
        recentRadacctCount: recentRadacctCount.count,
        activeWithAccountingCount: activeAccountingCount,
        activeWithRecentAccountingCount: activeRecentAccountingCount,
        appMirrorActiveWithAccountingCount: activeWithAccountingCount.count,
        appMirrorActiveWithRecentAccountingCount: activeWithRecentAccountingCount.count,
        activePppoeAccountCount: activePppoeAccounts,
        activePppoeWithRecentAccountingCount: activePppoeWithRecentRadacctCount.count
      },
      mpesa: { enabled: mpesa.enabled, configured: mpesa.configured, missing: mpesa.configured ? [] : mpesa.missing },
      radiusSql: { ok: radiusSqlHealthy, errors: [radcheck, radreply, activeAppliedMissingRadiusRows].filter((item) => !item.ok).map((item) => item.error) },
      pppoeAccounting: {
        ok: activePppoeWithRecentRadacctCount.ok,
        activeSubscriptions: activePppoeAccounts,
        activeWithRecentAccounting: activePppoeWithRecentRadacctCount.count
      },
      pipeline
    });
  } catch (error) {
    return next(error);
  }
});

adminRouter.get("/sites", async (_req, res, next) => {
  try {
    const data = await prisma.wifiSite.findMany({
      orderBy: { createdAt: "desc" },
      include: {
        _count: { select: { plans: true, intents: true, entitlements: true } }
      }
    });
    return sendData(res, data);
  } catch (error) {
    return next(error);
  }
});

adminRouter.post("/sites", async (req, res, next) => {
  try {
    const data = siteCreateSchema.parse(req.body);
    const id = crypto.randomUUID();
    const site = await prisma.wifiSite.create({
      data: {
        id,
        name: data.name,
        source: data.source,
        externalId: data.externalId ?? id
      },
      include: { _count: { select: { plans: true, intents: true, entitlements: true } } }
    });
    return sendData(res.status(201), site);
  } catch (error) {
    return next(error);
  }
});

adminRouter.patch("/sites/:id", async (req, res, next) => {
  try {
    const data = siteUpdateSchema.parse(req.body);
    const site = await prisma.wifiSite.update({
      where: { id: req.params.id },
      data,
      include: { _count: { select: { plans: true, intents: true, entitlements: true } } }
    });
    return sendData(res, site);
  } catch (error) {
    return next(error);
  }
});

adminRouter.get("/plans", async (_req, res, next) => {
  try {
    const data = await prisma.wifiPlan.findMany({
      orderBy: [{ siteId: "asc" }, { priceKsh: "asc" }, { durationSeconds: "asc" }, { name: "asc" }],
      include: { site: true }
    });
    return sendData(res, data);
  } catch (error) {
    return next(error);
  }
});

adminRouter.post("/plans", async (req, res, next) => {
  try {
    const data = planCreateSchema.parse(req.body);
    if (data.pppoeEnabled && (data.durationSeconds < MIN_PPPOE_MONTH_SECONDS || data.priceKsh <= 0 || !data.rateLimit)) {
      return res.status(400).json({ error: "PPPoE plans must be paid monthly packages with upload and download speed limits." });
    }
    const plan = await prisma.wifiPlan.create({
      data: {
        siteId: data.siteId,
        source: data.source,
        externalPackageId: data.externalPackageId ?? externalPackageIdFor(data),
        name: data.name,
        durationSeconds: data.durationSeconds,
        priceKsh: data.priceKsh,
        category: data.category,
        rateLimit: data.rateLimit,
        pppoeEnabled: data.pppoeEnabled,
        deviceLimit: data.deviceLimit,
        maxDevices: data.maxDevices,
        enabled: data.enabled,
        featured: data.featured,
        manualPricing: data.manualPricing
      },
      include: { site: true }
    });
    return sendData(res.status(201), plan);
  } catch (error) {
    return next(error);
  }
});

adminRouter.patch("/plans/:id", async (req, res, next) => {
  try {
    const data = planUpdateSchema.parse(req.body);
    // A captyn_dynamic row is regenerated from its baseline every rotation,
    // so an edit saved on it silently reverted within the hour. Apply the
    // edit to the baseline instead.
    const target = await prisma.wifiPlan.findUnique({ where: { id: req.params.id }, select: { source: true, externalPackageId: true } });
    const planId = target?.source === DYNAMIC_PLAN_SOURCE && target.externalPackageId ? target.externalPackageId : req.params.id;
    const current = await prisma.wifiPlan.findUnique({ where: { id: planId }, select: { durationSeconds: true, rateLimit: true, priceKsh: true, pppoeEnabled: true } });
    if (!current) return res.status(404).json({ error: "Package not found." });
    const nextPppoeEnabled = data.pppoeEnabled ?? current.pppoeEnabled;
    const nextDurationSeconds = data.durationSeconds ?? current.durationSeconds;
    const nextRateLimit = data.rateLimit ?? current.rateLimit;
    const nextPriceKsh = data.priceKsh ?? current.priceKsh;
    if (nextPppoeEnabled && (nextDurationSeconds < MIN_PPPOE_MONTH_SECONDS || nextPriceKsh <= 0 || !nextRateLimit)) {
      return res.status(400).json({ error: "PPPoE plans must be paid monthly packages with upload and download speed limits." });
    }
    const plan = await prisma.$transaction(async (tx) => {
      const updated = await tx.wifiPlan.update({
        where: { id: planId },
        data: {
          ...(data.siteId !== undefined ? { siteId: data.siteId } : {}),
          ...(data.source !== undefined ? { source: data.source } : {}),
          ...(data.externalPackageId !== undefined ? { externalPackageId: data.externalPackageId } : {}),
          ...(data.name !== undefined ? { name: data.name } : {}),
          ...(data.durationSeconds !== undefined ? { durationSeconds: data.durationSeconds } : {}),
          ...(data.priceKsh !== undefined ? { priceKsh: data.priceKsh } : {}),
          ...(data.category !== undefined ? { category: data.category } : {}),
          ...(data.rateLimit !== undefined ? { rateLimit: data.rateLimit } : {}),
          ...(data.pppoeEnabled !== undefined ? { pppoeEnabled: data.pppoeEnabled } : {}),
          ...(data.deviceLimit !== undefined ? { deviceLimit: data.deviceLimit } : {}),
          ...(data.maxDevices !== undefined ? { maxDevices: data.maxDevices } : {}),
          ...(data.enabled !== undefined ? { enabled: data.enabled } : {}),
          ...(data.featured !== undefined ? { featured: data.featured } : {}),
          ...(data.manualPricing !== undefined ? { manualPricing: data.manualPricing } : {})
        },
        include: { site: true }
      });

      // If this plan is (now) manually priced, make sure no stale
      // captyn_dynamic mirror is still hanging around from before it opted
      // in -- dynamicPlanEngine's rotation loop excludes manualPricing
      // plans from mirroring going forward, but never revisits or deletes a
      // mirror it already created. Left alone, that mirror would keep
      // showing (and stay purchasable) at its last auto-flexed price
      // alongside the admin's new pinned price. deleteMany is a safe no-op
      // when no mirror exists.
      // Unpublished rather than deleted: a mirror customers have bought is
      // referenced by their payments/entitlements (onDelete: Restrict), so
      // deleting it failed for any package that had ever sold. Unticking
      // Manual price re-publishes it via refreshMirrorForBaseline below.
      if (updated.manualPricing) {
        await tx.wifiPlan.updateMany({
          where: { siteId: updated.siteId, source: DYNAMIC_PLAN_SOURCE, externalPackageId: updated.id },
          data: { enabled: false }
        });
      }

      return updated;
    });
    await refreshMirrorForBaseline(plan.id);
    return sendData(res, plan);
  } catch (error) {
    return next(error);
  }
});

const pricingModeSchema = z.object({ mode: z.enum(["manual", "dynamic"]) });

// One switch for the whole menu. Manual: every paid package sells exactly as
// set (its live mirror is unpublished). Dynamic: the engine prices them
// again -- existing mirrors are re-scaled now, new ones at the next rotation.
adminRouter.post("/plans/pricing-mode", async (req, res, next) => {
  try {
    const { mode } = pricingModeSchema.parse(req.body);
    const manual = mode === "manual";
    const baselines = await prisma.wifiPlan.findMany({
      where: { source: "captyn_admin", priceKsh: { gt: 0 } },
      select: { id: true }
    });
    const ids = baselines.map((plan) => plan.id);
    await prisma.$transaction([
      prisma.wifiPlan.updateMany({ where: { id: { in: ids } }, data: { manualPricing: manual } }),
      ...(manual
        ? [prisma.wifiPlan.updateMany({ where: { source: DYNAMIC_PLAN_SOURCE, externalPackageId: { in: ids } }, data: { enabled: false } })]
        : [])
    ]);
    if (!manual) {
      for (const id of ids) await refreshMirrorForBaseline(id);
    }
    return sendData(res, { mode, packages: ids.length });
  } catch (error) {
    return next(error);
  }
});

adminRouter.post("/plans/:id/image", planImageUpload.single("image"), async (req, res, next) => {
  try {
    if (!req.file) return res.status(400).json({ error: "No image file provided." });

    const plan = await prisma.wifiPlan.findUnique({ where: { id: req.params.id } });
    if (!plan) return res.status(404).json({ error: "Package not found" });

    // Standard prebuilt sharp/libvips binaries don't decode HEIC/HEIF --
    // iPhone camera photos are HEIC by default, so this is the realistic
    // main error path for "upload a real photo of the package," not edge
    // -case polish. sharp() itself just throws on an unreadable buffer, so
    // wrap metadata() rather than let that surface as a raw 500.
    let format: string | undefined;
    try {
      format = (await sharp(req.file.buffer).metadata()).format;
    } catch {
      // fall through to the format check below with format left undefined
    }
    if (!format || !ACCEPTED_IMAGE_FORMATS.includes(format as (typeof ACCEPTED_IMAGE_FORMATS)[number])) {
      return res.status(400).json({
        error:
          "Please upload a JPEG, PNG, or WebP image. HEIC photos straight off an iPhone aren't supported -- export or share it as a JPEG first."
      });
    }

    // This is a captive-portal card image, loaded during initial hotspot
    // association where every extra KB matters -- resize well past the
    // card's actual rendered size (480x270 vs. ~170px-wide grid cards, so
    // still sharp at 2x/retina) and step quality down until it's genuinely
    // small, not just "smaller than the original."
    let quality = 70;
    let output: Buffer;
    do {
      output = await sharp(req.file.buffer)
        .resize({ width: 480, height: 270, fit: "inside", withoutEnlargement: true })
        .webp({ quality })
        .toBuffer();
      quality -= 15;
    } while (output.byteLength > 30 * 1024 && quality >= 25);

    await fs.mkdir(planImagesDir, { recursive: true });
    const filename = `${plan.id}-${Date.now()}.webp`;
    await fs.writeFile(path.join(planImagesDir, filename), output);

    const updated = await prisma.wifiPlan.update({
      where: { id: plan.id },
      data: { imageFile: filename },
      include: { site: true }
    });

    if (plan.imageFile) {
      await fs.rm(path.join(planImagesDir, plan.imageFile), { force: true });
    }

    return sendData(res, updated);
  } catch (error) {
    return next(error);
  }
});

adminRouter.delete("/plans/:id", async (req, res, next) => {
  try {
    const deleted = await prisma.wifiPlan.delete({ where: { id: req.params.id } });
    // Its mirror carries the purchase history (so it can't be deleted) and
    // isn't a FK child -- unpublish it now rather than at the next rotation.
    await prisma.wifiPlan.updateMany({
      where: { siteId: deleted.siteId, source: DYNAMIC_PLAN_SOURCE, externalPackageId: deleted.id },
      data: { enabled: false }
    });
    if (deleted.imageFile) {
      await fs.rm(path.join(planImagesDir, deleted.imageFile), { force: true });
    }
    return sendData(res, deleted);
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError) {
      if (error.code === "P2025") return res.status(404).json({ error: "Package not found" });
      // WifiPaymentIntent.planId / WifiEntitlement.planId are onDelete:
      // Restrict -- any package that's ever been paid for or granted access
      // through hits this, and that's the point: deleting it out from under
      // real payment/access history would be a correctness bug, not a
      // convenience. Uncheck Published instead to hide it from customers.
      if (error.code === "P2003") {
        return res.status(409).json({
          error: "This package has payment or access history and can't be deleted -- uncheck Published to hide it from customers instead."
        });
      }
    }
    return next(error);
  }
});

adminRouter.get("/mpesa-unmatched-callbacks", async (_req, res, next) => {
  try {
    const data = await prisma.wifiMpesaUnmatchedCallback.findMany({
      orderBy: { receivedAt: "desc" },
      take: 100
    });
    return sendData(res, data);
  } catch (error) {
    return next(error);
  }
});

adminRouter.get("/payment-intents", async (_req, res, next) => {
  try {
    const data = await prisma.wifiPaymentIntent.findMany({
      orderBy: { createdAt: "desc" },
      take: 100,
      include: { site: true, plan: true, entitlement: true }
    });
    return sendData(res, data);
  } catch (error) {
    return next(error);
  }
});

// Everyone who has access, plus anything that ended in the last 3 hours;
// older expired records drop off so the list stays about who is online.
const ACCESS_EXPIRED_GRACE_MS = 3 * 60 * 60 * 1000;

adminRouter.get("/entitlements", async (_req, res, next) => {
  try {
    const recentCutoff = new Date(Date.now() - ACCESS_EXPIRED_GRACE_MS);
    const data = await prisma.wifiEntitlement.findMany({
      where: {
        OR: [
          { expiresAt: { gt: recentCutoff } },
          { outagePausedAt: { not: null } },
          { promoPausedAt: { not: null } }
        ]
      },
      orderBy: { createdAt: "desc" },
      take: 1000,
      include: { site: true, plan: true, projection: true }
    });
    return sendData(res, data);
  } catch (error) {
    return next(error);
  }
});

adminRouter.get("/pppoe-accounts", async (_req, res, next) => {
  try {
    const accounts = await prisma.wifiPppoeAccount.findMany({
      orderBy: [{ expiresAt: "desc" }, { updatedAt: "desc" }],
      take: 1000,
      include: {
        site: { select: { id: true, name: true } },
        plan: { select: { id: true, name: true, priceKsh: true, rateLimit: true } },
        _count: { select: { subscriptions: true } }
      }
    });
    // Days added for lost service, so the table shows what each one was given.
    const extensions = await prisma.wifiAuditEvent.findMany({
      where: { action: "pppoe.extended", target: { in: accounts.map((account) => account.id) } },
      orderBy: { createdAt: "desc" },
      select: { target: true, detail: true, createdAt: true, actorName: true }
    });
    const added = new Map<string, Array<{ days: number; reason: string; at: Date; by: string | null }>>();
    for (const event of extensions) {
      const detail = (event.detail ?? {}) as { days?: number; reason?: string };
      added.set(event.target, [...(added.get(event.target) ?? []), { days: Number(detail.days ?? 0), reason: String(detail.reason ?? ""), at: event.createdAt, by: event.actorName }]);
    }
    return sendData(res, accounts.map(({ cleartextSecret: _secret, ...account }) => ({ ...account, extensions: added.get(account.id) ?? [] })));
  } catch (error) {
    return next(error);
  }
});

const pppoeCashIssueSchema = z.object({
  planId: z.string().trim().min(1),
  phone: z.string().trim().min(1)
});

adminRouter.post("/pppoe-accounts/cash", async (req, res, next) => {
  try {
    const input = pppoeCashIssueSchema.parse(req.body);
    const normalizedPhone = normalizeKenyaPhone(input.phone);
    if (!/^\+254\d{9}$/.test(normalizedPhone)) {
      return res.status(400).json({ error: "Enter a valid Kenyan phone number." });
    }

    const plan = await prisma.wifiPlan.findUnique({ where: { id: input.planId }, include: { site: true } });
    if (!plan || !plan.enabled || !plan.pppoeEnabled || plan.priceKsh <= 0 || plan.durationSeconds < MIN_PPPOE_MONTH_SECONDS) {
      return res.status(400).json({ error: "Choose an enabled, paid monthly plan." });
    }

    const confirmedAt = new Date();
    const result = await prisma.$transaction(async (tx) => {
      const payment = await tx.wifiPaymentIntent.create({
        data: {
          siteId: plan.siteId,
          planId: plan.id,
          source: "captyn_cash",
          accessType: "pppoe",
          sourceReference: `cash-pppoe-${crypto.randomUUID()}`,
          customerPhone: normalizedPhone,
          amountKsh: plan.priceKsh,
          provider: "cash",
          status: "confirmed",
          confirmedAt
        },
        include: { plan: true, site: true }
      });
      const activated = await activatePppoePayment(tx, payment, confirmedAt);
      return { intent: activated.intent, account: activated.account };
    });

    return sendData(res, {
      paymentIntentId: result.intent.id,
      account: publicPppoeAccount(result.account, plan.name)
    });
  } catch (error) {
    return next(error);
  }
});

// Make up for days a PPPoE customer lost to failures within their month.
const pppoeExtendSchema = z.object({
  days: z.coerce.number().int().min(1).max(14),
  reason: z.string().trim().min(3).max(200)
});

adminRouter.post("/pppoe-accounts/:id/extend", async (req, res, next) => {
  try {
    const input = pppoeExtendSchema.parse(req.body);
    const result = await prisma.$transaction((tx) => extendPppoeAccount(tx, req.params.id, input.days));
    if (!result) return res.status(404).json({ error: "PPPoE account not found" });
    const actor = adminActor(req);
    await prisma.wifiAuditEvent.create({
      data: {
        actorId: actor.id,
        actorName: actor.name,
        action: "pppoe.extended",
        target: result.account.id,
        detail: { days: input.days, reason: input.reason, phone: result.account.customerPhone, from: result.previousExpiresAt.toISOString(), to: result.account.expiresAt.toISOString() }
      }
    });
    const { cleartextSecret: _secret, ...account } = result.account;
    return sendData(res, account);
  } catch (error) {
    return next(error);
  }
});

adminRouter.get("/entitlements/:id", async (req, res, next) => {
  try {
    const entitlement = await prisma.wifiEntitlement.findUnique({
      where: { id: req.params.id },
      include: { site: true, plan: true, projection: true, paymentIntent: true }
    });
    if (!entitlement) return res.status(404).json({ error: "Access record not found" });

    const [accounting, radcheck, radreply, devices] = await Promise.all([
      prisma.wifiAccountingSession.findMany({ where: { username: entitlement.username }, orderBy: { updatedAt: "desc" }, take: 5 }),
      prisma.$queryRaw<Array<{ attribute: string; op: string; value: string }>>`select attribute, op, value from radcheck where username = ${entitlement.username} order by id`,
      prisma.$queryRaw<Array<{ attribute: string; op: string; value: string }>>`select attribute, op, value from radreply where username = ${entitlement.username} order by id`,
      prisma.wifiEntitlementDevice.findMany({ where: { entitlementId: entitlement.id }, orderBy: { addedAt: "asc" } })
    ]);

    // Lets support read a customer their device code when they're already
    // online and can't reach the connected screen on a second device.
    const connectCode = await ensureConnectCode(prisma, entitlement);

    return sendData(res, { entitlement, accounting, radcheck, radreply, devices, connectCode, deviceCap: deviceCap(entitlement) });
  } catch (error) {
    return next(error);
  }
});

// Support-facing force-remove (e.g. a customer lost a phone and needs their
// slot freed without waiting for self-service). Distinct from the
// state-only /actions enum below since it's parameterized by a target MAC,
// not just an entitlement-wide status change.
adminRouter.delete("/entitlements/:id/devices/:mac", async (req, res, next) => {
  try {
    const mac = normalizeDeviceMac(req.params.mac);
    if (!mac) return res.status(400).json({ error: "Device MAC required" });

    const entitlement = await prisma.wifiEntitlement.findUnique({ where: { id: req.params.id } });
    if (!entitlement) return res.status(404).json({ error: "Access record not found" });

    const deleted = await prisma.wifiEntitlementDevice.deleteMany({
      where: { entitlementId: entitlement.id, deviceMac: mac }
    });
    if (deleted.count === 0) return res.status(404).json({ error: "Device not registered on this access record." });

    if (entitlement.deviceMac === mac) {
      await prisma.wifiEntitlement.update({ where: { id: entitlement.id }, data: { deviceMac: null } });
    }

    const devices = await prisma.wifiEntitlementDevice.findMany({
      where: { entitlementId: entitlement.id },
      orderBy: { addedAt: "asc" }
    });
    return sendData(res, { removed: true, devices });
  } catch (error) {
    return next(error);
  }
});

// Clears a package's device history, restoring its full allowance of
// different devices (e.g. a phone that changed its MAC address counted
// twice). Devices currently online stay online and are recorded again on
// their next sign-in.
adminRouter.delete("/entitlements/:id/devices", async (req, res, next) => {
  try {
    const entitlement = await prisma.wifiEntitlement.findUnique({ where: { id: req.params.id } });
    if (!entitlement) return res.status(404).json({ error: "Access record not found" });
    const cleared = await prisma.wifiEntitlementDevice.deleteMany({ where: { entitlementId: entitlement.id } });
    return sendData(res, { cleared: cleared.count });
  } catch (error) {
    return next(error);
  }
});

adminRouter.post("/entitlements/:id/actions", async (req, res, next) => {
  try {
    const data = entitlementActionSchema.parse(req.body);
    const now = new Date();
    let affectedUsername = "";

    await prisma.$transaction(async (tx) => {
      const entitlement = await tx.wifiEntitlement.findUnique({
        where: { id: req.params.id },
        include: { plan: true, projection: true }
      });
      if (!entitlement) throw new Error("ACCESS_RECORD_NOT_FOUND");
      affectedUsername = entitlement.username;

      if (data.action === "expire") {
        const updated = await tx.wifiEntitlement.update({
          where: { id: entitlement.id },
          data: { status: "expired", expiresAt: now },
          include: { projection: true }
        });
        await applyEntitlementRadius(tx, updated, now);
        return;
      }

      const patch: { status?: "active" | "suspended"; expiresAt?: Date; rateLimit?: string | null; deviceLimit?: number; acctInterimSeconds?: number } = {};
      if (data.action === "extend") {
        if (!data.extensionSeconds) throw new Error("EXTENSION_SECONDS_REQUIRED");
        const base = entitlement.expiresAt > now ? entitlement.expiresAt : now;
        patch.status = "active";
        patch.expiresAt = new Date(base.getTime() + data.extensionSeconds * 1000);
      }
      if (data.action === "sync_package_settings") {
        patch.rateLimit = entitlement.plan.rateLimit;
        patch.deviceLimit = entitlement.plan.deviceLimit;
        patch.acctInterimSeconds = config.defaultAcctInterimSeconds;
      }
      if (data.action === "update_limits") {
        if (data.rateLimit !== undefined) patch.rateLimit = data.rateLimit;
        if (data.deviceLimit !== undefined) patch.deviceLimit = data.deviceLimit;
      }
      if (data.action === "suspend") {
        patch.status = "suspended";
      }
      if (data.action === "reactivate") {
        patch.status = "active";
        if (entitlement.expiresAt <= now) patch.expiresAt = new Date(now.getTime() + entitlement.plan.durationSeconds * 1000);
      }

      const updated = Object.keys(patch).length
        ? await tx.wifiEntitlement.update({ where: { id: entitlement.id }, data: patch, include: { projection: true } })
        : entitlement;
      await applyEntitlementRadius(tx, updated, now);
    });

    const [refreshed, router] = await Promise.all([
      prisma.wifiEntitlement.findUnique({
        where: { id: req.params.id },
        include: { site: true, plan: true, projection: true, paymentIntent: true }
      }),
      affectedUsername ? kickHotspotUser(affectedUsername) : Promise.resolve(null)
    ]);
    return sendData(res, { entitlement: refreshed, router });
  } catch (error) {
    if (error instanceof Error && error.message === "ACCESS_RECORD_NOT_FOUND") return res.status(404).json({ error: "Access record not found" });
    if (error instanceof Error && error.message === "EXTENSION_SECONDS_REQUIRED") return res.status(400).json({ error: "Choose how much time to add." });
    return next(error);
  }
});

adminRouter.post("/vouchers", async (req, res, next) => {
  try {
    const data = voucherCreateSchema.parse(req.body);
    const plan = await prisma.wifiPlan.findUnique({ where: { id: data.planId } });
    if (!plan) return res.status(404).json({ error: "Package not found" });

    const issued = await issueVoucher(plan, {
      customerPhone: data.customerPhone ? normalizeKenyaPhone(data.customerPhone) : undefined,
      deviceMac: data.deviceMac ?? null,
      issuedBy: { id: req.wifiAdminSession?.sub ?? "admin", name: req.wifiAdminSession?.name ?? req.wifiAdminSession?.email ?? null }
    });

    return res.status(201).json({
      data: {
        entitlement: issued.entitlement,
        code: issued.code,
        expiresAt: issued.expiresAt
      }
    });
  } catch (error) {
    return next(error);
  }
});

adminRouter.post("/vouchers/bulk", async (req, res, next) => {
  try {
    const data = bulkVoucherCreateSchema.parse(req.body);
    const plan = await prisma.wifiPlan.findUnique({ where: { id: data.planId } });
    if (!plan) return res.status(404).json({ error: "Package not found" });

    const uniquePhones = [...new Set(data.phones.map((phone) => normalizeKenyaPhone(phone)).filter(Boolean))];

    const results: Array<
      | { phone: string; status: "created"; code: string; expiresAt: Date }
      | { phone: string; status: "failed"; error: string }
    > = [];

    for (const phone of uniquePhones) {
      try {
        const issued = await issueVoucher(plan, { customerPhone: phone, deviceMac: data.deviceMac ?? null, issuedBy: { id: req.wifiAdminSession?.sub ?? "admin", name: req.wifiAdminSession?.name ?? req.wifiAdminSession?.email ?? null } });
        results.push({ phone, status: "created", code: issued.code, expiresAt: issued.expiresAt });
      } catch (error) {
        results.push({
          phone,
          status: "failed",
          error: error instanceof Error ? error.message : "Voucher creation failed"
        });
      }
    }

    const created = results.filter((item) => item.status === "created").length;
    return res.status(201).json({
      data: {
        results,
        summary: { created, failed: results.length - created }
      }
    });
  } catch (error) {
    return next(error);
  }
});

adminRouter.get("/radius-projections", async (_req, res, next) => {
  try {
    const data = await prisma.wifiRadiusProjection.findMany({
      orderBy: [{ status: "asc" }, { updatedAt: "desc" }],
      take: 100,
      include: { entitlement: { include: { site: true, plan: true } } }
    });
    return sendData(res, data);
  } catch (error) {
    return next(error);
  }
});


adminRouter.get("/governor-status", async (_req, res, next) => {
  try {
    const [latestRows, stateRows, recentEvents] = await Promise.all([
      prisma.$queryRaw<Array<{
        state: string;
        dryRun: boolean;
        activeSessionCount: number;
        activeDemandMbps: number;
        utilizationScore: number;
        reason: string;
        createdAt: Date;
      }>>(Prisma.sql`
        select
          state,
          "dryRun",
          "activeSessionCount",
          "activeDemandMbps",
          "utilizationScore",
          reason,
          "createdAt"
        from "WifiGovernorEvent"
        order by "createdAt" desc
        limit 1
      `),
      prisma.$queryRaw<Array<{
        state: string;
        events: bigint | number;
        maxActive: number | null;
        maxDemandMbps: number | null;
        maxUtilization: number | null;
        firstSeen: Date | null;
        lastSeen: Date | null;
      }>>(Prisma.sql`
        select
          state,
          count(*) as events,
          max("activeSessionCount") as "maxActive",
          max("activeDemandMbps") as "maxDemandMbps",
          max("utilizationScore") as "maxUtilization",
          min("createdAt") as "firstSeen",
          max("createdAt") as "lastSeen"
        from "WifiGovernorEvent"
        where "createdAt" >= now() - interval '24 hours'
        group by state
        order by max("createdAt") desc
      `),
      prisma.$queryRaw<Array<{
        state: string;
        dryRun: boolean;
        activeSessionCount: number;
        activeDemandMbps: number;
        utilizationScore: number;
        username: string | null;
        previousRateLimit: string | null;
        targetRateLimit: string | null;
        reason: string;
        createdAt: Date;
      }>>(Prisma.sql`
        select
          state,
          "dryRun",
          "activeSessionCount",
          "activeDemandMbps",
          "utilizationScore",
          username,
          "previousRateLimit",
          "targetRateLimit",
          reason,
          "createdAt"
        from "WifiGovernorEvent"
        order by "createdAt" desc
        limit 60
      `)
    ]);

    const latest = latestRows[0] ?? null;
    const totals = stateRows.reduce(
      (acc, row) => {
        const events = Number(row.events || 0);
        return {
          events: acc.events + events,
          maxActive: Math.max(acc.maxActive, Number(row.maxActive || 0)),
          maxDemandMbps: Math.max(acc.maxDemandMbps, Number(row.maxDemandMbps || 0)),
          maxUtilization: Math.max(acc.maxUtilization, Number(row.maxUtilization || 0))
        };
      },
      { events: 0, maxActive: 0, maxDemandMbps: 0, maxUtilization: 0 }
    );

    return sendData(res, {
      generatedAt: new Date(),
      config: {
        enabled: config.governor.enabled,
        dryRun: config.governor.dryRun,
        applyRadiusSql: config.governor.applyRadiusSql,
        kickOnChange: config.governor.kickOnChange,
        pollIntervalMs: config.governor.pollIntervalMs,
        activeWindowSeconds: config.governor.activeWindowSeconds,
        wanDownloadMbps: config.governor.wanDownloadMbps,
        wanUploadMbps: config.governor.wanUploadMbps
      },
      latest,
      totals,
      stateRows,
      recentEvents
    });
  } catch (error) {
    return next(error);
  }
});

adminRouter.get("/dynamic-plan-status", async (_req, res, next) => {
  try {
    const [latest, recentEvents, dynamicPlans] = await Promise.all([
      prisma.wifiDynamicPlanEvent.findFirst({ orderBy: { createdAt: "desc" } }),
      prisma.wifiDynamicPlanEvent.findMany({ orderBy: { createdAt: "desc" }, take: 60 }),
      prisma.wifiPlan.findMany({ where: { source: "captyn_dynamic" }, include: { site: true } })
    ]);

    return sendData(res, {
      generatedAt: new Date(),
      config: {
        enabled: config.dynamicPlan.enabled,
        dryRun: config.dynamicPlan.dryRun,
        rotationMs: config.dynamicPlan.rotationMs
      },
      latest,
      dynamicPlans,
      recentEvents
    });
  } catch (error) {
    return next(error);
  }
});

type OutageCreditAuditStatus = "consistent" | "expired" | "legacy_unverified" | "mismatch" | "duplicate_candidate";

function jsonObjectRecord(value: Prisma.JsonValue | null): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function outageRestorationTargetId(evidence: Prisma.JsonValue | null): string | null {
  const record = jsonObjectRecord(evidence);
  const restoration = jsonObjectRecord((record?.restoration as Prisma.JsonValue | undefined) ?? null);
  return typeof restoration?.targetEntitlementId === "string" ? restoration.targetEntitlementId : null;
}

function auditOutageCredit(
  row: { remainingSeconds: number; evidence: Prisma.JsonValue | null; entitlementId: string | null },
  currentTarget: { id: string; status: string; expiresAt: Date } | undefined,
  duplicateCandidate: boolean
) {
  const evidence = jsonObjectRecord(row.evidence);
  const resolution = typeof evidence?.resolution === "string" ? evidence.resolution : "";
  const restoredSeconds = Math.max(0, Number(row.remainingSeconds || 0));

  if (duplicateCandidate) {
    return { status: "duplicate_candidate" as OutageCreditAuditStatus, label: "Duplicate review", color: "red", restoredSeconds, forfeitedSeconds: null, detail: "Multiple ledger rows share this service, outage start and entitlement; review for duplicate restoration." };
  }

  if (resolution === "reconnect_window_expired") {
    const hasFutureActiveAccess = currentTarget?.status === "active" && currentTarget.expiresAt.getTime() > Date.now();
    if (restoredSeconds > 1 || hasFutureActiveAccess) {
      return {
        status: "mismatch" as OutageCreditAuditStatus,
        label: "Mismatch",
        color: "red",
        restoredSeconds,
        forfeitedSeconds: Number(evidence?.forfeitedRemainingSeconds || 0),
        currentExpiresAt: currentTarget?.expiresAt ?? null,
        detail: restoredSeconds > 1
          ? "Window expired but ledger records restored time."
          : "Window expired but the original entitlement still has future active access."
      };
    }
    return { status: "expired" as OutageCreditAuditStatus, label: "Window expired", color: "yellow", restoredSeconds: 0, forfeitedSeconds: Number(evidence?.forfeitedRemainingSeconds || 0), detail: "No time restored because the reconnect window expired." };
  }

  if (resolution !== "reconnected_within_window" && resolution !== "legacy_wallet_credit_redeemed") {
    return { status: "legacy_unverified" as OutageCreditAuditStatus, label: "Legacy review", color: "yellow", restoredSeconds, forfeitedSeconds: null, detail: "This record predates the restoration audit snapshot." };
  }

  const restoration = jsonObjectRecord((evidence?.restoration as Prisma.JsonValue | undefined) ?? null);
  if (!restoration) {
    return { status: "legacy_unverified" as OutageCreditAuditStatus, label: "Legacy review", color: "yellow", restoredSeconds, forfeitedSeconds: null, detail: "Restoration target and resulting expiry were not recorded." };
  }

  const snapshotSeconds = Number(restoration.restoredSeconds);
  const expiryBaseMs = Date.parse(String(restoration.expiryBaseAt || ""));
  const resultingExpiryMs = Date.parse(String(restoration.resultingExpiresAt || ""));
  const expectedExpiryMs = expiryBaseMs + snapshotSeconds * 1000;
  const targetId = typeof restoration.targetEntitlementId === "string" ? restoration.targetEntitlementId : "";
  const secondsMatch = Number.isFinite(snapshotSeconds) && Math.abs(snapshotSeconds - restoredSeconds) <= 1;
  const expiryMatches = Number.isFinite(expiryBaseMs) && Number.isFinite(resultingExpiryMs) && Math.abs(resultingExpiryMs - expectedExpiryMs) <= 1000;
  const projectionApplied = restoration.radiusProjectionStatus === "applied";
  const targetExists = Boolean(targetId && currentTarget?.id === targetId);
  const currentExpiryPreservesRestoration = targetExists && currentTarget!.expiresAt.getTime() >= resultingExpiryMs - 1000;

  if (!targetId || !secondsMatch || !expiryMatches || !projectionApplied || !targetExists || !currentExpiryPreservesRestoration) {
    return {
      status: "mismatch" as OutageCreditAuditStatus,
      label: "Mismatch",
      color: "red",
      restoredSeconds,
      forfeitedSeconds: 0,
      targetEntitlementId: targetId || null,
      expectedExpiresAt: Number.isFinite(resultingExpiryMs) ? new Date(resultingExpiryMs) : null,
      currentExpiresAt: currentTarget?.expiresAt ?? null,
      detail: "Restored amount, expiry calculation, target existence or current expiry does not reconcile."
    };
  }

  return {
    status: "consistent" as OutageCreditAuditStatus,
    label: "Consistent",
    color: "green",
    restoredSeconds,
    forfeitedSeconds: 0,
    targetEntitlementId: targetId,
    expectedExpiresAt: new Date(resultingExpiryMs),
    currentExpiresAt: currentTarget!.expiresAt,
    currentStatus: currentTarget!.status,
    detail: "Restored seconds and expiry calculation match the snapshot; current entitlement expiry preserves the restored endpoint."
  };
}

adminRouter.get("/outage-credits", async (_req, res, next) => {
  try {
    const [recentCredits, heartbeats, currentlyPaused, routerProbe] = await Promise.all([
      prisma.$queryRaw<Array<{
        id: string;
        service: string;
        outageStartedAt: Date;
        outageEndedAt: Date;
        creditedSeconds: number;
        remainingSeconds: number;
        affectedEntitlements: number;
        entitlementId: string | null;
        evidence: Prisma.JsonValue | null;
        createdAt: Date;
      }>>(Prisma.sql`
        select id, service, "outageStartedAt", "outageEndedAt", "creditedSeconds", "remainingSeconds", "affectedEntitlements", "entitlementId", evidence, "createdAt"
        from "WifiOutageCredit"
        order by "createdAt" desc
        limit 60
      `),
      prisma.$queryRaw<Array<{ service: string; lastSeenAt: Date; updatedAt: Date }>>(Prisma.sql`
        select service, "lastSeenAt", "updatedAt" from "WifiServiceHeartbeat" order by service asc
      `),
      prisma.wifiEntitlement.findMany({
        where: { outagePausedAt: { not: null } },
        orderBy: { outagePausedAt: "asc" },
        select: {
          id: true,
          username: true,
          customerPhone: true,
          outagePausedAt: true,
          outagePauseCause: true,
          outageRemainingSeconds: true,
          expiresAt: true
        }
      }),
      probeRouterOutageHealth()
    ]);

    const duplicateCounts = new Map<string, number>();
    for (const credit of recentCredits) {
      if (!credit.entitlementId) continue;
      const key = `${credit.service}|${credit.outageStartedAt.toISOString()}|${credit.entitlementId}`;
      duplicateCounts.set(key, (duplicateCounts.get(key) ?? 0) + 1);
    }
    const targetIds = [...new Set(recentCredits.flatMap((credit) => [
      credit.entitlementId,
      outageRestorationTargetId(credit.evidence)
    ]).filter((id): id is string => Boolean(id)))];
    const currentTargets = targetIds.length
      ? await prisma.wifiEntitlement.findMany({
          where: { id: { in: targetIds } },
          select: { id: true, status: true, expiresAt: true }
        })
      : [];
    const targetsById = new Map(currentTargets.map((target) => [target.id, target]));
    const auditedCredits = recentCredits.map((credit) => {
      const targetId = outageRestorationTargetId(credit.evidence) ?? credit.entitlementId;
      const duplicateKey = credit.entitlementId
        ? `${credit.service}|${credit.outageStartedAt.toISOString()}|${credit.entitlementId}`
        : "";
      return {
        ...credit,
        reconciliation: auditOutageCredit(
          credit,
          targetId ? targetsById.get(targetId) : undefined,
          Boolean(duplicateKey && (duplicateCounts.get(duplicateKey) ?? 0) > 1)
        )
      };
    });
    const auditSummary = auditedCredits.reduce((summary, credit) => {
      summary[credit.reconciliation.status] += 1;
      return summary;
    }, { consistent: 0, expired: 0, legacy_unverified: 0, mismatch: 0, duplicate_candidate: 0 });

    return sendData(res, {
      generatedAt: new Date(),
      reconciliationSummary: auditSummary,
      config: {
        enabled: config.outageCredit.enabled,
        graceSeconds: config.outageCredit.graceSeconds,
        accountingGraceSeconds: config.outageCredit.accountingGraceSeconds,
        reconnectWindowSeconds: config.outageCredit.reconnectWindowSeconds
      },
      heartbeats,
      routerProbe,
      currentlyPaused,
      recentCredits: auditedCredits
    });
  } catch (error) {
    return next(error);
  }
});


adminRouter.get("/access-reconciliation", async (_req, res, next) => {
  try {
    const issues = await prisma.$queryRaw<Array<{
      issue: string;
      entitlementId: string | null;
      username: string;
      status: string | null;
      expiresAt: Date | null;
      projectionStatus: string | null;
      totalCount: number;
    }>>(Prisma.sql`
      WITH active_access AS (
        SELECT e.id, e.username, e.status::text AS status, e."expiresAt", e."rateLimit",
               p.status::text AS "projectionStatus",
               EXISTS (SELECT 1 FROM radcheck rc WHERE rc.username = e.username AND rc.attribute = 'Cleartext-Password') AS has_password,
               EXISTS (SELECT 1 FROM radreply rr WHERE rr.username = e.username AND rr.attribute = 'Mikrotik-Rate-Limit') AS has_rate_limit
        FROM "WifiEntitlement" e
        LEFT JOIN "WifiRadiusProjection" p ON p."entitlementId" = e.id
        WHERE e.status = 'active'
          AND (e."expiresAt" > now() OR e."outagePausedAt" IS NOT NULL OR e."promoPausedAt" IS NOT NULL)
      ), issues AS (
        SELECT CASE WHEN NOT has_password THEN 'active_missing_radius_password'
                    WHEN "rateLimit" IS NOT NULL AND NOT has_rate_limit THEN 'active_missing_radius_rate_limit'
                    ELSE 'active_projection_not_applied' END AS issue,
               id AS "entitlementId", username, status, "expiresAt", "projectionStatus"
        FROM active_access
        WHERE NOT has_password OR ("rateLimit" IS NOT NULL AND NOT has_rate_limit) OR "projectionStatus" IS DISTINCT FROM 'applied'
        UNION ALL
        SELECT 'stale_radius_credentials' AS issue, NULL::text AS "entitlementId", credentials.username,
               NULL::text AS status, NULL::timestamp AS "expiresAt", NULL::text AS "projectionStatus"
        FROM (SELECT DISTINCT username FROM radcheck UNION SELECT DISTINCT username FROM radreply) credentials
        WHERE NOT EXISTS (
          SELECT 1 FROM "WifiEntitlement" e
          WHERE e.username = credentials.username AND e.status = 'active'
            AND (e."expiresAt" > now() OR e."outagePausedAt" IS NOT NULL OR e."promoPausedAt" IS NOT NULL)
        )
      )
      SELECT issue, "entitlementId", username, status, "expiresAt", "projectionStatus", count(*) OVER()::int AS "totalCount"
      FROM issues
      ORDER BY issue, username
      LIMIT 200
    `);
    const summary = issues.reduce<Record<string, number>>((counts, row) => {
      counts[row.issue] = (counts[row.issue] ?? 0) + 1;
      return counts;
    }, {});
    const totalIssues = issues[0]?.totalCount ?? 0;
    return sendData(res, { generatedAt: new Date(), limit: 200, totalIssues, truncated: totalIssues > issues.length, summary, issues });
  } catch (error) {
    return next(error);
  }
});

adminRouter.get("/accounting-sessions", async (_req, res, next) => {
  try {
    const rows = await prisma.$queryRaw<Array<{
      username: string;
      acctSessionId: string;
      callingStationId: string | null;
      nasIpAddress: string | null;
      framedIpAddress: string | null;
      acctSessionTimeSeconds: bigint | number | null;
      inputOctets: bigint | number | null;
      outputOctets: bigint | number | null;
      updatedAt: Date | null;
    }>>(Prisma.sql`
      select
        username,
        acctsessionid as "acctSessionId",
        callingstationid as "callingStationId",
        nasipaddress::text as "nasIpAddress",
        framedipaddress::text as "framedIpAddress",
        acctsessiontime as "acctSessionTimeSeconds",
        acctinputoctets as "inputOctets",
        acctoutputoctets as "outputOctets",
        "updatedAt"
      from (
        -- Each session once: older FreeRADIUS restarts left duplicate rows
        -- for the same session; keep its most recently updated row.
        select distinct on (username, acctsessionid) *, coalesce(acctupdatetime, acctstoptime, acctstarttime) as "updatedAt"
        from radacct
        where acctstarttime > now() - interval '7 days'
        order by username, acctsessionid, coalesce(acctupdatetime, acctstoptime, acctstarttime) desc nulls last
      ) latest
      order by "updatedAt" desc nulls last
      limit 100
    `);
    return sendData(res, rows);
  } catch (error) {
    return next(error);
  }
});

adminRouter.get("/promo", async (_req, res, next) => {
  try {
    const promo = await getActivePromo(prisma);
    return sendData(res, promo);
  } catch (error) {
    return next(error);
  }
});

// Analytics page: daily takings, busiest hours, packages and customers over
// the last N days (Nairobi days), excluding free claims.
adminRouter.get("/analytics", async (req, res, next) => {
  try {
    const now = new Date();
    // "all": every day since the first paid sale (capped at about 13 months).
    const allTime = req.query.days === "all";
    let days = [30, 60, 90].includes(Number(req.query.days)) ? Number(req.query.days) : 30;
    if (allTime) {
      const first = await prisma.wifiPaymentIntent.findFirst({
        where: { status: { in: ["confirmed", "paid_pending_activation", "activated"] }, amountKsh: { gt: 0 } },
        orderBy: { createdAt: "asc" },
        select: { createdAt: true }
      });
      const dayMs = 24 * 60 * 60 * 1000;
      days = first ? Math.min(400, Math.floor((startOfNairobiDay(now).getTime() - startOfNairobiDay(first.createdAt).getTime()) / dayMs) + 1) : 30;
    }
    const since = new Date(startOfNairobiDay(now).getTime() - (days - 1) * 24 * 60 * 60 * 1000);
    const [dailyRaw, hours, plans, customers, outageIntervals] = await Promise.all([
      prisma.$queryRaw<Array<{ day: Date; ksh: number; payments: number; payers: number }>>(Prisma.sql`
        SELECT ("createdAt" + interval '3 hours')::date AS day, SUM("amountKsh")::int AS ksh, COUNT(*)::int AS payments, COUNT(DISTINCT "customerPhone")::int AS payers
        FROM "WifiPaymentIntent"
        WHERE status IN ${BOOKED_PAYMENT_STATUSES} AND "amountKsh" > 0 AND "createdAt" >= ${since}
        GROUP BY 1 ORDER BY 1`),
      prisma.$queryRaw<Array<{ hour: number; ksh: number; payments: number }>>(Prisma.sql`
        SELECT EXTRACT(hour FROM "createdAt" + interval '3 hours')::int AS hour, SUM("amountKsh")::int AS ksh, COUNT(*)::int AS payments
        FROM "WifiPaymentIntent"
        WHERE status IN ${BOOKED_PAYMENT_STATUSES} AND "amountKsh" > 0 AND "createdAt" >= ${since}
        GROUP BY 1 ORDER BY 1`),
      prisma.$queryRaw<Array<{ name: string; ksh: number; payments: number }>>(Prisma.sql`
        SELECT COALESCE(p.name, 'Other') AS name, SUM(i."amountKsh")::int AS ksh, COUNT(*)::int AS payments
        FROM "WifiPaymentIntent" i LEFT JOIN "WifiPlan" p ON p.id = i."planId"
        WHERE i.status IN ${BOOKED_PAYMENT_STATUSES} AND i."amountKsh" > 0 AND i."createdAt" >= ${since}
        GROUP BY 1 ORDER BY 2 DESC`),
      prisma.$queryRaw<Array<{ payers: number; returning: number; newPayers: number; ksh: number }>>(Prisma.sql`
        WITH paid AS (
          SELECT "customerPhone" AS phone, "amountKsh" AS ksh, ("createdAt" + interval '3 hours')::date AS day
          FROM "WifiPaymentIntent"
          WHERE status IN ${BOOKED_PAYMENT_STATUSES} AND "amountKsh" > 0 AND "createdAt" >= ${since}
        ), firsts AS (
          SELECT "customerPhone" AS phone, MIN("createdAt") AS first_at
          FROM "WifiPaymentIntent"
          WHERE status IN ${BOOKED_PAYMENT_STATUSES} AND "amountKsh" > 0
          GROUP BY 1
        ), per AS (
          SELECT paid.phone, COUNT(DISTINCT day) AS paid_days, SUM(ksh) AS ksh FROM paid GROUP BY 1
        )
        SELECT COUNT(*)::int AS payers,
               COUNT(*) FILTER (WHERE per.paid_days >= 2)::int AS returning,
               COUNT(*) FILTER (WHERE firsts.first_at >= ${since})::int AS "newPayers",
               COALESCE(SUM(per.ksh), 0)::int AS ksh
        FROM per JOIN firsts ON firsts.phone = per.phone`),
      // Every customer row: networkOutageIntervals (below) turns them into
      // how long the network was down. Looks back a day before the range so
      // an outage that began the evening before is grouped whole.
      prisma.$queryRaw<Array<{ outageStartedAt: Date; outageEndedAt: Date }>>(Prisma.sql`
        SELECT "outageStartedAt", "outageEndedAt"
        FROM "WifiOutageCredit"
        WHERE "outageStartedAt" < ${new Date(since.getTime() + days * DAY_MS)}
          AND "outageStartedAt" > ${new Date(since.getTime() - DAY_MS)}
          AND "outageEndedAt" > "outageStartedAt"`)
    ]);
    const [funnelEvents, funnelPurchases, upgradePaths] = await Promise.all([
      prisma.$queryRaw<Array<{ planId: string | null; name: string | null; event: string; sessions: number }>>(Prisma.sql`
        SELECT e."planId", p.name, e.event, COUNT(DISTINCT e."sessionId")::int AS sessions
        FROM "WifiFunnelEvent" e LEFT JOIN "WifiPlan" p ON p.id = e."planId"
        WHERE e."createdAt" >= ${since}
        GROUP BY e."planId", p.name, e.event`),
      prisma.$queryRaw<Array<{ planId: string; sessions: number }>>(Prisma.sql`
        SELECT "planId", COUNT(DISTINCT "funnelSessionId")::int AS sessions
        FROM "WifiPaymentIntent"
        WHERE "funnelSessionId" IS NOT NULL AND status IN ${BOOKED_PAYMENT_STATUSES}
          AND "amountKsh" > 0 AND "createdAt" >= ${since}
        GROUP BY "planId"`),
      prisma.$queryRaw<Array<{ fromPlanId: string; planId: string; fromName: string | null; toName: string | null; sessions: number }>>(Prisma.sql`
        SELECT e."fromPlanId" AS "fromPlanId", e."planId", from_plan.name AS "fromName", to_plan.name AS "toName", COUNT(DISTINCT e."sessionId")::int AS sessions
        FROM "WifiFunnelEvent" e
        LEFT JOIN "WifiPlan" from_plan ON from_plan.id = e."fromPlanId"
        LEFT JOIN "WifiPlan" to_plan ON to_plan.id = e."planId"
        WHERE e.event = 'upgrade_selected' AND e."createdAt" >= ${since}
          AND e."fromPlanId" IS NOT NULL AND e."planId" IS NOT NULL
        GROUP BY e."fromPlanId", e."planId", from_plan.name, to_plan.name
        ORDER BY sessions DESC, "toName" ASC`)
    ]);
    const funnelByPlan = new Map<string, { planId: string; name: string; views: number; selected: number; upgrades: number; checkouts: number; prompts: number; failures: number; cancelled: number; purchases: number }>();
    const funnelKeys: Record<string, "views" | "selected" | "upgrades" | "checkouts" | "prompts" | "failures" | "cancelled"> = {
      package_view: "views", package_selected: "selected", upgrade_selected: "upgrades",
      checkout_started: "checkouts", payment_prompt_started: "prompts",
      payment_prompt_failed: "failures", checkout_cancelled: "cancelled"
    };
    for (const row of funnelEvents) {
      if (!row.planId) continue;
      const item = funnelByPlan.get(row.planId) ?? { planId: row.planId, name: row.name || "Package", views: 0, selected: 0, upgrades: 0, checkouts: 0, prompts: 0, failures: 0, cancelled: 0, purchases: 0 };
      const key = funnelKeys[row.event];
      if (key) item[key] = row.sessions;
      funnelByPlan.set(row.planId, item);
    }
    for (const row of funnelPurchases) {
      const item = funnelByPlan.get(row.planId) ?? { planId: row.planId, name: "Package", views: 0, selected: 0, upgrades: 0, checkouts: 0, prompts: 0, failures: 0, cancelled: 0, purchases: 0 };
      item.purchases = row.sessions;
      funnelByPlan.set(row.planId, item);
    }
    const funnel = Array.from(funnelByPlan.values()).sort((a, b) => b.views - a.views || b.purchases - a.purchases || a.name.localeCompare(b.name));
    const byDay = new Map(dailyRaw.map((row) => [row.day.toISOString().slice(0, 10), row]));
    // Outage rows are stored once per entitlement and end when that customer
    // reconnected; networkOutageIntervals makes them one interval per outage
    // ending when the network was back. Then union overlaps per Nairobi day,
    // splitting an outage that crosses midnight.
    const outageRangesByDay = new Map<string, Array<[number, number]>>();
    const rangeStart = since.getTime();
    const rangeEnd = rangeStart + days * DAY_MS;
    for (const interval of networkOutageIntervals(outageIntervals)) {
      let cursor = Math.max(interval.startedAt.getTime(), rangeStart);
      const end = Math.min(interval.endedAt.getTime(), rangeEnd);
      while (cursor < end) {
        const localDay = new Date(cursor + NAIROBI_OFFSET_MS).toISOString().slice(0, 10);
        const localMidnightUtc = Date.parse(`${localDay}T00:00:00.000Z`) - NAIROBI_OFFSET_MS;
        const segmentEnd = Math.min(end, localMidnightUtc + DAY_MS);
        const ranges = outageRangesByDay.get(localDay) ?? [];
        ranges.push([cursor, segmentEnd]);
        outageRangesByDay.set(localDay, ranges);
        cursor = segmentEnd;
      }
    }
    const outageSecondsByDay = new Map<string, number>();
    for (const [day, ranges] of outageRangesByDay) {
      ranges.sort((a, b) => a[0] - b[0]);
      let coveredStart = -1;
      let coveredEnd = -1;
      let totalMs = 0;
      for (const [start, end] of ranges) {
        if (coveredStart < 0) {
          coveredStart = start;
          coveredEnd = end;
        } else if (start <= coveredEnd) {
          coveredEnd = Math.max(coveredEnd, end);
        } else {
          totalMs += coveredEnd - coveredStart;
          coveredStart = start;
          coveredEnd = end;
        }
      }
      if (coveredStart >= 0) totalMs += coveredEnd - coveredStart;
      outageSecondsByDay.set(day, Math.floor(totalMs / 1000));
    }
    const daily = Array.from({ length: days }, (_, index) => {
      const key = new Date(since.getTime() + 3 * 60 * 60 * 1000 + index * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
      const row = byDay.get(key);
      return { day: key, ksh: row?.ksh ?? 0, payments: row?.payments ?? 0, payers: row?.payers ?? 0, outageSeconds: outageSecondsByDay.get(key) ?? 0 };
    });
    const byHour = new Map(hours.map((row) => [row.hour, row]));
    return sendData(res, {
      days,
      allTime,
      daily,
      hours: Array.from({ length: 24 }, (_, hour) => ({ hour, ksh: byHour.get(hour)?.ksh ?? 0, payments: byHour.get(hour)?.payments ?? 0 })),
      plans,
      funnel,
      upgradePaths,
      customers: customers[0] ?? { payers: 0, returning: 0, newPayers: 0, ksh: 0 }
    });
  } catch (error) {
    return next(error);
  }
});

// Recent giveaways and what they did: devices that claimed, and paid sales
// in the 24 hours after against an ordinary day the week before.
adminRouter.get("/promo/history", async (_req, res, next) => {
  try {
    const promos = await prisma.wifiPromo.findMany({ orderBy: { startsAt: "desc" }, take: 6 });
    const dayMs = 24 * 60 * 60 * 1000;
    const paidBetween = async (from: Date, to: Date) => (await prisma.wifiPaymentIntent.aggregate({
      where: { status: "activated", amountKsh: { gt: 0 }, source: { not: PROMO_PLAN_SOURCE }, createdAt: { gte: from, lt: to } },
      _sum: { amountKsh: true }
    }))._sum.amountKsh ?? 0;
    const history = await Promise.all(promos.map(async (promo) => {
      const end = promo.endsAt;
      const claims = await prisma.wifiPaymentIntent.count({ where: { source: PROMO_PLAN_SOURCE, createdAt: { gte: promo.startsAt, lt: end } } });
      const finished = !promo.active && end.getTime() + dayMs <= Date.now();
      const paidAfterKsh = finished ? await paidBetween(end, new Date(end.getTime() + dayMs)) : null;
      const weekBefore = await paidBetween(new Date(promo.startsAt.getTime() - 7 * dayMs), promo.startsAt);
      return {
        id: promo.id,
        heading: promo.heading,
        active: promo.active,
        startsAt: promo.startsAt,
        endsAt: promo.endsAt,
        rateLimit: promo.rateLimit,
        claims,
        paidAfterKsh,
        usualDayKsh: Math.round(weekBefore / 7)
      };
    }));
    return sendData(res, history);
  } catch (error) {
    return next(error);
  }
});

// Giveaway planner: best start, speed, forecast and cost for a length and
// audience (see promoPlanner.ts). start = "now" | "best" (default) | ISO time.
adminRouter.get("/promo/plan", async (req, res, next) => {
  try {
    const hours = Number(req.query.hours) || 2;
    const tenantsOnly = req.query.audience === "tenants";
    const start = typeof req.query.start === "string" ? req.query.start : "best";
    const startsAt = start === "now" ? null : start === "best" ? undefined : new Date(start);
    if (startsAt instanceof Date && Number.isNaN(startsAt.getTime())) return res.status(400).json({ error: "Invalid start" });
    return sendData(res, await planGiveaway(prisma, { hours, tenantsOnly, startsAt }));
  } catch (error) {
    return next(error);
  }
});

const startPromoSchema = z.object({
  siteId: z.string().min(1),
  heading: z.string().trim().min(1).max(120).optional(),
  message: z.string().trim().min(1).max(500).optional(),
  startsAt: z.coerce.date().optional(),
  endsAt: z.coerce.date(),
  rateLimit: mikrotikRateLimit,
  deviceLimit: z.coerce.number().int().positive().max(10).optional(),
  pauseExisting: z.boolean().optional(),
  // Only tenants of the Housing building with nothing overdue can claim.
  tenantsOnly: z.boolean().optional()
});

adminRouter.post("/promo/start", async (req, res, next) => {
  try {
    const existing = await getActivePromo(prisma);
    if (existing) return res.status(409).json({ error: "A promo is already active or scheduled. End it before creating another." });
    const data = startPromoSchema.parse(req.body);
    const startsAt = data.startsAt ?? new Date();
    if (data.endsAt.getTime() <= Date.now()) return res.status(400).json({ error: "endsAt must be in the future." });
    if (data.endsAt.getTime() <= startsAt.getTime()) return res.status(400).json({ error: "endsAt must be after startsAt." });
    if (data.tenantsOnly && !housingConfigured()) {
      return res.status(400).json({ error: "The CAPTYN Housing link isn't set up (CAPTYN_WIFI_HOUSING_API_URL), so tenants can't be checked." });
    }
    const { tenantsOnly, ...input } = data;
    const promo = await startPromo(prisma, { ...input, startsAt, housingBuildingId: tenantsOnly ? config.housing.promoBuildingId : null });
    return sendData(res, promo);
  } catch (error) {
    return next(error);
  }
});

const endPromoSchema = z.object({ mode: z.enum(["new_claims", "everyone"]).default("new_claims") });

adminRouter.post("/promo/end", async (req, res, next) => {
  try {
    const promo = await getActivePromo(prisma);
    if (!promo) return res.status(404).json({ error: "No active or scheduled promo." });
    const { mode } = endPromoSchema.parse(req.body ?? {});
    const result = await endPromo(prisma, promo.id, { revokeExisting: mode === "everyone" });
    return sendData(res, result);
  } catch (error) {
    return next(error);
  }
});

// "Sell on CAPTYN, get free WiFi" (services/sellerRewards.ts): the amounts,
// plus how many residents started selling and what has been paid.
adminRouter.get("/seller-rewards", async (_req, res, next) => {
  try {
    const since = new Date(Date.now() - 30 * 24 * 3600 * 1000);
    const [setting, started, rewards] = await Promise.all([
      getSellerRewardSettings(prisma),
      prisma.wifiSellerLink.count(),
      prisma.wifiSellerReward.groupBy({ by: ["kind"], where: { createdAt: { gte: since }, creditId: { not: null } }, _count: { _all: true } })
    ]);
    return sendData(res, {
      setting,
      configured: sellerRewardsConfigured(),
      startedSelling: started,
      paidLast30Days: Object.fromEntries(rewards.map((row) => [row.kind, row._count._all]))
    });
  } catch (error) {
    return next(error);
  }
});

const hoursField = z.coerce.number().int().min(0).max(720);
const sellerRewardSettingSchema = z.object({
  enabled: z.boolean(),
  firstListingHours: hoursField,
  firstListingHoldHours: z.coerce.number().int().min(0).max(168),
  firstSaleHours: hoursField,
  weeklyHours: hoursField,
  weeklyNeedsSale: z.boolean(),
  onePerHouse: z.boolean(),
  houseLinkHours: hoursField
});

adminRouter.put("/seller-rewards", async (req, res, next) => {
  try {
    const data = sellerRewardSettingSchema.parse(req.body);
    if (data.enabled && !sellerRewardsConfigured()) {
      return res.status(400).json({ error: "The captyn.shop link isn't set up (CAPTYN_SHOP_WIFI_SECRET), so sellers can't be checked." });
    }
    const setting = await prisma.wifiSellerRewardSetting.upsert({ where: { id: "default" }, update: data, create: { id: "default", ...data } });
    return sendData(res, setting);
  } catch (error) {
    return next(error);
  }
});

// Weekly rewards (see services/loyalty.ts): settings, this month's live
// ranking with tiers, and recent rounds with each customer's reward.
adminRouter.get("/loyalty", async (_req, res, next) => {
  try {
    const { setting, month, ranked } = await monthStandings(prisma);
    const rounds = await prisma.wifiLoyaltyRound.findMany({
      orderBy: { weekOf: "desc" },
      // Eight weeks, so the page can show how claiming is trending.
      take: 8,
      include: { rewards: { orderBy: { rank: "asc" } } }
    });
    const planIds = [...new Set(rounds.flatMap((round) => round.rewards.map((reward) => reward.choice)).filter((id): id is string => Boolean(id) && id !== "free"))];
    const plans = planIds.length ? await prisma.wifiPlan.findMany({ where: { id: { in: planIds } }, select: { id: true, name: true } }) : [];
    const planName = new Map(plans.map((plan) => [plan.id, plan.name]));
    return sendData(res, {
      setting: { enabled: setting.enabled, tiers: setting.tierList, claimDays: setting.claimDays, minPaidDays: setting.minPaidDays },
      month,
      standings: ranked.map((entry, index) => ({ ...entry, rank: index + 1, tier: tierForRank(setting.tierList, index + 1)?.name ?? null })),
      rounds: rounds.map((round) => ({
        ...round,
        rewards: round.rewards.map((reward) => ({ ...reward, choiceName: reward.choice === "free" ? "Free time" : reward.choice ? planName.get(reward.choice) ?? "Package" : null }))
      }))
    });
  } catch (error) {
    return next(error);
  }
});

const loyaltyTierSchema = z.object({
  name: z.string().trim().min(1).max(24),
  maxRank: z.coerce.number().int().min(1).max(500),
  freeHours: z.coerce.number().int().min(0).max(720),
  bonusHours: z.coerce.number().int().min(0).max(720).optional().default(0),
  speedBoostPct: z.coerce.number().int().min(0).max(200).optional().default(0)
});
const loyaltySettingSchema = z.object({
  enabled: z.boolean(),
  tiers: z.array(loyaltyTierSchema).min(1).max(6),
  claimDays: z.coerce.number().int().min(1).max(60),
  minPaidDays: z.coerce.number().int().min(1).max(31)
});

adminRouter.put("/loyalty", async (req, res, next) => {
  try {
    const data = loyaltySettingSchema.parse(req.body);
    const tiers = [...data.tiers].sort((a, b) => a.maxRank - b.maxRank);
    if (new Set(tiers.map((tier) => tier.maxRank)).size !== tiers.length) return res.status(400).json({ error: "Each tier needs a different last rank." });
    const values = { enabled: data.enabled, tiers: tiers as unknown as Prisma.InputJsonValue, claimDays: data.claimDays, minPaidDays: data.minPaidDays };
    const setting = await prisma.wifiLoyaltySetting.upsert({ where: { id: "default" }, update: values, create: { id: "default", ...values } });
    return sendData(res, setting);
  } catch (error) {
    return next(error);
  }
});

// Picks this week's round now instead of waiting for Sunday.
adminRouter.post("/loyalty/pick", async (_req, res, next) => {
  try {
    return sendData(res, await pickLoyaltyRound(prisma));
  } catch (error) {
    return next(error);
  }
});

async function scheduledRound(id: string) {
  const round = await prisma.wifiLoyaltyRound.findUnique({ where: { id } });
  if (!round) return { error: [404, "Round not found."] as const };
  if (round.status !== "scheduled") return { error: [409, "This round has already been given out."] as const };
  return { round };
}

adminRouter.post("/loyalty/rounds/:id/remove", async (req, res, next) => {
  try {
    const { phone } = z.object({ phone: z.string().min(1) }).parse(req.body);
    const found = await scheduledRound(req.params.id);
    if (found.error) return res.status(found.error[0]).json({ error: found.error[1] });
    await prisma.wifiLoyaltyReward.deleteMany({ where: { roundId: found.round.id, customerPhone: phone, status: "scheduled" } });
    return sendData(res, { removed: true });
  } catch (error) {
    return next(error);
  }
});

adminRouter.post("/loyalty/rounds/:id/release", async (req, res, next) => {
  try {
    const found = await scheduledRound(req.params.id);
    if (found.error) return res.status(found.error[0]).json({ error: found.error[1] });
    return sendData(res, { released: await releaseLoyaltyRound(prisma, found.round) });
  } catch (error) {
    return next(error);
  }
});

adminRouter.delete("/loyalty/rounds/:id", async (req, res, next) => {
  try {
    const found = await scheduledRound(req.params.id);
    if (found.error) return res.status(found.error[0]).json({ error: found.error[1] });
    await prisma.wifiLoyaltyRound.delete({ where: { id: found.round.id } });
    return sendData(res, { deleted: true });
  } catch (error) {
    return next(error);
  }
});

adminRouter.get("/credits", async (_req, res, next) => {
  try {
    const credits = await prisma.wifiCredit.findMany({ orderBy: { createdAt: "desc" }, take: 100 });
    return sendData(res, credits);
  } catch (error) {
    return next(error);
  }
});

const grantCreditSchema = z.object({
  customerPhone: z.string().min(7),
  durationSeconds: z.coerce.number().int().positive(),
  reason: z.enum(CREDIT_REASONS),
  deviceMac: optionalText.nullable().optional(),
  planId: optionalText,
  sourceReference: z.string().trim().min(1).optional(),
  expiresInHours: z.coerce.number().int().positive().max(24 * 31).optional(),
  expiresInDays: z.coerce.number().int().positive().optional(),
  note: z.string().trim().min(1).max(500).optional(),
  // What the customer sees in their WiFi notifications (else the standard text).
  title: z.string().trim().min(1).max(80).optional(),
  message: z.string().trim().min(1).max(300).optional()
});

async function creditTemplatePlan(customerPhone: string, planId?: string) {
  if (planId) return prisma.wifiPlan.findUnique({ where: { id: planId } });

  const latestEntitlement = await prisma.wifiEntitlement.findFirst({
    where: { customerPhone },
    include: { plan: true },
    orderBy: { createdAt: "desc" }
  });
  if (latestEntitlement?.plan) return latestEntitlement.plan;

  const latestIntent = await prisma.wifiPaymentIntent.findFirst({
    where: { customerPhone },
    include: { plan: true },
    orderBy: { createdAt: "desc" }
  });
  if (latestIntent?.plan) return latestIntent.plan;

  return prisma.wifiPlan.findFirst({
    where: { enabled: true, priceKsh: { gt: 0 } },
    orderBy: [{ featured: "desc" }, { priceKsh: "asc" }, { durationSeconds: "asc" }, { name: "asc" }]
  });
}

adminRouter.post("/credits/grant", async (req, res, next) => {
  try {
    const data = grantCreditSchema.parse(req.body);
    const customerPhone = normalizeWifiUsername(data.customerPhone);
    const expiresAt = data.expiresInHours
      ? new Date(Date.now() + data.expiresInHours * 3600 * 1000)
      : data.expiresInDays
        ? new Date(Date.now() + data.expiresInDays * 86400 * 1000)
        : null;
    const plan = await creditTemplatePlan(customerPhone, data.planId);
    if (!plan) return res.status(400).json({ error: "No WiFi package exists to use as the credit template." });
    const credit = await grantWifiCredit(prisma, {
      customerPhone,
      deviceMac: normalizeDeviceMac(data.deviceMac),
      siteId: plan.siteId,
      planId: plan.id,
      durationSeconds: data.durationSeconds,
      rateLimit: plan.rateLimit,
      deviceLimit: plan.deviceLimit,
      reason: data.reason,
      sourceReference: data.sourceReference,
      expiresAt,
      createdBy: req.wifiAdminSession?.email ?? null,
      metadata: {
        ...(data.note ? { note: data.note } : {}),
        ...(data.title ? { title: data.title } : {}),
        ...(data.message ? { message: data.message } : {}),
        templatePlanName: plan.name
      }
    });
    const actor = adminActor(req);
    await prisma.wifiAuditEvent.create({
      data: { actorId: actor.id, actorName: actor.name, action: "credit.given", target: customerPhone, detail: { creditId: credit.id, hours: data.durationSeconds / 3600, title: data.title ?? null, message: data.message ?? null } }
    });
    const knownCustomer = await prisma.wifiPaymentIntent.count({ where: { customerPhone, status: "activated" } });
    return sendData(res, { ...credit, knownCustomer: knownCustomer > 0 });
  } catch (error) {
    return next(error);
  }
});

adminRouter.get("/credits/balance/:phone", async (req, res, next) => {
  try {
    const customerPhone = normalizeWifiUsername(req.params.phone);
    const seconds = await availableCreditSeconds(prisma, customerPhone);
    return sendData(res, { customerPhone, availableSeconds: seconds });
  } catch (error) {
    return next(error);
  }
});
