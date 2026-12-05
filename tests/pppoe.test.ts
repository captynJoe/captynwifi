import assert from "node:assert/strict";
import test from "node:test";

test("adding days for lost service: a running month moves out; an ended one reopens from now", async () => {
  const { pppoeExtendedExpiry } = await import("../src/services/pppoe.js");
  const now = new Date("2026-12-02T12:00:00Z");
  assert.equal(pppoeExtendedExpiry(new Date("2026-12-20T09:00:00Z"), 3, now).toISOString(), "2026-12-23T09:00:00.000Z");
  assert.equal(pppoeExtendedExpiry(new Date("2026-12-01T09:00:00Z"), 2, now).toISOString(), "2026-12-04T12:00:00.000Z");
});

test("pay as you go: 30+ days at the monthly rate, 15-29 days +20%, rounded up to KSh 10", async () => {
  const { pppoePriceKsh } = await import("../src/services/pppoe.js");
  const tenMbps = { priceKsh: 1000, durationSeconds: 30 * 86400 };
  assert.equal(pppoePriceKsh(tenMbps, 30), 1000, "a month is exactly the monthly price");
  assert.equal(pppoePriceKsh(tenMbps, 15), 600, "1000/30 x 15 x 1.2");
  assert.equal(pppoePriceKsh(tenMbps, 20), 800);
  assert.equal(pppoePriceKsh(tenMbps, 29), 1160, "1160 > 1000: a month stays the better deal");
  assert.equal(pppoePriceKsh(tenMbps, 45), 1500);
  assert.equal(pppoePriceKsh(tenMbps, 60), 2000);
  assert.equal(pppoePriceKsh({ priceKsh: 1200, durationSeconds: 30 * 86400 }, 31), 1240, "1200/30 x 31 = 1240");
  assert.equal(pppoePriceKsh({ priceKsh: 1500, durationSeconds: 30 * 86400 }, 17), 1020, "1500/30 x 17 x 1.2 = 1020");
});

test("switching speed mid-period converts the days left by value", async () => {
  const { convertRemainingSeconds } = await import("../src/services/pppoe.js");
  const ten = { priceKsh: 1000, durationSeconds: 30 * 86400 };
  const fifteen = { priceKsh: 1200, durationSeconds: 30 * 86400 };
  const tenDays = 10 * 86400;
  assert.equal(Math.round(convertRemainingSeconds(tenDays, ten, fifteen) / 3600), Math.round((10 * 24 * 1000) / 1200), "10 days of 10 Mbps buy ~8.3 days of 15 Mbps");
  assert.equal(convertRemainingSeconds(tenDays, ten, ten), tenDays, "same speed: unchanged");
  assert.equal(convertRemainingSeconds(-5, ten, fifteen), 0);
});

test("a renewing customer is found in any phone format (cash sales stored +254, M-PESA pays from 254)", async () => {
  const { pppoePhoneVariants } = await import("../src/services/pppoe.js");
  const expected = ["+254117774362", "254117774362", "0117774362"];
  assert.deepEqual(pppoePhoneVariants("254117774362"), expected);
  assert.deepEqual(pppoePhoneVariants("+254117774362"), expected);
  assert.deepEqual(pppoePhoneVariants("0117774362"), expected);
  assert.deepEqual(pppoePhoneVariants("0712 345 678"), ["+254712345678", "254712345678", "0712345678"]);
});
