import type { Prisma, PrismaClient } from "@prisma/client";
import { grantWifiCredit } from "./credits.js";
import { applyEntitlementRadius } from "./entitlementRadius.js";

// Double payments. On 3 Dec 2026 a customer's first M-PESA confirmation never
// arrived, so the page kept waiting; they paid again 2 minutes later, then the
// reconciler confirmed the first one too and stacked it on the same package
// (8 hours overnight instead of the 4 they meant to buy).
//
// Two guards:
//  - The page won't send a second prompt while one is unconfirmed; the
//    customer can cancel the first. A cancelled payment that M-PESA later
//    reports as paid becomes a credit (claimable any time), never stacked time.
//  - Payments > Needs attention lists the same phone paying twice for the
//    same package within minutes, with "Give back as credit".

const DOUBLE_WINDOW_MS = 10 * 60 * 1000;

type Raw = Record<string, unknown>;
const asRaw = (raw: unknown): Raw => (raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Raw) : {});

export function isCancelledByCustomer(raw: unknown): boolean {
  return asRaw(raw).cancelledByCustomer === true;
}

// Keeps everything already recorded (MerchantRequestID is how a late callback
// is checked), adds when and that the customer cancelled.
export function cancelledPayload(raw: unknown, now = new Date()): Prisma.InputJsonValue {
  return { ...asRaw(raw), cancelledByCustomer: true, cancelledAt: now.toISOString() } as Prisma.InputJsonValue;
}

// A cancelled payment M-PESA says was paid after all: credit it once, as the
// package's time, claimable whenever they like. Returns null if it wasn't a
// cancelled payment or was already handled.
export async function creditLatePaidCancelled(
  prisma: PrismaClient,
  intentId: string,
  evidence: { receipt?: string | null; source: string }
) {
  const intent = await prisma.wifiPaymentIntent.findUnique({ where: { id: intentId }, include: { plan: true } });
  if (!intent || !isCancelledByCustomer(intent.rawPayload)) return null;
  const raw = asRaw(intent.rawPayload);
  if (raw.creditId) return { creditId: String(raw.creditId), alreadyCredited: true };
  const claimed = await prisma.wifiPaymentIntent.updateMany({
    where: { id: intent.id, status: { in: ["failed", "pending_confirmation"] } },
    data: {
      status: "activated",
      confirmedAt: new Date(),
      ...(evidence.receipt ? { receiptNumber: evidence.receipt } : {}),
      rawPayload: { ...raw, latePaidAfterCancel: true, latePaidSource: evidence.source } as Prisma.InputJsonValue
    }
  });
  if (claimed.count !== 1) return null;
  const credit = await grantWifiCredit(prisma, {
    customerPhone: intent.customerPhone,
    deviceMac: intent.deviceMac,
    siteId: intent.siteId,
    planId: intent.planId,
    durationSeconds: intent.plan.durationSeconds,
    rateLimit: intent.plan.rateLimit,
    deviceLimit: intent.deviceCount ?? intent.plan.deviceLimit,
    reason: "MANUAL_ADJUSTMENT",
    sourceReference: `cancelled-paid-${intent.id}`,
    expiresAt: new Date(Date.now() + 60 * 24 * 3600 * 1000),
    createdBy: "system: cancelled payment went through",
    metadata: {
      title: "Your payment went through",
      message: `The KSh ${intent.amountKsh} payment you cancelled reached us after all. It's saved as ${intent.plan.name}: tap Activate whenever you want to use it.`,
      paymentIntentId: intent.id
    }
  });
  await prisma.wifiPaymentIntent.update({
    where: { id: intent.id },
    data: { rawPayload: { ...raw, latePaidAfterCancel: true, latePaidSource: evidence.source, creditId: credit.id } as Prisma.InputJsonValue }
  });
  return { creditId: credit.id, alreadyCredited: false };
}

export type PaymentRow = {
  id: string;
  customerPhone: string;
  planId: string;
  purpose: string | null;
  amountKsh: number;
  createdAt: Date;
  targetEntitlementId: string | null;
  ownEntitlementId: string | null;
  rawPayload: unknown;
};

// Pure: pairs where one payment created a package and another, minutes
// apart, for the same phone and package, was stacked onto it. The stacked
// one is the extra. Already given back = left out.
export function pairDoublePayments(rows: PaymentRow[]) {
  const pairs: Array<{ extra: PaymentRow; first: PaymentRow; entitlementId: string }> = [];
  for (const extra of rows) {
    if (extra.ownEntitlementId || !extra.targetEntitlementId || asRaw(extra.rawPayload).doubleCreditId) continue;
    const first = rows.find((other) =>
      other.id !== extra.id &&
      other.ownEntitlementId === extra.targetEntitlementId &&
      other.customerPhone === extra.customerPhone &&
      other.planId === extra.planId &&
      (other.purpose ?? "purchase") === "purchase" &&
      (extra.purpose ?? "purchase") === "purchase" &&
      Math.abs(other.createdAt.getTime() - extra.createdAt.getTime()) <= DOUBLE_WINDOW_MS
    );
    if (first) pairs.push({ extra, first, entitlementId: extra.targetEntitlementId });
  }
  return pairs;
}

export async function listDoublePayments(prisma: PrismaClient, days = 7) {
  const since = new Date(Date.now() - days * 24 * 3600 * 1000);
  const intents = await prisma.wifiPaymentIntent.findMany({
    where: { provider: "mpesa", status: "activated", amountKsh: { gt: 0 }, createdAt: { gte: since } },
    select: {
      id: true, customerPhone: true, planId: true, purpose: true, amountKsh: true, createdAt: true,
      targetEntitlementId: true, rawPayload: true, receiptNumber: true, deviceMac: true,
      entitlement: { select: { id: true } }, plan: { select: { name: true, durationSeconds: true } }
    }
  });
  const rows: PaymentRow[] = intents.map((i) => ({ ...i, ownEntitlementId: i.entitlement?.id ?? null }));
  const pairs = pairDoublePayments(rows);
  const entitlements = pairs.length
    ? await prisma.wifiEntitlement.findMany({ where: { id: { in: pairs.map((p) => p.entitlementId) } }, select: { id: true, expiresAt: true } })
    : [];
  const ends = new Map(entitlements.map((e) => [e.id, e.expiresAt]));
  const byId = new Map(intents.map((i) => [i.id, i]));
  return pairs.map(({ extra, first, entitlementId }) => {
    const full = byId.get(extra.id)!;
    const expiresAt = ends.get(entitlementId) ?? null;
    const leftSeconds = expiresAt ? Math.max(0, Math.round((expiresAt.getTime() - Date.now()) / 1000)) : 0;
    return {
      kind: "double" as const,
      paymentIntentId: extra.id,
      phone: extra.customerPhone,
      amountKsh: extra.amountKsh,
      packageName: full.plan.name,
      paidAt: extra.createdAt,
      otherPaidAt: first.createdAt,
      receipt: full.receiptNumber,
      packageEndsAt: expiresAt,
      // What "Give back as credit" can move: the package's time, but never
      // more than is still left on it.
      creditSeconds: Math.min(full.plan.durationSeconds, leftSeconds)
    };
  });
}

// "Give back as credit": take the stacked payment's time back off the package
// (only what is still left), push the new end time to RADIUS, and credit that
// time so they can start it whenever they like. Recorded with who did it.
export async function giveBackDoubleAsCredit(
  prisma: PrismaClient,
  paymentIntentId: string,
  by: { actor: { id: string; name: string | null }; email: string | null }
): Promise<{ creditId: string; hours: number; packageEndsAt: Date } | { status: number; error: string }> {
  const row = (await listDoublePayments(prisma, 30)).find((item) => item.paymentIntentId === paymentIntentId);
  if (!row) return { status: 404, error: "Not a double payment, or already given back." };
  const intent = await prisma.wifiPaymentIntent.findUniqueOrThrow({ where: { id: paymentIntentId }, include: { plan: true } });
  const now = new Date();
  const moved = await prisma.$transaction(async (tx) => {
    const entitlement = await tx.wifiEntitlement.findUniqueOrThrow({ where: { id: intent.targetEntitlementId! }, include: { projection: true } });
    const seconds = Math.min(intent.plan.durationSeconds, Math.max(0, Math.floor((entitlement.expiresAt.getTime() - now.getTime()) / 1000)));
    if (seconds < 300) return null;
    const updated = await tx.wifiEntitlement.update({
      where: { id: entitlement.id },
      data: { expiresAt: new Date(entitlement.expiresAt.getTime() - seconds * 1000) },
      include: { projection: true }
    });
    await applyEntitlementRadius(tx, updated, now);
    // Marked inside the same transaction so a second click can't do it twice.
    await tx.wifiPaymentIntent.update({
      where: { id: intent.id },
      data: { rawPayload: { ...asRaw(intent.rawPayload), doubleCreditId: "pending", doubleCreditSeconds: seconds } as Prisma.InputJsonValue }
    });
    return { seconds, packageEndsAt: updated.expiresAt };
  });
  if (!moved) return { status: 409, error: "Less than 5 minutes left on that package: nothing to give back." };
  const hours = Math.round((moved.seconds / 3600) * 100) / 100;
  const credit = await grantWifiCredit(prisma, {
    customerPhone: intent.customerPhone,
    deviceMac: intent.deviceMac,
    siteId: intent.siteId,
    planId: intent.planId,
    durationSeconds: moved.seconds,
    rateLimit: intent.plan.rateLimit,
    deviceLimit: intent.deviceCount ?? intent.plan.deviceLimit,
    reason: "MANUAL_ADJUSTMENT",
    sourceReference: `double-${intent.id}`,
    expiresAt: new Date(now.getTime() + 60 * 24 * 3600 * 1000),
    createdBy: by.email,
    metadata: {
      title: "You paid twice: saved as free time",
      message: `You paid for ${intent.plan.name} twice. The second payment (KSh ${intent.amountKsh}) is saved as ${hours} hours: tap Activate whenever you want to use it.`,
      paymentIntentId: intent.id
    }
  });
  await prisma.wifiPaymentIntent.update({
    where: { id: intent.id },
    data: { rawPayload: { ...asRaw(intent.rawPayload), doubleCreditId: credit.id, doubleCreditSeconds: moved.seconds } as Prisma.InputJsonValue }
  });
  await prisma.wifiAuditEvent.create({
    data: {
      actorId: by.actor.id, actorName: by.actor.name, action: "payment.double_credited", target: intent.customerPhone,
      detail: { paymentIntentId: intent.id, creditId: credit.id, hours, packageEndsAtBefore: row.packageEndsAt, packageEndsAtAfter: moved.packageEndsAt }
    }
  });
  return { creditId: credit.id, hours, packageEndsAt: moved.packageEndsAt };
}
