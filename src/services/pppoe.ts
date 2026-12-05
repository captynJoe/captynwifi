import { Prisma } from "@prisma/client";
import { config } from "../config.js";
import { applyRadiusProjectionRows } from "./radiusSqlApply.js";
import { createRadiusSecret, normalizeWifiUsername } from "./radiusProjection.js";

const MIN_MONTH_SECONDS = 28 * 24 * 60 * 60;
const DAY_SECONDS = 24 * 60 * 60;

// Pay as you go: each speed's monthly plan is its price list. Customers buy
// any number of days from 15 up (no upper limit, the user's call on
// 2026-12-05). 30+ days cost the plan's own daily rate; 15-29 days the same
// rate +20% so a month stays the better deal. Rounded up to KSh 10.
export const PPPOE_MIN_DAYS = 15;
export const PPPOE_FULL_RATE_DAYS = 30;
const SHORT_PERIOD_PREMIUM_PERCENT = 20;
// Not a business limit: just stops a typo from asking M-PESA for millions.
export const PPPOE_MAX_DAYS = 3650;

// Every way the same Kenyan number is stored: +2547..., 2547..., 07...
export function pppoePhoneVariants(phone: string): string[] {
  const digits = String(phone ?? "").replace(/\D/g, "");
  const match = /^(?:254|0)?([17]\d{8})$/.exec(digits);
  if (!match) return [phone];
  const subscriber = match[1];
  return [`+254${subscriber}`, `254${subscriber}`, `0${subscriber}`];
}

export function pppoePriceKsh(plan: { priceKsh: number; durationSeconds: number }, days: number): number {
  const planDays = Math.max(1, Math.round(plan.durationSeconds / DAY_SECONDS));
  const percent = 100 + (days < PPPOE_FULL_RATE_DAYS ? SHORT_PERIOD_PREMIUM_PERCENT : 0);
  // Integer arithmetic so 30 days of a 30-day plan is exactly its price.
  const numerator = plan.priceKsh * days * percent;
  const denominator = planDays * 100;
  return Math.ceil(numerator / (denominator * 10)) * 10;
}

// Changing speed mid-period: the days left are converted by value, so
// nobody gains or loses money by switching.
export function convertRemainingSeconds(
  remainingSeconds: number,
  from: { priceKsh: number; durationSeconds: number },
  to: { priceKsh: number; durationSeconds: number }
): number {
  if (remainingSeconds <= 0) return 0;
  const fromPerSecond = from.priceKsh / from.durationSeconds;
  const toPerSecond = to.priceKsh / to.durationSeconds;
  if (!(fromPerSecond > 0) || !(toPerSecond > 0)) return remainingSeconds;
  return Math.round((remainingSeconds * fromPerSecond) / toPerSecond);
}

type PaymentWithPlan = Prisma.WifiPaymentIntentGetPayload<{ include: { plan: true; site: true } }>;

// The router login for a PPPoE account, valid until its expiresAt.
async function applyPppoeRadius(
  tx: Prisma.TransactionClient,
  account: { id: string; username: string; cleartextSecret: string; rateLimit: string | null; expiresAt: Date },
  now: Date
) {
  const seconds = Math.max(60, Math.ceil((account.expiresAt.getTime() - now.getTime()) / 1000));
  const checkItems = [
    { attribute: "User-Name", op: ":=", value: account.username },
    { attribute: "Cleartext-Password", op: ":=", value: account.cleartextSecret },
    { attribute: "Simultaneous-Use", op: ":=", value: 1 }
  ];
  const replyItems = [
    ...(account.rateLimit ? [{ attribute: "Mikrotik-Rate-Limit", op: ":=", value: account.rateLimit }] : []),
    { attribute: "Session-Timeout", op: ":=", value: seconds },
    { attribute: "Acct-Interim-Interval", op: ":=", value: config.defaultAcctInterimSeconds },
    { attribute: "Service-Type", op: ":=", value: "Framed-User" },
    { attribute: "Framed-Protocol", op: ":=", value: "PPP" },
    { attribute: "Class", op: ":=", value: `pppoe:${account.id}` }
  ];
  await applyRadiusProjectionRows(tx, account.username, checkItems, replyItems);
}

// Days added to make up for service failures within the subscription. Still
// running: the end date moves out by that many days. Already ended (the
// failure ate the last days): it reopens for that many days from now.
export function pppoeExtendedExpiry(expiresAt: Date, days: number, now = new Date()): Date {
  const base = expiresAt > now ? expiresAt : now;
  return new Date(base.getTime() + days * 24 * 60 * 60 * 1000);
}

export async function extendPppoeAccount(tx: Prisma.TransactionClient, accountId: string, days: number, now = new Date()) {
  const found = await tx.wifiPppoeAccount.findUnique({ where: { id: accountId } });
  if (!found) return null;
  // Same lock as a renewal, so an extension and a payment can't overwrite each other.
  await tx.$queryRaw(Prisma.sql`SELECT 1 FROM pg_advisory_xact_lock(hashtext(${`pppoe:${found.siteId}:${found.customerPhone}`}))`);
  const account = await tx.wifiPppoeAccount.findUniqueOrThrow({ where: { id: accountId } });
  const expiresAt = pppoeExtendedExpiry(account.expiresAt, days, now);
  const updated = await tx.wifiPppoeAccount.update({ where: { id: account.id }, data: { status: "active", expiresAt } });
  await applyPppoeRadius(tx, updated, now);
  return { previousExpiresAt: account.expiresAt, account: updated };
}

export async function activatePppoePayment(
  tx: Prisma.TransactionClient,
  payment: PaymentWithPlan,
  confirmedAt: Date
) {
  if (payment.accessType !== "pppoe") throw new Error("Payment is not a PPPoE purchase");
  if (!payment.plan.pppoeEnabled || payment.plan.durationSeconds < MIN_MONTH_SECONDS || payment.amountKsh <= 0 || !payment.plan.rateLimit) {
    throw new Error("PPPoE purchases require an enabled, speed-limited paid monthly plan");
  }
  // Pay as you go: the days bought; older payments are the plan's month.
  const boughtSeconds = payment.durationSeconds ?? payment.plan.durationSeconds;
  if (boughtSeconds < PPPOE_MIN_DAYS * DAY_SECONDS) throw new Error(`PPPoE purchases are at least ${PPPOE_MIN_DAYS} days`);

  // Serialize renewals for a phone so two successful M-PESA prompts cannot
  // race and overwrite the same RADIUS credentials or lose a month of time.
  const lockKey = `pppoe:${payment.siteId}:${payment.customerPhone}`;
  await tx.$queryRaw(Prisma.sql`SELECT 1 FROM pg_advisory_xact_lock(hashtext(${lockKey}))`);

  const alreadyApplied = await tx.wifiPppoeSubscription.findUnique({
    where: { paymentIntentId: payment.id },
    include: { account: true }
  });
  if (alreadyApplied) {
    const intent = await tx.wifiPaymentIntent.update({
      where: { id: payment.id },
      data: { status: "activated", confirmedAt: payment.confirmedAt ?? confirmedAt }
    });
    return { intent, account: alreadyApplied.account, subscription: alreadyApplied, alreadyProcessed: true, entitlement: null, projection: null, extended: false };
  }

  // The same customer in any phone format: admin cash sales stored
  // "+2547...", M-PESA pays from "2547...". Matching one format only gave a
  // renewing customer a second account and a new login (found 5 Dec 2026).
  const existing = await tx.wifiPppoeAccount.findFirst({
    where: { siteId: payment.siteId, customerPhone: { in: pppoePhoneVariants(payment.customerPhone) } },
    orderBy: [{ status: "asc" }, { expiresAt: "desc" }]
  });
  // Days still running carry over. At a different speed they are converted by
  // value first (10 days of 10 Mbps buy fewer days of 15 Mbps).
  let startsAt = confirmedAt;
  if (existing?.status === "active" && existing.expiresAt > confirmedAt) {
    const remainingSeconds = (existing.expiresAt.getTime() - confirmedAt.getTime()) / 1000;
    const previousPlan = existing.planId === payment.planId ? null : await tx.wifiPlan.findUnique({ where: { id: existing.planId } });
    const carried = previousPlan ? convertRemainingSeconds(remainingSeconds, previousPlan, payment.plan) : remainingSeconds;
    startsAt = new Date(confirmedAt.getTime() + carried * 1000);
  }
  const expiresAt = new Date(startsAt.getTime() + boughtSeconds * 1000);
  const username = existing?.username ?? `ppp${normalizeWifiUsername(payment.customerPhone)}`;
  const password = existing?.cleartextSecret ?? createRadiusSecret();
  const rateLimit = payment.plan.rateLimit;

  const account = existing
    ? await tx.wifiPppoeAccount.update({
        where: { id: existing.id },
        data: { planId: payment.planId, status: "active", startsAt, expiresAt, rateLimit }
      })
    : await tx.wifiPppoeAccount.create({
        data: {
          siteId: payment.siteId,
          planId: payment.planId,
          customerPhone: payment.customerPhone,
          username,
          cleartextSecret: password,
          status: "active",
          startsAt,
          expiresAt,
          rateLimit
        }
      });

  await applyPppoeRadius(tx, account, confirmedAt);

  const subscription = await tx.wifiPppoeSubscription.create({
    data: {
      accountId: account.id,
      paymentIntentId: payment.id,
      planId: payment.planId,
      amountKsh: payment.amountKsh,
      startsAt,
      expiresAt
    }
  });
  const intent = await tx.wifiPaymentIntent.update({
    where: { id: payment.id },
    data: { status: "activated", confirmedAt: payment.confirmedAt ?? confirmedAt }
  });

  return { intent, account, subscription, alreadyProcessed: false, entitlement: null, projection: null, extended: false };
}

export function publicPppoeAccount(account: {
  username: string;
  cleartextSecret: string;
  startsAt: Date;
  expiresAt: Date;
  rateLimit: string | null;
}, planName?: string) {
  return {
    username: account.username,
    password: account.cleartextSecret,
    startsAt: account.startsAt,
    expiresAt: account.expiresAt,
    rateLimit: account.rateLimit,
    planName: planName ?? null
  };
}
