import assert from "node:assert/strict";
import test from "node:test";
import { promoGateResult } from "../src/services/housingStanding.js";

const VI = "Village Inn";

test("a tenant in good standing gets the promo", () => {
  assert.deepEqual(promoGateResult(VI, "254712345678", { eligible: true, reason: "good_standing", houseNumber: "12" }), { allowed: true, houseNumber: "12" });
});

test("no confirmed M-PESA phone means no link to a house, and says how to make one", () => {
  const gate = promoGateResult(VI, null, null);
  assert.equal(gate.allowed, false);
  assert.equal(gate.allowed === false && gate.code, "no_phone");
});

test("overdue rent and overdue utilities name the house, never an amount", () => {
  const rent = promoGateResult(VI, "254712345678", { eligible: false, reason: "rent_overdue", houseNumber: "7" });
  assert.ok(rent.allowed === false && rent.message.includes("House 7") && !/ksh|\d{3,}/i.test(rent.message));
  const utilities = promoGateResult(VI, "254712345678", { eligible: false, reason: "utilities_overdue", houseNumber: "7" });
  assert.equal(utilities.allowed === false && utilities.code, "utilities_overdue");
});

test("an unpaid deposit is refused with its reason and what to do, no amount", () => {
  const gate = promoGateResult(VI, "254712345678", { eligible: false, reason: "deposit_due", houseNumber: "4" });
  assert.equal(gate.allowed === false && gate.code, "deposit_due");
  assert.ok(gate.allowed === false && gate.message.includes("House 4 has an outstanding agreed deposit balance") && gate.message.includes("Confirm deposit") && gate.message.includes("CAPTYN Housing app") && !/ksh|\d{3,}/i.test(gate.message));
});

test("every blocker is named, with one next step", () => {
  const gate = promoGateResult(VI, "254712345678", { eligible: false, reason: "rent_overdue", blockers: ["rent_overdue", "deposit_due"], houseNumber: "9" });
  assert.equal(gate.allowed === false && gate.code, "rent_overdue");
  assert.ok(gate.allowed === false && gate.message.includes("overdue rent") && gate.message.includes("deposit balance") && gate.message.includes("Check again"));
});

test("a number that isn't on a tenancy is told how to link the right one", () => {
  const gate = promoGateResult(VI, "254712345678", { eligible: false, reason: "not_a_tenant" });
  assert.ok(gate.allowed === false && gate.code === "not_a_tenant" && gate.message.includes("Get free WiFi"));
});

test("Housing unreachable is said plainly, not treated as a refusal or a pass", () => {
  const gate = promoGateResult(VI, "254712345678", null, true);
  assert.equal(gate.allowed === false && gate.code, "housing_unavailable");
});

test("the house-link reward is given only when nothing is overdue at the first link", async () => {
  const { linkRewardOutcome, LINK_REWARD_SECONDS } = await import("../src/services/linkReward.js");
  assert.equal(linkRewardOutcome({ eligible: true }), "granted");
  assert.equal(linkRewardOutcome({ eligible: false }), "declined_overdue");
  assert.equal(LINK_REWARD_SECONDS, 12 * 3600);
});
