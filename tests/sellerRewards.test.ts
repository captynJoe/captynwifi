import test from "node:test";
import assert from "node:assert/strict";

process.env.CAPTYN_SHOP_WIFI_SECRET ??= "test-secret-0123456789abcdef";
const { decideSellerRewards, nairobiWeek, signSellerLinkToken, SELLER_REWARD_DEFAULTS } = await import("../src/services/sellerRewards.js");

const settings = { ...SELLER_REWARD_DEFAULTS, enabled: true };
const now = new Date("2026-11-29T12:00:00Z"); // a Sunday in Nairobi, week 2026-W48
const hoursAgo = (h: number) => new Date(now.getTime() - h * 3600 * 1000).toISOString();
const standing = (overrides = {}) => ({
  linked: true,
  firstPublishedAt: hoursAgo(30),
  firstPublishedStillUp: true,
  onSaleNow: true,
  firstCompletedSaleAt: null as string | null,
  recentCompletedSales: [] as string[],
  ...overrides
});
const kinds = (decisions: Array<{ kind: string; period: string }>) => decisions.map((d) => `${d.kind}|${d.period}`);

test("the Start selling link matches captyn.shop's signature byte for byte", () => {
  // Same vector as byg-global/src/lib/__tests__/wifiSellerLink.test.ts.
  assert.equal(
    signSellerLinkToken("254712345678", 1_800_000_000_000, "test-secret-0123456789abcdef"),
    "eyJwIjoiMjU0NzEyMzQ1Njc4IiwiZSI6MTgwMDAwMDAwMDAwMH0.tAPFJMa56L2OH4Hv0O2VXj-rDPWXDuUag8zfunUw62Q"
  );
});

test("first listing pays once it has stayed up for the hold time", () => {
  assert.deepEqual(kinds(decideSellerRewards({ standing: standing(), settings, now, granted: new Set() })), ["first_listing|"]);
  assert.deepEqual(decideSellerRewards({ standing: standing({ firstPublishedAt: hoursAgo(5) }), settings, now, granted: new Set() }), []);
  assert.deepEqual(decideSellerRewards({ standing: standing({ firstPublishedStillUp: false }), settings, now, granted: new Set() }), []);
  assert.deepEqual(decideSellerRewards({ standing: standing(), settings, now, granted: new Set(["first_listing|"]) }), []);
});

test("first sale pays once, with the configured hours", () => {
  const decisions = decideSellerRewards({ standing: standing({ firstCompletedSaleAt: hoursAgo(2) }), settings, now, granted: new Set(["first_listing|"]) });
  assert.deepEqual(decisions, [{ kind: "first_sale", period: "", hours: 72 }]);
});

test("the weekly reward is for last full week, needs a sale there when set, and pays once", () => {
  const lastWeekSale = hoursAgo(24 * 8); // Saturday Nov 21, in 2026-W47
  const base = { firstPublishedAt: hoursAgo(24 * 20), recentCompletedSales: [lastWeekSale], firstCompletedSaleAt: lastWeekSale };
  const granted = new Set(["first_listing|", "first_sale|"]);
  assert.deepEqual(kinds(decideSellerRewards({ standing: standing(base), settings, now, granted })), ["weekly|2026-W47"]);
  assert.deepEqual(decideSellerRewards({ standing: standing({ ...base, recentCompletedSales: [] }), settings, now, granted }), []);
  assert.deepEqual(kinds(decideSellerRewards({ standing: standing({ ...base, recentCompletedSales: [] }), settings: { ...settings, weeklyNeedsSale: false }, now, granted })), ["weekly|2026-W47"]);
  assert.deepEqual(decideSellerRewards({ standing: standing({ ...base, onSaleNow: false }), settings, now, granted }), []);
  assert.deepEqual(decideSellerRewards({ standing: standing(base), settings, now, granted: new Set([...granted, "weekly|2026-W47"]) }), []);
});

test("nothing is paid while off, unlinked, or set to zero hours", () => {
  assert.deepEqual(decideSellerRewards({ standing: standing(), settings: { ...settings, enabled: false }, now, granted: new Set() }), []);
  assert.deepEqual(decideSellerRewards({ standing: standing({ linked: false }), settings, now, granted: new Set() }), []);
  assert.deepEqual(decideSellerRewards({ standing: standing(), settings: { ...settings, firstListingHours: 0 }, now, granted: new Set() }), []);
});

test("weeks follow Nairobi time", () => {
  assert.equal(nairobiWeek(new Date("2026-11-29T12:00:00Z")), "2026-W48");
  // Sunday 22:30 UTC is already Monday in Nairobi.
  assert.equal(nairobiWeek(new Date("2026-11-29T22:30:00Z")), "2026-W49");
  assert.equal(nairobiWeek(new Date("2027-01-01T08:00:00Z")), "2026-W53");
});

test("first rewards only count a first listing or sale after linking", () => {
  const before = standing({ linkedAt: hoursAgo(10), firstPublishedAt: hoursAgo(30), firstCompletedSaleAt: hoursAgo(20) });
  assert.deepEqual(decideSellerRewards({ standing: before, settings, now, granted: new Set() }), []);
  const after = standing({ linkedAt: hoursAgo(40), firstPublishedAt: hoursAgo(30), firstCompletedSaleAt: hoursAgo(20) });
  assert.deepEqual(kinds(decideSellerRewards({ standing: after, settings, now, granted: new Set() })), ["first_listing|", "first_sale|"]);
});
