import assert from "node:assert/strict";
import test from "node:test";
import { bestStart, forecast, historyInsight, liftPct, suggestSpeed, windowStats, type HourProfile, type PastGiveaway } from "../src/services/promoPlanner.js";

// A day like this network's: evening sales peak at 20:00, the ISP caps the
// line to ~22 Mbps from 19:00 to midnight, ~65 Mbps otherwise.
const profile: HourProfile[] = Array.from({ length: 24 }, (_, hour) => ({
  hour,
  paidKsh: hour === 20 ? 108 : hour >= 8 && hour <= 21 ? 55 : 10,
  payments: hour >= 8 && hour <= 21 ? 4 : 1,
  online: hour >= 8 && hour <= 23 ? 15 : 4,
  lineMbps: hour >= 19 ? 22 : 65
}));
const eat = (iso: string) => new Date(`${iso}+03:00`);
const past = (hours: number, claims: number, lift: number | null, tenantsOnly = false): PastGiveaway => ({
  id: `${hours}-${claims}`, startsAt: eat("2026-11-01T10:00:00"), endsAt: eat("2026-11-01T12:00:00"), hours, tenantsOnly,
  rateLimit: null, claims, paidAfterKsh: null, baselineKsh: null, liftPct: lift
});

test("window stats add up the usual sales and find the tightest line", () => {
  const stats = windowStats(profile, eat("2026-11-30T18:00:00"), 3);
  assert.equal(stats.usualPaidKsh, 55 + 55 + 108);
  assert.equal(stats.minLineMbps, 22, "19:00 and 20:00 are under the evening cap");
  assert.equal(stats.typicalLineMbps, 22);
  assert.equal(windowStats(profile, eat("2026-11-30T10:00:00"), 24).typicalLineMbps, 65, "a day-long window is sized on its usual hour");
  assert.equal(stats.peakOnline, 15);
});

test("the best start avoids the capped evening and stays in waking hours", () => {
  const start = bestStart(profile, eat("2026-11-29T02:00:00"), 2, true);
  const hour = Number(start.toLocaleString("en-GB", { timeZone: "Africa/Nairobi", hour: "2-digit", hour12: false }));
  assert.ok(hour >= 7 && hour <= 17, `picked ${hour}:00`);
});

test("forecast uses giveaways of the same length, and tenants can't exceed who's allowed", () => {
  const history = [past(24, 34, 71), past(24, 41, 13), past(2, 3, 26), past(1, 2, -23)];
  assert.deepEqual(forecast(history, 24, false, null), { claims: 38, liftPct: 42, basedOn: 2, similar: true });
  assert.equal(forecast(history, 24, true, 13).claims, 13);
  assert.equal(forecast([], 24, false, null).claims, null);
  assert.equal(forecast([past(24, 48, 10)], 6, false, null).claims, 12, "no 6h history: scale the day-long rate");
});

test("speed: everyone fits the line at its tightest, between 2 and 8 Mbps each", () => {
  assert.deepEqual(suggestSpeed(22, 15), { rateLimit: "1M/2M", downMbps: 2 });
  assert.deepEqual(suggestSpeed(65, 10), { rateLimit: "3M/5M", downMbps: 5 });
  assert.deepEqual(suggestSpeed(100, 2), { rateLimit: "4M/8M", downMbps: 8 });
});

test("lift compares with the same hours on previous weeks", () => {
  assert.equal(liftPct(1823, 1066), 71);
  assert.equal(liftPct(500, null), null);
  assert.equal(liftPct(null, 400), null);
});

test("history insight only speaks when there is something to compare", () => {
  assert.equal(historyInsight([past(24, 34, 71), past(24, 41, 13), past(2, 3, 26), past(1, 2, -23)]),
    "Day-long giveaways lift next-day sales most (+42% vs +2% for shorter ones).");
  assert.equal(historyInsight([past(24, 34, 29), past(6, 9, 144)]), "Shorter giveaways lift next-day sales more (+144% vs +29% for day-long ones).");
  assert.equal(historyInsight([past(24, 34, 30), past(6, 9, 25)]), "Day-long and shorter giveaways lift next-day sales about the same (+30% vs +25%).");
  assert.equal(historyInsight([past(24, 34, 71)]), null);
});
