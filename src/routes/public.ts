import crypto from "node:crypto";
import { Router } from "express";
import { Prisma } from "@prisma/client";
import type { WifiCredit, WifiPaymentIntent, WifiPlan } from "@prisma/client";
import { z } from "zod";
import { config } from "../config.js";
import { prisma } from "../prisma.js";
import { MpesaThrottledError, formatDarajaMsisdn, getMpesaStatus, initiateWifiStkPush, isSuccessfulStkQuery, queryWifiStkPush, stkQueryKeepsWaiting, stkRetryWaitSeconds, STK_PROMPT_SETTLE_MS } from "../services/mpesa.js";
import { buildRadiusProjection, createRadiusSecret, normalizeDeviceMac, normalizeWifiUsername } from "../services/radiusProjection.js";
import { applyRadiusProjectionRows } from "../services/radiusSqlApply.js";
import { startPendingVoucher } from "../services/voucherIssuance.js";
import { cancelledPayload, creditLatePaidCancelled, isCancelledByCustomer } from "../services/doublePayments.js";
import { packageEndedMessage } from "../services/packageEnded.js";
import { PromoClaimError, assignHouseGrant, claimPromoGrant, getLivePromo, releaseMovedGrant } from "../services/promo.js";
import { accountFromToken } from "../services/account.js";
import { creditMessage, formatCreditDuration } from "../services/credits.js";
import { bodyFieldKey, clientRateLimit, ipKey } from "../middleware/rateLimitGuard.js";
import { ensureConnectCode, normalizeConnectCode } from "../services/connectCode.js";
import { forgetHotspotDeviceForUser, isCurrentHotspotHost, isHotspotDeviceSignedIn, kickHotspotDevice } from "../services/routeros.js";
import { signInEntitlementDevice } from "../services/deviceSignIn.js";
import { deviceCap, payingDeviceNeedsSlot, publicDevice } from "../services/deviceLedger.js";
import { MAX_DEVICES, addDeviceQuote, deviceOptions, devicePrice, maxDevicesFor } from "../services/devicePricing.js";
import { LOYALTY_REASON, PURCHASABLE_PLAN_WHERE, climbGap, monthStandings, nairobiMonthStart, tierForRank } from "../services/loyalty.js";
import { boostRateLimit, fasterRateLimit } from "../services/rateLimit.js";
import { PPPOE_FULL_RATE_DAYS, PPPOE_MAX_DAYS, PPPOE_MIN_DAYS, activatePppoePayment, pppoePhoneVariants, pppoePriceKsh, publicPppoeAccount } from "../services/pppoe.js";
import { createUniqueCaptynWifiUsername } from "../services/captynUsername.js";
import { enqueuePaymentActivation } from "../services/paymentActivationQueue.js";
import { confirmedPhoneForDevice, fetchHousingStanding, promoGateResult, type HousingStanding } from "../services/housingStanding.js";

export const publicRouter = Router();

const publicFreeAccessLimit = clientRateLimit({
  name: "wifi-public-free-access",
  windowMs: 15 * 60 * 1000,
  max: 20,
  key: ipKey,
  message: "Too many access attempts. Try again shortly."
});

const publicCredentialLinkLimit = clientRateLimit({
  name: "wifi-public-link-device",
  windowMs: 15 * 60 * 1000,
  max: 30,
  key: ipKey,
  message: "Too many reconnect attempts. Try again shortly."
});

// Credential lookup is additionally gated by a live MikroTik MAC/IP host
// match below; this throttle limits API work and repeated targeted attempts.
const publicDeviceLookupLimit = clientRateLimit({
  name: "wifi-public-device-lookup",
  windowMs: 15 * 60 * 1000,
  max: 30,
  key: ipKey,
  message: "Too many reconnect attempts. Try again shortly."
});

const publicDeviceListLimit = clientRateLimit({
  name: "wifi-public-device-list",
  windowMs: 15 * 60 * 1000,
  max: 30,
  key: ipKey,
  message: "Too many requests. Try again shortly."
});

const publicDeviceRemoveLimit = clientRateLimit({
  name: "wifi-public-device-remove",
  windowMs: 15 * 60 * 1000,
  max: 20,
  key: ipKey,
  message: "Too many requests. Try again shortly."
});

// Tight on purpose: a 6-character code is only safe against guessing while
// each IP gets a handful of tries.
const publicDeviceSignInLimit = clientRateLimit({
  name: "wifi-public-device-sign-in",
  windowMs: 15 * 60 * 1000,
  max: 30,
  key: ipKey,
  message: "Too many requests. Try again shortly."
});

const publicConnectCodeLimit = clientRateLimit({
  name: "wifi-public-connect-code",
  windowMs: 15 * 60 * 1000,
  max: 10,
  key: ipKey,
  message: "Too many code attempts. Try again shortly."
});

const publicReceiptLookupLimit = clientRateLimit({
  name: "wifi-public-receipt-lookup",
  windowMs: 15 * 60 * 1000,
  max: 10,
  key: (req) => `${ipKey(req)}:${bodyFieldKey("receipt")(req)}`,
  message: "Too many receipt lookups. Try again shortly."
});

const publicFunnelEventLimit = clientRateLimit({
  name: "wifi-public-funnel-event",
  windowMs: 60 * 1000,
  max: 600,
  key: ipKey,
  message: "Too many requests. Try again shortly."
});

const publicPaymentIpLimit = clientRateLimit({
  name: "wifi-public-payment",
  windowMs: 60 * 1000,
  max: 12,
  key: ipKey,
  message: "Too many payment attempts. Try again shortly."
});

const publicPromoClaimLimit = clientRateLimit({
  name: "wifi-public-promo-claim",
  windowMs: 15 * 60 * 1000,
  max: 20,
  key: ipKey,
  message: "Too many promo attempts. Try again shortly."
});

const publicCreditActivationLimit = clientRateLimit({
  name: "wifi-public-credit-activation",
  windowMs: 15 * 60 * 1000,
  max: 20,
  key: ipKey,
  message: "Too many credit activation attempts. Try again shortly."
});

// "captyn_housing"-sourced plans exist only to record housing-forwarded
// resident payments, and stay out of this list. "captyn_dynamic" plans are
// the traffic-priced rotating offer from DynamicPlanEngine -- purchasable
// like any admin-curated plan, just machine-managed.
const PUBLICLY_PURCHASABLE_SOURCES = ["captyn_admin", "captyn_dynamic"];

const stkRequestSchema = z.object({
  planId: z.string().min(1),
  accessType: z.enum(["hotspot", "pppoe"]).optional(),
  funnelSessionId: z.string().uuid().optional(),
  phone: z.string().min(7),
  deviceMac: z.string().trim().optional().nullable(),
  deviceCount: z.coerce.number().int().min(1).max(MAX_DEVICES).optional(),
  // Confirms adding this device to the number's running package after the
  // 409 "package_on_other_device" answer below.
  addToPackage: z.boolean().optional(),
  // The customer chose "Cancel it and pay again" on the 409
  // MPESA_PAYMENT_PENDING answer below.
  cancelPendingId: z.string().optional(),
  // PPPoE pay as you go: how many days (15 or more). Omitted = 30.
  days: z.coerce.number().int().min(PPPOE_MIN_DAYS).max(PPPOE_MAX_DAYS).optional()
});

const addDeviceStkSchema = z.object({
  username: z.string().trim().min(1),
  funnelSessionId: z.string().uuid().optional(),
  password: z.string().min(1),
  phone: z.string().min(7),
  deviceCount: z.coerce.number().int().min(2).max(MAX_DEVICES)
});

const freeAccessSchema = z.object({
  planId: z.string().min(1),
  funnelSessionId: z.string().uuid().optional(),
  deviceMac: z.string().trim().optional().nullable(),
  deviceIp: z.string().trim().optional().nullable()
});

const creditActivationSchema = z.object({
  username: z.string().trim().optional().nullable(),
  password: z.string().min(1).optional().nullable(),
  deviceMac: z.string().trim().optional().nullable(),
  deviceIp: z.string().trim().optional().nullable()
});

// The number behind a device that's on the network right now: the one that
// last paid by M-PESA from it, and only if the router confirms this MAC and
// IP are on its hotspot. Lets a customer whose package ended (so the phone
// forgot its login) still see and use credits on their number.
async function provenDevicePhone(deviceMacRaw: string | null | undefined, deviceIpRaw: string | null | undefined) {
  const mac = normalizeDeviceMac(deviceMacRaw ?? null);
  const ip = String(deviceIpRaw ?? "").trim();
  if (!mac || !ip) return null;
  if (!(await isCurrentHotspotHost(mac, ip))) return null;
  return confirmedPhoneForDevice(prisma, mac);
}

type CallbackMetadata = {
  Item?: Array<{ Name?: string; Value?: string | number }>;
};

type StkCallback = {
  MerchantRequestID?: string;
  CheckoutRequestID?: string;
  ResultCode?: number;
  ResultDesc?: string;
  CallbackMetadata?: CallbackMetadata;
};

function sourceReference() {
  return `wifi-${Date.now()}-${crypto.randomBytes(4).toString("hex")}`;
}

class PublicRouteError extends Error {
  constructor(
    public readonly statusCode: number,
    message: string
  ) { super(message); }
}

function freeAccessUsername(deviceMac: string | null) {
  const compactMac = deviceMac?.replace(/[^A-F0-9]/gi, "").toLowerCase();
  if (compactMac) return `free-${compactMac}`;
  return `free-${crypto.randomBytes(6).toString("hex")}`;
}

function toJsonSafe<T>(value: T): T {
  return JSON.parse(
    JSON.stringify(value, (_key, nestedValue) =>
      typeof nestedValue === "bigint" ? nestedValue.toString() : nestedValue
    )
  );
}

const MPESA_FAILURE_MESSAGES: Record<number, string> = {
  1: "Not enough M-PESA balance. Top up or pick a cheaper package.",
  17: "M-PESA is still busy with your last prompt. Wait a few seconds, then send it again.",
  1025: "M-PESA couldn't send the prompt. Send it again.",
  1032: "You cancelled the M-PESA prompt. Send it again when you're ready.",
  1037: "The M-PESA prompt didn't reach your phone. Check your network signal, then send it again.",
  1038: "No reply to the M-PESA prompt. Send it again and enter your PIN.",
  2001: "Wrong M-PESA PIN. Send it again and re-enter your PIN.",
  2035: "That number isn't registered for M-PESA. Use another number.",
  4999: "M-PESA is still busy with your last prompt. Wait a few seconds, then send it again.",
  9999: "M-PESA couldn't send the prompt. Send it again."
};

// Failures where the same prompt to the same number can simply be resent;
// the rest need a different package (balance) or a different number.
const MPESA_RESENDABLE_FAILURES = new Set([17, 1025, 1032, 1037, 1038, 2001, 4999, 9999]);

function mpesaFailureCode(rawPayload: unknown): number | null {
  if (!rawPayload || typeof rawPayload !== "object") return null;
  const callback = (rawPayload as { Body?: { stkCallback?: { ResultCode?: number } } }).Body?.stkCallback;
  if (!callback || callback.ResultCode === undefined || callback.ResultCode === null) return null;
  const code = Number(callback.ResultCode);
  return Number.isFinite(code) && code !== 0 ? code : null;
}

// Seconds until this phone can be sent another prompt (see stkRetryWaitSeconds).
// A payment from this phone M-PESA hasn't confirmed yet. Until it is settled,
// a new prompt isn't sent: the customer waits, or cancels it and pays again
// (see doublePayments.ts -- a cancelled payment that later turns out paid
// becomes a credit, never stacked time).
async function unconfirmedPayment(phone: string) {
  return prisma.wifiPaymentIntent.findFirst({
    where: {
      customerPhone: phone, provider: "mpesa", status: "pending_confirmation", providerReference: { not: null },
      createdAt: { gt: new Date(Date.now() - config.mpesa.pendingTimeoutSeconds * 1000) }
    },
    orderBy: { createdAt: "desc" },
    select: { id: true, amountKsh: true, createdAt: true, rawPayload: true }
  });
}
// null = go ahead; otherwise the response to send.
async function pendingPaymentGate(phone: string, cancelPendingId?: string): Promise<{ status: number; body: Record<string, unknown> } | null> {
  const pending = await unconfirmedPayment(phone);
  if (!pending) return null;
  if (cancelPendingId !== pending.id) {
    return {
      status: 409,
      body: {
        code: "MPESA_PAYMENT_PENDING",
        pendingPaymentId: pending.id,
        error: `Your KSh ${pending.amountKsh} payment from ${Math.max(1, Math.round((Date.now() - pending.createdAt.getTime()) / 60000))} min ago is still being confirmed by M-PESA. Wait for it, or cancel it and pay again.`
      }
    };
  }
  await prisma.wifiPaymentIntent.updateMany({
    where: { id: pending.id, status: "pending_confirmation" },
    data: { status: "failed", rawPayload: cancelledPayload(pending.rawPayload) }
  });
  // The cancelled prompt may still be open on the phone: the usual wait.
  const wait = Math.ceil((pending.createdAt.getTime() + STK_PROMPT_SETTLE_MS - Date.now()) / 1000);
  return wait > 0 ? { status: 429, body: promptSettlingBody(wait) } : null;
}

async function promptSettlingSeconds(phone: string) {
  const last = await prisma.wifiPaymentIntent.findFirst({
    where: { customerPhone: phone, provider: "mpesa", createdAt: { gt: new Date(Date.now() - STK_PROMPT_SETTLE_MS) } },
    orderBy: { createdAt: "desc" },
    select: { createdAt: true, status: true, rawPayload: true }
  });
  return last ? stkRetryWaitSeconds({ createdAt: last.createdAt, status: last.status, code: mpesaFailureCode(last.rawPayload) }) : 0;
}
function promptSettlingBody(seconds: number) {
  return {
    error: `Close the M-PESA pop-up on your phone if it's still open. You can send the prompt again in ${seconds} seconds.`,
    code: "MPESA_PROMPT_SETTLING",
    retryAfterSeconds: seconds
  };
}

function mpesaFailureReason(rawPayload: unknown): string | null {
  const code = mpesaFailureCode(rawPayload);
  if (code === null) return null;
  const callback = (rawPayload as { Body?: { stkCallback?: { ResultDesc?: string } } }).Body?.stkCallback;
  return MPESA_FAILURE_MESSAGES[code] ?? callback?.ResultDesc ?? "Payment did not complete.";
}

// A payment that timed out without any M-PESA result is resendable too.
function mpesaFailureResendable(rawPayload: unknown): boolean {
  const code = mpesaFailureCode(rawPayload);
  return code === null || MPESA_RESENDABLE_FAILURES.has(code);
}

// Sums the frozen package time actually restored to this entitlement (see
// outageCredit.ts's resumePausedEntitlements), so the portal can tell a
// customer how much package time was preserved —
// on top of whatever's currently paused (outagePausedAt on the entitlement
// itself), which hasn't been credited yet since it hasn't resumed.
async function sumOutageCreditSeconds(entitlementId: string): Promise<number> {
  const result = await prisma.wifiOutageCredit.aggregate({
    where: { entitlementId },
    _sum: { remainingSeconds: true }
  });
  return result._sum.remainingSeconds ?? 0;
}

async function publicEntitlement(entitlement: {
  id: string;
  planId: string;
  username: string;
  cleartextSecret: string;
  startsAt: Date;
  expiresAt: Date;
  deviceLimit: number;
  rateLimit: string | null;
  outagePausedAt: Date | null;
  packageUpgradedAt?: Date | null;
}) {
  const [totalCreditedSeconds, devices] = await Promise.all([
    sumOutageCreditSeconds(entitlement.id),
    prisma.wifiEntitlementDevice.findMany({ where: { entitlementId: entitlement.id }, orderBy: { addedAt: "asc" } })
  ]);
  return {
    planId: entitlement.planId,
    packageUpgradedAt: "packageUpgradedAt" in entitlement ? entitlement.packageUpgradedAt : null,
    username: entitlement.username,
    password: entitlement.cleartextSecret,
    // startsAt lets the portal draw time left as a share of the package.
    startsAt: entitlement.startsAt,
    expiresAt: entitlement.expiresAt,
    deviceLimit: entitlement.deviceLimit,
    deviceCap: deviceCap(entitlement),
    rateLimit: entitlement.rateLimit,
    pausedSince: entitlement.outagePausedAt,
    totalCreditedSeconds,
    deviceCount: devices.length,
    devices: devices.map(publicDevice)
  };
}

// Re-validates ownership of a shared username/password pair the same way
// link-device/remove-device already did inline before this was factored
// out -- these device-management endpoints all need the identical check.
async function authenticateEntitlementOwner(username: string, password: string) {
  const entitlement = await prisma.wifiEntitlement.findFirst({
    where: { username, ...activeAccessWhere(new Date()) },
    orderBy: { createdAt: "desc" }
  });
  if (!entitlement || entitlement.cleartextSecret !== password) return null;
  return entitlement;
}

// An entitlement paused for outage credit (see outageCredit.ts) or paused
// for a promo (see promo.ts) keeps its pre-pause expiresAt until it's
// resumed -- crediting/restoring only happens then, not before -- so a
// customer paused longer than their remaining balance would otherwise look
// expired here well before the backend has actually given up on them.
// Either pause flag being set means the clock is frozen, regardless of how
// stale expiresAt has become.
function activeAccessWhere(now: Date): Prisma.WifiEntitlementWhereInput {
  return {
    status: "active",
    OR: [{ expiresAt: { gt: now } }, { outagePausedAt: { not: null } }, { promoPausedAt: { not: null } }]
  };
}

function activeCreditWhere(now: Date): Prisma.WifiCreditWhereInput {
  return { consumedAt: null, OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] };
}

function creditActivationBody(credit: WifiCredit): string {
  const custom = creditMessage(credit.metadata, "message");
  if (custom) return custom;
  const expiryHint = credit.expiresAt ? ` Activate within ${formatCreditDuration(Math.max(0, Math.round((credit.expiresAt.getTime() - Date.now()) / 1000)))}.` : "";
  if (credit.reason === "LOYALTY_REWARD") return `Thanks for being a regular: ${formatCreditDuration(credit.durationSeconds)} free. Tap Activate when you want it to start.${expiryHint}`;
  return `${formatCreditDuration(credit.durationSeconds)} of free WiFi is ready. Tap Activate when you want it to start.${expiryHint}`;
}

function publicCreditNotification(credit: WifiCredit, now = new Date()) {
  const available = !credit.consumedAt && (!credit.expiresAt || credit.expiresAt > now);
  return {
    id: `credit-${credit.id}`,
    type: "credit_available",
    title: creditMessage(credit.metadata, "title") ?? (credit.reason === "LOYALTY_REWARD" || credit.reason === "HOUSING_LINK_REWARD" || credit.reason === "SELLER_REWARD" ? "Free WiFi, on us" : "Free internet waiting"),
    body: creditActivationBody(credit),
    readAt: null,
    createdAt: credit.createdAt,
    data: { creditId: credit.id, durationSeconds: credit.durationSeconds, reason: credit.reason, expiresAt: credit.expiresAt, deviceMac: credit.deviceMac, consumedAt: credit.consumedAt, activatable: available }
  };
}

async function findCurrentEntitlementForUsername(username: string, at = new Date()) {
  const active = await prisma.wifiEntitlement.findFirst({
    where: { username, ...activeAccessWhere(at) },
    orderBy: { expiresAt: "desc" }
  });
  if (active) return active;

  return prisma.wifiEntitlement.findFirst({
    where: { username },
    orderBy: { expiresAt: "desc" }
  });
}

async function findCurrentEntitlementForPhone(customerPhone: string, at = new Date()) {
  const active = await prisma.wifiEntitlement.findFirst({
    where: { customerPhone, ...activeAccessWhere(at) },
    orderBy: { expiresAt: "desc" }
  });
  if (active) return active;
  return prisma.wifiEntitlement.findFirst({ where: { customerPhone }, orderBy: { expiresAt: "desc" } });
}

function metadataValue(metadata: CallbackMetadata | undefined, name: string) {
  const item = metadata?.Item?.find((entry) => entry.Name === name);
  return item?.Value;
}

function metadataNumber(metadata: CallbackMetadata | undefined, name: string) {
  const value = metadataValue(metadata, name);
  const numberValue = Number(value);
  return Number.isFinite(numberValue) ? numberValue : null;
}

function readStkCallback(body: unknown): StkCallback | null {
  if (!body || typeof body !== "object") return null;
  const record = body as { Body?: { stkCallback?: StkCallback } };
  return record.Body?.stkCallback ?? null;
}

function rawPayloadMerchantRequestId(rawPayload: unknown) {
  if (!rawPayload || typeof rawPayload !== "object" || Array.isArray(rawPayload)) return null;
  const value = (rawPayload as { MerchantRequestID?: unknown }).MerchantRequestID;
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

// M-PESA's own callback already said how the prompt ended (cancelled, wrong
// PIN, no balance, short payment); asking STK Query again can't change that.
function isCallbackSettledFailure(rawPayload: unknown): boolean {
  if (isCallbackAwaitingMpesaVerification(rawPayload)) return false;
  if ((rawPayload as { source?: unknown } | null)?.source === "stk-query") return false;
  const resultCode = readStkCallback(rawPayload)?.ResultCode;
  return resultCode !== undefined && resultCode !== null && String(resultCode) !== "";
}

function isCallbackAwaitingMpesaVerification(rawPayload: unknown): boolean {
  return Boolean(
    rawPayload &&
      typeof rawPayload === "object" &&
      !Array.isArray(rawPayload) &&
      (rawPayload as Record<string, unknown>)._callbackVerificationPending === true
  );
}

// The receipt code in a success callback that is still waiting for its STK
// query check. The query answer has no receipt, so a payment the reconciler
// confirmed used to end up with none, and "Already paid? Restore" told the
// customer their real code had no payment (6 Dec 2026).
function pendingCallbackReceipt(rawPayload: unknown): string | null {
  if (!isCallbackAwaitingMpesaVerification(rawPayload)) return null;
  const callback = readStkCallback((rawPayload as Record<string, unknown>)._callbackPayload);
  const receipt = metadataValue(callback?.CallbackMetadata, "MpesaReceiptNumber");
  return typeof receipt === "string" && receipt.trim() ? receipt.trim().toUpperCase() : null;
}

function callbackVerificationPendingPayload(existingPayload: unknown, callbackPayload: unknown, reason: string): Prisma.InputJsonValue {
  const existing =
    existingPayload && typeof existingPayload === "object" && !Array.isArray(existingPayload)
      ? (existingPayload as Record<string, Prisma.InputJsonValue>)
      : {};
  const callback = readStkCallback(callbackPayload);
  return {
    ...existing,
    ...(typeof existing.MerchantRequestID === "string"
      ? {}
      : callback?.MerchantRequestID
        ? { MerchantRequestID: callback.MerchantRequestID }
        : {}),
    _callbackVerificationPending: true,
    _callbackReceivedAt: new Date().toISOString(),
    _callbackVerificationReason: reason,
    _callbackPayload: callbackPayload as Prisma.InputJsonValue
  } as Prisma.InputJsonValue;
}

// Raises the target package's device limit and re-applies its RADIUS rows
// (Simultaneous-Use) so the extra device can sign in straight away.
async function applyAddDevicePayment(tx: Prisma.TransactionClient, paymentIntent: WifiPaymentIntent & { site: unknown; plan: WifiPlan }, now: Date) {
  const target = await tx.wifiEntitlement.findUnique({
    where: { id: paymentIntent.targetEntitlementId as string },
    include: { projection: true }
  });
  if (!target || target.packageUpgradedAt) throw new PublicRouteError(409, "This package has already been upgraded for the current term.");

  const deviceLimit = Math.max(target.deviceLimit, paymentIntent.deviceCount ?? target.deviceLimit);
  const claimed = await tx.wifiEntitlement.updateMany({ where: { id: target.id, packageUpgradedAt: null, status: "active", expiresAt: { gt: now } }, data: { deviceLimit, packageUpgradedAt: now } });
  if (claimed.count !== 1) throw new PublicRouteError(409, "This package has already been upgraded for the current term.");
  const entitlement = await tx.wifiEntitlement.findUniqueOrThrow({ where: { id: target.id } });
  const projection = buildRadiusProjection({
    entitlementId: entitlement.id,
    phone: entitlement.customerPhone,
    username: entitlement.username,
    password: entitlement.cleartextSecret,
    deviceMac: entitlement.deviceMac,
    expiresAt: entitlement.expiresAt,
    durationSeconds: Math.max(60, Math.round((entitlement.expiresAt.getTime() - now.getTime()) / 1000)),
    rateLimit: entitlement.rateLimit,
    deviceLimit
  });
  await applyRadiusProjectionRows(tx, projection.username, projection.checkItems, projection.replyItems);
  const radiusProjection = target.projection
    ? await tx.wifiRadiusProjection.update({
        where: { id: target.projection.id },
        data: { checkItems: projection.checkItems, replyItems: projection.replyItems, status: "applied", appliedAt: now, lastError: null }
      })
    : await tx.wifiRadiusProjection.create({
        data: { entitlementId: entitlement.id, username: projection.username, checkItems: projection.checkItems, replyItems: projection.replyItems, status: "applied", appliedAt: now }
      });
  const updatedIntent = await tx.wifiPaymentIntent.update({
    where: { id: paymentIntent.id },
    data: { status: "activated", confirmedAt: now },
    include: { site: true, plan: true }
  });
  return { intent: updatedIntent, entitlement, projection: radiusProjection, alreadyProcessed: false, extended: true };
}

// Apply one paid package-tier upgrade for this entitlement's current paid term.
async function applyPackageUpgrade(tx: Prisma.TransactionClient, paymentIntent: WifiPaymentIntent & { site: unknown; plan: WifiPlan }, now: Date) {
  const target = await tx.wifiEntitlement.findUnique({ where: { id: paymentIntent.targetEntitlementId as string }, include: { projection: true, plan: true } });
  if (!target || target.status !== "active" || target.expiresAt <= now || target.packageUpgradedAt) throw new PublicRouteError(409, "This package can no longer be upgraded.");
  const upgradedDeviceCount = paymentIntent.deviceCount ?? paymentIntent.plan.deviceLimit;
  const currentFullPrice = devicePrice(target.plan, target.deviceLimit);
  const upgradedFullPrice = devicePrice(paymentIntent.plan, upgradedDeviceCount);
  if (target.plan.durationSeconds !== paymentIntent.plan.durationSeconds || upgradedDeviceCount <= target.deviceLimit || upgradedDeviceCount > maxDevicesFor(paymentIntent.plan) || upgradedFullPrice <= currentFullPrice) {
    throw new PublicRouteError(409, "Choose a higher-priced package or device count with the same duration.");
  }
  const claimed = await tx.wifiEntitlement.updateMany({ where: { id: target.id, packageUpgradedAt: null, status: "active", expiresAt: { gt: now } }, data: { packageUpgradedAt: now, planId: paymentIntent.planId, deviceLimit: upgradedDeviceCount, rateLimit: paymentIntent.plan.rateLimit } });
  if (claimed.count !== 1) throw new PublicRouteError(409, "This package has already been upgraded.");
  const entitlement = await tx.wifiEntitlement.findUniqueOrThrow({ where: { id: target.id } });
  const projection = buildRadiusProjection({ entitlementId: target.id, phone: target.customerPhone, username: target.username, password: target.cleartextSecret, deviceMac: target.deviceMac, expiresAt: target.expiresAt, durationSeconds: Math.max(60, Math.round((target.expiresAt.getTime() - now.getTime()) / 1000)), rateLimit: entitlement.rateLimit, deviceLimit: entitlement.deviceLimit });
  await applyRadiusProjectionRows(tx, projection.username, projection.checkItems, projection.replyItems);
  const radiusProjection = target.projection
    ? await tx.wifiRadiusProjection.update({ where: { id: target.projection.id }, data: { checkItems: projection.checkItems, replyItems: projection.replyItems, status: "applied", appliedAt: now, lastError: null } })
    : await tx.wifiRadiusProjection.create({ data: { entitlementId: target.id, username: projection.username, checkItems: projection.checkItems, replyItems: projection.replyItems, status: "applied", appliedAt: now } });
  const updatedIntent = await tx.wifiPaymentIntent.update({ where: { id: paymentIntent.id }, data: { status: "activated", confirmedAt: now }, include: { site: true, plan: true } });
  return { intent: updatedIntent, entitlement, projection: radiusProjection, alreadyProcessed: false, extended: true };
}

// Marks the reward card a payment redeems as used and returns its bonus.
// Only the first payment to land claims it, so a retried prompt can't
// double the bonus.
async function claimRewardBoost(tx: Prisma.TransactionClient, paymentIntent: WifiPaymentIntent, at: Date) {
  const none = { bonusSeconds: 0, speedBoostPct: 0 };
  if (!paymentIntent.loyaltyRewardId) return none;
  const claimed = await tx.wifiLoyaltyReward.updateMany({
    where: { id: paymentIntent.loyaltyRewardId, status: "available" },
    data: { status: "claimed", choice: paymentIntent.planId, claimedAt: at, paymentIntentId: paymentIntent.id }
  });
  if (!claimed.count) return none;
  const reward = await tx.wifiLoyaltyReward.findUnique({ where: { id: paymentIntent.loyaltyRewardId } });
  return reward ? { bonusSeconds: reward.bonusSeconds, speedBoostPct: reward.speedBoostPct } : none;
}

async function activatePaymentIntent(intent: WifiPaymentIntent, confirmedAt = new Date()) {
  return prisma.$transaction(async (tx) => {
    // Callback delivery and the pending-payment reconciler can activate the
    // same intent concurrently. Lock the intent first so retries become
    // idempotent even for top-ups/upgrades that do not create a new linked
    // entitlement. Then serialize different purchases for the same phone so
    // two renewals cannot both calculate expiry from the same old endpoint.
    await tx.$queryRaw(Prisma.sql`SELECT pg_advisory_xact_lock(hashtext(${`wifi-payment:${intent.id}`}))::text`);
    const paymentIntent = await tx.wifiPaymentIntent.findUnique({
      where: { id: intent.id },
      include: { site: true, plan: true, entitlement: { include: { projection: true } } }
    });
    if (!paymentIntent) throw new Error("Payment intent not found");
    if (paymentIntent.accessType === "pppoe") {
      return activatePppoePayment(tx, paymentIntent, confirmedAt);
    }

    await tx.$queryRaw(Prisma.sql`SELECT pg_advisory_xact_lock(hashtext(${`wifi-hotspot:${paymentIntent.customerPhone}`}))::text`);

    // For an extension, package upgrade, or add-device purchase, the payment
    // intent is intentionally not linked as WifiEntitlement.paymentIntentId.
    // Its activated status is therefore the idempotency marker after acquiring
    // the intent lock above.
    if (paymentIntent.status === "activated") {
      return {
        intent: paymentIntent,
        entitlement: paymentIntent.entitlement,
        projection: paymentIntent.entitlement?.projection ?? null,
        alreadyProcessed: true,
        extended: false
      };
    }
    if (paymentIntent.entitlement) {
      const updatedIntent = await tx.wifiPaymentIntent.update({
        where: { id: paymentIntent.id },
        data: { status: "activated", confirmedAt: paymentIntent.confirmedAt ?? confirmedAt },
        include: { site: true, plan: true }
      });
      return {
        intent: updatedIntent,
        entitlement: paymentIntent.entitlement,
        projection: paymentIntent.entitlement.projection,
        alreadyProcessed: true,
        extended: false
      };
    }

    const startsAt = confirmedAt;

    if (paymentIntent.purpose === "package_upgrade" && paymentIntent.targetEntitlementId) {
      return applyPackageUpgrade(tx, paymentIntent, startsAt);
    }
    if (paymentIntent.purpose === "add_device" && paymentIntent.targetEntitlementId) {
      return applyAddDevicePayment(tx, paymentIntent, startsAt);
    }

    // Phone remains the billing key; RADIUS usernames are separate customer
    // credentials. Extend an existing entitlement for this phone in place.
    const existingActive = await tx.wifiEntitlement.findFirst({
      where: { customerPhone: paymentIntent.customerPhone, ...activeAccessWhere(startsAt) },
      include: { projection: true },
      orderBy: { expiresAt: "desc" }
    });

    // A weekly reward card paid for here adds its bonus time and speed.
    const boost = await claimRewardBoost(tx, paymentIntent, startsAt);

    if (existingActive) {
      // Extending only ever adds time — it must never touch the plan/rate
      // limit/device limit the customer already has. A cheap top-up (e.g. a
      // 30-minute Flash pass) bought while a longer, better-tier entitlement
      // (e.g. a Weekly pass) is still active must not downgrade that
      // customer's speed or device limit to the top-up's tier.
      // Paused entitlements can have a stale expiresAt while their clock is
      // frozen. A paid top-up must start from now in that case, otherwise the
      // customer only gets "old expiry + package duration" instead of the
      // full package they just paid for.
      const extensionBase = existingActive.expiresAt > startsAt ? existingActive.expiresAt : startsAt;
      const extendedExpiresAt = new Date(extensionBase.getTime() + (paymentIntent.plan.durationSeconds + boost.bonusSeconds) * 1000);
      // A reward's boosted speed only ever raises the package's speed.
      const boostedRate = boost.speedBoostPct ? fasterRateLimit(existingActive.rateLimit, boostRateLimit(paymentIntent.plan.rateLimit, boost.speedBoostPct)) : existingActive.rateLimit;
      const extendedEntitlement = await tx.wifiEntitlement.update({
        where: { id: existingActive.id },
        // A fresh payment reactivates RADIUS right now (below), so an
        // outage pause on this entitlement is moot -- clear it here rather
        // than leaving it for the outage sweep to later re-credit and
        // re-apply a projection this payment has already superseded.
        data: { expiresAt: extendedExpiresAt, rateLimit: boostedRate, outagePausedAt: null, outagePauseCause: null, packageUpgradedAt: null }
      });
      const extendedProjection = buildRadiusProjection({
        entitlementId: extendedEntitlement.id,
        phone: paymentIntent.customerPhone,
        username: extendedEntitlement.username,
        password: extendedEntitlement.cleartextSecret,
        deviceMac: extendedEntitlement.deviceMac,
        expiresAt: extendedExpiresAt,
        durationSeconds: Math.max(60, Math.round((extendedExpiresAt.getTime() - startsAt.getTime()) / 1000)),
        rateLimit: extendedEntitlement.rateLimit,
        deviceLimit: existingActive.deviceLimit
      });

      // Apply synchronously (see voucherIssuance.ts for why) — auto-connect
      // fires ~1.5s after payment confirmation, well inside the async
      // worker's poll gap.
      await applyRadiusProjectionRows(tx, extendedProjection.username, extendedProjection.checkItems, extendedProjection.replyItems);
      const radiusProjection = existingActive.projection
        ? await tx.wifiRadiusProjection.update({
            where: { id: existingActive.projection.id },
            data: {
              checkItems: extendedProjection.checkItems,
              replyItems: extendedProjection.replyItems,
              status: "applied",
              appliedAt: startsAt,
              lastError: null
            }
          })
        : await tx.wifiRadiusProjection.create({
            data: {
              entitlementId: extendedEntitlement.id,
              username: extendedProjection.username,
              checkItems: extendedProjection.checkItems,
              replyItems: extendedProjection.replyItems,
              status: "applied",
              appliedAt: startsAt
            }
          });

      // A top-up names the package it extended, so payment status and Trace
      // link it directly instead of guessing by phone number.
      const updatedIntent = await tx.wifiPaymentIntent.update({
        where: { id: paymentIntent.id },
        data: { status: "activated", confirmedAt: startsAt, targetEntitlementId: existingActive.id },
        include: { site: true, plan: true }
      });

      return { intent: updatedIntent, entitlement: extendedEntitlement, projection: radiusProjection, alreadyProcessed: false, extended: true };
    }

    const durationSeconds = paymentIntent.plan.durationSeconds + boost.bonusSeconds;
    const rateLimit = boost.speedBoostPct ? boostRateLimit(paymentIntent.plan.rateLimit, boost.speedBoostPct) : paymentIntent.plan.rateLimit;
    const expiresAt = new Date(startsAt.getTime() + durationSeconds * 1000);
    const password = createRadiusSecret();

    const username = await createUniqueCaptynWifiUsername(tx);
    const entitlement = await tx.wifiEntitlement.create({
      data: {
        siteId: paymentIntent.siteId,
        planId: paymentIntent.planId,
        paymentIntentId: paymentIntent.id,
        customerPhone: paymentIntent.customerPhone,
        username,
        cleartextSecret: password,
        deviceMac: paymentIntent.deviceMac,
        status: "active",
        startsAt,
        expiresAt,
        deviceLimit: paymentIntent.deviceCount ?? paymentIntent.plan.deviceLimit,
        rateLimit,
        acctInterimSeconds: config.defaultAcctInterimSeconds
      }
    });
    const projection = buildRadiusProjection({
      entitlementId: entitlement.id,
      phone: paymentIntent.customerPhone,
      username,
      password,
      deviceMac: paymentIntent.deviceMac,
      expiresAt,
      durationSeconds,
      rateLimit,
      deviceLimit: entitlement.deviceLimit
    });

    // Apply synchronously — see voucherIssuance.ts for why (auto-connect
    // fires seconds after payment confirmation, inside the worker's poll gap).
    await applyRadiusProjectionRows(tx, projection.username, projection.checkItems, projection.replyItems);
    const radiusProjection = await tx.wifiRadiusProjection.create({
      data: {
        entitlementId: entitlement.id,
        username: projection.username,
        checkItems: projection.checkItems,
        replyItems: projection.replyItems,
        status: "applied",
        appliedAt: startsAt
      }
    });

    const updatedIntent = await tx.wifiPaymentIntent.update({
      where: { id: paymentIntent.id },
      data: { status: "activated", confirmedAt: startsAt },
      include: { site: true, plan: true }
    });

    return { intent: updatedIntent, entitlement, projection: radiusProjection, alreadyProcessed: false, extended: false };
  });
}

async function activateFreePlan(plan: WifiPlan, deviceMac: string | null, funnelSessionId?: string) {
  const startsAt = new Date();
  const username = freeAccessUsername(deviceMac);
  const sourceRef = sourceReference();

  return prisma.$transaction(async (tx) => {
    // "CAPTYN Welcome" is meant to be a one-time-ever welcome offer per
    // device, not a daily freebie -- so this blocks on *any* prior claim
    // for this device, active or long expired, not just a currently-active
    // one. Checked inside the transaction (not in the route handler) so two
    // near-simultaneous claims from the same device -- e.g. a retried
    // request -- can't both slip through before either commits.
    const priorFreeClaim = await tx.wifiEntitlement.findFirst({
      where: { username },
      orderBy: { expiresAt: "desc" }
    });
    if (priorFreeClaim) {
      return { blocked: true as const, existingActive: priorFreeClaim };
    }

    const intent = await tx.wifiPaymentIntent.create({
      data: {
        siteId: plan.siteId,
        planId: plan.id,
        source: "captyn_wifi_free",
        sourceReference: sourceRef,
        customerPhone: username,
        deviceMac,
        amountKsh: 0,
        funnelSessionId,
        provider: "free",
        status: "activated",
        confirmedAt: startsAt
      }
    });

    const expiresAt = new Date(startsAt.getTime() + plan.durationSeconds * 1000);
    const password = createRadiusSecret();
    const entitlement = await tx.wifiEntitlement.create({
      data: {
        siteId: plan.siteId,
        planId: plan.id,
        paymentIntentId: intent.id,
        customerPhone: username,
        username,
        cleartextSecret: password,
        deviceMac,
        status: "active",
        startsAt,
        expiresAt,
        deviceLimit: plan.deviceLimit,
        rateLimit: plan.rateLimit,
        acctInterimSeconds: config.defaultAcctInterimSeconds
      }
    });

    const projection = buildRadiusProjection({
      entitlementId: entitlement.id,
      phone: username,
      username,
      password,
      deviceMac,
      expiresAt,
      durationSeconds: plan.durationSeconds,
      rateLimit: plan.rateLimit,
      deviceLimit: plan.deviceLimit
    });

    await applyRadiusProjectionRows(tx, projection.username, projection.checkItems, projection.replyItems);
    const radiusProjection = await tx.wifiRadiusProjection.create({
      data: {
        entitlementId: entitlement.id,
        username: projection.username,
        checkItems: projection.checkItems,
        replyItems: projection.replyItems,
        status: "applied",
        appliedAt: startsAt
      }
    });

    return { blocked: false as const, intent, entitlement, projection: radiusProjection, extended: false };
  });
}

async function resolveCreditPlan(tx: Prisma.TransactionClient, credit: WifiCredit) {
  if (credit.planId) {
    const plan = await tx.wifiPlan.findUnique({ where: { id: credit.planId } });
    if (plan) return plan;
  }

  const latestEntitlement = await tx.wifiEntitlement.findFirst({
    where: { customerPhone: credit.customerPhone },
    include: { plan: true },
    orderBy: { createdAt: "desc" }
  });
  if (latestEntitlement?.plan) return latestEntitlement.plan;

  const latestIntent = await tx.wifiPaymentIntent.findFirst({
    where: { customerPhone: credit.customerPhone },
    include: { plan: true },
    orderBy: { createdAt: "desc" }
  });
  if (latestIntent?.plan) return latestIntent.plan;

  const fallback = await tx.wifiPlan.findFirst({
    where: { ...(credit.siteId ? { siteId: credit.siteId } : {}), enabled: true },
    orderBy: [{ featured: "desc" }, { priceKsh: "asc" }, { durationSeconds: "asc" }, { name: "asc" }]
  });
  if (fallback) return fallback;
  throw new PublicRouteError(500, "No WiFi package template is available for this credit.");
}

async function activateWifiCredit(creditId: string, input: z.infer<typeof creditActivationSchema>, accountPhone: string | null = null) {
  const requestedUsername = input.username?.trim() || null;
  const requestedPassword = input.password || null;
  const requestedDeviceMac = normalizeDeviceMac(input.deviceMac);
  const startsAt = new Date();

  return prisma.$transaction(async (tx) => {
    const credit = await tx.wifiCredit.findUnique({ where: { id: creditId } });
    if (!credit) throw new PublicRouteError(404, "Credit not found.");
    if (credit.consumedAt) throw new PublicRouteError(409, "This credit has already been used.");
    if (credit.expiresAt && credit.expiresAt <= startsAt) throw new PublicRouteError(410, "This credit has expired.");

    // Phone numbers and credit UUIDs are identifiers, not proof of ownership.
    // Verify the WiFi secret for every credit, including MAC-bound grants.
    const owner = requestedUsername && requestedPassword
      ? await tx.wifiEntitlement.findFirst({
          where: { username: requestedUsername, customerPhone: credit.customerPhone },
          orderBy: { createdAt: "desc" }
        })
      : null;
    // A phone confirmed by SMS in My WiFi also proves ownership.
    const accountMatches = Boolean(owner && owner.cleartextSecret === requestedPassword) || accountPhone === credit.customerPhone;
    const deviceMatches = requestedDeviceMac !== null && credit.deviceMac !== null && requestedDeviceMac === credit.deviceMac;
    if (credit.deviceMac) {
      if (!deviceMatches) throw new PublicRouteError(403, "This credit was issued for another device. Reopen CAPTYN WiFi from the credited device.");
    }
    if (!accountMatches) {
      throw new PublicRouteError(403, "Sign in with the WiFi username and password for the account that received this credit.");
    }

    const claimed = await tx.wifiCredit.updateMany({
      where: { id: credit.id, ...activeCreditWhere(startsAt) },
      data: { consumedAt: startsAt }
    });
    if (claimed.count !== 1) throw new PublicRouteError(409, "This credit is no longer available.");

    const plan = await resolveCreditPlan(tx, credit);
    const planId = credit.planId ?? plan.id;
    const siteId = credit.siteId ?? plan.siteId;
    const activationDeviceMac = credit.deviceMac ?? requestedDeviceMac;
    const rateLimit = credit.rateLimit ?? plan.rateLimit;
    const deviceLimit = credit.deviceLimit ?? plan.deviceLimit;
    const rawPayloadBase = {
      creditId: credit.id,
      creditSourceReference: credit.sourceReference,
      reason: credit.reason,
      durationSeconds: credit.durationSeconds,
      activatedAt: startsAt.toISOString()
    };

    const intent = await tx.wifiPaymentIntent.create({
      data: {
        siteId,
        planId,
        source: "captyn_wifi_credit",
        sourceReference: `credit-${credit.id}`,
        customerPhone: credit.customerPhone,
        deviceMac: activationDeviceMac,
        amountKsh: 0,
        provider: "credit",
        providerReference: credit.id,
        status: "activated",
        confirmedAt: startsAt,
        rawPayload: rawPayloadBase as Prisma.InputJsonValue
      }
    });

    const existingActive = await tx.wifiEntitlement.findFirst({
      where: { customerPhone: credit.customerPhone, ...activeAccessWhere(startsAt) },
      include: { projection: true },
      orderBy: { expiresAt: "desc" }
    });

    if (existingActive) {
      const extensionBase = existingActive.expiresAt > startsAt ? existingActive.expiresAt : startsAt;
      const extendedExpiresAt = new Date(extensionBase.getTime() + credit.durationSeconds * 1000);
      const extendedEntitlement = await tx.wifiEntitlement.update({
        where: { id: existingActive.id },
        data: {
          expiresAt: extendedExpiresAt,
          outagePausedAt: null,
          outagePauseCause: null,
          ...(activationDeviceMac ? { deviceMac: activationDeviceMac } : {})
        }
      });
      const extendedProjection = buildRadiusProjection({
        entitlementId: extendedEntitlement.id,
        phone: credit.customerPhone,
        username: extendedEntitlement.username,
        password: extendedEntitlement.cleartextSecret,
        deviceMac: activationDeviceMac ?? extendedEntitlement.deviceMac,
        expiresAt: extendedExpiresAt,
        durationSeconds: Math.max(60, Math.round((extendedExpiresAt.getTime() - startsAt.getTime()) / 1000)),
        rateLimit: existingActive.rateLimit,
        deviceLimit: existingActive.deviceLimit
      });

      await applyRadiusProjectionRows(tx, extendedProjection.username, extendedProjection.checkItems, extendedProjection.replyItems);
      const radiusProjection = existingActive.projection
        ? await tx.wifiRadiusProjection.update({
            where: { id: existingActive.projection.id },
            data: { checkItems: extendedProjection.checkItems, replyItems: extendedProjection.replyItems, status: "applied", appliedAt: startsAt, lastError: null }
          })
        : await tx.wifiRadiusProjection.create({
            data: { entitlementId: extendedEntitlement.id, username: extendedProjection.username, checkItems: extendedProjection.checkItems, replyItems: extendedProjection.replyItems, status: "applied", appliedAt: startsAt }
          });

      await tx.wifiCredit.update({ where: { id: credit.id }, data: { consumedEntitlementId: extendedEntitlement.id } });
      await tx.wifiPaymentIntent.update({ where: { id: intent.id }, data: { rawPayload: { ...rawPayloadBase, entitlementId: extendedEntitlement.id, extended: true } as Prisma.InputJsonValue } });
      await tx.wifiNotification.updateMany({ where: { customerPhone: credit.customerPhone, type: "credit_granted", data: { path: ["creditId"], equals: credit.id } }, data: { readAt: startsAt } });
      return { intent, entitlement: extendedEntitlement, projection: radiusProjection, extended: true };
    }

    const expiresAt = new Date(startsAt.getTime() + credit.durationSeconds * 1000);
    const password = createRadiusSecret();
    const accountUsername = await createUniqueCaptynWifiUsername(tx);
    const entitlement = await tx.wifiEntitlement.create({
      data: {
        siteId,
        planId,
        paymentIntentId: intent.id,
        customerPhone: credit.customerPhone,
        username: accountUsername,
        cleartextSecret: password,
        deviceMac: activationDeviceMac,
        status: "active",
        startsAt,
        expiresAt,
        deviceLimit,
        rateLimit,
        acctInterimSeconds: config.defaultAcctInterimSeconds
      }
    });

    const projection = buildRadiusProjection({ entitlementId: entitlement.id, phone: credit.customerPhone, username: accountUsername, password, deviceMac: activationDeviceMac, expiresAt, durationSeconds: credit.durationSeconds, rateLimit, deviceLimit });
    await applyRadiusProjectionRows(tx, projection.username, projection.checkItems, projection.replyItems);
    const radiusProjection = await tx.wifiRadiusProjection.create({ data: { entitlementId: entitlement.id, username: projection.username, checkItems: projection.checkItems, replyItems: projection.replyItems, status: "applied", appliedAt: startsAt } });
    await tx.wifiCredit.update({ where: { id: credit.id }, data: { consumedEntitlementId: entitlement.id } });
    await tx.wifiPaymentIntent.update({ where: { id: intent.id }, data: { rawPayload: { ...rawPayloadBase, entitlementId: entitlement.id, extended: false } as Prisma.InputJsonValue } });
    await tx.wifiNotification.updateMany({ where: { customerPhone: credit.customerPhone, type: "credit_granted", data: { path: ["creditId"], equals: credit.id } }, data: { readAt: startsAt } });
    return { intent, entitlement, projection: radiusProjection, extended: false };
  });
}

publicRouter.get("/speed-colors", async (_req, res, next) => {
  try {
    const setting = await prisma.wifiSpeedColorSetting.findUnique({ where: { id: "default" } });
    return res.json({ data: toJsonSafe(setting?.tiers ?? [
      { maxMbps: 10, color: "#e5484d" },
      { maxMbps: 20, color: "#d69e2e" },
      { maxMbps: 30, color: "#64748b" },
      { maxMbps: null, color: "#0891b2" }
    ]) });
  } catch (error) { return next(error); }
});

publicRouter.get("/sites", async (_req, res, next) => {
  try {
    const sites = await prisma.wifiSite.findMany({
      orderBy: { name: "asc" },
      include: {
        plans: {
          // Once a paid captyn_admin plan has a captyn_dynamic mirror, the
          // mirror is what's shown -- the baseline becomes a reference rate
          // card edited via the admin Packages UI, not a static price
          // customers buy directly. Free/promotional captyn_admin plans
          // (priceKsh 0, e.g. CAPTYN Welcome) are never mirrored and keep
          // showing as-is. manualPricing captyn_admin plans are the third
          // case: the admin pinned this price on purpose, dynamicPlanEngine
          // skips mirroring them (see maybeRotate()), so they also show as-is.
          where: {
            enabled: true,
            pppoeEnabled: false,
            OR: [
              { source: "captyn_dynamic" },
              { source: "captyn_admin", priceKsh: 0 },
              { source: "captyn_admin", manualPricing: true }
            ]
          },
          orderBy: [{ featured: "desc" }, { priceKsh: "asc" }, { durationSeconds: "asc" }, { name: "asc" }]
        }
      }
    });
    return res.json({ data: toJsonSafe(sites.filter((site) => site.plans.length > 0)) });
  } catch (error) {
    return next(error);
  }
});

const MIN_PPPOE_MONTH_SECONDS = 28 * 24 * 60 * 60;

publicRouter.get("/pppoe/plans", async (_req, res, next) => {
  try {
    const plans = await prisma.wifiPlan.findMany({
      where: { enabled: true, pppoeEnabled: true, source: { in: PUBLICLY_PURCHASABLE_SOURCES }, priceKsh: { gt: 0 }, durationSeconds: { gte: MIN_PPPOE_MONTH_SECONDS } },
      include: { site: { select: { id: true, name: true } } },
      orderBy: [{ priceKsh: "asc" }, { name: "asc" }]
    });
    // Each plan is a speed with a daily rate: the page offers any number of
    // days from minDays, priced like pppoePriceKsh (the server re-prices).
    return res.json({ data: toJsonSafe(plans), pricing: { minDays: PPPOE_MIN_DAYS, fullRateDays: PPPOE_FULL_RATE_DAYS, maxDays: PPPOE_MAX_DAYS } });
  } catch (error) {
    return next(error);
  }
});

// Renew: what a number's PPPoE account has now (speed, end time), so the page
// can pre-select it and warn before it runs out. Never the login details.
const publicPppoeAccountLimit = clientRateLimit({
  name: "wifi-public-pppoe-account", windowMs: 15 * 60 * 1000, max: 20, key: (req) => ipKey(req), message: "Too many lookups. Try again shortly."
});
publicRouter.get("/pppoe/account", publicPppoeAccountLimit, async (req, res, next) => {
  try {
    const phone = formatDarajaMsisdn(String(req.query.phone ?? ""));
    if (!phone) return res.status(400).json({ error: "Enter the M-PESA number you pay with." });
    const account = await prisma.wifiPppoeAccount.findFirst({
      where: { customerPhone: { in: pppoePhoneVariants(phone) } },
      orderBy: [{ status: "asc" }, { expiresAt: "desc" }],
      include: { plan: { select: { id: true, name: true, rateLimit: true } } }
    });
    if (!account) return res.json({ data: null });
    const active = account.status === "active" && account.expiresAt > new Date();
    return res.json({ data: { planId: account.planId, planName: account.plan.name, rateLimit: account.plan.rateLimit, expiresAt: account.expiresAt, active } });
  } catch (error) {
    return next(error);
  }
});

publicRouter.get("/pppoe/quote", async (req, res, next) => {
  try {
    const days = Number(req.query.days);
    if (!Number.isInteger(days) || days < PPPOE_MIN_DAYS || days > PPPOE_MAX_DAYS) return res.status(400).json({ error: `Choose ${PPPOE_MIN_DAYS} days or more.` });
    const plan = await prisma.wifiPlan.findFirst({ where: { id: String(req.query.planId ?? ""), enabled: true, pppoeEnabled: true, priceKsh: { gt: 0 } } });
    if (!plan) return res.status(404).json({ error: "Plan not found." });
    return res.json({ data: { planId: plan.id, days, amountKsh: pppoePriceKsh(plan, days) } });
  } catch (error) {
    return next(error);
  }
});

const funnelEventSchema = z.object({
  sessionId: z.string().uuid(),
  event: z.enum(["package_view", "package_selected", "upgrade_selected", "checkout_started", "payment_prompt_started", "payment_prompt_failed", "checkout_cancelled"]),
  planId: z.string().trim().min(1).max(100).optional().nullable(),
  fromPlanId: z.string().trim().min(1).max(100).optional().nullable()
});

publicRouter.post("/funnel/events", publicFunnelEventLimit, async (req, res, next) => {
  try {
    const parsed = funnelEventSchema.parse(req.body);
    await prisma.wifiFunnelEvent.create({
      data: {
        sessionId: parsed.sessionId,
        event: parsed.event,
        planId: parsed.planId ?? null,
        fromPlanId: parsed.fromPlanId ?? null
      }
    });
    return res.status(204).end();
  } catch (error) {
    return next(error);
  }
});

publicRouter.post("/access/free", publicFreeAccessLimit, async (req, res, next) => {
  try {
    const parsed = freeAccessSchema.parse(req.body);
    const plan = await prisma.wifiPlan.findFirst({
      where: { id: parsed.planId, enabled: true, source: "captyn_admin" },
      include: { site: true }
    });
    if (!plan) return res.status(404).json({ error: "WiFi package not found or disabled." });
    if (plan.priceKsh !== 0) return res.status(400).json({ error: "This package requires payment." });

    // Without a device MAC, freeAccessUsername() falls back to a random,
    // untethered "free-<random>" username -- completely bypassing per-device
    // tracking, including the one-time-ever check in activateFreePlan. That's
    // reachable by anyone who hits this endpoint without the mac= param the
    // real hotspot redirect carries -- which, since captyn.shop is a public
    // domain, isn't even limited to people on the WiFi. Free access only
    // makes sense tied to a real device, so require one.
    const deviceMac = normalizeDeviceMac(parsed.deviceMac);
    if (!deviceMac) {
      return res.status(400).json({ error: "Free access needs to come from the CAPTYN WiFi sign-in page so it can be tied to your device. Reconnect to the WiFi network and try again from there." });
    }
    if (!parsed.deviceIp || !(await isCurrentHotspotHost(deviceMac, parsed.deviceIp))) {
      return res.status(403).json({ error: "Connect to the CAPTYN WiFi network and reopen its sign-in page to claim free access." });
    }

    const activated = await activateFreePlan(plan, deviceMac, parsed.funnelSessionId);
    if (activated.blocked) {
      return res.status(400).json({
        error: "This device already has active free WiFi access. It needs to expire before you can claim it again.",
        entitlement: toJsonSafe(await publicEntitlement(activated.existingActive))
      });
    }
    return res.status(201).json({
      data: toJsonSafe({
        id: activated.intent.id,
        status: activated.intent.status,
        sourceReference: activated.intent.sourceReference,
        amountKsh: activated.intent.amountKsh,
        site: plan.site,
        plan,
        entitlement: await publicEntitlement(activated.entitlement),
        extended: activated.extended
      })
    });
  } catch (error) {
    return next(error);
  }
});

publicRouter.get("/payments/:id", async (req, res, next) => {
  try {
    const intent = await prisma.wifiPaymentIntent.findUnique({
      where: { id: req.params.id },
      include: { site: true, plan: true, entitlement: true, pppoeSubscription: { include: { account: true, plan: true } } }
    });
    if (!intent) return res.status(404).json({ error: "Payment not found" });

    // A payment that extended an already-active entitlement (see
    // activatePaymentIntent) is never linked via WifiEntitlement.paymentIntentId
    // — that FK is already claimed by whichever payment originally created the
    // entitlement. Fall back to the customer's current active entitlement so
    // the portal still sees a completed, connectable result for this payment.
    const entitlement = intent.accessType === "pppoe"
      ? null
      : intent.entitlement ??
      (intent.status === "activated" && intent.targetEntitlementId
        ? await prisma.wifiEntitlement.findUnique({ where: { id: intent.targetEntitlementId } })
        : intent.status === "activated"
          ? await prisma.wifiEntitlement.findFirst({
              where: { customerPhone: intent.customerPhone, status: "active", expiresAt: { gt: new Date() } },
              orderBy: { expiresAt: "desc" }
            })
          : null);

    return res.json({
      data: toJsonSafe({
        id: intent.id,
        status: intent.status,
        sourceReference: intent.sourceReference,
        providerReference: intent.providerReference,
        receiptNumber: intent.receiptNumber,
        amountKsh: intent.amountKsh,
        site: intent.site,
        plan: intent.plan,
        entitlement: entitlement ? await publicEntitlement(entitlement) : null,
        pppoeAccount:
          intent.pppoeSubscription?.account.status === "active" && intent.pppoeSubscription.account.expiresAt > new Date()
            ? publicPppoeAccount(intent.pppoeSubscription.account, intent.pppoeSubscription.plan.name)
            : null,
        pppoeExpired: Boolean(intent.pppoeSubscription && intent.pppoeSubscription.account.expiresAt <= new Date()),
        extended: intent.accessType !== "pppoe" && !intent.entitlement && Boolean(entitlement),
        failureReason: intent.status === "failed" ? mpesaFailureReason(intent.rawPayload) : null,
        failureResendable: intent.status === "failed" ? mpesaFailureResendable(intent.rawPayload) : null,
        retryAfterSeconds: intent.status === "failed"
          ? stkRetryWaitSeconds({ createdAt: intent.createdAt, status: intent.status, code: mpesaFailureCode(intent.rawPayload) })
          : 0
      })
    });
  } catch (error) {
    return next(error);
  }
});

// Restored after being disabled in favor of localStorage-only recognition
// (see attemptReturningDeviceAutoConnect in the portal) -- that swap traded
// one reliability gap for a worse one. MAC rotation only ever produces false
// negatives (fails to recognize a device it should), never false positives,
// since it can't accidentally match a *different* real customer. But
// localStorage-only fails every device whose captive-portal helper opens a
// fresh, non-persistent webview each reconnect (common on iOS/Android) --
// including devices with a perfectly stable MAC that this endpoint would
// have caught. Kept as a layered fallback alongside localStorage, not a
// replacement for it, with rate limiting for the credential-disclosure risk
// noted above.
publicRouter.get("/entitlements/by-device/:mac", publicDeviceLookupLimit, async (req, res, next) => {
  try {
    const mac = normalizeDeviceMac(req.params.mac);
    const ip = typeof req.query.ip === "string" ? req.query.ip.trim() : "";
    if (!mac || !ip) return res.status(400).json({ error: "Hotspot device MAC and IP are required" });
    if (!(await isCurrentHotspotHost(mac, ip))) return res.status(403).json({ error: "Reconnect from the device's active CAPTYN hotspot session." });
    const entitlement = await prisma.wifiEntitlement.findFirst({
      where: {
        ...activeAccessWhere(new Date()),
        OR: [
          { deviceMac: mac },
          { devices: { some: { deviceMac: mac, signedOutAt: null } } }
        ]
      },
      orderBy: { expiresAt: "desc" }
    });
    if (!entitlement) return res.status(404).json({ error: "No active access for this device" });
    return res.json({ data: toJsonSafe(await publicEntitlement(entitlement)) });
  } catch (error) {
    return next(error);
  }
});

const linkDeviceSchema = z.object({
  username: z.string().trim().min(1),
  password: z.string().min(1),
  deviceMac: z.string().trim().min(1),
  // A deliberate "use this package here" (paying, entering the device code,
  // typing the package's login). Only that brings back a device that was
  // signed out; a remembered package re-linking itself must not.
  rejoin: z.boolean().optional()
});

// Called after a successful manual login (existing username/password, voucher,
// or receipt code) so this device is remembered against the entitlement and
// can be silently reconnected next time it hits the captive portal, instead
// of prompting for credentials again.
//
// Used to just overwrite a single WifiEntitlement.deviceMac scalar -- so a
// 2nd device linking silently evicted the 1st with no record of it ever
// happening. Now upserts into WifiEntitlementDevice (the real registered
// list) and enforces deviceLimit here at the app layer. This is layered on
// top of, not instead of, RADIUS's own Simultaneous-Use check: that keeps
// capping concurrent sessions by username regardless of this table, so a
// device can still get *network* access past its owner's registered-device
// count until a session naturally expires -- this endpoint only controls
// whether the device gets remembered for frictionless auto-reconnect.
publicRouter.post("/entitlements/link-device", publicCredentialLinkLimit, async (req, res, next) => {
  try {
    const parsed = linkDeviceSchema.parse(req.body);
    const mac = normalizeDeviceMac(parsed.deviceMac);
    if (!mac) return res.status(400).json({ error: "Device MAC required" });

    const entitlement = await authenticateEntitlementOwner(parsed.username, parsed.password);
    if (!entitlement) {
      return res.status(404).json({ error: "No matching active access record" });
    }

    const result = await prisma.$transaction(async (tx) => {
      // Locks the entitlement row so concurrent link-device calls for the
      // SAME entitlement serialize instead of racing: without this, two
      // requests arriving together can both read "count is still under the
      // limit" before either has committed its insert, and both proceed --
      // verified this actually happens (6 concurrent requests against a
      // deviceLimit: 2 entitlement produced 4 registered devices). Postgres
      // blocks the second FOR UPDATE until the first transaction commits,
      // so by the time it runs its own count, the first insert is visible.
      await tx.$queryRaw`SELECT id FROM "WifiEntitlement" WHERE id = ${entitlement.id} FOR UPDATE`;

      const existing = await tx.wifiEntitlementDevice.findUnique({
        where: { entitlementId_deviceMac: { entitlementId: entitlement.id, deviceMac: mac } }
      });
      if (existing) {
        if (existing.signedOutAt && !parsed.rejoin) return "signed_out" as const;
        await tx.wifiEntitlementDevice.update({ where: { id: existing.id }, data: { lastSeenAt: new Date(), signedOutAt: null } });
        return "already_registered" as const;
      }

      // Same allowance FreeRADIUS enforces at sign-in (captyn_device_over_cap).
      const registeredCount = await tx.wifiEntitlementDevice.count({ where: { entitlementId: entitlement.id } });
      if (registeredCount >= deviceCap(entitlement)) {
        return "at_limit" as const;
      }

      await tx.wifiEntitlementDevice.create({ data: { entitlementId: entitlement.id, deviceMac: mac } });
      return "added" as const;
    });

    if (result === "signed_out") {
      return res.status(409).json({
        error: "DEVICE_SIGNED_OUT",
        message: "This device was signed out of the package. Enter the device code to use it here again."
      });
    }

    if (result === "at_limit") {
      const devices = await prisma.wifiEntitlementDevice.findMany({
        where: { entitlementId: entitlement.id },
        orderBy: { addedAt: "asc" }
      });
      return res.status(409).json({
        error: "DEVICE_LIMIT_REACHED",
        message: `This package has already been used on ${deviceCap(entitlement)} different devices, its limit. Use a device you've signed in with before.`,
        data: {
          deviceLimit: entitlement.deviceLimit,
          deviceCap: deviceCap(entitlement),
          devices: devices.map(publicDevice)
        }
      });
    }

    if (entitlement.deviceMac !== mac) {
      await prisma.wifiEntitlement.update({ where: { id: entitlement.id }, data: { deviceMac: mac } });
    }
    const devices = await prisma.wifiEntitlementDevice.findMany({
      where: { entitlementId: entitlement.id },
      orderBy: { addedAt: "asc" }
    });
    return res.json({
      data: {
        linked: true,
        status: result,
        deviceLimit: entitlement.deviceLimit,
        deviceCap: deviceCap(entitlement),
        devices: devices.map(publicDevice)
      }
    });
  } catch (error) {
    return next(error);
  }
});

const deviceListSchema = z.object({
  username: z.string().trim().min(1),
  password: z.string().min(1)
});

// POST (not GET+query) so the password never lands in a query string or
// access log the way `/entitlements/by-device/:mac` deliberately avoids too.
publicRouter.post("/entitlements/devices/list", publicDeviceListLimit, async (req, res, next) => {
  try {
    const parsed = deviceListSchema.parse(req.body);
    const entitlement = await authenticateEntitlementOwner(parsed.username, parsed.password);
    if (!entitlement) return res.status(404).json({ error: "No matching active access record" });

    const devices = await prisma.wifiEntitlementDevice.findMany({
      where: { entitlementId: entitlement.id },
      orderBy: { addedAt: "asc" }
    });
    const connectCode = await ensureConnectCode(prisma, entitlement);
    return res.json({
      data: {
        deviceLimit: entitlement.deviceLimit,
        connectCode,
        deviceCap: deviceCap(entitlement),
        deviceCount: devices.length,
        devices: devices.map(publicDevice)
      }
    });
  } catch (error) {
    return next(error);
  }
});

const redeemConnectCodeSchema = z.object({ code: z.string().trim().min(1).max(32) });

// A device that isn't remembered signs in with the short code shown on an
// already-connected device. Returns the entitlement's own RADIUS
// credentials, so the new device still counts against Simultaneous-Use.
publicRouter.post("/entitlements/connect-code/redeem", publicConnectCodeLimit, async (req, res, next) => {
  try {
    const parsed = redeemConnectCodeSchema.parse(req.body);
    const code = normalizeConnectCode(parsed.code);
    if (!code) return res.status(404).json({ error: "That code isn't valid. Check it on your connected device." });

    const entitlement = await prisma.wifiEntitlement.findFirst({
      where: { connectCode: code, ...activeAccessWhere(new Date()) }
    });
    if (!entitlement) return res.status(404).json({ error: "That code isn't valid or the access has expired." });

    return res.json({
      data: {
        username: entitlement.username,
        password: entitlement.cleartextSecret,
        expiresAt: entitlement.expiresAt,
        deviceLimit: entitlement.deviceLimit
      }
    });
  } catch (error) {
    return next(error);
  }
});

// Whether the router has this device signed in. The portal uses it instead
// of "can I reach the internet?", which a phone on mobile data passes while
// its WiFi is still not signed in.
const publicDeviceOnlineLimit = clientRateLimit({
  name: "wifi-public-device-online", windowMs: 60_000, max: 30, key: bodyFieldKey("deviceMac"), message: "Too many checks. Try again shortly."
});
publicRouter.post("/hotspot/device-online", publicDeviceOnlineLimit, async (req, res, next) => {
  try {
    const mac = normalizeDeviceMac(typeof req.body?.deviceMac === "string" ? req.body.deviceMac : null);
    if (!mac) return res.status(400).json({ error: "Device MAC required" });
    const ip = typeof req.body?.ip === "string" && /^\d{1,3}(\.\d{1,3}){3}$/.test(req.body.ip.trim()) ? req.body.ip.trim() : undefined;
    return res.json({ data: { signedIn: await isHotspotDeviceSignedIn(mac, ip) } });
  } catch (error) {
    return next(error);
  }
});

const signInDeviceSchema = z.object({
  username: z.string().trim().min(1),
  password: z.string().min(1),
  deviceMac: z.string().trim().min(1)
});

// The portal asks the server to put this device online instead of sending it
// to the router's login page. 409 SERVER_SIGN_IN_UNAVAILABLE tells the portal
// to fall back to the login page.
publicRouter.post("/entitlements/sign-in-device", publicDeviceSignInLimit, async (req, res, next) => {
  try {
    const parsed = signInDeviceSchema.parse(req.body);
    const mac = normalizeDeviceMac(parsed.deviceMac);
    if (!mac) return res.status(400).json({ error: "Device MAC required" });
    let entitlement = await authenticateEntitlementOwner(parsed.username, parsed.password);
    if (!entitlement) {
      // The right login for a package that has ended: say so, with when.
      const ended = await prisma.wifiEntitlement.findFirst({
        where: { username: parsed.username }, orderBy: { createdAt: "desc" }, include: { plan: { select: { name: true } } }
      });
      if (ended && ended.cleartextSecret === parsed.password && ended.expiresAt <= new Date()) {
        return res.status(409).json({ error: "SIGN_IN_REFUSED", message: packageEndedMessage(ended.plan?.name ?? null, ended.expiresAt) });
      }
      return res.status(404).json({ error: "No matching active access record" });
    }
    // A voucher that starts on first use starts now, so the device is signed
    // in with its real end time.
    if (entitlement.startsOnFirstUseSeconds) entitlement = (await startPendingVoucher(prisma, entitlement.id)) ?? entitlement;

    const result = await signInEntitlementDevice(prisma, entitlement, mac);
    if (result.refusedReason) {
      // RADIUS said no (package full, signed out, ended): the portal shows
      // why instead of bouncing the device through the router's page.
      return res.status(409).json({ error: "SIGN_IN_REFUSED", message: result.refusedReason });
    }
    if (!result.signedIn && !result.alreadyOnline) {
      return res.status(409).json({ error: "SERVER_SIGN_IN_UNAVAILABLE", message: result.error || result.skippedReason || "Couldn't sign this device in." });
    }
    return res.json({ data: { signedIn: result.signedIn, alreadyOnline: result.alreadyOnline } });
  } catch (error) {
    return next(error);
  }
});

const signOutDeviceSchema = z.object({
  username: z.string().trim().min(1),
  password: z.string().min(1),
  deviceMac: z.string().trim().min(1)
});

// "Sign out this device": ends this device's router session (freeing a slot
// for another device on a multi-device package) and forgets it, so the
// portal's returning-device lookup doesn't sign it straight back in. The
// package's clock keeps running -- access is bought by time, not usage.
publicRouter.post("/entitlements/sign-out-device", publicDeviceRemoveLimit, async (req, res, next) => {
  try {
    const parsed = signOutDeviceSchema.parse(req.body);
    const mac = normalizeDeviceMac(parsed.deviceMac);
    if (!mac) return res.status(400).json({ error: "Device MAC required" });

    const entitlement = await authenticateEntitlementOwner(parsed.username, parsed.password);
    if (!entitlement) return res.status(404).json({ error: "No matching active access record" });

    // Marked, not deleted: the device still counts toward the switch cap,
    // so signing out can't be used to rotate an unlimited number of devices.
    await prisma.wifiEntitlementDevice.updateMany({ where: { entitlementId: entitlement.id, deviceMac: mac }, data: { signedOutAt: new Date() } });
    if (entitlement.deviceMac === mac) {
      await prisma.wifiEntitlement.update({ where: { id: entitlement.id }, data: { deviceMac: null } });
    }

    // Forget the router's mac-cookie first, or the device signs itself
    // straight back in on its next request and takes the slot again.
    const forgot = await forgetHotspotDeviceForUser(mac, entitlement.username);
    if (forgot.error) console.warn(`Sign-out cookie removal ${mac} did not complete: ${forgot.error}`);
    const kick = await kickHotspotDevice(mac);
    if (kick.error || kick.skippedReason) {
      console.warn(`Sign-out kick ${mac} did not complete: ${kick.error || kick.skippedReason}`);
    }
    return res.json({ data: { signedOut: kick.removed > 0, disconnected: kick.removed } });
  } catch (error) {
    return next(error);
  }
});

const removeDeviceSchema = z.object({
  username: z.string().trim().min(1),
  password: z.string().min(1),
  deviceMac: z.string().trim().min(1)
});

// Customer self-service removal, freeing a slot without waiting for a stale
// RADIUS session to naturally time out.
publicRouter.post("/entitlements/remove-device", publicDeviceRemoveLimit, async (req, res, next) => {
  try {
    const parsed = removeDeviceSchema.parse(req.body);
    const mac = normalizeDeviceMac(parsed.deviceMac);
    if (!mac) return res.status(400).json({ error: "Device MAC required" });

    const entitlement = await authenticateEntitlementOwner(parsed.username, parsed.password);
    if (!entitlement) return res.status(404).json({ error: "No matching active access record" });

    // Signs that device out (and disconnects it) rather than deleting it --
    // it still counts toward the package's switch cap.
    const updated = await prisma.wifiEntitlementDevice.updateMany({
      where: { entitlementId: entitlement.id, deviceMac: mac },
      data: { signedOutAt: new Date() }
    });
    if (updated.count === 0) {
      return res.status(404).json({ error: "That device isn't registered on this account." });
    }
    const forgot = await forgetHotspotDeviceForUser(mac, entitlement.username);
    if (forgot.error) console.warn(`Remove-device cookie removal ${mac} did not complete: ${forgot.error}`);
    await kickHotspotDevice(mac);

    if (entitlement.deviceMac === mac) {
      // Clear the last-active-device cache so a removed device doesn't keep
      // silently auto-reconnecting via /entitlements/by-device.
      await prisma.wifiEntitlement.update({ where: { id: entitlement.id }, data: { deviceMac: null } });
    }

    const deviceCount = await prisma.wifiEntitlementDevice.count({ where: { entitlementId: entitlement.id } });
    return res.json({ data: { removed: true, deviceCount } });
  } catch (error) {
    return next(error);
  }
});

const receiptLookupSchema = z.object({
  receipt: z.string().trim().min(8).max(32),
  phone: z.string().trim().min(7)
});

publicRouter.post("/payments/lookup-by-receipt", publicReceiptLookupLimit, async (req, res, next) => {
  try {
    const parsed = receiptLookupSchema.parse(req.body);
    const receipt = parsed.receipt.toUpperCase();
    const phone = formatDarajaMsisdn(parsed.phone);
    if (!phone) return res.status(400).json({ error: "Enter the Safaricom phone number used for this payment." });

    const intent = await prisma.wifiPaymentIntent.findFirst({
      where: { receiptNumber: receipt, customerPhone: phone },
      include: { entitlement: true, pppoeSubscription: { include: { account: true, plan: true } } }
    });
    if (!intent) return res.status(404).json({ error: "No payment found for that M-PESA code." });

    if (intent.accessType === "pppoe") {
      const account = intent.pppoeSubscription?.account;
      if (!account || account.status !== "active" || account.expiresAt <= new Date()) {
        return res.status(404).json({ error: "That PPPoE subscription has expired." });
      }
      return res.json({ data: toJsonSafe(publicPppoeAccount(account, intent.pppoeSubscription?.plan.name)) });
    }

    const entitlement =
      intent.entitlement ??
      (intent.status === "activated" ? await findCurrentEntitlementForPhone(intent.customerPhone) : null);
    if (!entitlement) return res.status(404).json({ error: "No payment found for that M-PESA code." });
    if (
      entitlement.status !== "active" ||
      (entitlement.expiresAt <= new Date() && !entitlement.outagePausedAt && !entitlement.promoPausedAt)
    ) {
      return res.status(404).json({ error: "That payment's WiFi access has already expired." });
    }
    return res.json({ data: toJsonSafe(await publicEntitlement(entitlement)) });
  } catch (error) {
    return next(error);
  }
});

async function entitlementStatusView(entitlement: NonNullable<Awaited<ReturnType<typeof findCurrentEntitlementForUsername>>>) {
  const deviceCount = await prisma.wifiEntitlementDevice.count({ where: { entitlementId: entitlement.id } });
  const plan = await prisma.wifiPlan.findUnique({ where: { id: entitlement.planId }, select: { name: true } });
  return toJsonSafe({
    planName: plan?.name ?? null,
    status: entitlement.status,
    startsAt: entitlement.startsAt,
    expiresAt: entitlement.expiresAt,
    deviceLimit: entitlement.deviceLimit,
    deviceCount
  });
}

// Older packages' usernames are phone numbers, so a status looked up by
// username alone told anyone whether a number has WiFi and until when.
const PHONE_LIKE_USERNAME = /^\+?\d{9,13}$/;

// Kept for portals cached before POST /entitlements/status; never for a
// phone-number username.
publicRouter.get("/entitlements/:username/status", publicDeviceLookupLimit, async (req, res, next) => {
  try {
    const username = req.params.username.trim();
    if (!username) return res.status(400).json({ error: "Username required" });
    if (PHONE_LIKE_USERNAME.test(username)) return res.status(404).json({ error: "Not found" });
    const entitlement = await findCurrentEntitlementForUsername(username);
    if (!entitlement) return res.status(404).json({ error: "Not found" });
    return res.json({ data: await entitlementStatusView(entitlement) });
  } catch (error) {
    return next(error);
  }
});

const entitlementStatusSchema = z.object({ username: z.string().trim().min(1).max(80), password: z.string().min(1).max(200) });

publicRouter.post("/entitlements/status", publicDeviceLookupLimit, async (req, res, next) => {
  try {
    const parsed = entitlementStatusSchema.safeParse(req.body ?? {});
    if (!parsed.success) return res.status(400).json({ error: "Username and password required" });
    const entitlement = await findCurrentEntitlementForUsername(parsed.data.username);
    if (!entitlement || entitlement.cleartextSecret !== parsed.data.password) return res.status(404).json({ error: "Not found" });
    return res.json({ data: await entitlementStatusView(entitlement) });
  } catch (error) {
    return next(error);
  }
});

publicRouter.post("/payments/mpesa/stk", publicPaymentIpLimit, async (req, res, next) => {
  try {
    const parsed = stkRequestSchema.parse(req.body);
    const phone = formatDarajaMsisdn(parsed.phone);
    if (!phone) return res.status(400).json({ error: "Enter a valid Safaricom phone number." });

    const plan = await prisma.wifiPlan.findFirst({
      where: { id: parsed.planId, enabled: true, source: { in: PUBLICLY_PURCHASABLE_SOURCES } },
      include: { site: true }
    });
    if (!plan) return res.status(404).json({ error: "WiFi package not found or disabled." });

    const mpesa = getMpesaStatus();
    if (!mpesa.configured) return res.status(503).json({ error: "M-PESA is not configured for WiFi payments." });
    const gate = await pendingPaymentGate(phone, parsed.cancelPendingId);
    if (gate) return res.status(gate.status).json(gate.body);
    const settling = await promptSettlingSeconds(phone);
    if (settling > 0) return res.status(429).json(promptSettlingBody(settling));

    if (parsed.accessType !== "pppoe" && plan.pppoeEnabled) return res.status(400).json({ error: "Choose this plan from the PPPoE router checkout." });

    if (parsed.accessType === "pppoe") {
      if (!plan.pppoeEnabled || plan.durationSeconds < MIN_PPPOE_MONTH_SECONDS || plan.priceKsh <= 0) return res.status(400).json({ error: "Choose an enabled paid monthly PPPoE plan." });
      const days = parsed.days ?? PPPOE_FULL_RATE_DAYS;
      const amountKsh = pppoePriceKsh(plan, days);
      const reference = sourceReference();
      const intent = await prisma.wifiPaymentIntent.create({ data: { siteId: plan.siteId, planId: plan.id, source: "captyn_pppoe", accessType: "pppoe", sourceReference: reference, customerPhone: phone, amountKsh, durationSeconds: days * 86400, provider: "mpesa", status: "pending_confirmation" } });
      const stk = await initiateWifiStkPush({ amount: amountKsh, phoneNumber: phone, accountReference: reference.slice(0, 12), transactionDesc: `CAPTYN PPPoE ${plan.name} ${days} days`.slice(0, 64), callbackUrl: config.mpesa.callbackUrl });
      const checkoutRequestId = typeof stk.CheckoutRequestID === "string" ? stk.CheckoutRequestID : null;
      const responseCode = typeof stk.ResponseCode === "string" ? stk.ResponseCode : null;
      const updated = await prisma.wifiPaymentIntent.update({ where: { id: intent.id }, data: { providerReference: checkoutRequestId, status: responseCode === "0" ? "pending_confirmation" : "failed", rawPayload: stk as Prisma.InputJsonValue } });
      return res.status(201).json({ data: toJsonSafe({ id: updated.id, status: updated.status, sourceReference: updated.sourceReference, checkoutRequestId, customerMessage: stk.CustomerMessage || stk.ResponseDescription || "Check your phone to complete payment.", amountKsh: updated.amountKsh, site: plan.site, plan }) });
    }

    // A phone with access still running gets a top-up (activation extends
    // it), so charge for the devices that package actually covers -- a
    // 1-device top-up used to extend a 2-device package at the 1-device
    // price. Otherwise the customer's choice, within what this package allows.
    const existingActive = await prisma.wifiEntitlement.findFirst({
      where: { customerPhone: phone, ...activeAccessWhere(new Date()) },
      orderBy: { expiresAt: "desc" },
      include: { devices: { select: { deviceMac: true, signedOutAt: true } } }
    });

    // If checkout selects a more expensive multi-device package while this
    // phone already has access, don't silently charge for a top-up that would
    // keep the old device limit. Route the customer to the authenticated,
    // prorated one-time upgrade action instead.
    const payingMac = normalizeDeviceMac(parsed.deviceMac);
    if (existingActive && !parsed.addToPackage) {
      const pendingUpgrade = await prisma.wifiPaymentIntent.findFirst({ where: { targetEntitlementId: existingActive.id, purpose: { in: ["package_upgrade", "add_device"] }, status: { in: ["pending_confirmation", "confirmed", "paid_pending_activation"] } }, select: { id: true } });
      if (pendingUpgrade) return res.status(409).json({ error: "A package upgrade payment is already waiting for confirmation." });
    }
    if (existingActive && !parsed.addToPackage && (parsed.deviceCount ?? plan.deviceLimit) > existingActive.deviceLimit) {
      const currentPlan = await prisma.wifiPlan.findUnique({ where: { id: existingActive.planId } });
      const currentPrice = currentPlan ? devicePrice(currentPlan, existingActive.deviceLimit) : 0;
      const selectedPrice = devicePrice(plan, parsed.deviceCount ?? plan.deviceLimit);
      if (currentPlan && plan.durationSeconds === currentPlan.durationSeconds && selectedPrice > currentPrice) {
        return res.status(409).json({
          error: existingActive.packageUpgradedAt
            ? "This active package has already been upgraded. Renew it before changing the device count again."
            : "This phone already has an active package. Sign in to its access details and use Upgrade package; that charges only the remaining-time difference and keeps the same login.",
          code: "package_upgrade_available",
          package: { expiresAt: existingActive.expiresAt, deviceLimit: existingActive.deviceLimit, targetPlanId: plan.id, targetDeviceCount: parsed.deviceCount ?? plan.deviceLimit }
        });
      }
    }
    if (existingActive && payingMac && payingDeviceNeedsSlot(existingActive, existingActive.devices, payingMac)) {
      const packagePlan = await prisma.wifiPlan.findUnique({ where: { id: existingActive.planId }, include: { site: true } });
      const nextCount = existingActive.deviceLimit + 1;
      const canAdd = Boolean(packagePlan && packagePlan.priceKsh > 0 && nextCount <= maxDevicesFor(packagePlan));
      const addPriceKsh = canAdd && packagePlan ? addDeviceQuote(packagePlan, existingActive, nextCount) : null;

      if (!parsed.addToPackage || !canAdd || !packagePlan || addPriceKsh === null) {
        return res.status(409).json({
          error: canAdd
            ? "This number already has a package running on another device."
            : "This number's package is already in use on another device and can't take more. Pay with a different number for a separate package.",
          code: "package_on_other_device",
          package: {
            expiresAt: existingActive.expiresAt,
            addDevice: canAdd ? { devices: nextCount, priceKsh: addPriceKsh } : null
          }
        });
      }

      const reference = sourceReference();
      const intent = await prisma.wifiPaymentIntent.create({
        data: {
          siteId: existingActive.siteId,
          planId: packagePlan.id,
          source: "captyn_wifi_portal",
          sourceReference: reference,
          customerPhone: phone,
          deviceMac: payingMac,
          amountKsh: addPriceKsh,
          deviceCount: nextCount,
          purpose: "add_device",
          targetEntitlementId: existingActive.id,
          funnelSessionId: parsed.funnelSessionId,
          provider: "mpesa",
          status: "pending_confirmation"
        }
      });
      const stk = await initiateWifiStkPush({
        amount: addPriceKsh,
        phoneNumber: phone,
        accountReference: reference.slice(0, 12),
        transactionDesc: `CAPTYN WiFi ${nextCount} devices`.slice(0, 64),
        callbackUrl: config.mpesa.callbackUrl
      });
      const checkoutRequestId = typeof stk.CheckoutRequestID === "string" ? stk.CheckoutRequestID : null;
      const responseCode = typeof stk.ResponseCode === "string" ? stk.ResponseCode : null;
      const updated = await prisma.wifiPaymentIntent.update({
        where: { id: intent.id },
        data: {
          providerReference: checkoutRequestId,
          status: responseCode === "0" ? "pending_confirmation" : "failed",
          rawPayload: stk as Prisma.InputJsonValue
        }
      });
      return res.status(201).json({
        data: toJsonSafe({
          id: updated.id,
          status: updated.status,
          sourceReference: updated.sourceReference,
          checkoutRequestId,
          customerMessage: stk.CustomerMessage || stk.ResponseDescription || "Check your phone to complete payment.",
          amountKsh: updated.amountKsh,
          deviceCount: nextCount,
          site: packagePlan.site,
          plan: packagePlan
        })
      });
    }

    const deviceCount = existingActive
      ? existingActive.deviceLimit
      : Math.min(maxDevicesFor(plan), Math.max(plan.deviceLimit, parsed.deviceCount ?? plan.deviceLimit));
    const amountKsh = devicePrice(plan, deviceCount);

    const reference = sourceReference();
    const intent = await prisma.wifiPaymentIntent.create({
      data: {
        siteId: plan.siteId,
        planId: plan.id,
        source: "captyn_wifi_portal",
        sourceReference: reference,
        customerPhone: phone,
        deviceMac: normalizeDeviceMac(parsed.deviceMac),
        amountKsh,
        deviceCount,
        funnelSessionId: parsed.funnelSessionId,
        provider: "mpesa",
        status: "pending_confirmation"
      },
      include: { site: true, plan: true }
    });

    const stk = await initiateWifiStkPush({
      amount: amountKsh,
      phoneNumber: phone,
      accountReference: reference.slice(0, 12),
      transactionDesc: `CAPTYN WiFi ${plan.name}`.slice(0, 64),
      callbackUrl: config.mpesa.callbackUrl
    });

    const checkoutRequestId = typeof stk.CheckoutRequestID === "string" ? stk.CheckoutRequestID : null;
    const responseCode = typeof stk.ResponseCode === "string" ? stk.ResponseCode : null;

    const updated = await prisma.wifiPaymentIntent.update({
      where: { id: intent.id },
      data: {
        providerReference: checkoutRequestId,
        status: responseCode === "0" ? "pending_confirmation" : "failed",
        rawPayload: stk as Prisma.InputJsonValue
      },
      include: { site: true, plan: true }
    });

    return res.status(201).json({
      data: toJsonSafe({
        id: updated.id,
        status: updated.status,
        sourceReference: updated.sourceReference,
        checkoutRequestId,
        customerMessage: stk.CustomerMessage || stk.ResponseDescription || "Check your phone to complete payment.",
        amountKsh: updated.amountKsh,
        deviceCount: updated.deviceCount,
        site: updated.site,
        plan: updated.plan
      })
    });
  } catch (error) {
    return next(error);
  }
});

const packageUpgradeQuoteSchema = z.object({ username: z.string().trim().min(1), password: z.string().min(1) });

publicRouter.post("/entitlements/package-upgrade/quote", publicDeviceListLimit, async (req, res, next) => {
  try {
    const parsed = packageUpgradeQuoteSchema.parse(req.body);
    const entitlement = await authenticateEntitlementOwner(parsed.username, parsed.password);
    if (!entitlement || entitlement.packageUpgradedAt || entitlement.expiresAt <= new Date() || entitlement.outagePausedAt || entitlement.promoPausedAt) return res.json({ data: { options: [], used: Boolean(entitlement?.packageUpgradedAt) } });
    const pending = await prisma.wifiPaymentIntent.findFirst({ where: { OR: [{ targetEntitlementId: entitlement.id, purpose: { in: ["package_upgrade", "add_device"] } }, { customerPhone: entitlement.customerPhone, purpose: "purchase" }], status: { in: ["pending_confirmation", "confirmed", "paid_pending_activation"] } }, select: { id: true } });
    if (pending) return res.json({ data: { options: [], pending: true, used: false } });
    const current = await prisma.wifiPlan.findUnique({ where: { id: entitlement.planId } });
    if (!current) return res.json({ data: { options: [] } });
    const leftSeconds = Math.max(0, (entitlement.expiresAt.getTime() - Date.now()) / 1000);
    const plans = await prisma.wifiPlan.findMany({ where: { siteId: entitlement.siteId, enabled: true, pppoeEnabled: false, source: { in: PUBLICLY_PURCHASABLE_SOURCES }, durationSeconds: current.durationSeconds }, orderBy: [{ priceKsh: "asc" }, { deviceLimit: "asc" }] });
    const currentFullPrice = devicePrice(current, entitlement.deviceLimit);
    const options = plans.flatMap((plan) => deviceOptions(plan)
      .filter((option) => option.devices > entitlement.deviceLimit && option.priceKsh > currentFullPrice)
      .map((option) => ({ planId: plan.id, name: plan.name, deviceLimit: option.devices, priceKsh: Math.max(1, Math.ceil((option.priceKsh - currentFullPrice) * leftSeconds / current.durationSeconds)) })))
      .sort((a, b) => a.priceKsh - b.priceKsh || a.deviceLimit - b.deviceLimit);
    return res.json({ data: { options, used: false, expiresAt: entitlement.expiresAt } });
  } catch (error) { return next(error); }
});

const packageUpgradeStkSchema = packageUpgradeQuoteSchema.extend({ planId: z.string().min(1), deviceCount: z.coerce.number().int().min(2).max(MAX_DEVICES), phone: z.string().min(7), funnelSessionId: z.string().uuid().optional() });
publicRouter.post("/payments/mpesa/package-upgrade", publicPaymentIpLimit, async (req, res, next) => {
  try {
    const parsed = packageUpgradeStkSchema.parse(req.body);
    const phone = formatDarajaMsisdn(parsed.phone);
    if (!phone) return res.status(400).json({ error: "Enter a valid Safaricom phone number." });
    const settling = await promptSettlingSeconds(phone);
    if (settling > 0) return res.status(429).json(promptSettlingBody(settling));
    const entitlement = await authenticateEntitlementOwner(parsed.username, parsed.password);
    if (!entitlement || entitlement.packageUpgradedAt || entitlement.expiresAt <= new Date() || entitlement.outagePausedAt || entitlement.promoPausedAt) return res.status(409).json({ error: "This package can only be upgraded once before its next renewal." });
    const pending = await prisma.wifiPaymentIntent.findFirst({ where: { OR: [{ targetEntitlementId: entitlement.id, purpose: { in: ["package_upgrade", "add_device"] } }, { customerPhone: entitlement.customerPhone, purpose: "purchase" }], status: { in: ["pending_confirmation", "confirmed", "paid_pending_activation"] } }, select: { id: true } });
    if (pending) return res.status(409).json({ error: "A WiFi payment for this account is already waiting for confirmation." });
    const current = await prisma.wifiPlan.findUnique({ where: { id: entitlement.planId } });
    const plan = await prisma.wifiPlan.findFirst({ where: { id: parsed.planId, siteId: entitlement.siteId, enabled: true, pppoeEnabled: false, source: { in: PUBLICLY_PURCHASABLE_SOURCES } } });
    const currentFullPrice = current ? devicePrice(current, entitlement.deviceLimit) : 0;
    const upgradedFullPrice = plan ? devicePrice(plan, parsed.deviceCount) : 0;
    if (!current || !plan || plan.durationSeconds !== current.durationSeconds || parsed.deviceCount <= entitlement.deviceLimit || parsed.deviceCount > maxDevicesFor(plan) || upgradedFullPrice <= currentFullPrice) return res.status(400).json({ error: "Choose a higher-priced package or device count with the same duration." });
    const leftSeconds = Math.max(0, (entitlement.expiresAt.getTime() - Date.now()) / 1000);
    const amountKsh = Math.max(1, Math.ceil((upgradedFullPrice - currentFullPrice) * leftSeconds / current.durationSeconds));
    const mpesa = getMpesaStatus();
    if (!mpesa.configured) return res.status(503).json({ error: "M-PESA is not configured for WiFi payments." });
    const reference = sourceReference();
    const intent = await prisma.wifiPaymentIntent.create({ data: { siteId: entitlement.siteId, planId: plan.id, source: "captyn_wifi_portal", sourceReference: reference, customerPhone: phone, amountKsh, deviceCount: parsed.deviceCount, purpose: "package_upgrade", targetEntitlementId: entitlement.id, funnelSessionId: parsed.funnelSessionId, provider: "mpesa", status: "pending_confirmation" } });
    const stk = await initiateWifiStkPush({ amount: amountKsh, phoneNumber: phone, accountReference: reference.slice(0, 12), transactionDesc: `CAPTYN upgrade ${plan.name}`.slice(0, 64), callbackUrl: config.mpesa.callbackUrl });
    const checkoutRequestId = typeof stk.CheckoutRequestID === "string" ? stk.CheckoutRequestID : null;
    const responseCode = typeof stk.ResponseCode === "string" ? stk.ResponseCode : null;
    const updated = await prisma.wifiPaymentIntent.update({ where: { id: intent.id }, data: { providerReference: checkoutRequestId, status: responseCode === "0" ? "pending_confirmation" : "failed", rawPayload: stk as Prisma.InputJsonValue } });
    return res.status(201).json({ data: toJsonSafe({ id: updated.id, status: updated.status, amountKsh, plan }) });
  } catch (error) { return next(error); }
});

const addDeviceQuoteSchema = z.object({ username: z.string().trim().min(1), password: z.string().min(1) });

// What adding devices to the running package costs right now.
publicRouter.post("/entitlements/add-device/quote", publicDeviceListLimit, async (req, res, next) => {
  try {
    const parsed = addDeviceQuoteSchema.parse(req.body);
    const entitlement = await authenticateEntitlementOwner(parsed.username, parsed.password);
    if (!entitlement) return res.status(404).json({ error: "No matching active access record" });
    if (entitlement.packageUpgradedAt) return res.json({ data: { deviceLimit: entitlement.deviceLimit, options: [], used: true } });
    const pending = await prisma.wifiPaymentIntent.findFirst({ where: { targetEntitlementId: entitlement.id, purpose: { in: ["package_upgrade", "add_device"] }, status: { in: ["pending_confirmation", "confirmed", "paid_pending_activation"] } }, select: { id: true } });
    if (pending) return res.json({ data: { deviceLimit: entitlement.deviceLimit, options: [], pending: true } });
    const plan = await prisma.wifiPlan.findUnique({ where: { id: entitlement.planId } });
    if (!plan || plan.priceKsh <= 0) return res.json({ data: { deviceLimit: entitlement.deviceLimit, options: [] } });
    const options = deviceOptions(plan)
      .filter((option) => option.devices > entitlement.deviceLimit)
      .map((option) => ({ devices: option.devices, priceKsh: addDeviceQuote(plan, entitlement, option.devices) }));
    return res.json({ data: { deviceLimit: entitlement.deviceLimit, options } });
  } catch (error) {
    return next(error);
  }
});

export async function activateConfirmedPaymentIntentById(paymentIntentId: string) {
  const intent = await prisma.wifiPaymentIntent.findUnique({ where: { id: paymentIntentId } });
  if (!intent || intent.provider !== "mpesa" || !intent.providerReference) {
    throw new Error("Payment is not a provider-verified M-PESA intent");
  }
  if (intent.status !== "confirmed" && intent.status !== "activated") {
    throw new Error(`Payment is not confirmed (status=${intent.status})`);
  }
  const result = await activatePaymentIntent(intent, new Date());
  // Put the paying device online straight away, even if the customer closed
  // the portal after paying. Never holds up activation or the M-PESA reply.
  const entitlement = result?.entitlement;
  if (intent.accessType === "hotspot" && intent.deviceMac && entitlement && "cleartextSecret" in entitlement) {
    void signInEntitlementDevice(prisma, entitlement, intent.deviceMac).catch((error) =>
      console.warn("[SignIn] paid device sign-in failed:", error instanceof Error ? error.message : error)
    );
  }
  return result;
}

// Pays to raise a running package's device limit; activatePaymentIntent
// applies it to the package (purpose "add_device") instead of selling time.
publicRouter.post("/payments/mpesa/add-device", publicPaymentIpLimit, async (req, res, next) => {
  try {
    const parsed = addDeviceStkSchema.parse(req.body);
    const phone = formatDarajaMsisdn(parsed.phone);
    if (!phone) return res.status(400).json({ error: "Enter a valid Safaricom phone number." });
    const settling = await promptSettlingSeconds(phone);
    if (settling > 0) return res.status(429).json(promptSettlingBody(settling));
    const entitlement = await authenticateEntitlementOwner(parsed.username, parsed.password);
    if (!entitlement) return res.status(404).json({ error: "No matching active access record" });
    if (entitlement.packageUpgradedAt) return res.status(409).json({ error: "This package has already been upgraded for the current term." });
    const pendingUpgrade = await prisma.wifiPaymentIntent.findFirst({ where: { targetEntitlementId: entitlement.id, purpose: { in: ["package_upgrade", "add_device"] }, status: { in: ["pending_confirmation", "confirmed", "paid_pending_activation"] } }, select: { id: true } });
    if (pendingUpgrade) return res.status(409).json({ error: "An upgrade payment is already waiting for confirmation." });
    const plan = await prisma.wifiPlan.findUnique({ where: { id: entitlement.planId } });
    if (!plan || plan.priceKsh <= 0) return res.status(400).json({ error: "This package can't take extra devices." });
    if (parsed.deviceCount <= entitlement.deviceLimit || parsed.deviceCount > maxDevicesFor(plan)) {
      return res.status(400).json({ error: "Pick a number of devices this package offers." });
    }

    const mpesa = getMpesaStatus();
    if (!mpesa.configured) return res.status(503).json({ error: "M-PESA is not configured for WiFi payments." });

    const amountKsh = addDeviceQuote(plan, entitlement, parsed.deviceCount);
    const reference = sourceReference();
    const intent = await prisma.wifiPaymentIntent.create({
      data: {
        siteId: entitlement.siteId,
        planId: plan.id,
        source: "captyn_wifi_portal",
        sourceReference: reference,
        customerPhone: phone,
        amountKsh,
        deviceCount: parsed.deviceCount,
        purpose: "add_device",
        targetEntitlementId: entitlement.id,
        funnelSessionId: parsed.funnelSessionId,
        provider: "mpesa",
        status: "pending_confirmation"
      }
    });

    const stk = await initiateWifiStkPush({
      amount: amountKsh,
      phoneNumber: phone,
      accountReference: reference.slice(0, 12),
      transactionDesc: `CAPTYN WiFi ${parsed.deviceCount} devices`.slice(0, 64),
      callbackUrl: config.mpesa.callbackUrl
    });
    const checkoutRequestId = typeof stk.CheckoutRequestID === "string" ? stk.CheckoutRequestID : null;
    const responseCode = typeof stk.ResponseCode === "string" ? stk.ResponseCode : null;
    const updated = await prisma.wifiPaymentIntent.update({
      where: { id: intent.id },
      data: {
        providerReference: checkoutRequestId,
        status: responseCode === "0" ? "pending_confirmation" : "failed",
        rawPayload: stk as Prisma.InputJsonValue
      }
    });
    return res.status(201).json({
      data: toJsonSafe({ id: updated.id, status: updated.status, amountKsh, deviceCount: parsed.deviceCount })
    });
  } catch (error) {
    return next(error);
  }
});

async function completePaymentActivationJobForIntent(paymentIntentId: string) {
  await prisma.wifiPaymentActivationJob.updateMany({
    where: { paymentIntentId },
    data: { status: "completed", lockedAt: null, completedAt: new Date(), lastError: null }
  });
}

publicRouter.post("/payments/mpesa/callback", async (req, res, next) => {
  try {
    const callback = readStkCallback(req.body);
    if (!callback) return res.status(400).json({ error: "Invalid M-PESA callback" });
    const checkoutRequestId = callback.CheckoutRequestID?.trim();
    if (!checkoutRequestId) return res.status(400).json({ error: "Invalid M-PESA callback" });

    const resultCode = Number(callback.ResultCode ?? -1);
    const receipt = metadataValue(callback.CallbackMetadata, "MpesaReceiptNumber");
    const amount = metadataValue(callback.CallbackMetadata, "Amount");
    const paidAmount = metadataNumber(callback.CallbackMetadata, "Amount");
    const phone = metadataValue(callback.CallbackMetadata, "PhoneNumber");

    console.log(
      "M-PESA STK callback received: checkoutRequestId=" + checkoutRequestId +
        " resultCode=" + resultCode +
        " resultDesc=" + (callback.ResultDesc ?? "-") +
        " phone=" + (phone ?? "-") +
        " amount=" + (amount ?? "-") +
        " receipt=" + (receipt ?? "-")
    );

    let intent = await prisma.wifiPaymentIntent.findFirst({
      where: { provider: "mpesa", providerReference: checkoutRequestId },
      include: { plan: true }
    });
    if (!intent && resultCode === 0 && paidAmount !== null && phone !== undefined && phone !== null) {
      // The provider can call back before the STK initiation request has saved
      // CheckoutRequestID on its intent. Recover only an unambiguous, recent
      // pending intent for the same customer and paid amount.
      const callbackPhone = formatDarajaMsisdn(String(phone));
      const recentIntents = callbackPhone ? await prisma.wifiPaymentIntent.findMany({
        where: {
          provider: "mpesa",
          status: "pending_confirmation",
          providerReference: null,
          customerPhone: callbackPhone,
          amountKsh: { lte: Math.round(paidAmount) },
          createdAt: { gte: new Date(Date.now() - 2 * 60 * 1000) }
        },
        orderBy: { createdAt: "desc" },
        take: 2
      }) : [];
      if (recentIntents.length === 1) {
        const candidate = recentIntents[0];
        const claimed = await prisma.wifiPaymentIntent.updateMany({
          where: { id: candidate.id, status: "pending_confirmation", providerReference: null },
          data: {
            providerReference: checkoutRequestId,
            rawPayload: callbackVerificationPendingPayload(null, req.body, "callback-arrived-before-provider-reference")
          }
        });
        if (claimed.count === 1) {
          intent = await prisma.wifiPaymentIntent.findUnique({ where: { id: candidate.id }, include: { plan: true } });
        }
      }
    }
    if (!intent) {
      console.warn("M-PESA STK callback matched no payment intent: checkoutRequestId=" + checkoutRequestId);
      if (resultCode === 0) {
        const customerPhone = phone === undefined || phone === null
          ? null
          : formatDarajaMsisdn(String(phone));
        await prisma.wifiMpesaUnmatchedCallback.upsert({
          where: { checkoutRequestId },
          create: {
            checkoutRequestId,
            resultCode,
            resultDescription: callback.ResultDesc ?? null,
            receiptNumber: typeof receipt === "string" ? receipt : null,
            amountKsh: paidAmount === null ? null : Math.round(paidAmount),
            customerPhone,
            rawPayload: req.body as Prisma.InputJsonValue
          },
          update: {
            resultCode,
            resultDescription: callback.ResultDesc ?? null,
            receiptNumber: typeof receipt === "string" ? receipt : null,
            amountKsh: paidAmount === null ? null : Math.round(paidAmount),
            customerPhone,
            rawPayload: req.body as Prisma.InputJsonValue
          }
        });
        // We have durably recorded the captured payment for operator review;
        // acknowledging avoids a callback retry loop without losing the receipt.
        return res.json({ data: { accepted: true, matched: false, reviewRequired: true } });
      }
      return res.json({ data: { accepted: true, matched: false, verificationPending: false } });
    }

    // Already settled (a repeated callback, or the reconciler below got there
    // first): activating again would extend a top-up's access twice.
    if (intent.status === "activated" || intent.status === "confirmed") {
      return res.json({ data: { accepted: true, matched: true, activated: intent.status === "activated", duplicate: true } });
    }

    // The customer cancelled this one and paid again; it went through after
    // all. Credit it (claimable any time) instead of stacking it on.
    if (isCancelledByCustomer(intent.rawPayload)) {
      const credited = resultCode === 0
        ? await creditLatePaidCancelled(prisma, intent.id, { receipt: typeof receipt === "string" ? receipt : null, source: "callback" })
        : null;
      return res.json({ data: { accepted: true, matched: true, activated: false, cancelledByCustomer: true, credited: Boolean(credited) } });
    }

    const expectedMerchantRequestId = rawPayloadMerchantRequestId(intent.rawPayload);
    if (expectedMerchantRequestId && callback.MerchantRequestID !== expectedMerchantRequestId) {
      console.warn("M-PESA STK callback rejected: merchant request id mismatch for checkoutRequestId=" + checkoutRequestId);
      return res.status(400).json({ error: "Invalid M-PESA callback" });
    }

    // Do not let a late failure callback overwrite a success callback that is
    // already waiting for the provider's verification endpoint to recover.
    if (resultCode !== 0 && isCallbackAwaitingMpesaVerification(intent.rawPayload)) {
      return res.json({ data: { accepted: true, matched: true, activated: false, verificationPending: true } });
    }

    if (resultCode === 0) {
      if (paidAmount === null || Math.round(paidAmount) < intent.amountKsh) {
        await prisma.wifiPaymentIntent.update({
          where: { id: intent.id },
          data: {
            rawPayload: req.body as Prisma.InputJsonValue,
            providerReference: checkoutRequestId,
            status: "failed"
          }
        });
        return res.json({
          data: { accepted: true, matched: true, activated: false, resultCode, resultDesc: "Payment amount did not match package price" }
        });
      }

      const callbackPhone = phone === undefined || phone === null ? null : formatDarajaMsisdn(String(phone));
      if (callbackPhone && callbackPhone !== intent.customerPhone) {
        console.warn("M-PESA STK callback rejected: phone mismatch for checkoutRequestId=" + checkoutRequestId);
        return res.status(400).json({ error: "Invalid M-PESA callback" });
      }

      let verification: Awaited<ReturnType<typeof queryWifiStkPush>>;
      try {
        verification = await queryWifiStkPush(checkoutRequestId);
      } catch (error) {
        console.error("M-PESA STK callback verification failed for checkoutRequestId=" + checkoutRequestId, error);
        await prisma.wifiPaymentIntent.updateMany({
          where: { id: intent.id, status: { in: ["pending_confirmation", "failed"] } },
          data: {
            rawPayload: callbackVerificationPendingPayload(intent.rawPayload, req.body, "stk-query-unavailable"),
            providerReference: checkoutRequestId
          }
        });
        // Daraja does not reliably resend callbacks. Acknowledge receipt and
        // let the reconciler retry verification; never grant access here.
        return res.json({ data: { accepted: true, matched: true, activated: false, verificationPending: true } });
      }

      if (!isSuccessfulStkQuery(verification, checkoutRequestId)) {
        console.warn("M-PESA STK callback refused: provider query did not confirm success for checkoutRequestId=" + checkoutRequestId);
        await prisma.wifiPaymentIntent.updateMany({
          where: { id: intent.id, status: { in: ["pending_confirmation", "failed"] } },
          data: {
            rawPayload: callbackVerificationPendingPayload(intent.rawPayload, req.body, "stk-query-not-confirmed"),
            providerReference: checkoutRequestId
          }
        });
        return res.json({ data: { accepted: true, matched: true, activated: false, verificationPending: true } });
      }
    }

    const confirmedAt = resultCode === 0 ? new Date() : null;
    if (resultCode !== 0) {
      await prisma.wifiPaymentIntent.update({
        where: { id: intent.id },
        data: {
          rawPayload: req.body as Prisma.InputJsonValue,
          providerReference: checkoutRequestId,
          status: "failed",
          confirmedAt: null
        }
      });
      return res.json({ data: { accepted: true, matched: true, activated: false, resultCode, resultDesc: callback.ResultDesc } });
    }

    await prisma.$transaction(async (tx) => {
      await tx.wifiPaymentIntent.update({
        where: { id: intent.id },
        data: {
          rawPayload: req.body as Prisma.InputJsonValue,
          providerReference: checkoutRequestId,
          receiptNumber: typeof receipt === "string" ? receipt : intent.receiptNumber,
          status: "confirmed",
          confirmedAt
        }
      });
      await enqueuePaymentActivation(tx, intent.id);
    });

    try {
      const activated = await activateConfirmedPaymentIntentById(intent.id);
      await completePaymentActivationJobForIntent(intent.id);
      return res.json({
        data: toJsonSafe({
          accepted: true,
          matched: true,
          activated: true,
          receipt,
          amount,
          phone,
          paymentIntentId: intent.id,
          entitlementId: "entitlement" in activated ? activated.entitlement?.id ?? null : null,
          pppoeAccountId: "account" in activated ? activated.account.id : null
        })
      });
    } catch (error) {
      console.error("Provider-confirmed Wi-Fi payment queued for activation retry", {
        paymentIntentId: intent.id,
        error: error instanceof Error ? error.message : error
      });
      return res.json({ data: { accepted: true, matched: true, activated: false, activationPending: true, paymentIntentId: intent.id } });
    }
  } catch (error) {
    return next(error);
  }
});

// Polled by the portal on every load, before it decides whether to show the
// normal package list or a promo landing page -- see claimPromoGrant for why
// this takes priority over the returning-device/remembered-access checks
// while a promo is active.
publicRouter.get("/promo", async (_req, res, next) => {
  try {
    const promo = await getLivePromo(prisma);
    if (!promo) return res.json({ data: { active: false } });
    return res.json({
      data: toJsonSafe({
        active: true,
        heading: promo.heading,
        message: promo.message,
        startsAt: promo.startsAt,
        endsAt: promo.endsAt,
        // Tenants-only: the portal keeps packages on sale for everyone else.
        tenantsOnly: promo.housingBuildingId ? { buildingName: config.housing.promoBuildingName } : null
      })
    });
  } catch (error) {
    return next(error);
  }
});

const promoClaimSchema = z.object({
  deviceMac: z.string().trim().min(1),
  move: z.boolean().optional(),
  identityNumber: z.string().trim().min(1).max(80).optional()
});

publicRouter.post("/promo/claim", publicPromoClaimLimit, async (req, res, next) => {
  try {
    const parsed = promoClaimSchema.parse(req.body);
    const promo = await getLivePromo(prisma);
    if (!promo) return res.status(404).json({ error: "This offer has ended." });
    if (promo.housingBuildingId) {
      const identityNumber = String(parsed.identityNumber ?? "").trim();
      if (!identityNumber) {
        return res.status(403).json({
          error: "Enter the ID or passport number registered in CAPTYN Housing to check this offer.",
          code: "identity_required"
        });
      }
      const deviceMac = normalizeDeviceMac(parsed.deviceMac);
      // A phone confirmed by SMS (My WiFi) first; else the number that paid
      // by M-PESA from this device. Never a typed, unconfirmed number.
      const account = await accountFromToken(prisma, req.header("x-captyn-wifi-account") || undefined);
      const phone = account?.phone ?? (deviceMac ? await confirmedPhoneForDevice(prisma, deviceMac) : null);
      let standing: HousingStanding | null = null;
      let unavailable = false;
      if (phone) {
        try {
          standing = await fetchHousingStanding(promo.housingBuildingId, phone, identityNumber);
        } catch (error) {
          unavailable = true;
          console.warn("Promo housing check failed:", error instanceof Error ? error.message : error);
        }
      }
      // Housing names the promo's building; the configured name covers older Housing builds.
      const gate = promoGateResult(standing?.buildingName || config.housing.promoBuildingName, phone, standing, unavailable);
      if (!gate.allowed) return res.status(gate.code === "housing_unavailable" ? 503 : 403).json({ error: gate.message, code: gate.code });
      // One device per house, the tenant's choice.
      if (deviceMac && phone && gate.houseNumber) {
        const assigned = await assignHouseGrant(prisma, {
          promoId: promo.id, buildingId: promo.housingBuildingId, houseNumber: gate.houseNumber, phone, deviceMac, move: Boolean(parsed.move)
        });
        if (assigned.status === "other_device") {
          const other = await prisma.wifiDevice.findUnique({ where: { mac: assigned.deviceMac }, select: { hostName: true } });
          return res.status(409).json({
            error: `House ${gate.houseNumber}'s free access is on another device${other?.hostName ? ` (${other.hostName})` : ""}.`,
            code: "promo_on_other_device",
            data: { houseNumber: gate.houseNumber, deviceName: other?.hostName ?? null }
          });
        }
        if (assigned.movedFrom) void releaseMovedGrant(assigned.movedFrom);
      }
    }
    const grant = await claimPromoGrant(prisma, promo, parsed.deviceMac);
    return res.json({ data: toJsonSafe(grant) });
  } catch (error) {
    if (error instanceof PromoClaimError) return res.status(409).json({ error: error.message });
    return next(error);
  }
});

// How each portal sign-in went (see reportSignInTiming in the portal), so
// "it's slow" can be answered with numbers per path and per step.
const publicSignInTimingLimit = clientRateLimit({ name: "public-sign-in-timing", windowMs: 60_000, max: 20, key: ipKey });
const signInTimingSchema = z.object({
  trigger: z.enum(["new_access", "manual", "returning"]),
  path: z.enum(["server", "router", "already_online", "none"]),
  outcome: z.enum(["connected", "redirected_to_router", "not_online", "signed_out", "refused"]),
  totalMs: z.number().int().min(0).max(10 * 60 * 1000),
  steps: z.record(z.string().max(40), z.number().int().min(0).max(10 * 60 * 1000)).optional()
});
publicRouter.post("/sign-in-timing", publicSignInTimingLimit, async (req, res) => {
  const parsed = signInTimingSchema.safeParse(req.body ?? {});
  if (parsed.success) {
    const steps = parsed.data.steps && Object.keys(parsed.data.steps).length <= 12 ? parsed.data.steps : undefined;
    await prisma.wifiSignInTiming.create({
      data: { ...parsed.data, steps, userAgent: String(req.headers["user-agent"] || "").slice(0, 160) || null }
    }).catch(() => {});
  }
  res.status(204).end();
});

// Errors the portal showed a customer (or threw), so a device that "can't
// buy" leaves evidence in the API log instead of failing silently.
const publicClientErrorLimit = clientRateLimit({ name: "public-client-error", windowMs: 60_000, max: 20, key: ipKey });
const clientErrorSchema = z.object({
  message: z.string().max(400),
  kind: z.string().max(40).optional(),
  deviceMac: z.string().max(40).optional().nullable(),
  page: z.string().max(300).optional()
});
publicRouter.post("/client-errors", publicClientErrorLimit, (req, res) => {
  const parsed = clientErrorSchema.safeParse(req.body ?? {});
  if (parsed.success) {
    const { message, kind, deviceMac, page } = parsed.data;
    console.warn(`Portal ${kind || "error"}: ${message} | mac=${deviceMac || "-"} | page=${page || "-"} | ua=${String(req.headers["user-agent"] || "").slice(0, 160)}`);
  }
  res.status(204).end();
});

// ---------- Weekly rewards (see services/loyalty.ts) ----------

// The phone a portal visit belongs to: the signed-in number, or the number
// that last paid from this device.
async function loyaltyPhone(usernameRaw: unknown, deviceMacRaw: unknown): Promise<string | null> {
  const usernameInput = typeof usernameRaw === "string" ? usernameRaw.trim() : "";
  const username = usernameInput ? normalizeWifiUsername(usernameInput) : "";
  if (/^254\d{9}$/.test(username)) return username;
  if (usernameInput) {
    const entitlement = await prisma.wifiEntitlement.findFirst({ where: { username: usernameInput }, orderBy: { createdAt: "desc" }, select: { customerPhone: true } });
    if (entitlement?.customerPhone) return entitlement.customerPhone;
  }
  const deviceMac = normalizeDeviceMac(typeof deviceMacRaw === "string" ? deviceMacRaw : null);
  if (!deviceMac) return null;
  const last = await prisma.wifiPaymentIntent.findFirst({
    where: { deviceMac, status: "activated", amountKsh: { gt: 0 }, createdAt: { gte: new Date(Date.now() - 60 * 24 * 3600 * 1000) } },
    orderBy: { createdAt: "desc" },
    select: { customerPhone: true }
  });
  return last?.customerPhone ?? null;
}

// A customer's rank and monthly spend are theirs: the caller proves the phone
// with a My WiFi sign-in, the package's login, or a device the router sees at
// that address. (A username or MAC alone used to be enough -- older packages'
// usernames are phone numbers, so anyone could look up anyone's spending.)
const loyaltyIdentitySchema = z.object({
  username: z.string().trim().max(80).optional().nullable(),
  password: z.string().max(200).optional().nullable(),
  deviceMac: z.string().trim().max(40).optional().nullable(),
  deviceIp: z.string().trim().max(60).optional().nullable()
});

async function provenLoyaltyPhone(body: z.infer<typeof loyaltyIdentitySchema>, accountHeader?: string) {
  const account = await accountFromToken(prisma, accountHeader);
  if (account?.phone) return account.phone;
  if (body.username && body.password) {
    const owner = await prisma.wifiEntitlement.findFirst({
      where: { username: body.username },
      orderBy: { createdAt: "desc" },
      select: { customerPhone: true, cleartextSecret: true }
    });
    if (owner && owner.cleartextSecret === body.password) return owner.customerPhone;
  }
  return provenDevicePhone(body.deviceMac, body.deviceIp);
}

// Portals from before the POST only learn whether rewards are on.
publicRouter.get("/loyalty/me", publicDeviceLookupLimit, async (_req, res, next) => {
  try {
    const { setting } = await monthStandings(prisma, new Date());
    return res.json({ data: { enabled: setting.enabled, known: false } });
  } catch (error) {
    return next(error);
  }
});

publicRouter.post("/loyalty/me", publicDeviceLookupLimit, async (req, res, next) => {
  try {
    const now = new Date();
    const identity = loyaltyIdentitySchema.safeParse(req.body ?? {});
    const phone = identity.success ? await provenLoyaltyPhone(identity.data, req.header("x-captyn-wifi-account") || undefined) : null;
    const { setting, month, ranked } = await monthStandings(prisma, now);
    if (!setting.enabled || !phone) return res.json({ data: { enabled: setting.enabled, known: Boolean(phone) } });
    const tiers = setting.tierList;
    const index = ranked.findIndex((entry) => entry.phone === phone);

    let standing: Record<string, unknown>;
    if (index < 0) {
      const days = await prisma.$queryRaw<Array<{ days: number }>>(Prisma.sql`
        SELECT COUNT(DISTINCT ("createdAt" + interval '3 hours')::date)::int AS days FROM "WifiPaymentIntent"
        WHERE "customerPhone" = ${phone} AND status = 'activated' AND "amountKsh" > 0 AND "createdAt" >= ${nairobiMonthStart(now)}`);
      const paidDays = days[0]?.days ?? 0;
      standing = { ranked: false, paidDays, daysToQualify: Math.max(1, setting.minPaidDays - paidDays) };
    } else {
      const me = ranked[index];
      const rank = index + 1;
      const tier = tierForRank(tiers, rank);
      const tierIndex = tier ? tiers.indexOf(tier) : tiers.length;
      const better = tierIndex > 0 ? tiers[tierIndex - 1] : null;
      const nextRank = climbGap(ranked, index, index - 1);
      const nextTier = better ? climbGap(ranked, index, Math.min(index - 1, better.maxRank - 1)) : null;
      standing = {
        ranked: true,
        rank,
        points: me.score,
        paidDays: me.paidDays,
        spentKsh: me.spentKsh,
        tier: tier?.name ?? null,
        nextRank: nextRank ? { rank: rank - 1, ...nextRank } : null,
        nextTier: better && nextTier ? { name: better.name, ...nextTier } : null
      };
    }

    const reward = await prisma.wifiLoyaltyReward.findFirst({
      where: { customerPhone: phone, status: "available", expiresAt: { gt: now } },
      orderBy: { createdAt: "desc" },
      include: { round: { select: { month: true } } }
    });
    let rewardView: Record<string, unknown> | null = null;
    if (reward) {
      rewardView = { id: reward.id, tier: reward.tier, rank: reward.rank, month: reward.round.month, expiresAt: reward.expiresAt, freeSeconds: reward.freeSeconds };
    }

    return res.json({
      data: toJsonSafe({
        enabled: true,
        known: true,
        month,
        rankedCount: ranked.length,
        minPaidDays: setting.minPaidDays,
        tiers: tiers.map((tier) => ({ name: tier.name, maxRank: tier.maxRank })),
        standing,
        reward: rewardView
      })
    });
  } catch (error) {
    return next(error);
  }
});

const rewardIdentitySchema = z.object({
  username: z.string().trim().optional().nullable(),
  password: z.string().min(1).optional().nullable(),
  deviceMac: z.string().trim().optional().nullable()
});

async function ownedAvailableReward(rewardId: string, body: z.infer<typeof rewardIdentitySchema>) {
  const reward = await prisma.wifiLoyaltyReward.findUnique({ where: { id: rewardId } });
  if (!reward) throw new PublicRouteError(404, "Reward not found.");
  const phone = await loyaltyPhone(body.username, body.deviceMac);
  const owner = body.username && body.password ? await prisma.wifiEntitlement.findFirst({ where: { username: body.username, customerPhone: reward.customerPhone }, orderBy: { createdAt: "desc" } }) : null;
  if (phone !== reward.customerPhone || !owner || owner.cleartextSecret !== body.password) throw new PublicRouteError(403, "Sign in to the WiFi account that received this reward.");
  if (reward.status !== "available") throw new PublicRouteError(409, "This reward has already been used.");
  if (reward.expiresAt && reward.expiresAt <= new Date()) throw new PublicRouteError(410, "This reward has expired.");
  return reward;
}

// The free-time card: the reward becomes a credit and starts on this device now.
publicRouter.post("/loyalty/rewards/:id/free", publicCreditActivationLimit, async (req, res, next) => {
  try {
    const body = rewardIdentitySchema.parse(req.body ?? {});
    const deviceMac = normalizeDeviceMac(body.deviceMac);
    if (!deviceMac) return res.status(400).json({ error: "Connect to CAPTYN WiFi, then reopen this page to use your reward." });
    const reward = await ownedAvailableReward(req.params.id, body);
    const now = new Date();
    const claimed = await prisma.wifiLoyaltyReward.updateMany({
      where: { id: reward.id, status: "available" },
      data: { status: "claimed", choice: "free", claimedAt: now }
    });
    if (!claimed.count) return res.status(409).json({ error: "This reward has already been used." });
    const credit = await prisma.wifiCredit.create({
      data: {
        customerPhone: reward.customerPhone,
        deviceMac,
        durationSeconds: reward.freeSeconds,
        reason: LOYALTY_REASON,
        sourceReference: `loyalty-reward:${reward.id}`,
        expiresAt: new Date(now.getTime() + 24 * 3600 * 1000),
        createdBy: "loyalty"
      }
    });
    let activated;
    try {
      const account = await accountFromToken(prisma, req.header("x-captyn-wifi-account") || undefined);
      activated = await activateWifiCredit(credit.id, { username: body.username, password: body.password, deviceMac }, account?.phone ?? null);
    } catch (error) {
      // Starting the free time failed: give the reward back instead of
      // leaving it marked used with nothing to show for it.
      await prisma.wifiCredit.deleteMany({ where: { id: credit.id, consumedAt: null } }).catch(() => {});
      await prisma.wifiLoyaltyReward.updateMany({ where: { id: reward.id, status: "claimed" }, data: { status: "available", choice: null, claimedAt: null } }).catch(() => {});
      throw error;
    }
    return res.status(201).json({
      data: toJsonSafe({
        id: activated.intent.id,
        status: activated.intent.status,
        sourceReference: activated.intent.sourceReference,
        entitlement: await publicEntitlement(activated.entitlement),
        extended: activated.extended
      })
    });
  } catch (error) {
    if (error instanceof PublicRouteError) return res.status(error.statusCode).json({ error: error.message });
    return next(error);
  }
});

// Paid reward package cards are retired; this route stays as a clear response
// for open tabs or bookmarked clients running an older portal script.
publicRouter.post("/loyalty/rewards/:id/pay", publicPaymentIpLimit, (_req, res) => {
  return res.status(410).json({ error: "Paid reward packages are no longer offered. Claim your free-time reward instead." });
});

const creditListAuthSchema = z.object({ username: z.string().trim().min(1), password: z.string().min(1), deviceMac: z.string().trim().optional().nullable() });

publicRouter.post("/credits/redeemable", publicCreditActivationLimit, async (req, res, next) => {
  try {
    const parsed = creditListAuthSchema.parse(req.body);
    const owner = await prisma.wifiEntitlement.findFirst({ where: { username: parsed.username }, orderBy: { createdAt: "desc" } });
    if (!owner || owner.cleartextSecret !== parsed.password) return res.status(403).json({ error: "Sign in to view credits for this WiFi account." });
    const now = new Date();
    const deviceMac = normalizeDeviceMac(parsed.deviceMac);
    const credits = await prisma.wifiCredit.findMany({
      where: { AND: [activeCreditWhere(now), { customerPhone: owner.customerPhone }, { OR: [{ deviceMac: null }, ...(deviceMac ? [{ deviceMac }] : [])] }] },
      orderBy: { createdAt: "desc" }, take: 20
    });
    const notifications = credits.map((credit) => publicCreditNotification(credit, now));
    return res.json({ data: toJsonSafe({ notifications, unreadCount: notifications.length }) });
  } catch (error) { return next(error); }
});

// Credits on the number that last paid from this device, for a device whose
// package has ended (the portal forgot its login). See provenDevicePhone.
publicRouter.post("/credits/by-device", publicDeviceLookupLimit, async (req, res, next) => {
  try {
    const phone = await provenDevicePhone(req.body?.deviceMac, req.body?.deviceIp);
    if (!phone) return res.json({ data: { notifications: [], unreadCount: 0 } });
    const now = new Date();
    const mac = normalizeDeviceMac(String(req.body?.deviceMac ?? ""));
    const credits = await prisma.wifiCredit.findMany({
      where: { AND: [activeCreditWhere(now), { customerPhone: phone }, { OR: [{ deviceMac: null }, ...(mac ? [{ deviceMac: mac }] : [])] }] },
      orderBy: { createdAt: "desc" }, take: 20
    });
    const notifications = credits.map((credit) => publicCreditNotification(credit, now));
    return res.json({ data: toJsonSafe({ notifications, unreadCount: notifications.length }) });
  } catch (error) { return next(error); }
});

// Credits waiting on a phone confirmed in My WiFi (e.g. the house-link reward),
// for a device that has no package login yet.
publicRouter.get("/credits/account", publicCreditActivationLimit, async (req, res, next) => {
  try {
    const account = await accountFromToken(prisma, req.header("x-captyn-wifi-account") || undefined);
    if (!account) return res.status(401).json({ error: "Confirm your phone number in My WiFi." });
    const now = new Date();
    const deviceMac = normalizeDeviceMac(typeof req.query.deviceMac === "string" ? req.query.deviceMac : null);
    const credits = await prisma.wifiCredit.findMany({
      where: { AND: [activeCreditWhere(now), { customerPhone: account.phone }, { OR: [{ deviceMac: null }, ...(deviceMac ? [{ deviceMac }] : [])] }] },
      orderBy: { createdAt: "desc" }, take: 20
    });
    const notifications = credits.map((credit) => publicCreditNotification(credit, now));
    return res.json({ data: toJsonSafe({ notifications, unreadCount: notifications.length }) });
  } catch (error) { return next(error); }
});

publicRouter.post("/credits/:id/activate", publicCreditActivationLimit, async (req, res, next) => {
  try {
    const parsed = creditActivationSchema.parse(req.body);
    const account = await accountFromToken(prisma, req.header("x-captyn-wifi-account") || undefined);
    const proven = account?.phone ?? (await provenDevicePhone(parsed.deviceMac, parsed.deviceIp));
    const activated = await activateWifiCredit(req.params.id, parsed, proven);
    return res.status(201).json({
      data: toJsonSafe({
        id: activated.intent.id,
        status: activated.intent.status,
        sourceReference: activated.intent.sourceReference,
        amountKsh: activated.intent.amountKsh,
        entitlement: await publicEntitlement(activated.entitlement),
        extended: activated.extended
      })
    });
  } catch (error) {
    if (error instanceof PublicRouteError) {
      return res.status(error.statusCode).json({ error: error.message });
    }
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      return res.status(409).json({ error: "This credit has already been activated." });
    }
    return next(error);
  }
});

const notificationAuthSchema = z.object({ username: z.string().trim().min(1), password: z.string().min(1) });

publicRouter.post("/notifications", async (req, res, next) => {
  try {
    const parsed = notificationAuthSchema.parse(req.body);
    const owner = await prisma.wifiEntitlement.findFirst({ where: { username: parsed.username }, orderBy: { createdAt: "desc" } });
    if (!owner || owner.cleartextSecret !== parsed.password) return res.status(403).json({ error: "Sign in to view account notifications." });
    const notifications = await prisma.wifiNotification.findMany({ where: { customerPhone: owner.customerPhone }, orderBy: { createdAt: "desc" }, take: 20 });
    const unreadCount = notifications.filter((item) => !item.readAt).length;
    return res.json({ data: toJsonSafe({ notifications, unreadCount }) });
  } catch (error) { return next(error); }
});

publicRouter.post("/notifications/:id/read", async (req, res, next) => {
  try {
    const parsed = notificationAuthSchema.parse(req.body);
    const owner = await prisma.wifiEntitlement.findFirst({ where: { username: parsed.username }, orderBy: { createdAt: "desc" } });
    if (!owner || owner.cleartextSecret !== parsed.password) return res.status(403).json({ error: "Sign in to update account notifications." });
    await prisma.wifiNotification.updateMany({ where: { id: req.params.id, customerPhone: owner.customerPhone, readAt: null }, data: { readAt: new Date() } });
    return res.json({ data: { ok: true } });
  } catch (error) { return next(error); }
});

// The callback refuses to activate until an STK query confirms the payment,
// and answers 503 when that query isn't conclusive yet -- but Safaricom
// doesn't resend callbacks, so such a payment sat pending until the worker
// marked it failed, even when the customer had paid. Ask M-PESA directly
// about payments still pending after the prompt should have been answered.
const RECONCILE_AFTER_MS = 90_000;
// A success callback whose STK query check was throttled (429; 1 in 8 success
// callbacks on 5-6 Dec 2026) waited for the 2-minute round: 3-4 minutes of
// "Check your phone" after paying. Those are re-checked every 15 s instead
// (callbackOnly), still only granting access once M-PESA's query confirms.
const CALLBACK_RECHECK_WINDOW_MS = 30 * 60 * 1000;
// Keep delayed but provider-confirmed purchases recoverable across a full day.
const RECONCILE_WINDOW_MS = 24 * 60 * 60 * 1000;

export async function reconcilePendingMpesaPayments({ callbackOnly = false } = {}): Promise<{ queued: number; failed: number }> {
  const now = Date.now();
  const reconciliationWindow = {
    provider: "mpesa",
    providerReference: { not: null },
    createdAt: { lt: new Date(now - RECONCILE_AFTER_MS), gt: new Date(now - RECONCILE_WINDOW_MS) }
  };
  if (callbackOnly) {
    const waiting = await prisma.wifiPaymentIntent.findMany({
      where: {
        provider: "mpesa",
        providerReference: { not: null },
        status: { in: ["pending_confirmation", "failed"] },
        createdAt: { gt: new Date(now - CALLBACK_RECHECK_WINDOW_MS) },
        rawPayload: { path: ["_callbackVerificationPending"], equals: true }
      },
      orderBy: { createdAt: "asc" },
      take: 5
    });
    return settleByStkQuery(waiting, now);
  }
  const pending = await prisma.wifiPaymentIntent.findMany({
    where: { ...reconciliationWindow, status: { in: ["pending_confirmation", "confirmed"] } },
    orderBy: { createdAt: "asc" },
    take: 20
  });
  // Recover recent intents that the old callback path may have marked failed
  // after Daraja's STK Query endpoint errored. Only a successful provider query
  // can reopen one, and this small separate batch cannot starve pending checks.
  // Failures M-PESA itself reported are final and skipped, or the newest
  // cancelled prompts get re-queried every round for a whole day.
  const recentlyFailed = (await prisma.wifiPaymentIntent.findMany({
    where: { ...reconciliationWindow, status: "failed" },
    orderBy: { createdAt: "desc" },
    take: 50
  })).filter((intent) => !isCallbackSettledFailure(intent.rawPayload)).slice(0, 5);
  return settleByStkQuery([...pending, ...recentlyFailed], now);
}

async function settleByStkQuery(candidates: Awaited<ReturnType<typeof prisma.wifiPaymentIntent.findMany>>, now: number) {
  let queued = 0;
  let failed = 0;
  for (const intent of candidates) {
    const checkoutRequestId = intent.providerReference as string;
    let query: Awaited<ReturnType<typeof queryWifiStkPush>>;
    try {
      query = await queryWifiStkPush(checkoutRequestId, { background: true });
    } catch (error) {
      // Throttled: stop this round rather than hammer Daraja (and keep the
      // budget for callbacks); the rest are checked next round.
      if (error instanceof MpesaThrottledError) break;
      continue; // still processing, or Daraja unreachable -- try next round
    }
    if (query?.CheckoutRequestID !== checkoutRequestId || query.ResultCode === undefined || query.ResultCode === null || query.ResultCode === "") continue;

    const resultCode = Number(query.ResultCode);
    const rawPayload = {
      source: "stk-query",
      Body: { stkCallback: { CheckoutRequestID: checkoutRequestId, ResultCode: resultCode, ResultDesc: query.ResultDesc } }
    } as Prisma.InputJsonValue;

    if (isSuccessfulStkQuery(query, checkoutRequestId)) {
      if (isCancelledByCustomer(intent.rawPayload)) {
        if (await creditLatePaidCancelled(prisma, intent.id, { source: "stk-query" })) queued += 1;
        continue;
      }
      const confirmedAt = new Date();
      // Keep the waiting callback (and its receipt code) alongside the query answer.
      const receipt = pendingCallbackReceipt(intent.rawPayload);
      const pendingCallback = isCallbackAwaitingMpesaVerification(intent.rawPayload) ? (intent.rawPayload as Record<string, Prisma.InputJsonValue>) : null;
      const confirmedPayload = pendingCallback
        ? ({ ...(rawPayload as Record<string, Prisma.InputJsonValue>), MerchantRequestID: pendingCallback.MerchantRequestID, _callbackPayload: pendingCallback._callbackPayload, _callbackReceivedAt: pendingCallback._callbackReceivedAt } as Prisma.InputJsonValue)
        : rawPayload;
      if (intent.status === "pending_confirmation" || intent.status === "failed") {
        const enqueued = await prisma.$transaction(async (tx) => {
          const claimed = await tx.wifiPaymentIntent.updateMany({
            where: { id: intent.id, status: intent.status },
            data: { status: "confirmed", confirmedAt, rawPayload: confirmedPayload, ...(receipt && !intent.receiptNumber ? { receiptNumber: receipt } : {}) }
          });
          if (claimed.count === 0) return false; // callback settled it meanwhile
          await enqueuePaymentActivation(tx, intent.id);
          return true;
        });
        if (!enqueued) continue;
        queued += 1;
      } else {
        await prisma.$transaction((tx) => enqueuePaymentActivation(tx, intent.id));
        queued += 1;
      }
      // A database-backed worker provisions confirmed payments independently
      // of callback delivery and records every retry durably.
    } else {
      // A success callback is independent evidence that the customer paid.
      // Daraja's query endpoint can lag or fail, so do not discard that payment
      // based only on a contradictory/incomplete query response.
      if (isCallbackAwaitingMpesaVerification(intent.rawPayload)) continue;
      // Still processing at M-PESA: keep the customer on "Check your phone".
      if (intent.status === "pending_confirmation" && stkQueryKeepsWaiting(resultCode, now - intent.createdAt.getTime())) continue;
      const updated = await prisma.wifiPaymentIntent.updateMany({
        where: { id: intent.id, status: "pending_confirmation" },
        data: { status: "failed", rawPayload }
      });
      failed += updated.count;
    }
  }
  return { queued, failed };
}
