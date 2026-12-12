import test from "node:test";
import assert from "node:assert/strict";

const { lineReadingFor, pccWeights } = await import("../src/services/ispProbe.js");
const { fairShareQueueName } = await import("../src/services/routeros.js");

test("each internet line has its own fair queue; the first keeps the original name", () => {
  assert.equal(fairShareQueueName({ iface: "ether1" }, 0), "captyn-fair-down");
  assert.equal(fairShareQueueName({ iface: "ether3" }, 1), "captyn-fair-down-ether3");
});

test("a line's reading comes from its own port in a stored probe", () => {
  const row = {
    probeMbps: 45, totalMbps: 110,
    lines: [
      { iface: "ether1", label: "Mymanga", testMbps: 35, customerMbps: 20, totalMbps: 55, linkMbps: 100, rxBytes: 1 },
      { iface: "ether3", label: "ISP2", testMbps: 10, customerMbps: 45, totalMbps: 55, linkMbps: 1000, rxBytes: 1 }
    ]
  };
  assert.deepEqual(lineReadingFor(row, "ether3", 1, false), { testMbps: 10, totalMbps: 55, linkMbps: 1000 });
  assert.equal(lineReadingFor(row, "ether4", 2, false), null, "a line that wasn't tested has no reading");
});

test("rows from before per-line readings count as the only line on a one-line site", () => {
  const old = { probeMbps: 34.9, totalMbps: 60.5, lines: null };
  assert.deepEqual(lineReadingFor(old, "ether1", 0, true), { testMbps: 34.9, totalMbps: 60.5, linkMbps: null });
  assert.equal(lineReadingFor(old, "ether3", 1, false), null, "never guessed for a second line");
});

test("customers are split between lines by their measured speeds, in at most 6 parts", () => {
  assert.deepEqual(pccWeights([20, 40]), [1, 2]);
  assert.deepEqual(pccWeights([50, 50]), [1, 1]);
  assert.deepEqual(pccWeights([35, 90]), [1, 3]);
  assert.deepEqual(pccWeights([95, 5]), [5, 1], "a slow line still gets a share, so failover is exercised");
  assert.deepEqual(pccWeights([60]), [1], "one line: nothing to split");
});
