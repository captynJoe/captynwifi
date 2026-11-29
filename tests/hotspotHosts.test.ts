import assert from "node:assert/strict";
import test from "node:test";
import { realHostRows, signInHostRow, signedInOnDeviceAddress, waitingHostRows } from "../src/services/routeros.js";

const lease = (mac: string, address: string) => [mac, { "mac-address": mac, address }] as [string, Record<string, string>];
const leases = new Map([lease("AA:AA:AA:AA:AA:01", "192.168.88.13"), lease("AA:AA:AA:AA:AA:02", "192.168.88.40")]);
const host = (mac: string, address: string, authorized: boolean) => ({ "mac-address": mac, address, authorized: String(authorized), bypassed: "false" });

test("a ghost entry on another network's address is not a waiting device", () => {
  const hosts = [host("AA:AA:AA:AA:AA:01", "192.168.88.13", true), host("AA:AA:AA:AA:AA:01", "10.226.246.249", false)];
  assert.deepEqual(waitingHostRows(hosts, leases), []);
});

test("a ghost alone (real entry gone) still isn't signed in on a foreign address", () => {
  assert.deepEqual(waitingHostRows([host("AA:AA:AA:AA:AA:01", "10.226.246.249", false)], leases), []);
});

test("a device really waiting on its lease address is picked up", () => {
  const rows = waitingHostRows([host("AA:AA:AA:AA:AA:02", "192.168.88.40", false)], leases);
  assert.equal(rows.length, 1);
});

test("the device collector keeps the real entry, so ghosts don't look like IP changes", () => {
  const rows = realHostRows([host("AA:AA:AA:AA:AA:01", "10.226.246.249", false), host("AA:AA:AA:AA:AA:01", "192.168.88.13", true)], leases);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].address, "192.168.88.13");
});

test("signed in means a session on the phone's own WiFi address, not a ghost's", () => {
  const ghostSession = [{ "mac-address": "AA:AA:AA:AA:AA:01", address: "10.226.246.249" }];
  assert.equal(signedInOnDeviceAddress(ghostSession, "192.168.88.13"), false, "the ghost carries none of the phone's traffic");
  assert.equal(signedInOnDeviceAddress([...ghostSession, { "mac-address": "AA:AA:AA:AA:AA:01", address: "192.168.88.13" }], "192.168.88.13"), true);
  assert.equal(signedInOnDeviceAddress(ghostSession, undefined, "192.168.88.13"), false, "no lease: the portal link's address decides");
  assert.equal(signedInOnDeviceAddress(ghostSession), true, "nothing to compare with: any session counts");
  assert.equal(signedInOnDeviceAddress([], "192.168.88.13"), false);
});

test("sign-in uses the host entry on the lease address, never a ghost listed first", () => {
  const hosts = [host("AA:AA:AA:AA:AA:01", "10.226.246.249", false), host("AA:AA:AA:AA:AA:01", "192.168.88.13", false)];
  assert.equal(signInHostRow(hosts, "192.168.88.13")?.address, "192.168.88.13");
  assert.equal(signInHostRow(hosts)?.address, "10.226.246.249", "no lease: first entry, as before");
  assert.equal(signInHostRow([], "192.168.88.13"), undefined);
});
