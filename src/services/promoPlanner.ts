import type { PrismaClient } from "@prisma/client";
import { config } from "../config.js";
import { fetchHousingStanding, housingConfigured } from "./housingStanding.js";
import { PROMO_PLAN_SOURCE } from "./promo.js";

// Giveaway planner (admin Promo page): when to run one, at what speed, what
// it will likely bring and what it costs -- from this network's own sales,
// line measurements and past giveaways, not guesses typed into a form.

const HOUR_MS = 3600 * 1000;
const DAY_MS = 24 * HOUR_MS;
const EAT_OFFSET_MS = 3 * HOUR_MS;

export type HourProfile = {
  hour: number; // EAT
  paidKsh: number; // usual paid sales in this hour, per day
  payments: number;
  online: number | null; // devices usually signed in
  lineMbps: number | null; // what the internet line usually carries
};

export type PastGiveaway = {
  id: string;
  startsAt: Date;
  endsAt: Date;
  hours: number;
  tenantsOnly: boolean;
  rateLimit: string | null;
  claims: number;
  paidAfterKsh: number | null; // 24h after it ended
  baselineKsh: number | null; // same 24h on the same weekday, previous weeks
  liftPct: number | null;
};

export const eatHour = (date: Date) => new Date(date.getTime() + EAT_OFFSET_MS).getUTCHours();

export function lengthBucket(hours: number): "short" | "half" | "day" {
  return hours <= 3 ? "short" : hours <= 12 ? "half" : "day";
}

const median = (values: number[]) => {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
};

export function liftPct(after: number | null, baseline: number | null): number | null {
  if (after === null || baseline === null || baseline <= 0) return null;
  return Math.round(((after - baseline) / baseline) * 100);
}

// The hours a window covers, one entry per started hour (a 24h+ window covers
// every hour once per day it runs).
function windowHours(start: Date, hours: number): number[] {
  const count = Math.max(1, Math.ceil(hours));
  return Array.from({ length: count }, (_, i) => eatHour(new Date(start.getTime() + i * HOUR_MS)));
}

export function windowStats(profile: HourProfile[], start: Date, hours: number) {
  const byHour = new Map(profile.map((row) => [row.hour, row]));
  const rows = windowHours(start, hours).map((hour) => byHour.get(hour));
  const lines = rows.map((row) => row?.lineMbps).filter((v): v is number => typeof v === "number");
  const online = rows.map((row) => row?.online).filter((v): v is number => typeof v === "number");
  return {
    usualPaidKsh: Math.round(rows.reduce((sum, row) => sum + (row?.paidKsh ?? 0), 0)),
    minLineMbps: lines.length ? Math.min(...lines) : null,
    typicalLineMbps: lines.length ? Math.round(median(lines)!) : null,
    peakOnline: online.length ? Math.max(...online) : null
  };
}

// Score a start time: people around while the line has room, minus the paid
// sales a pause would cost (counted in purchases, so the units match).
export function windowScore(profile: HourProfile[], start: Date, hours: number, pausesPaid: boolean) {
  const byHour = new Map(profile.map((row) => [row.hour, row]));
  const bestLine = Math.max(1, ...profile.map((row) => row.lineMbps ?? 0));
  const ticket = Math.max(1, profile.reduce((s, r) => s + r.paidKsh, 0) / Math.max(1, profile.reduce((s, r) => s + r.payments, 0)));
  let score = 0;
  for (const hour of windowHours(start, hours)) {
    const row = byHour.get(hour);
    if (!row) continue;
    const room = row.lineMbps === null ? 0.5 : Math.min(1, row.lineMbps / bestLine);
    score += (row.online ?? row.payments) * room;
    if (pausesPaid) score -= row.paidKsh / ticket;
  }
  return score;
}

// The best whole-hour start in the next day and a half.
export function bestStart(profile: HourProfile[], now: Date, hours: number, pausesPaid: boolean): Date {
  const first = new Date(Math.ceil((now.getTime() + 10 * 60 * 1000) / HOUR_MS) * HOUR_MS);
  let best = first;
  let bestScore = -Infinity;
  for (let i = 0; i < 36; i++) {
    const start = new Date(first.getTime() + i * HOUR_MS);
    const hour = eatHour(start);
    // Nobody announces a giveaway at 3 am: starts between 07:00 and 21:00.
    if (hour < 7 || hour > 21) continue;
    const score = windowScore(profile, start, hours, pausesPaid);
    if (score > bestScore + 1e-9) { best = start; bestScore = score; }
  }
  return best;
}

// Claims and next-day lift from past giveaways of the same length (falling
// back to all of them, scaled by length). Tenants-only can't claim more than
// the tenants who are allowed.
export function forecast(history: PastGiveaway[], hours: number, tenantsOnly: boolean, eligibleTenants: number | null) {
  const done = history.filter((row) => row.hours > 0);
  const similar = done.filter((row) => lengthBucket(row.hours) === lengthBucket(hours));
  const pool = similar.length ? similar : done;
  if (!pool.length) return { claims: null, liftPct: null, basedOn: 0, similar: false };
  const perHour = pool.map((row) => row.claims / Math.max(1, Math.min(row.hours, 24)));
  const claimsMedian = similar.length ? median(pool.map((row) => row.claims))! : median(perHour)! * Math.min(hours, 24);
  let claims = Math.round(claimsMedian);
  if (tenantsOnly && eligibleTenants !== null) claims = Math.min(claims, eligibleTenants);
  const lifts = pool.map((row) => row.liftPct).filter((v): v is number => v !== null);
  return { claims, liftPct: lifts.length ? Math.round(median(lifts)!) : null, basedOn: pool.length, similar: similar.length > 0 };
}

// Per-device speed so the people using it at once fit the line it usually
// carries in that window. Sized on the typical hour, not the worst: at the
// evening cap the fair queue shares the line anyway, and a cap set for 20:00
// would starve a day-long giveaway all afternoon.
export function suggestSpeed(lineMbps: number | null, concurrent: number) {
  if (lineMbps === null) return { rateLimit: "2M/4M", downMbps: 4 };
  const down = Math.max(2, Math.min(8, Math.floor((lineMbps * 0.9) / Math.max(1, concurrent))));
  const up = Math.max(1, Math.ceil(down / 2));
  return { rateLimit: `${up}M/${down}M`, downMbps: down };
}

// One line on what past giveaways show, only when there's something to compare.
export function historyInsight(history: PastGiveaway[]): string | null {
  const groups = new Map<string, number[]>();
  for (const row of history) {
    if (row.liftPct === null || row.hours <= 0) continue;
    const key = lengthBucket(row.hours);
    groups.set(key, [...(groups.get(key) ?? []), row.liftPct]);
  }
  const day = groups.get("day");
  const shorter = [...(groups.get("short") ?? []), ...(groups.get("half") ?? [])];
  const sign = (n: number) => `${n >= 0 ? "+" : ""}${Math.round(n)}%`;
  if (day?.length && shorter.length) {
    const d = median(day)!;
    const s = median(shorter)!;
    if (Math.abs(d - s) <= 10) return `Day-long and shorter giveaways lift next-day sales about the same (${sign(d)} vs ${sign(s)}).`;
    return d > s
      ? `Day-long giveaways lift next-day sales most (${sign(d)} vs ${sign(s)} for shorter ones).`
      : `Shorter giveaways lift next-day sales more (${sign(s)} vs ${sign(d)} for day-long ones).`;
  }
  return null;
}

// ---- Data -----------------------------------------------------------------

export async function hourProfile(prisma: PrismaClient, now = new Date()): Promise<HourProfile[]> {
  const salesSince = new Date(now.getTime() - 28 * DAY_MS);
  const lineSince = new Date(now.getTime() - 7 * DAY_MS);
  const [sales, probes, samples] = await Promise.all([
    prisma.$queryRaw<Array<{ hour: number; ksh: number; payments: number }>>`
      SELECT EXTRACT(hour FROM "createdAt" + interval '3 hours')::int AS hour, COALESCE(SUM("amountKsh"), 0)::int AS ksh, COUNT(*)::int AS payments
      FROM "WifiPaymentIntent"
      WHERE status = 'activated' AND "amountKsh" > 0 AND source IS DISTINCT FROM ${PROMO_PLAN_SOURCE} AND "createdAt" >= ${salesSince}
      GROUP BY 1`,
    prisma.wifiIspProbe.findMany({ where: { at: { gte: lineSince }, totalMbps: { not: null } }, select: { at: true, totalMbps: true } }),
    prisma.$queryRaw<Array<{ hour: number; online: number }>>`
      SELECT EXTRACT(hour FROM "createdAt" + interval '3 hours')::int AS hour, AVG("activeQueueCount")::float AS online
      FROM "WifiNetworkCapacitySample"
      WHERE connected = true AND "createdAt" >= ${lineSince}
      GROUP BY 1`
  ]);
  const salesBy = new Map(sales.map((row) => [row.hour, row]));
  const onlineBy = new Map(samples.map((row) => [row.hour, row.online]));
  const lineBy = new Map<number, number[]>();
  for (const probe of probes) {
    const hour = eatHour(probe.at);
    lineBy.set(hour, [...(lineBy.get(hour) ?? []), probe.totalMbps!]);
  }
  return Array.from({ length: 24 }, (_, hour) => ({
    hour,
    paidKsh: (salesBy.get(hour)?.ksh ?? 0) / 28,
    payments: (salesBy.get(hour)?.payments ?? 0) / 28,
    online: onlineBy.has(hour) ? Math.round(onlineBy.get(hour)!) : null,
    lineMbps: lineBy.has(hour) ? Math.round(median(lineBy.get(hour)!)!) : null
  }));
}

export async function pastGiveaways(prisma: PrismaClient, now = new Date(), take = 10): Promise<PastGiveaway[]> {
  const promos = await prisma.wifiPromo.findMany({ orderBy: { startsAt: "desc" }, take });
  const paidBetween = async (from: Date, to: Date) => (await prisma.wifiPaymentIntent.aggregate({
    where: { status: "activated", amountKsh: { gt: 0 }, source: { not: PROMO_PLAN_SOURCE }, createdAt: { gte: from, lt: to } },
    _sum: { amountKsh: true }
  }))._sum.amountKsh ?? 0;
  return Promise.all(promos.map(async (promo) => {
    const end = promo.endsAt;
    const hours = Math.max(0, Math.round((end.getTime() - promo.startsAt.getTime()) / HOUR_MS));
    const claims = await prisma.wifiPaymentIntent.count({ where: { source: PROMO_PLAN_SOURCE, createdAt: { gte: promo.startsAt, lt: end } } });
    const finished = !promo.active && end.getTime() + DAY_MS <= now.getTime();
    const paidAfterKsh = finished ? await paidBetween(end, new Date(end.getTime() + DAY_MS)) : null;
    // Same 24 hours, same weekday, the two weeks before: evenings and
    // weekends compare with themselves, not with an average day. Only two:
    // sales are growing, and older weeks make every giveaway look like a win.
    const before = await Promise.all([1, 2].map((weeks) => {
      const from = new Date(end.getTime() - weeks * 7 * DAY_MS);
      return paidBetween(from, new Date(from.getTime() + DAY_MS));
    }));
    const baselineKsh = median(before.filter((ksh) => ksh > 0));
    return {
      id: promo.id,
      startsAt: promo.startsAt,
      endsAt: end,
      hours,
      tenantsOnly: Boolean(promo.housingBuildingId),
      rateLimit: promo.rateLimit,
      claims,
      paidAfterKsh,
      baselineKsh: baselineKsh === null ? null : Math.round(baselineKsh),
      liftPct: liftPct(paidAfterKsh, baselineKsh)
    };
  }));
}

// Who a tenants-only giveaway would reach among WiFi customers (paid by
// M-PESA in 60 days, or linked a house). Asking Housing about every phone
// takes a while, so it runs in the background and is kept 15 minutes.
export type TenantReach = { eligible: number; rentOverdue: number; utilitiesOverdue: number; depositOverdue: number; checked: number; at: string };
let reach: { value: TenantReach | null; at: number; running: Promise<void> | null } = { value: null, at: 0, running: null };
const REACH_MS = 15 * 60 * 1000;

export function tenantReach(prisma: PrismaClient): { value: TenantReach | null; pending: boolean } {
  if (!housingConfigured()) return { value: null, pending: false };
  const fresh = reach.value && Date.now() - reach.at < REACH_MS;
  if (!fresh && !reach.running) {
    reach.running = computeTenantReach(prisma)
      .then((value) => { reach = { value, at: Date.now(), running: null }; })
      .catch(() => { reach = { ...reach, running: null }; });
  }
  return { value: reach.value, pending: !fresh };
}

async function computeTenantReach(prisma: PrismaClient): Promise<TenantReach> {
  const since = new Date(Date.now() - 60 * DAY_MS);
  const [payers, linked] = await Promise.all([
    prisma.wifiPaymentIntent.findMany({
      where: { provider: "mpesa", status: "activated", amountKsh: { gt: 0 }, createdAt: { gte: since } },
      distinct: ["customerPhone"], select: { customerPhone: true }
    }),
    prisma.wifiLinkReward.findMany({ select: { phone: true } })
  ]);
  const phones = [...new Set([...payers.map((row) => row.customerPhone), ...linked.map((row) => row.phone)].filter((p): p is string => Boolean(p)))];
  const counts = { eligible: 0, rentOverdue: 0, utilitiesOverdue: 0, depositOverdue: 0 };
  let checked = 0;
  for (let i = 0; i < phones.length; i += 6) {
    await Promise.all(phones.slice(i, i + 6).map(async (phone) => {
      try {
        const standing = await fetchHousingStanding(config.housing.promoBuildingId, phone);
        checked += 1;
        if (standing.eligible) counts.eligible += 1;
        else {
          const blockers = standing.blockers?.length ? standing.blockers : [standing.reason];
          if (blockers.includes("rent_overdue")) counts.rentOverdue += 1;
          if (blockers.includes("utilities_overdue")) counts.utilitiesOverdue += 1;
          if (blockers.includes("deposit_due")) counts.depositOverdue += 1;
        }
      } catch { /* Housing didn't answer for this one: not counted */ }
    }));
  }
  return { ...counts, checked, at: new Date().toISOString() };
}

// ---- The plan -------------------------------------------------------------

export async function planGiveaway(prisma: PrismaClient, input: { hours: number; tenantsOnly: boolean; startsAt?: Date | null }, now = new Date()) {
  const hours = Math.max(1, Math.min(72, input.hours));
  const pausesPaid = !input.tenantsOnly;
  const [profile, history] = await Promise.all([hourProfile(prisma, now), pastGiveaways(prisma, now)]);
  const tenants = tenantReach(prisma);
  const suggested = bestStart(profile, now, hours, pausesPaid);
  const startsAt = input.startsAt && input.startsAt.getTime() > now.getTime() ? input.startsAt : input.startsAt === null ? now : suggested;
  const endsAt = new Date(startsAt.getTime() + hours * HOUR_MS);
  const stats = windowStats(profile, startsAt, hours);
  const outlook = forecast(history, hours, input.tenantsOnly, input.tenantsOnly ? tenants.value?.eligible ?? null : null);
  // Roughly half of those signed in are using it at any moment. Everyone
  // free: everyone online shares the line. Tenants only: just the claimers.
  const concurrent = Math.max(1, Math.ceil((pausesPaid ? stats.peakOnline ?? outlook.claims ?? 20 : outlook.claims ?? 6) / 2));
  return {
    startsAt,
    endsAt,
    suggestedStart: suggested,
    hours,
    tenantsOnly: input.tenantsOnly,
    window: stats,
    forecast: outlook,
    costKsh: pausesPaid ? stats.usualPaidKsh : 0,
    speed: suggestSpeed(stats.typicalLineMbps, concurrent),
    concurrent,
    tenants,
    history,
    insight: historyInsight(history),
    profile
  };
}
