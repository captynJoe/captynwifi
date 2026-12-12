import net from "node:net";
import { config, type WanLine } from "../config.js";

export type RouterSessionKickResult = {
  enabled: boolean;
  attempted: boolean;
  removed: number;
  skippedReason?: string;
  error?: string;
};

type RouterSentence = {
  type: string;
  attrs: Record<string, string>;
};

function encodeLength(length: number): Buffer {
  if (length < 0x80) return Buffer.from([length]);
  if (length < 0x4000) return Buffer.from([(length >> 8) | 0x80, length & 0xff]);
  if (length < 0x200000) return Buffer.from([(length >> 16) | 0xc0, (length >> 8) & 0xff, length & 0xff]);
  if (length < 0x10000000) {
    return Buffer.from([(length >> 24) | 0xe0, (length >> 16) & 0xff, (length >> 8) & 0xff, length & 0xff]);
  }
  return Buffer.from([0xf0, (length >> 24) & 0xff, (length >> 16) & 0xff, (length >> 8) & 0xff, length & 0xff]);
}

function decodeLength(buffer: Buffer, offset: number) {
  if (offset >= buffer.length) return null;
  const first = buffer[offset];
  if ((first & 0x80) === 0) return { length: first, bytes: 1 };
  if ((first & 0xc0) === 0x80) {
    if (offset + 1 >= buffer.length) return null;
    return { length: ((first & ~0xc0) << 8) + buffer[offset + 1], bytes: 2 };
  }
  if ((first & 0xe0) === 0xc0) {
    if (offset + 2 >= buffer.length) return null;
    return { length: ((first & ~0xe0) << 16) + (buffer[offset + 1] << 8) + buffer[offset + 2], bytes: 3 };
  }
  if ((first & 0xf0) === 0xe0) {
    if (offset + 3 >= buffer.length) return null;
    return { length: ((first & ~0xf0) << 24) + (buffer[offset + 1] << 16) + (buffer[offset + 2] << 8) + buffer[offset + 3], bytes: 4 };
  }
  if (offset + 4 >= buffer.length) return null;
  return { length: (buffer[offset + 1] << 24) + (buffer[offset + 2] << 16) + (buffer[offset + 3] << 8) + buffer[offset + 4], bytes: 5 };
}

function encodeSentence(words: string[]) {
  const parts: Buffer[] = [];
  for (const word of words) {
    const payload = Buffer.from(word, "utf8");
    parts.push(encodeLength(payload.length), payload);
  }
  parts.push(Buffer.from([0]));
  return Buffer.concat(parts);
}

function parseWords(words: string[]): RouterSentence {
  const [type = ""] = words;
  const attrs: Record<string, string> = {};
  for (const word of words.slice(1)) {
    if (!word.startsWith("=")) continue;
    const secondEquals = word.indexOf("=", 1);
    if (secondEquals === -1) continue;
    attrs[word.slice(1, secondEquals)] = word.slice(secondEquals + 1);
  }
  return { type, attrs };
}

// When the router's API stops answering (it hung for hours on 11-12 Dec
// 2026), a customer's sign-in shouldn't wait out the connect timeout first:
// for a minute after a failed connection, sign-ins go straight to the
// router's own sign-in page. Any successful connection clears it.
const API_DOWN_HOLD_MS = 60_000;
let apiDownUntil = 0;

export function routerApiRecentlyDown(now = Date.now()) {
  return now < apiDownUntil;
}

class RouterOsApiClient {
  private socket: net.Socket | null = null;
  private buffer = Buffer.alloc(0);
  private pending: RouterSentence[][] = [];
  private current: string[] = [];

  async connect() {
    try {
      await this.open();
      apiDownUntil = 0;
    } catch (error) {
      apiDownUntil = Date.now() + API_DOWN_HOLD_MS;
      throw error;
    }
  }

  private async open() {
    await new Promise<void>((resolve, reject) => {
      // The timer guards connecting only. It used to be cleared just on close,
      // so any conversation still running 5s after connecting had its socket
      // destroyed mid-command -- the full capacity read takes 3.5-5s over the
      // VPN, and 10-45% of samples a day came back as "router unreachable".
      const socket = net.createConnection({ host: config.routeros.host, port: config.routeros.port }, () => {
        clearTimeout(timer);
        resolve();
      });
      const timer = setTimeout(() => {
        socket.destroy(new Error("RouterOS API connection timed out"));
      }, config.routeros.timeoutMs);
      socket.on("data", (chunk) => this.onData(chunk));
      socket.on("error", reject);
      socket.on("close", () => clearTimeout(timer));
      this.socket = socket;
    });
  }

  close() {
    this.socket?.end();
    this.socket = null;
  }

  private onData(chunk: Buffer) {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    let offset = 0;
    for (;;) {
      const decoded = decodeLength(this.buffer, offset);
      if (!decoded) break;
      if (this.buffer.length < offset + decoded.bytes + decoded.length) break;
      offset += decoded.bytes;
      if (decoded.length === 0) {
        const sentence = parseWords(this.current);
        this.current = [];
        const last = this.pending[this.pending.length - 1] ?? [];
        last.push(sentence);
        if (sentence.type === "!done" || sentence.type === "!fatal") {
          this.pending.push([]);
        }
      } else {
        this.current.push(this.buffer.slice(offset, offset + decoded.length).toString("utf8"));
        offset += decoded.length;
      }
    }
    this.buffer = this.buffer.slice(offset);
  }

  async command(words: string[], timeoutMs = config.routeros.timeoutMs) {
    const socket = this.socket;
    if (!socket) throw new Error("RouterOS API is not connected");
    const bucket: RouterSentence[] = [];
    this.pending.push(bucket);
    socket.write(encodeSentence(words));

    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (bucket.some((sentence) => sentence.type === "!done" || sentence.type === "!fatal")) {
        const trap = bucket.find((sentence) => sentence.type === "!trap" || sentence.type === "!fatal");
        if (trap) throw new Error(trap.attrs.message || trap.type);
        return bucket;
      }
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    throw new Error("RouterOS API command timed out");
  }

  async login() {
    await this.command(["/login", `=name=${config.routeros.username}`, `=password=${config.routeros.password}`]);
  }
}

function missingRouterConfig() {
  if (!config.routeros.enabled) return "RouterOS API automation is disabled.";
  if (!config.routeros.host) return "RouterOS API host is not configured.";
  if (!config.routeros.username || !config.routeros.password) return "RouterOS API credentials are not configured.";
  return null;
}


export type RouterCapacityStatus = {
  configured: boolean;
  connected: boolean;
  generatedAt: string;
  error?: string;
  wan: { interface: string; status: string; rate: string; rateMbps: number | null; rxMbps: number | null; txMbps: number | null };
  ethernet: Array<{ name: string; status: string; rate: string; rateMbps: number | null; fullDuplex: boolean | null; partnerAdvertising: string }>;
  queues: Array<{ name: string; target: string; limitAt: string; maxLimit: string; rate: string }>;
  queueSummary: { activeCount: number; guaranteedUploadMbps: number; guaranteedDownloadMbps: number };
  pppoeSessions: Array<{ username: string; callerId: string; address: string; sessionId: string }> | null;
};

function sentencesToRows(sentences: RouterSentence[]) {
  return sentences.filter((sentence) => sentence.type === "!re").map((sentence) => sentence.attrs);
}

export type RouterOutageProbe = {
  configured: boolean;
  routerReachable: boolean;
  wanLinkUp: boolean | null;
  internetReachable: boolean | null;
  reachableTargets: string[];
  checkedAt: string;
  error?: string;
};

/**
 * Read-only outage corroboration. A silent RADIUS accounting stream alone is
 * ambiguous; this checks the MikroTik WAN link and two independent public IPs.
 * API failures are unknown, never evidence that the customer network is down.
 */
export async function probeRouterOutageHealth(): Promise<RouterOutageProbe> {
  const checkedAt = new Date().toISOString();
  const missingConfig = missingRouterConfig();
  const unavailable: RouterOutageProbe = {
    configured: !missingConfig,
    routerReachable: false,
    wanLinkUp: null,
    internetReachable: null,
    reachableTargets: [],
    checkedAt,
    error: missingConfig || undefined
  };
  if (!unavailable.configured) return unavailable;

  const client = new RouterOsApiClient();
  try {
    await client.connect();
    await client.login();

    const wanRow = sentencesToRows(await client.command([
      "/interface/ethernet/monitor", "=numbers=ether1", "=once="
    ]))[0] || {};
    const wanLinkUp = wanRow.status === "link-ok"
      ? true
      : wanRow.status === "no-link"
        ? false
        : wanRow.running === "true"
          ? true
          : wanRow.running === "false"
            ? false
            : null;
    const reachableTargets: string[] = [];

    if (wanLinkUp !== false) {
      for (const address of ["1.1.1.1", "8.8.8.8"]) {
        const sentences = await client.command([
          "/ping", `=address=${address}`, "=count=2", "=interval=250ms"
        ]);
        const rows = sentencesToRows(sentences);
        const done = sentences.find((sentence) => sentence.type === "!done");
        const reportedReceived = Number(done?.attrs.received);
        const replies = Number.isFinite(reportedReceived)
          ? reportedReceived
          : rows.filter((row) => row.status !== "timeout" && (row.time !== undefined || row.ttl !== undefined)).length;
        if (replies > 0) reachableTargets.push(address);
      }
    }

    client.close();
    return {
      configured: true,
      routerReachable: true,
      wanLinkUp,
      internetReachable: wanLinkUp === false ? false : reachableTargets.length > 0,
      reachableTargets,
      checkedAt
    };
  } catch (error) {
    client.close();
    return {
      ...unavailable,
      routerReachable: false,
      error: error instanceof Error ? error.message : "RouterOS outage probe failed"
    };
  }
}

function rateMbps(value: string | undefined): number | null {
  if (!value) return null;
  const match = value.trim().match(/^([\d.]+)\s*(k|M|G)?(?:bps)?$/i);
  if (!match) return null;
  const amount = Number(match[1]);
  const unit = (match[2] || "").toLowerCase();
  if (!Number.isFinite(amount)) return null;
  return amount * (unit === "g" ? 1000 : unit === "m" ? 1 : unit === "k" ? 0.001 : 0.000001);
}

function ratePairMbps(value: string | undefined) {
  const [upload = "", download = ""] = (value || "").split("/");
  return { upload: rateMbps(upload), download: rateMbps(download) };
}

/** Read-only live link, WAN traffic and active simple-queue capacity snapshot. */
export async function getRouterCapacityStatus(): Promise<RouterCapacityStatus> {
  const generatedAt = new Date().toISOString();
  const missingConfig = missingRouterConfig();
  const unavailable: RouterCapacityStatus = {
    configured: !missingConfig,
    connected: false,
    generatedAt,
    error: missingConfig || undefined,
    wan: { interface: "ether1", status: "unknown", rate: "", rateMbps: null, rxMbps: null, txMbps: null },
    ethernet: [],
    queues: [],
    queueSummary: { activeCount: 0, guaranteedUploadMbps: 0, guaranteedDownloadMbps: 0 },
    pppoeSessions: null
  };
  if (!unavailable.configured) return unavailable;

  const client = new RouterOsApiClient();
  try {
    await client.connect();
    await client.login();
    const ethernet: RouterCapacityStatus["ethernet"] = [];
    for (let port = 1; port <= 8; port += 1) {
      const name = `ether${port}`;
      try {
        const rows = sentencesToRows(await client.command([
          "/interface/ethernet/monitor", `=numbers=${name}`, "=once="
        ]));
        const row = rows[0] || {};
        ethernet.push({
          name,
          status: row.status || "unknown",
          rate: row.rate || "",
          rateMbps: rateMbps(row.rate),
          fullDuplex: row["full-duplex"] === undefined ? null : row["full-duplex"] === "true",
          partnerAdvertising: row["link-partner-advertising"] || ""
        });
      } catch {
        ethernet.push({ name, status: "unavailable", rate: "", rateMbps: null, fullDuplex: null, partnerAdvertising: "" });
      }
    }

    let rxMbps: number | null = null;
    let txMbps: number | null = null;
    try {
      const traffic = sentencesToRows(await client.command([
        "/interface/monitor-traffic", "=interface=ether1", "=once="
      ]))[0] || {};
      const rx = Number(traffic["rx-bits-per-second"]);
      const tx = Number(traffic["tx-bits-per-second"]);
      rxMbps = Number.isFinite(rx) ? rx / 1_000_000 : null;
      txMbps = Number.isFinite(tx) ? tx / 1_000_000 : null;
    } catch {
      // Traffic counters are optional; physical link status remains useful.
    }

    let pppoeSessions: RouterCapacityStatus["pppoeSessions"] = null;
    try {
      pppoeSessions = sentencesToRows(await client.command([
        "/ppp/active/print",
        "=.proplist=name,service,caller-id,address,session-id",
        "?service=pppoe"
      ])).map((row) => ({
        username: row.name || "",
        callerId: row["caller-id"] || "",
        address: row.address || "",
        sessionId: row["session-id"] || ""
      }));
    } catch {
      // Keep link/traffic data even when the router cannot return PPP sessions.
    }

    const wanPort = ethernet.find((port) => port.name === "ether1");
    const queues = sentencesToRows(await client.command([
      "/queue/simple/print",
      "=.proplist=name,target,limit-at,max-limit,rate",
      "?dynamic=true"
    ])).map((row) => ({
      name: row.name || "Queue",
      target: row.target || "",
      limitAt: row["limit-at"] || "0/0",
      maxLimit: row["max-limit"] || "0/0",
      rate: row.rate || ""
    }));
    const guaranteed = queues.reduce((sum, queue) => {
      const pair = ratePairMbps(queue.limitAt);
      return { upload: sum.upload + (pair.upload || 0), download: sum.download + (pair.download || 0) };
    }, { upload: 0, download: 0 });

    return {
      configured: true,
      connected: true,
      generatedAt,
      wan: {
        interface: "ether1",
        status: wanPort?.status || "unknown",
        rate: wanPort?.rate || "",
        rateMbps: wanPort?.rateMbps ?? null,
        rxMbps,
        txMbps
      },
      ethernet,
      queues,
      queueSummary: {
        activeCount: queues.length,
        guaranteedUploadMbps: Math.round(guaranteed.upload * 10) / 10,
        guaranteedDownloadMbps: Math.round(guaranteed.download * 10) / 10
      },
      pppoeSessions
    };
  } catch (error) {
    return {
      ...unavailable,
      connected: false,
      error: error instanceof Error ? error.message : "RouterOS read failed"
    };
  } finally {
    client.close();
  }
}

// Like kickHotspotUser, but only the session from one device -- used when a
// customer signs out a single device on a multi-device package.
export async function kickHotspotDevice(deviceMac: string): Promise<RouterSessionKickResult> {
  const skippedReason = missingRouterConfig();
  if (skippedReason) return { enabled: config.routeros.enabled, attempted: false, removed: 0, skippedReason };

  const client = new RouterOsApiClient();
  try {
    await client.connect();
    await client.login();
    const sessions = await client.command(["/ip/hotspot/active/print", `?mac-address=${deviceMac}`]);
    const ids = sessions
      .filter((sentence) => sentence.type === "!re" && sentence.attrs[".id"])
      .map((sentence) => sentence.attrs[".id"]);

    let removed = 0;
    for (const id of ids) {
      await client.command(["/ip/hotspot/active/remove", `=numbers=${id}`]);
      removed += 1;
    }
    return { enabled: true, attempted: true, removed };
  } catch (error) {
    return { enabled: true, attempted: true, removed: 0, error: error instanceof Error ? error.message : "RouterOS API action failed" };
  } finally {
    client.close();
  }
}

export async function kickHotspotUser(username: string): Promise<RouterSessionKickResult> {
  const skippedReason = missingRouterConfig();
  if (skippedReason) return { enabled: config.routeros.enabled, attempted: false, removed: 0, skippedReason };

  const client = new RouterOsApiClient();
  try {
    await client.connect();
    await client.login();
    const sessions = await client.command(["/ip/hotspot/active/print", `?user=${username}`]);
    const ids = sessions
      .filter((sentence) => sentence.type === "!re" && sentence.attrs[".id"])
      .map((sentence) => sentence.attrs[".id"]);

    let removed = 0;
    for (const id of ids) {
      await client.command(["/ip/hotspot/active/remove", `=numbers=${id}`]);
      removed += 1;
    }
    return { enabled: true, attempted: true, removed };
  } catch (error) {
    return { enabled: true, attempted: true, removed: 0, error: error instanceof Error ? error.message : "RouterOS API action failed" };
  } finally {
    client.close();
  }
}


export async function kickPppoeUser(username: string): Promise<RouterSessionKickResult> {
  const skippedReason = missingRouterConfig();
  if (skippedReason) return { enabled: config.routeros.enabled, attempted: false, removed: 0, skippedReason };

  const client = new RouterOsApiClient();
  try {
    await client.connect();
    await client.login();
    const sessions = await client.command(["/ppp/active/print", `?name=${username}`]);
    const ids = sessions
      .filter((sentence) => sentence.type === "!re" && sentence.attrs[".id"])
      .map((sentence) => sentence.attrs[".id"]);

    let removed = 0;
    for (const id of ids) {
      await client.command(["/ppp/active/remove", `=numbers=${id}`]);
      removed += 1;
    }
    return { enabled: true, attempted: true, removed };
  } catch (error) {
    return { enabled: true, attempted: true, removed: 0, error: error instanceof Error ? error.message : "RouterOS PPP action failed" };
  } finally {
    client.close();
  }
}


export type HotspotDeviceIdentity = { hostName: string | null; dhcpClassId: string | null; dhcpClientId: string | null };

export type HotspotSignInResult = {
  signedIn: boolean;
  alreadyOnline: boolean;
  identity: HotspotDeviceIdentity | null;
  skippedReason?: string;
  error?: string;
  // The router (RADIUS) turned the login down, with its reason -- as opposed
  // to the router being unreachable, where the portal should fall back.
  refusedReason?: string;
};

// Signs a device into the hotspot from the router's side, exactly as if it
// had submitted the login page: the router still authenticates the package's
// own username/password over RADIUS, so device caps, Simultaneous-Use and
// accounting are unchanged. The IP comes from the router's own host table,
// so a caller can't point a package at an address the router doesn't see.
export async function signInHotspotDevice(input: { username: string; password: string; deviceMac: string }): Promise<HotspotSignInResult> {
  const skippedReason = missingRouterConfig();
  if (skippedReason) return { signedIn: false, alreadyOnline: false, identity: null, skippedReason };

  if (routerApiRecentlyDown()) {
    return { signedIn: false, alreadyOnline: false, identity: null, skippedReason: "Router API isn't answering; use the router's sign-in" };
  }

  const mac = input.deviceMac.toUpperCase();
  const client = new RouterOsApiClient();
  try {
    await client.connect();
    await client.login();
    const lease = sentencesToRows(await client.command([
      "/ip/dhcp-server/lease/print",
      "=.proplist=address,host-name,class-id,client-id",
      `?mac-address=${mac}`
    ]))[0];
    const identity: HotspotDeviceIdentity = {
      hostName: lease?.["host-name"] || null,
      dhcpClassId: lease?.["class-id"] || null,
      dhcpClientId: lease?.["client-id"] || null
    };
    const host = signInHostRow(sentencesToRows(await client.command([
      "/ip/hotspot/host/print",
      "=.proplist=address,authorized,bypassed",
      `?mac-address=${mac}`
    ])), lease?.address);
    if (!host?.address) return { signedIn: false, alreadyOnline: false, identity, skippedReason: "Device is not on the hotspot" };
    if (host.authorized === "true" || host.bypassed === "true") return { signedIn: false, alreadyOnline: true, identity };

    // A session left on a ghost address (mobile data, a VPN) holds this
    // device's slot while carrying none of its WiFi traffic: end it, so the
    // package can sign in on the real address.
    const ghosts = sentencesToRows(await client.command([
      "/ip/hotspot/active/print", "=.proplist=.id,address", `?mac-address=${mac}`
    ])).filter((row) => row.address !== host.address && row[".id"]);
    for (const ghost of ghosts) {
      await client.command(["/ip/hotspot/active/remove", `=.id=${ghost[".id"]}`]).catch(() => {});
    }

    try {
      await client.command([
        "/ip/hotspot/active/login",
        `=user=${input.username}`,
        `=password=${input.password}`,
        `=mac-address=${mac}`,
        `=ip=${host.address}`
      ]);
    } catch (error) {
      const reason = error instanceof Error ? error.message : "";
      // A timeout is the router being slow, not a refusal.
      if (reason && !/timed out/i.test(reason)) return { signedIn: false, alreadyOnline: false, identity, refusedReason: reason };
      throw error;
    }
    return { signedIn: true, alreadyOnline: false, identity };
  } catch (error) {
    return { signedIn: false, alreadyOnline: false, identity: null, error: error instanceof Error ? error.message : "RouterOS sign-in failed" };
  } finally {
    client.close();
  }
}

export type HotspotCookie = { id: string; user: string; deviceMac: string };

// The router's own "remember this device" cookies (login-by mac-cookie):
// while one exists, the device signs itself back in under that username on
// its next request, whatever CAPTYN decided in the meantime.
export async function listHotspotCookies(deviceMac?: string): Promise<HotspotCookie[] | null> {
  if (missingRouterConfig()) return null;
  const client = new RouterOsApiClient();
  try {
    await client.connect();
    await client.login();
    const words = ["/ip/hotspot/cookie/print", "=.proplist=.id,user,mac-address"];
    if (deviceMac) words.push(`?mac-address=${deviceMac.toUpperCase()}`);
    return sentencesToRows(await client.command(words))
      .filter((row) => row[".id"] && row.user)
      .map((row) => ({ id: row[".id"], user: row.user, deviceMac: (row["mac-address"] || "").toUpperCase() }));
  } catch {
    return null;
  } finally {
    client.close();
  }
}

export async function removeHotspotCookies(ids: string[]): Promise<{ removed: number; error?: string }> {
  if (ids.length === 0) return { removed: 0 };
  const skippedReason = missingRouterConfig();
  if (skippedReason) return { removed: 0, error: skippedReason };
  const client = new RouterOsApiClient();
  let removed = 0;
  try {
    await client.connect();
    await client.login();
    for (const id of ids) {
      // A cookie can expire between listing and removing; that's fine.
      try {
        await client.command(["/ip/hotspot/cookie/remove", `=numbers=${id}`]);
        removed += 1;
      } catch { /* already gone */ }
    }
    return { removed };
  } catch (error) {
    return { removed, error: error instanceof Error ? error.message : "RouterOS cookie removal failed" };
  } finally {
    client.close();
  }
}

// Forget a device on one package at the router, so a sign-out isn't undone
// seconds later by the device's own mac-cookie re-login.
export async function forgetHotspotDeviceForUser(deviceMac: string, username: string) {
  const cookies = await listHotspotCookies(deviceMac);
  if (!cookies) return { removed: 0, error: "Couldn't read router cookies" };
  return removeHotspotCookies(cookies.filter((cookie) => cookie.user === username).map((cookie) => cookie.id));
}

export type WaitingHotspotHost = { deviceMac: string; address: string; identity: HotspotDeviceIdentity };

// Devices on the hotspot network that aren't signed in, with what their DHCP
// lease says about them -- one router conversation for the whole list.
type HostRow = Record<string, string>;

// A phone briefly sends from another network's address (mobile data, a VPN)
// and the router adds a second, unauthorized host entry for the same MAC on
// that address -- a ghost that's gone moments later, while the real entry
// stays signed in. A device is only waiting if it isn't signed in under any
// entry and the waiting entry is on the address its DHCP lease gave it.
export function waitingHostRows(hosts: HostRow[], leases: Map<string, HostRow>): HostRow[] {
  const signedIn = new Set(hosts.filter((row) => row.authorized === "true").map((row) => row["mac-address"].toUpperCase()));
  return hosts.filter((row) => {
    if (row.authorized === "true" || row.bypassed === "true") return false;
    const mac = row["mac-address"].toUpperCase();
    if (signedIn.has(mac)) return false;
    const lease = leases.get(mac);
    return Boolean(lease?.address) && lease!.address === row.address;
  });
}

// Pure: is one of this MAC's active sessions on the device's real address?
// The DHCP lease is the authority; the address the router put in the portal
// link is the next best; with neither, any session for the MAC counts.
export function signedInOnDeviceAddress(activeRows: HostRow[], leaseAddress?: string, portalIp?: string): boolean {
  const address = leaseAddress || portalIp?.trim();
  if (!address) return activeRows.length > 0;
  return activeRows.some((row) => row.address === address);
}

// Pure: the host entry to sign in -- the one on the device's DHCP lease
// address (never a ghost on another network's address), else the first.
export function signInHostRow(hosts: HostRow[], leaseAddress?: string): HostRow | undefined {
  return (leaseAddress ? hosts.find((row) => row.address === leaseAddress) : undefined) ?? hosts[0];
}

// Pure: one entry per MAC for the device collector -- the signed-in one, else
// the one on the lease address, else the first. Ghost entries never win.
export function realHostRows(hosts: HostRow[], leases: Map<string, HostRow>): HostRow[] {
  const byMac = new Map<string, HostRow[]>();
  for (const row of hosts) {
    const mac = row["mac-address"].toUpperCase();
    byMac.set(mac, [...(byMac.get(mac) ?? []), row]);
  }
  return [...byMac.entries()].map(([mac, rows]) =>
    rows.find((row) => row.authorized === "true") ??
    rows.find((row) => row.address && row.address === leases.get(mac)?.address) ??
    rows[0]);
}

export async function listWaitingHotspotHosts(): Promise<WaitingHotspotHost[] | null> {
  if (missingRouterConfig()) return null;
  const client = new RouterOsApiClient();
  try {
    await client.connect();
    await client.login();
    const allHosts = sentencesToRows(await client.command([
      "/ip/hotspot/host/print",
      "=.proplist=mac-address,address,authorized,bypassed"
    ])).filter((row) => row["mac-address"] && row.address);
    const leases = new Map(sentencesToRows(await client.command([
      "/ip/dhcp-server/lease/print",
      "=.proplist=mac-address,address,host-name,class-id,client-id"
    ])).map((row) => [(row["mac-address"] || "").toUpperCase(), row]));
    const hosts = waitingHostRows(allHosts, leases);
    if (hosts.length === 0) return [];
    return hosts.map((row) => {
      const deviceMac = row["mac-address"].toUpperCase();
      const lease = leases.get(deviceMac);
      return {
        deviceMac,
        address: row.address,
        identity: {
          hostName: lease?.["host-name"] || null,
          dhcpClassId: lease?.["class-id"] || null,
          dhcpClientId: lease?.["client-id"] || null
        }
      };
    });
  } catch {
    return null;
  } finally {
    client.close();
  }
}

export async function loginHotspotHost(input: { username: string; password: string; deviceMac: string; address: string }): Promise<{ ok: boolean; error?: string }> {
  const skippedReason = missingRouterConfig();
  if (skippedReason) return { ok: false, error: skippedReason };
  const client = new RouterOsApiClient();
  try {
    await client.connect();
    await client.login();
    await client.command([
      "/ip/hotspot/active/login",
      `=user=${input.username}`,
      `=password=${input.password}`,
      `=mac-address=${input.deviceMac}`,
      `=ip=${input.address}`
    ]);
    return { ok: true };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : "RouterOS login failed" };
  } finally {
    client.close();
  }
}

export type NetworkHost = { deviceMac: string; address: string | null; hostName: string | null; dhcpClassId: string | null };

// Every device on the hotspot network (signed in or not) with its DHCP name,
// in one router conversation. null = router unreachable this round.
export async function listNetworkHosts(): Promise<NetworkHost[] | null> {
  if (missingRouterConfig()) return null;
  const client = new RouterOsApiClient();
  try {
    await client.connect();
    await client.login();
    const leases = new Map(sentencesToRows(await client.command([
      "/ip/dhcp-server/lease/print", "=.proplist=mac-address,address,host-name,class-id"
    ])).map((row) => [(row["mac-address"] || "").toUpperCase(), row]));
    const hosts = realHostRows(
      sentencesToRows(await client.command(["/ip/hotspot/host/print", "=.proplist=mac-address,address,authorized"])).filter((row) => row["mac-address"]),
      leases
    );
    return hosts.map((row) => {
      const deviceMac = row["mac-address"].toUpperCase();
      const lease = leases.get(deviceMac);
      return { deviceMac, address: row.address || null, hostName: lease?.["host-name"] || null, dhcpClassId: lease?.["class-id"] || null };
    });
  } catch {
    return null;
  } finally {
    client.close();
  }
}

export async function listActiveHotspotSessions(): Promise<Array<{ user: string; deviceMac: string }> | null> {
  if (missingRouterConfig()) return null;
  const client = new RouterOsApiClient();
  try {
    await client.connect();
    await client.login();
    return sentencesToRows(await client.command(["/ip/hotspot/active/print", "=.proplist=user,mac-address"]))
      .filter((row) => row.user && row["mac-address"])
      .map((row) => ({ user: row.user, deviceMac: row["mac-address"].toUpperCase() }));
  } catch {
    return null;
  } finally {
    client.close();
  }
}

/** Verify that the MikroTik currently sees this exact MAC/IP on a hotspot host. */
export async function isCurrentHotspotHost(deviceMac: string, deviceIp: string): Promise<boolean> {
  if (missingRouterConfig() || !deviceIp.trim()) return false;
  const client = new RouterOsApiClient();
  try {
    await client.connect();
    await client.login();
    const rows = sentencesToRows(await client.command([
      "/ip/hotspot/host/print",
      "=.proplist=mac-address,address",
      `?mac-address=${deviceMac.toUpperCase()}`
    ]));
    return rows.some((row) => row["mac-address"]?.toUpperCase() === deviceMac.toUpperCase() && row.address === deviceIp.trim());
  } catch {
    return false;
  } finally {
    client.close();
  }
}

// Is this device signed in on the router right now? The only reliable
// answer to "is it online on CAPTYN WiFi": a phone that also has mobile
// data reaches the internet without being signed in. null = router didn't
// answer.
//
// Only a session on the device's own WiFi address counts: a session on a ghost
// address (see waitingHostRows) has the right MAC but carries none of the
// phone's traffic, and used to read as "You're connected" with no internet.
export async function isHotspotDeviceSignedIn(deviceMac: string, portalIp?: string): Promise<boolean | null> {
  if (missingRouterConfig()) return null;
  const mac = deviceMac.toUpperCase();
  const client = new RouterOsApiClient();
  try {
    await client.connect();
    await client.login();
    const active = sentencesToRows(await client.command(["/ip/hotspot/active/print", "=.proplist=mac-address,address", `?mac-address=${mac}`]));
    const lease = sentencesToRows(await client.command(["/ip/dhcp-server/lease/print", "=.proplist=address", `?mac-address=${mac}`]));
    return signedInOnDeviceAddress(active.filter((row) => row["mac-address"]?.toUpperCase() === mac), lease[0]?.address, portalIp);
  } catch {
    return null;
  } finally {
    client.close();
  }
}

export type LineReading = {
  iface: string;
  label: string;
  testMbps: number | null;
  customerMbps: number | null;
  totalMbps: number | null;
  linkMbps: number | null;
  rxBytes: number | null;
  error?: string;
};

// Measures each internet line on its own: customer traffic on its port
// (before and 3 s after the test, so the test isn't counted twice), a test
// download sent out of THAT line (fetch src-address = the line's address,
// with a routing rule sending that address to the line's table), capped at
// the port's link speed. Lines are tested one after another.
export async function probeLines(url: string, lines: WanLine[], timeoutMs = 60_000): Promise<LineReading[]> {
  const missing = missingRouterConfig();
  if (missing) throw new Error(missing);
  const client = new RouterOsApiClient();
  try {
    await client.connect();
    await client.login();
    const rxOf = async (iface: string) => {
      try {
        const row = sentencesToRows(await client.command(["/interface/monitor-traffic", `=interface=${iface}`, "=once="]))[0] || {};
        const rx = Number(row["rx-bits-per-second"]);
        return Number.isFinite(rx) ? rx / 1_000_000 : null;
      } catch {
        return null;
      }
    };
    const results: LineReading[] = [];
    for (const line of lines) {
      const base = { iface: line.iface, label: line.label, testMbps: null, customerMbps: null, totalMbps: null, linkMbps: null, rxBytes: null };
      try {
        const address = sentencesToRows(await client.command(["/ip/address/print", "=.proplist=address", `?interface=${line.iface}`]))[0]?.address?.split("/")[0];
        if (!address) throw new Error("no address (line down?)");
        if (line.table) await ensureProbeRule(client, line, address);
        const before = await rxOf(line.iface);
        const started = Date.now();
        const rows = sentencesToRows(await client.command(["/tool/fetch", `=url=${url}`, "=keep-result=no", `=src-address=${address}`], timeoutMs));
        const seconds = (Date.now() - started) / 1000;
        const last = rows[rows.length - 1] || {};
        if (last.status && last.status !== "finished") throw new Error(`download ${last.status}`);
        const bytes = Math.round(Number(last.downloaded) * 1024);
        if (!Number.isFinite(bytes) || bytes <= 0) throw new Error("download returned no data");
        await new Promise((resolve) => setTimeout(resolve, 3000));
        const after = await rxOf(line.iface);
        const customerMbps = before === null && after === null ? null : Math.max(before ?? 0, after ?? 0);
        const testMbps = Math.round(((bytes * 8) / seconds / 1_000_000) * 10) / 10;
        let linkMbps: number | null = null;
        try {
          const row = sentencesToRows(await client.command(["/interface/ethernet/monitor", `=numbers=${line.iface}`, "=once="]))[0] || {};
          linkMbps = rateMbps(row.rate);
        } catch {
          // Not an ethernet port: no cap.
        }
        const measured = Math.round((testMbps + (customerMbps ?? 0)) * 10) / 10;
        const stats = sentencesToRows(await client.command(["/interface/print", "=stats=", "=.proplist=rx-byte", `?name=${line.iface}`]))[0] || {};
        const rxBytes = Number(stats["rx-byte"]);
        results.push({
          ...base,
          testMbps,
          customerMbps: customerMbps === null ? null : Math.round(customerMbps * 10) / 10,
          totalMbps: linkMbps ? Math.min(measured, linkMbps) : measured,
          linkMbps,
          rxBytes: Number.isFinite(rxBytes) ? rxBytes : null
        });
      } catch (error) {
        results.push({ ...base, error: error instanceof Error ? error.message : String(error) });
      }
    }
    return results;
  } finally {
    client.close();
  }
}

// Keeps "test from this line's address -> this line's routing table" in
// step with the line's current (DHCP) address.
async function ensureProbeRule(client: RouterOsApiClient, line: WanLine, address: string) {
  const comment = `CAPTYN probe ${line.iface}`;
  const existing = sentencesToRows(await client.command(["/routing/rule/print", "=.proplist=.id,src-address,table,comment", `?comment=${comment}`]))[0];
  const src = `${address}/32`;
  if (existing && existing["src-address"] === src && existing.table === line.table) return;
  if (existing) await client.command(["/routing/rule/remove", `=.id=${existing[".id"]}`]);
  await client.command(["/routing/rule/add", `=src-address=${src}`, "=action=lookup-only-in-table", `=table=${line.table}`, `=comment=${comment}`]);
}

export type RouterSetupCheck = { name: string; ok: boolean | null; detail: string };

// Is the router setup the server relies on still there and working?
// (Fair queue, its packet marking, the Netwatch watchdog.) null = couldn't ask.
export async function routerSetupHealth(): Promise<RouterSetupCheck[]> {
  if (missingRouterConfig()) return [];
  const client = new RouterOsApiClient();
  try {
    await client.connect();
    await client.login();
    const checks: RouterSetupCheck[] = [];
    const trees = sentencesToRows(await client.command(["/queue/tree/print", "=stats="]));
    const lines = config.routeros.wanLines;
    lines.forEach((line, index) => {
      const name = lines.length > 1 ? `Fair queue (${line.label})` : "Fair queue";
      const tree = trees.find((q) => q.name === fairShareQueueName(line, index));
      checks.push(tree
        ? { name, ok: tree.disabled !== "true", detail: `${Math.round(Number(tree["max-limit"]) / 1_000_000)} Mbps limit, ${(Number(tree.rate) / 1_000_000).toFixed(1)} Mbps now${tree.disabled === "true" ? ", DISABLED" : ""}` }
        : { name, ok: false, detail: `missing (${index === 0 ? "docs/fair-share.rsc" : "docs/dual-wan.rsc"})` });
    });
    const marks = sentencesToRows(await client.command(["/ip/firewall/mangle/print", "=stats="])).filter((m) => /CAPTYN fair share/.test(m.comment || ""));
    const activeMarks = marks.filter((m) => m.disabled !== "true");
    checks.push({
      name: "Traffic marking",
      ok: activeMarks.length >= 2 * lines.length && activeMarks.some((m) => Number(m.packets) > 0),
      detail: activeMarks.length >= 2 * lines.length ? `${activeMarks.length} rules, ${activeMarks.reduce((n, m) => n + Number(m.packets || 0), 0).toLocaleString()} packets marked` : `${activeMarks.length} of ${2 * lines.length} rules active`
    });
    const watchdog = sentencesToRows(await client.command(["/tool/netwatch/print", "=.proplist=host,status,disabled"])).find((n) => n.host === "10.8.0.6");
    checks.push(watchdog
      ? { name: "Watchdog (Netwatch)", ok: watchdog.disabled !== "true", detail: `server ${watchdog.status ?? "unknown"}${watchdog.disabled === "true" ? ", DISABLED" : ""}` }
      : { name: "Watchdog (Netwatch)", ok: false, detail: "missing (docs/fair-share.rsc)" });
    return checks;
  } catch (error) {
    return [{ name: "Router", ok: null, detail: error instanceof Error ? error.message : "unreachable" }];
  } finally {
    client.close();
  }
}

export const FAIR_SHARE_QUEUE = "captyn-fair-down";

// One fair queue per internet line (docs/dual-wan.rsc): customers stick to a
// line, so each line is shared under its own ISP's limit. The first line
// keeps the original queue name, so a one-line site is unchanged.
export function fairShareQueueName(line: Pick<WanLine, "iface">, index: number) {
  return index === 0 ? FAIR_SHARE_QUEUE : `${FAIR_SHARE_QUEUE}-${line.iface}`;
}

// Sets a fair queue's ceiling (see docs/fair-share.rsc). Live change,
// nobody is disconnected. Returns the previous limit, or null when the queue
// doesn't exist / the router didn't answer.
export async function setFairShareLimit(mbps: number, queueName = FAIR_SHARE_QUEUE): Promise<{ previous: string; next: string } | null> {
  if (missingRouterConfig()) return null;
  const client = new RouterOsApiClient();
  try {
    await client.connect();
    await client.login();
    const rows = sentencesToRows(await client.command(["/queue/tree/print", "=.proplist=.id,name,max-limit", `?name=${queueName}`]));
    const queue = rows[0];
    if (!queue?.[".id"]) return null;
    const next = `${Math.round(mbps)}M`;
    await client.command(["/queue/tree/set", `=.id=${queue[".id"]}`, `=max-limit=${next}`]);
    return { previous: queue["max-limit"] ?? "", next };
  } catch {
    return null;
  } finally {
    client.close();
  }
}

// A fair queue's current ceiling in Mbps; null = no queue / no answer.
export async function getFairShareLimitMbps(queueName = FAIR_SHARE_QUEUE): Promise<number | null> {
  if (missingRouterConfig()) return null;
  const client = new RouterOsApiClient();
  try {
    await client.connect();
    await client.login();
    const rows = sentencesToRows(await client.command(["/queue/tree/print", "=.proplist=name,max-limit", `?name=${queueName}`]));
    const limit = Number(rows[0]?.["max-limit"]);
    return Number.isFinite(limit) && limit > 0 ? Math.round(limit / 1_000_000) : null;
  } catch {
    return null;
  } finally {
    client.close();
  }
}

// The fair queue's current ceiling for display, e.g. "25 Mbps".
export async function getFairShareLimit(queueName = FAIR_SHARE_QUEUE): Promise<string | null> {
  const mbps = await getFairShareLimitMbps(queueName);
  return mbps === null ? null : `${mbps} Mbps`;
}

export type FairShareSample = { limitMbps: number; rateMbps: number; queuedBytes: number; pingMs: number | null };

// One look at a line's fair queue and the line: the queue's limit, what it's
// passing, its backlog, and the router's ping to 1.1.1.1 (through the ISP,
// not through our queue -- router traffic isn't in it). Low ping with a full
// queue = our queue is the bottleneck; rising ping = the ISP line is full.
// With a routing table, the ping goes out through THAT line (from its own
// address, like its speed test), so each ISP is judged on its own.
export async function sampleFairShare(line?: WanLine, queueName = FAIR_SHARE_QUEUE): Promise<FairShareSample | null> {
  if (missingRouterConfig()) return null;
  const client = new RouterOsApiClient();
  try {
    await client.connect();
    await client.login();
    const tree = sentencesToRows(await client.command(["/queue/tree/print", "=stats="])).find((q) => q.name === queueName);
    if (!tree) return null;
    let source: string[] = [];
    if (line?.table) {
      const address = sentencesToRows(await client.command(["/ip/address/print", "=.proplist=address", `?interface=${line.iface}`]))[0]?.address?.split("/")[0];
      if (!address) {
        // The line is down: no ping to judge it by.
        return { limitMbps: Math.round(Number(tree["max-limit"]) / 1_000_000), rateMbps: Number(tree.rate) / 1_000_000, queuedBytes: Number(tree["queued-bytes"]) || 0, pingMs: null };
      }
      await ensureProbeRule(client, line, address);
      source = [`=src-address=${address}`];
    }
    const pings = sentencesToRows(await client.command(["/ping", "=address=1.1.1.1", "=count=3", "=interval=0.2", ...source], 8000))
      .map((row) => parseRouterDurationMs(row.time)).filter((ms): ms is number => ms !== null);
    return {
      limitMbps: Math.round(Number(tree["max-limit"]) / 1_000_000),
      rateMbps: Number(tree.rate) / 1_000_000,
      queuedBytes: Number(tree["queued-bytes"]) || 0,
      pingMs: pings.length ? pings.sort((a, b) => a - b)[Math.floor(pings.length / 2)] : null
    };
  } catch {
    return null;
  } finally {
    client.close();
  }
}

// "1ms846us" / "23ms" / "1s20ms" -> milliseconds.
export function parseRouterDurationMs(value: string | undefined): number | null {
  if (!value) return null;
  let ms = 0;
  let matched = false;
  for (const [, num, unit] of value.matchAll(/(\d+(?:\.\d+)?)(us|ms|s)/g)) {
    matched = true;
    ms += unit === "s" ? Number(num) * 1000 : unit === "ms" ? Number(num) : Number(num) / 1000;
  }
  return matched ? ms : null;
}
