import assert from "node:assert/strict";
import test from "node:test";
import { codeSignInLocked, generateSmsCode, smsCodeHash, smsSendAllowed } from "../src/services/account.js";

const now = new Date("2026-11-25T10:00:00Z");
const minsAgo = (m: number) => new Date(now.getTime() - m * 60 * 1000);

test("SMS codes: 3 per 15 minutes and 8 a day per phone", () => {
  assert.equal(smsSendAllowed([minsAgo(1), minsAgo(2)], now), true);
  assert.equal(smsSendAllowed([minsAgo(1), minsAgo(2), minsAgo(3)], now), false);
  assert.equal(smsSendAllowed([minsAgo(20), minsAgo(21), minsAgo(22)], now), true);
  assert.equal(smsSendAllowed(Array.from({ length: 8 }, (_, i) => minsAgo(30 + i * 60)), now), false);
});

test("device-code sign-in locks after 5 wrong codes; a right one resets the count", () => {
  const wrong = (m: number) => ({ ok: false, at: minsAgo(m) });
  assert.equal(codeSignInLocked([wrong(1), wrong(2), wrong(3), wrong(4)], now), false);
  assert.equal(codeSignInLocked([wrong(1), wrong(2), wrong(3), wrong(4), wrong(5)], now), true);
  assert.equal(codeSignInLocked([wrong(1), wrong(2), { ok: true, at: minsAgo(3) }, wrong(4), wrong(5), wrong(6)], now), false);
  assert.equal(codeSignInLocked([wrong(16), wrong(17), wrong(18), wrong(19), wrong(20)], now), false, "old failures expire");
});

test("SMS codes are 6 digits and stored only as a per-phone hash", () => {
  assert.match(generateSmsCode(), /^\d{6}$/);
  assert.equal(smsCodeHash("254712345678", "123456"), smsCodeHash("254712345678", "123456"));
  assert.notEqual(smsCodeHash("254712345678", "123456"), smsCodeHash("254700000000", "123456"));
});

test("Village Inn link codes are 7 characters, so they never clash with device codes or vouchers", async () => {
  const { generateLinkCode, normalizeLinkCode, LINK_CODE_LENGTH } = await import("../src/services/linkCode.js");
  const code = generateLinkCode();
  assert.equal(code.length, LINK_CODE_LENGTH);
  assert.equal(LINK_CODE_LENGTH, 7);
  assert.equal(normalizeLinkCode(` ${code.slice(0, 3)}-${code.slice(3).toLowerCase()} `), code);
  assert.equal(normalizeLinkCode("ABC123"), null);
  assert.equal(normalizeLinkCode("ABCDEF0"), null, "0 isn't in the code alphabet");
});

test("M-PESA query back-off: 30 s on the first 429, doubling, capped at 5 minutes", async () => {
  const { nextStkBackoffMs } = await import("../src/services/mpesa.js");
  assert.equal(nextStkBackoffMs(0), 30_000);
  assert.equal(nextStkBackoffMs(30_000), 60_000);
  assert.equal(nextStkBackoffMs(240_000), 300_000);
  assert.equal(nextStkBackoffMs(300_000), 300_000);
});

test("M-PESA 'still under processing' keeps the payment pending for up to 10 minutes", async () => {
  const { stkQueryKeepsWaiting } = await import("../src/services/mpesa.js");
  assert.equal(stkQueryKeepsWaiting(4999, 3 * 60 * 1000), true, "at 3 minutes: still waiting, not 'didn't go through'");
  assert.equal(stkQueryKeepsWaiting(4999, 11 * 60 * 1000), false, "after 10 minutes it's given up on");
  assert.equal(stkQueryKeepsWaiting(1032, 60 * 1000), false, "a cancelled prompt is final at once");
  assert.equal(stkQueryKeepsWaiting(1037, 60 * 1000), false);
});

test("Send again waits until 90 s after an unanswered prompt; a cancelled one can go at once", async () => {
  const { stkRetryWaitSeconds } = await import("../src/services/mpesa.js");
  const now = new Date("2026-12-02T07:25:00Z");
  const ago = (s: number) => new Date(now.getTime() - s * 1000);
  assert.equal(stkRetryWaitSeconds({ createdAt: ago(30), status: "failed", code: 1038 }, now), 60, "no reply after 30 s: wait the rest of 90 s");
  assert.equal(stkRetryWaitSeconds({ createdAt: ago(10), status: "failed", code: 1037 }, now), 80, "SIM still busy");
  assert.equal(stkRetryWaitSeconds({ createdAt: ago(20), status: "pending_confirmation", code: null }, now), 70, "the last prompt is still on the phone");
  assert.equal(stkRetryWaitSeconds({ createdAt: ago(20), status: "failed", code: 1032 }, now), 0, "cancelled: session closed");
  assert.equal(stkRetryWaitSeconds({ createdAt: ago(20), status: "failed", code: 2001 }, now), 0, "wrong PIN: resend now");
  assert.equal(stkRetryWaitSeconds({ createdAt: ago(95), status: "failed", code: 1038 }, now), 0, "90 s passed");
  assert.equal(stkRetryWaitSeconds({ createdAt: ago(20), status: "activated", code: null }, now), 0);
  assert.equal(stkRetryWaitSeconds(null, now), 0);
});
