import test from "node:test";
import assert from "node:assert/strict";

// A router that refuses connections: nothing listens on port 1 locally.
process.env.CAPTYN_WIFI_ROUTEROS_ENABLED = "true";
process.env.CAPTYN_WIFI_ROUTEROS_HOST = "127.0.0.1";
process.env.CAPTYN_WIFI_ROUTEROS_PORT = "1";
process.env.CAPTYN_WIFI_ROUTEROS_USERNAME = "test";
process.env.CAPTYN_WIFI_ROUTEROS_PASSWORD = "test";
const { routerApiRecentlyDown, signInHotspotDevice } = await import("../src/services/routeros.js");

test("after the router API fails, sign-ins go straight to the router's page for a minute", async () => {
  const input = { username: "u", password: "p", deviceMac: "AA:BB:CC:DD:EE:FF" };
  assert.equal(routerApiRecentlyDown(), false);
  const first = await signInHotspotDevice(input);
  assert.ok(first.error, "the first try reaches the router and fails");
  assert.equal(routerApiRecentlyDown(), true);
  const second = await signInHotspotDevice(input);
  assert.match(second.skippedReason ?? "", /router's sign-in/, "the next one doesn't wait on the API");
  assert.equal(routerApiRecentlyDown(Date.now() + 61_000), false, "a minute later it tries the API again");
});
