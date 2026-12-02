import assert from "node:assert/strict";
import test from "node:test";

test("adding days for lost service: a running month moves out; an ended one reopens from now", async () => {
  const { pppoeExtendedExpiry } = await import("../src/services/pppoe.js");
  const now = new Date("2026-12-02T12:00:00Z");
  assert.equal(pppoeExtendedExpiry(new Date("2026-12-20T09:00:00Z"), 3, now).toISOString(), "2026-12-23T09:00:00.000Z");
  assert.equal(pppoeExtendedExpiry(new Date("2026-12-01T09:00:00Z"), 2, now).toISOString(), "2026-12-04T12:00:00.000Z");
});
