import assert from "node:assert/strict";
import test from "node:test";
import { cancelledPayload, isCancelledByCustomer, pairDoublePayments, type PaymentRow } from "../src/services/doublePayments.js";

const at = (hhmmss: string) => new Date(`2026-12-03T${hhmmss}+03:00`);
const row = (over: Partial<PaymentRow>): PaymentRow => ({
  id: "x", customerPhone: "254725053858", planId: "cruise-4", purpose: "purchase", amountKsh: 16,
  createdAt: at("22:24:52"), targetEntitlementId: null, ownEntitlementId: null, rawPayload: {}, ...over
});

test("3 Dec 2026: the late-confirmed first payment stacked onto the second's package is the extra", () => {
  // First prompt (22:24:52) confirmed late by the reconciler and stacked on;
  // the second (22:26:44) created the package.
  const stacked = row({ id: "first", createdAt: at("22:24:52"), targetEntitlementId: "pkg" });
  const created = row({ id: "second", createdAt: at("22:26:44"), ownEntitlementId: "pkg" });
  const pairs = pairDoublePayments([stacked, created]);
  assert.equal(pairs.length, 1);
  assert.equal(pairs[0].extra.id, "first");
  assert.equal(pairs[0].entitlementId, "pkg");
});

test("not a double: a top-up bought later, a different package, another phone, or already given back", () => {
  const created = row({ id: "a", ownEntitlementId: "pkg" });
  assert.equal(pairDoublePayments([created, row({ id: "b", createdAt: at("23:30:00"), targetEntitlementId: "pkg" })]).length, 0, "an hour later is a renewal");
  assert.equal(pairDoublePayments([created, row({ id: "b", planId: "other", targetEntitlementId: "pkg" })]).length, 0);
  assert.equal(pairDoublePayments([created, row({ id: "b", customerPhone: "254700000000", targetEntitlementId: "pkg" })]).length, 0);
  assert.equal(pairDoublePayments([created, row({ id: "b", targetEntitlementId: "pkg", rawPayload: { doubleCreditId: "c1" } })]).length, 0);
  assert.equal(pairDoublePayments([created, row({ id: "b", purpose: "add_device", targetEntitlementId: "pkg" })]).length, 0, "adding a device isn't a double");
});

test("cancelling keeps what M-PESA sent (a late callback is checked against it) and marks it", () => {
  const raw = cancelledPayload({ MerchantRequestID: "m-1", CheckoutRequestID: "ws_1" }, new Date("2026-12-04T00:00:00Z"));
  assert.equal(isCancelledByCustomer(raw), true);
  assert.equal((raw as Record<string, unknown>).MerchantRequestID, "m-1");
  assert.equal(isCancelledByCustomer({ MerchantRequestID: "m-1" }), false);
});
