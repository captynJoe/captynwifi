import crypto from "node:crypto";
import { Prisma, type PrismaClient } from "@prisma/client";
import { config } from "../config.js";
import { grantWifiCredit } from "./credits.js";
import { fetchHousingStanding, housingConfigured } from "./housingStanding.js";

// "Sell on CAPTYN, get free WiFi". A resident with a phone confirmed in My
// WiFi taps Start selling and lands in captyn.shop's Seller Hub through a
// signed link; captyn.shop ties that phone to their seller account. This
// cycle then asks captyn.shop for each such seller's standing (facts only,
// like CAPTYN Housing's tenant standing) and pays the rewards set on the
// admin Promo page, each one once, as a "Free WiFi, on us" credit.

export type SellerRewardSettings = {
  enabled: boolean;
  firstListingHours: number;
  firstListingHoldHours: number;
  firstSaleHours: number;
  weeklyHours: number;
  weeklyNeedsSale: boolean;
  onePerHouse: boolean;
  houseLinkHours: number;
};

export const SELLER_REWARD_DEFAULTS: SellerRewardSettings = {
  enabled: false,
  firstListingHours: 24,
  firstListingHoldHours: 24,
  firstSaleHours: 72,
  weeklyHours: 12,
  weeklyNeedsSale: true,
  onePerHouse: true,
  houseLinkHours: 12
};

export async function getSellerRewardSettings(prisma: PrismaClient): Promise<SellerRewardSettings> {
  const row = await prisma.wifiSellerRewardSetting.findUnique({ where: { id: "default" } });
  if (!row) return SELLER_REWARD_DEFAULTS;
  const { id: _id, updatedAt: _updatedAt, ...settings } = row;
  return settings;
}

export function sellerRewardsConfigured() {
  return config.shop.wifiSecret.length >= 16;
}

// ---------- The Start selling link ----------
// Format shared with captyn.shop (byg-global/src/lib/wifiSellerLink.ts):
//   base64url(JSON {"p": "<2547…>", "e": <expiry ms>}) + "." + base64url(HMAC-SHA256)

// Opened straight away by the portal; an hour leaves time to sign up first.
export const SELLER_LINK_TTL_MS = 3600 * 1000;

export function signSellerLinkToken(phone: string, expiresAtMs: number, secret: string): string {
  const payload = Buffer.from(JSON.stringify({ p: phone, e: expiresAtMs })).toString("base64url");
  const signature = crypto.createHmac("sha256", secret).update(payload).digest("base64url");
  return `${payload}.${signature}`;
}

export function sellerLinkUrl(phone: string, now = Date.now()): string {
  const token = signSellerLinkToken(phone, now + SELLER_LINK_TTL_MS, config.shop.wifiSecret);
  return `${config.shop.apiUrl}/sell/wifi?t=${encodeURIComponent(token)}`;
}

// ---------- captyn.shop's answer ----------

export type ShopSellerStanding = {
  linked: boolean;
  // When captyn.shop tied this phone to the seller account (older captyn.shop
  // builds don't send it).
  linkedAt?: string | null;
  firstPublishedAt: string | null;
  firstPublishedStillUp: boolean;
  onSaleNow: boolean;
  firstCompletedSaleAt: string | null;
  recentCompletedSales: string[];
};

// Throws when captyn.shop can't be asked; the cycle then tries again later.
export async function fetchShopSellerStanding(phone: string): Promise<ShopSellerStanding> {
  const response = await fetch(`${config.shop.apiUrl}/api/internal/wifi/seller-standing`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-captyn-wifi-token": config.shop.wifiSecret },
    body: JSON.stringify({ phone }),
    signal: AbortSignal.timeout(8000)
  });
  const payload = await response.json().catch(() => ({})) as { data?: ShopSellerStanding; error?: string };
  if (!response.ok || !payload.data) throw new Error(`captyn.shop ${response.status}: ${payload.error ?? "no answer"}`);
  return payload.data;
}

// ---------- The rules (pure) ----------

export type SellerRewardKind = "first_listing" | "first_sale" | "weekly";
export type SellerRewardDecision = { kind: SellerRewardKind; period: string; hours: number };

const HOUR_MS = 3600 * 1000;
const NAIROBI_OFFSET_MS = 3 * HOUR_MS;

// ISO week in Nairobi time (UTC+3 all year), e.g. "2026-W48".
export function nairobiWeek(date: Date): string {
  const local = new Date(date.getTime() + NAIROBI_OFFSET_MS);
  const day = local.getUTCDay() || 7;
  const thursday = new Date(Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate() + 4 - day));
  const yearStart = Date.UTC(thursday.getUTCFullYear(), 0, 1);
  const week = Math.ceil(((thursday.getTime() - yearStart) / 86_400_000 + 1) / 7);
  return `${thursday.getUTCFullYear()}-W${String(week).padStart(2, "0")}`;
}

/**
 * What this seller has earned and not yet been given. `granted` holds
 * "kind|period" for every reward already decided. The weekly reward is for
 * the last full week, paid once it has ended.
 */
export function decideSellerRewards(input: {
  standing: ShopSellerStanding;
  settings: SellerRewardSettings;
  now: Date;
  granted: ReadonlySet<string>;
}): SellerRewardDecision[] {
  const { standing, settings, now, granted } = input;
  if (!settings.enabled || !standing.linked) return [];
  const decisions: SellerRewardDecision[] = [];
  const firstPublished = standing.firstPublishedAt ? Date.parse(standing.firstPublishedAt) : NaN;
  const firstSale = standing.firstCompletedSaleAt ? Date.parse(standing.firstCompletedSaleAt) : NaN;
  // "First" rewards are for a first listing or sale after linking: a seller
  // who was already selling can't link and be paid for past work.
  const linkedAt = standing.linkedAt ? Date.parse(standing.linkedAt) : NaN;
  const sinceLink = (at: number) => Number.isFinite(at) && (!Number.isFinite(linkedAt) || at >= linkedAt);

  if (
    settings.firstListingHours > 0 &&
    sinceLink(firstPublished) &&
    standing.firstPublishedStillUp &&
    now.getTime() - firstPublished >= settings.firstListingHoldHours * HOUR_MS &&
    !granted.has("first_listing|")
  ) {
    decisions.push({ kind: "first_listing", period: "", hours: settings.firstListingHours });
  }

  if (settings.firstSaleHours > 0 && sinceLink(firstSale) && !granted.has("first_sale|")) {
    decisions.push({ kind: "first_sale", period: "", hours: settings.firstSaleHours });
  }

  const lastWeek = nairobiWeek(new Date(now.getTime() - 7 * 86_400_000));
  const soldLastWeek = standing.recentCompletedSales.some((at) => nairobiWeek(new Date(at)) === lastWeek);
  const sellingBeforeLastWeekEnded =
    Number.isFinite(firstPublished) && nairobiWeek(new Date(firstPublished)) <= lastWeek;
  if (
    settings.weeklyHours > 0 &&
    standing.onSaleNow &&
    sellingBeforeLastWeekEnded &&
    (!settings.weeklyNeedsSale || soldLastWeek) &&
    !granted.has(`weekly|${lastWeek}`)
  ) {
    decisions.push({ kind: "weekly", period: lastWeek, hours: settings.weeklyHours });
  }
  return decisions;
}

const REWARD_COPY: Record<SellerRewardKind, (hours: string) => string> = {
  first_listing: (hours) => `Thanks for listing on CAPTYN: ${hours} of free WiFi. Tap Activate when you want it to start.`,
  first_sale: (hours) => `Your first sale on CAPTYN: ${hours} of free WiFi. Tap Activate when you want it to start.`,
  weekly: (hours) => `Thanks for selling on CAPTYN last week: ${hours} of free WiFi. Tap Activate when you want it to start.`
};

const hoursLabel = (hours: number) => (hours % 24 === 0 ? `${hours / 24} day${hours === 24 ? "" : "s"}` : `${hours} hours`);

// ---------- The cycle ----------

const ACTIVATE_WITHIN_MS = 30 * 24 * 3600 * 1000;
const LINK_ACTIVE_DAYS = 180;
const CHECKS_PER_CYCLE = 50;

// The house this phone rents, or null for someone who isn't a tenant. Throws
// when Housing can't be asked, so the cycle waits rather than paying a second
// phone in a house that has already had its reward.
async function houseKeyFor(phone: string): Promise<string | null> {
  if (!housingConfigured()) return null;
  const standing = await fetchHousingStanding(config.housing.promoBuildingId, phone);
  return standing.houseNumber ? `${config.housing.promoBuildingId}:${standing.houseNumber}` : null;
}

export async function runSellerRewardCycle(prisma: PrismaClient, now = new Date()) {
  const settings = await getSellerRewardSettings(prisma);
  if (!settings.enabled || !sellerRewardsConfigured()) return { checked: 0, granted: 0 };

  const links = await prisma.wifiSellerLink.findMany({
    where: { startedAt: { gte: new Date(now.getTime() - LINK_ACTIVE_DAYS * 86_400_000) } },
    orderBy: [{ lastCheckedAt: { sort: "asc", nulls: "first" } }],
    take: CHECKS_PER_CYCLE
  });

  let checked = 0;
  let grantedCount = 0;
  for (const link of links) {
    let standing: ShopSellerStanding;
    try {
      standing = await fetchShopSellerStanding(link.phone);
    } catch (error) {
      console.warn("Seller rewards: captyn.shop check failed:", error instanceof Error ? error.message : error);
      continue;
    }
    checked++;
    await prisma.wifiSellerLink.update({ where: { id: link.id }, data: { lastCheckedAt: now } });

    const existing = await prisma.wifiSellerReward.findMany({ where: { phone: link.phone }, select: { kind: true, period: true } });
    const granted = new Set(existing.map((reward) => `${reward.kind}|${reward.period}`));
    let decisions = decideSellerRewards({ standing, settings, now, granted });
    if (decisions.length === 0) continue;

    let houseKey: string | null = null;
    if (settings.onePerHouse && decisions.some((decision) => decision.kind !== "weekly")) {
      try {
        houseKey = await houseKeyFor(link.phone);
      } catch (error) {
        // One-per-house rewards wait for the next check; the weekly one
        // doesn't depend on the house.
        console.warn("Seller rewards: CAPTYN Housing check failed:", error instanceof Error ? error.message : error);
        decisions = decisions.filter((decision) => decision.kind === "weekly");
      }
    }

    for (const decision of decisions) {
      // One first-listing and one first-sale reward per house: a second
      // phone in the same house is recorded as decided, with no credit.
      const houseTaken = decision.kind !== "weekly" && houseKey
        ? await prisma.wifiSellerReward.findFirst({
            where: { kind: decision.kind, houseKey, creditId: { not: null }, phone: { not: link.phone } },
            select: { id: true }
          })
        : null;
      let reward;
      try {
        reward = await prisma.wifiSellerReward.create({
          data: { phone: link.phone, kind: decision.kind, period: decision.period, houseKey: decision.kind === "weekly" ? null : houseKey }
        });
      } catch (error) {
        // Decided already (another cycle got there first).
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") continue;
        throw error;
      }
      if (houseTaken) continue;

      const credit = await grantWifiCredit(prisma, {
        customerPhone: link.phone,
        durationSeconds: decision.hours * 3600,
        deviceLimit: 1,
        reason: "SELLER_REWARD",
        sourceReference: `seller-reward:${decision.kind}:${decision.period || "once"}:${link.phone}`,
        expiresAt: new Date(now.getTime() + ACTIVATE_WITHIN_MS),
        createdBy: "seller-rewards",
        metadata: { title: "Free WiFi, on us", message: REWARD_COPY[decision.kind](hoursLabel(decision.hours)) }
      });
      await prisma.wifiSellerReward.update({ where: { id: reward.id }, data: { creditId: credit.id } });
      grantedCount++;
    }
  }
  return { checked, granted: grantedCount };
}
