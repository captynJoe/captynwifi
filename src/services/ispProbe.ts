import { Prisma, type PrismaClient } from "@prisma/client";
import { config } from "../config.js";
import { fairShareQueueName, getFairShareLimitMbps, probeLines, sampleFairShare, setFairShareLimit, type FairShareSample, type LineReading } from "./routeros.js";

// Pure: the fair queue's ceiling for a measured line speed. 90% keeps the
// queue at the router (not the ISP), so the router decides who gets what.
// "Open" is far above any line we have, so a test is never capped by it.
export const FAIR_SHARE_OPEN_MBPS = 1000;
const FAIR_SHARE_OPEN_SETTLE_MS = 4000;
const FAIR_SHARE_FLOOR_MBPS = 15;
export function fairShareLimitMbps(lineMbps: number) {
  return Math.min(FAIR_SHARE_OPEN_MBPS, Math.max(FAIR_SHARE_FLOOR_MBPS, Math.round(lineMbps * 0.9)));
}

// Pure: what to set, given the limit before this test, this test's limit
// and the previous test's (if recent). Too high is harmless (the queue just
// doesn't engage); too low throttles everyone for half an hour. So: rise at
// once, but only lower when two tests in a row say so -- and then to the
// higher of the two. One unlucky reading can't hold the network down.
//
// lineHadRoom: the router's own test download ran at its usual speed, so the
// line wasn't full. Then "customers + test" only measured how busy it was,
// not what it can carry (12 Dec 2026: read 60 on a line carrying 95), and a
// low reading mustn't lower the limit. A full line slows the test itself.
export function decideFairShareLimit(previousMbps: number | null, candidateMbps: number, lastCandidateMbps: number | null, lineHadRoom = false): number {
  if (previousMbps === null || candidateMbps >= previousMbps) return candidateMbps;
  if (lineHadRoom) return previousMbps;
  if (lastCandidateMbps !== null && lastCandidateMbps < previousMbps) return Math.max(candidateMbps, lastCandidateMbps);
  return previousMbps;
}

// Evening ISP probe. On 24 Nov 2026 the WAN sat flat at ~20-23 Mbps from 8 to
// 11 pm, then carried ~70 Mbps after midnight with the router idle, so the
// limit looked like the ISP. These readings are the record to show them.

const PROBE_URL = "https://speed.cloudflare.com/__down?bytes=10000000";
const RETENTION_DAYS = 180;

// Due every 30 minutes by day, every 15 from 18:00 to 01:00 EAT. The ping
// guard catches the evening cap starting within ~90 s; the probe is what sees
// it lift (00:00-00:30 on 27 and 28 Nov 2026), so it looks twice as often
// around then. ~10 MB a test, ~10 GB a month.
export const ISP_PROBE_EVENING_START_MIN = 18 * 60;
export const ISP_PROBE_EVENING_END_MIN = 1 * 60;

export function ispProbeEveryMinutes(minutesEat: number) {
  return minutesEat >= ISP_PROBE_EVENING_START_MIN || minutesEat < ISP_PROBE_EVENING_END_MIN ? 15 : 30;
}

export function ispProbeDue(now: Date, last: Date | null) {
  const eat = new Date(now.getTime() + 3 * 3600 * 1000);
  const minutes = eat.getUTCHours() * 60 + eat.getUTCMinutes();
  const every = ispProbeEveryMinutes(minutes);
  const slot = Math.floor(minutes / every) * every;
  const slotStart = now.getTime() - (minutes - slot) * 60 * 1000 - eat.getUTCSeconds() * 1000 - eat.getUTCMilliseconds();
  return !last || last.getTime() < slotStart;
}

// Pure: what the router's test download usually reaches (75th percentile of
// the week), so one odd fast reading doesn't make every normal test look slow.
export function usualTestMbps(values: number[]): number | null {
  const sorted = values.filter((value) => value > 0).sort((a, b) => a - b);
  if (sorted.length < 5) return null;
  return sorted[Math.floor(sorted.length * 0.75)];
}

// Pure: did the test download run at (near) its usual speed? Then the line
// had room while it ran.
export function testHadRoom(testMbps: number | null, bestTestMbps: number | null) {
  return testMbps !== null && bestTestMbps !== null && bestTestMbps > 0 && testMbps >= bestTestMbps * 0.85;
}

export function mbps(bytes: number, seconds: number) {
  return seconds > 0 ? Math.round(((bytes * 8) / seconds / 1_000_000) * 10) / 10 : null;
}

// Pure: one line's reading from a stored probe (lines JSON by port). Rows
// from before per-line readings count as the first line on a one-line site.
type StoredProbe = { probeMbps: number | null; totalMbps: number | null; lines: unknown };
export function lineReadingFor(row: StoredProbe, iface: string, index: number, singleLine: boolean): { testMbps: number | null; totalMbps: number | null; linkMbps: number | null } | null {
  const stored = Array.isArray(row.lines) ? (row.lines as LineReading[]).find((line) => line?.iface === iface) : undefined;
  if (stored) return { testMbps: stored.testMbps ?? null, totalMbps: stored.totalMbps ?? null, linkMbps: stored.linkMbps ?? null };
  if (singleLine && index === 0 && !Array.isArray(row.lines)) return { testMbps: row.probeMbps, totalMbps: row.totalMbps, linkMbps: null };
  return null;
}

// Pure: how to split customers between lines (PCC weights) for their
// measured speeds, in at most 6 parts: [20, 40] -> [1, 2]. Customers stay on
// their line (sticky), so this is applied by hand at a quiet hour when the
// lines' speeds change -- changing it moves people mid-session.
export function pccWeights(speedsMbps: number[], maxParts = 6): number[] {
  const speeds = speedsMbps.map((value) => Math.max(0, value));
  const sum = speeds.reduce((total, value) => total + value, 0);
  if (speeds.length < 2 || sum <= 0) return speeds.map(() => 1);
  let best = speeds.map(() => 1);
  let bestError = Infinity;
  for (let parts = speeds.length; parts <= maxParts; parts += 1) {
    const weights = speeds.map((value) => Math.max(1, Math.round((value / sum) * parts)));
    const total = weights.reduce((count, weight) => count + weight, 0);
    if (total > maxParts) continue;
    const error = speeds.reduce((sumError, value, i) => sumError + Math.abs(weights[i] / total - value / sum), 0);
    if (error < bestError - 1e-9) {
      best = weights;
      bestError = error;
    }
  }
  return best;
}

// force: an admin pressed "Test now" (Capacity page) -- run regardless of
// the schedule (the route limits how often).
//
// Each internet line (config.routeros.wanLines) has its own fair queue,
// guard and limit: customers stick to a line, so each is shared under its
// own ISP's speed. One line = exactly the single-queue behaviour.
export async function runIspProbe(prisma: PrismaClient, now = new Date(), { force = false } = {}) {
  if (!config.routeros.ispProbe && !force) return null;
  const last = await prisma.wifiIspProbe.findFirst({ orderBy: { at: "desc" }, select: { at: true, totalMbps: true, probeMbps: true, lines: true } });
  if (!force && !ispProbeDue(now, last?.at ?? null)) return null;
  const wanLines = config.routeros.wanLines;
  const single = wanLines.length === 1;
  const fair = config.routeros.fairShare;
  // While a line's ISP is known to be capped (its guard saw it fill), opening
  // its queue only lets everyone pile into the ISP's queue for the test, and
  // its guard owns the limit: measure it as it is.
  const plan = wanLines.map((line, index) => ({
    line,
    index,
    queue: fairShareQueueName(line, index),
    tag: single ? "" : ` (${line.label})`,
    capped: recentIspCeiling(guardStateFor(line.iface), now.getTime()) !== null,
    limitBefore: null as number | null
  }));
  try {
    // Measure the LINE, not our own queue: while the fair queue is limiting
    // customers, "customers + one test download" only ever reads about the
    // current limit, so the limit chased itself downward (27 Nov: held at
    // 20-26 Mbps on a line giving 65). Open it for the test, let customers'
    // traffic grow into the room, then measure.
    if (fair) {
      let opened = false;
      for (const item of plan) {
        if (item.capped) {
          item.limitBefore = await getFairShareLimitMbps(item.queue);
          continue;
        }
        const set = await setFairShareLimit(FAIR_SHARE_OPEN_MBPS, item.queue);
        const before = Number(set?.previous);
        item.limitBefore = Number.isFinite(before) && before > 0 ? Math.round(before / 1_000_000) : null;
        opened ||= Boolean(set);
      }
      if (opened) await new Promise((resolve) => setTimeout(resolve, FAIR_SHARE_OPEN_SETTLE_MS));
    }
    const lines = await probeLines(PROBE_URL, wanLines);
    const measuredLines = lines.filter((line) => line.totalMbps !== null);
    if (measuredLines.length === 0) throw new Error(lines.map((line) => `${line.label}: ${line.error ?? "no reading"}`).join("; "));
    const round1 = (value: number) => Math.round(value * 10) / 10;
    const probeMbps = round1(measuredLines.reduce((sum, line) => sum + (line.testMbps ?? 0), 0));
    const customerMbps = round1(measuredLines.reduce((sum, line) => sum + (line.customerMbps ?? 0), 0));
    const totalMbps = round1(measuredLines.reduce((sum, line) => sum + (line.totalMbps ?? 0), 0));
    const probe = await prisma.wifiIspProbe.create({
      data: { probeMbps, customerMbps, totalMbps, lines: lines as unknown as object }
    });
    if (fair) {
      const recentLast = last?.totalMbps != null && now.getTime() - last.at.getTime() <= 45 * 60 * 1000 ? last : null;
      const week = await prisma.wifiIspProbe.findMany({
        where: { at: { gte: new Date(now.getTime() - 7 * 86400 * 1000) }, totalMbps: { not: null } },
        select: { probeMbps: true, totalMbps: true, lines: true }
      });
      for (const item of plan) {
        const reading = lines.find((line) => line.iface === item.line.iface);
        if (!reading || reading.totalMbps === null) {
          // Can't measure this line: its queue stays open (or, under a known
          // cap, as the guard set it). When unsure, never throttle.
          console.warn(`Fair share${item.tag}: no reading (${reading?.error ?? "not tested"}); queue ${item.capped ? "kept under the ISP cap" : "left open"}`);
          continue;
        }
        if (item.capped) {
          console.log(`Fair share${item.tag}: line ${reading.totalMbps} Mbps during a known ISP cap; the guard keeps the limit under it`);
          continue;
        }
        const previous = recentLast ? lineReadingFor(recentLast, item.line.iface, item.index, single) : null;
        const recentPrevious = previous?.totalMbps != null ? fairShareLimitMbps(previous.totalMbps) : null;
        const usual = usualTestMbps(week.map((row) => lineReadingFor(row, item.line.iface, item.index, single)?.testMbps ?? 0));
        const roomy = testHadRoom(reading.testMbps, usual);
        const candidate = fairShareLimitMbps(reading.totalMbps);
        const target = decideFairShareLimit(item.limitBefore, candidate, recentPrevious, roomy);
        const set = await setFairShareLimit(target, item.queue);
        if (set) {
          const held = target === item.limitBefore && candidate < target;
          console.log(`Fair share${item.tag}: line ${reading.totalMbps} Mbps, queue ${item.limitBefore ?? "?"}M -> ${set.next}${held ? (roomy ? " (held: the test ran at full speed, so the line had room)" : " (held: lowers need two tests in a row)") : ""}`);
        } else console.warn(`Fair share${item.tag}: queue ${item.queue} not found or router unavailable`);
      }
      if (!single && measuredLines.length === wanLines.length) {
        const weights = pccWeights(wanLines.map((line) => lines.find((reading) => reading.iface === line.iface)?.totalMbps ?? 0));
        const total = weights.reduce((sum, weight) => sum + weight, 0);
        console.log(`Dual WAN: for these speeds, new customers split ${wanLines.map((line, i) => `${line.label} ${weights[i]}/${total}`).join(", ")} (docs/dual-wan.rsc, step 5)`);
      }
    }
    return probe;
  } catch (error) {
    // Can't measure: open the fair queues rather than keep a stale, possibly
    // low limit. When unsure, never throttle -- but a line its guard has just
    // seen capped by the ISP isn't "unsure": keep sharing it fairly.
    if (fair) {
      for (const item of plan) {
        if (item.capped) {
          console.warn(`Fair share${item.tag}: probe failed during a known ISP cap; queue kept as it is`);
          continue;
        }
        const set = await setFairShareLimit(FAIR_SHARE_OPEN_MBPS, item.queue);
        if (set) console.warn(`Fair share${item.tag}: probe failed, queue opened ${set.previous} -> ${set.next}`);
      }
    }
    return prisma.wifiIspProbe.create({ data: { error: error instanceof Error ? error.message : String(error) } });
  }
}

export async function pruneIspProbes(prisma: PrismaClient, now = new Date()) {
  await prisma.wifiIspProbe.deleteMany({ where: { at: { lt: new Date(now.getTime() - RETENTION_DAYS * 86400 * 1000) } } });
}

// Watchdog run by the API process: if the RADIUS worker (which runs the
// probes) hasn't measured the line for 70 minutes, open every line's fair
// queue so a stuck worker can't leave everyone on a stale, low limit. The
// router's Netwatch covers the whole server being unreachable.
export async function fairShareWatchdog(prisma: PrismaClient, now = new Date()) {
  if (!config.routeros.fairShare) return null;
  const lastGood = await prisma.wifiIspProbe.findFirst({ where: { totalMbps: { not: null } }, orderBy: { at: "desc" }, select: { at: true } });
  if (lastGood && now.getTime() - lastGood.at.getTime() < 70 * 60 * 1000) return null;
  let first: { previous: string; next: string } | null = null;
  for (const [index, line] of config.routeros.wanLines.entries()) {
    const set = await setFairShareLimit(FAIR_SHARE_OPEN_MBPS, fairShareQueueName(line, index));
    first ??= set;
    if (set && set.previous !== String(FAIR_SHARE_OPEN_MBPS * 1_000_000)) console.warn(`Fair share watchdog: no line measurement for 70 min, queue ${fairShareQueueName(line, index)} opened ${set.previous} -> ${set.next}`);
  }
  return first;
}

// Pure: the download capacity to judge "how busy" against -- the line as
// measured in the last 45 minutes, else the configured figure. The fixed
// 80 Mbps read a full ~22 Mbps evening line as "quiet", so the dynamic plan
// menu got cheaper and faster exactly when the line was full.
// Up to 3 hours old when tests keep failing (on a capped evening line they
// time out): a reading from earlier tonight beats a fixed daytime figure.
export function lineCapacityMbps(latest: { at: Date; totalMbps: number | null } | null, fallbackMbps: number, now = new Date()) {
  if (latest?.totalMbps && now.getTime() - latest.at.getTime() <= 3 * 60 * 60 * 1000) return latest.totalMbps;
  return fallbackMbps;
}

export async function measuredLineCapacityMbps(prisma: PrismaClient, fallbackMbps: number, now = new Date()) {
  const latest = await prisma.wifiIspProbe.findFirst({ where: { totalMbps: { not: null } }, orderBy: { at: "desc" }, select: { at: true, totalMbps: true } });
  return lineCapacityMbps(latest, fallbackMbps, now);
}

// Pure: bytes received on one line between readings of its counter. The
// counter restarts at 0 when the router reboots: a drop means "count from
// zero again", not a negative amount.
export function counterUsageBytes(readings: number[]): number {
  let total = 0;
  for (let i = 1; i < readings.length; i += 1) {
    const delta = readings[i] - readings[i - 1];
    total += delta >= 0 ? delta : readings[i];
  }
  return total;
}

// Per line: the latest reading and data received this month (from the
// counters recorded with each probe; FUP early warning).
export async function lineSummaries(prisma: PrismaClient, now = new Date()) {
  const eat = new Date(now.getTime() + 3 * 3600 * 1000);
  const monthStart = new Date(Date.UTC(eat.getUTCFullYear(), eat.getUTCMonth(), 1) - 3 * 3600 * 1000);
  const probes = await prisma.wifiIspProbe.findMany({
    where: { at: { gte: monthStart }, lines: { not: Prisma.DbNull } },
    orderBy: { at: "asc" },
    select: { at: true, lines: true }
  });
  const byIface = new Map<string, { label: string; latest: LineReading & { at: Date }; counters: number[] }>();
  for (const probe of probes) {
    for (const line of (probe.lines as unknown as LineReading[]) ?? []) {
      const entry = byIface.get(line.iface) ?? { label: line.label, latest: { ...line, at: probe.at }, counters: [] };
      entry.label = line.label;
      entry.latest = { ...line, at: probe.at };
      if (typeof line.rxBytes === "number") entry.counters.push(line.rxBytes);
      byIface.set(line.iface, entry);
    }
  }
  return [...byIface.entries()].map(([iface, entry]) => ({
    iface,
    label: entry.label,
    latest: entry.latest,
    monthReceivedGb: Math.round(counterUsageBytes(entry.counters) / 1e9),
    since: probes[0]?.at ?? null
  }));
}

// ---- Fair queue guard (every 30 s) ----------------------------------------
// The queue must never be what holds customers back. If it's full while the
// line's ping is still at its quiet baseline, the ISP has room: raise the
// limit now (not at the next 30-minute test). If the ping climbs well above
// baseline three looks in a row while the queue is busy, the ISP line is
// full: settle just under what's actually flowing, never below half the last
// measured line or 15 Mbps.
export type GuardState = {
  baselineMs: number | null;
  recentPings: number[];
  highPingRun: number;
  lastLowerAt?: number;
  lastRaiseAt?: number;
  // Raises the ISP undid (lowered again soon after): each one doubles the wait.
  failedRaises?: number;
  // What was flowing when the ISP line last filled (ping high), and when.
  // Raising back up to just under it is safe at once; only going ABOVE it
  // (to find out whether the cap has lifted) waits out the hold.
  ispCeilingMbps?: number;
  ispCeilingAt?: number;
  lastProbeAboveAt?: number;
};

// How long a seen ISP ceiling is trusted. Evening caps last hours.
const ISP_CEILING_TRUST_MS = 3 * 60 * 60 * 1000;

export function recentIspCeiling(state: GuardState, now = Date.now()): number | null {
  if (!state.ispCeilingMbps || !state.ispCeilingAt) return null;
  return now - state.ispCeilingAt <= ISP_CEILING_TRUST_MS ? state.ispCeilingMbps : null;
}
// After settling under a full ISP line, wait before raising again, so the
// guard doesn't cycle raise -> ISP fills -> lower every couple of minutes.
// Each test that fills the ISP is a ~90 s lag spike for everyone, so on a
// capped night the wait doubles per failed test: 10, 20, 40, then 60 min.
const GUARD_RAISE_HOLD_MS = 10 * 60 * 1000;
const GUARD_RAISE_HOLD_MAX_MS = 60 * 60 * 1000;
// A raise that lasts this long without being lowered is taken as real room.
const GUARD_RAISE_STUCK_MS = 5 * 60 * 1000;

export function guardRaiseHoldMs(state: GuardState) {
  return Math.min(GUARD_RAISE_HOLD_MAX_MS, GUARD_RAISE_HOLD_MS * 2 ** (state.failedRaises ?? 0));
}

// Book-keeping after the guard sets a new limit (or not), kept apart from
// guardDecision so the decision stays a pure function.
export function recordGuardChange(state: GuardState, previous: number, next: number | null, now = Date.now()) {
  if (next !== null && next > previous) {
    state.lastRaiseAt = now;
    const ceiling = recentIspCeiling(state, now);
    if (ceiling !== null && next > ceiling) state.lastProbeAboveAt = now;
  } else if (next !== null && next < previous) {
    const undidRaise = state.lastRaiseAt !== undefined && now - state.lastRaiseAt < GUARD_RAISE_STUCK_MS;
    state.failedRaises = undidRaise ? (state.failedRaises ?? 0) + 1 : 0;
    state.lastLowerAt = now;
    state.lastRaiseAt = undefined;
  } else if (state.lastRaiseAt !== undefined && now - state.lastRaiseAt >= GUARD_RAISE_STUCK_MS) {
    // The last raise held: the ISP has room again, back to the short wait.
    // If it went above the ISP's ceiling, the cap has lifted: forget it.
    state.failedRaises = 0;
    if (state.lastProbeAboveAt !== undefined && state.lastProbeAboveAt >= state.lastRaiseAt) {
      state.ispCeilingMbps = undefined;
      state.ispCeilingAt = undefined;
      state.lastProbeAboveAt = undefined;
    }
    state.lastRaiseAt = undefined;
  }
}

export function guardDecision(
  sample: FairShareSample,
  state: GuardState,
  bounds: { maxMbps: number; minMbps: number },
  now = Date.now()
): { limit: number | null; reason: string } {
  const { limitMbps, rateMbps, queuedBytes, pingMs } = sample;
  if (pingMs === null || state.baselineMs === null) return { limit: null, reason: "no ping" };
  const full = rateMbps >= limitMbps * 0.95 && queuedBytes > 0;
  const lineQuiet = pingMs <= state.baselineMs + 8;
  const lineBusy = pingMs >= state.baselineMs + 20;
  const ceiling = recentIspCeiling(state, now);
  const lastTest = Math.max(state.lastLowerAt ?? 0, state.lastProbeAboveAt ?? 0);
  const holding = lastTest > 0 && now - lastTest < guardRaiseHoldMs(state);
  if (full && lineQuiet && limitMbps < bounds.maxMbps) {
    // Under a known ISP ceiling: go straight to just under it, no wait --
    // that never fills the ISP, so it costs nobody a lag spike.
    const underCeiling = ceiling !== null ? Math.min(bounds.maxMbps, Math.round(ceiling * 0.95)) : null;
    if (underCeiling !== null && limitMbps < underCeiling) {
      return { limit: underCeiling, reason: `queue full, line ping ${pingMs.toFixed(0)} ms: up to just under the ISP's ${ceiling} Mbps` };
    }
    // Above it (or no ceiling known): a test of whether the cap has lifted,
    // spaced out by the hold, which doubles each time the ISP says no.
    if (!holding) {
      return { limit: Math.min(bounds.maxMbps, Math.max(limitMbps + 5, Math.round(limitMbps * 1.2))), reason: `queue full, line ping ${pingMs.toFixed(0)} ms (baseline ${state.baselineMs.toFixed(0)}): raise` };
    }
  }
  // An open queue (a failed probe opens it) never sees "80% of the limit",
  // so on 12 Dec evening the ISP capped the line at 20 Mbps while the queue
  // sat at 1000M: the ISP queued everyone and nothing was shared fairly.
  const queueOpen = limitMbps >= bounds.maxMbps;
  if (lineBusy && (rateMbps >= limitMbps * 0.8 || queueOpen) && state.highPingRun >= 3) {
    const target = Math.max(bounds.minMbps, Math.round(rateMbps * 0.9));
    if (target < limitMbps) return { limit: target, reason: `line ping ${pingMs.toFixed(0)} ms (baseline ${state.baselineMs.toFixed(0)}): ISP full, settle under it` };
  }
  return { limit: null, reason: "steady" };
}

// One guard per internet line: its own ping baseline, ISP ceiling and hold.
const guardStates = new Map<string, GuardState>();
function guardStateFor(iface: string): GuardState {
  let state = guardStates.get(iface);
  if (!state) {
    state = { baselineMs: null, recentPings: [], highPingRun: 0 };
    guardStates.set(iface, state);
  }
  return state;
}

export async function runFairShareGuard(prisma: PrismaClient) {
  if (!config.routeros.fairShare) return null;
  const wanLines = config.routeros.wanLines;
  const single = wanLines.length === 1;
  const latest = await prisma.wifiIspProbe.findFirst({ where: { totalMbps: { not: null } }, orderBy: { at: "desc" }, select: { probeMbps: true, totalMbps: true, lines: true } });
  const results: Array<{ line: string; sample: FairShareSample; decision: { limit: number | null; reason: string } }> = [];
  for (const [index, line] of wanLines.entries()) {
    const queue = fairShareQueueName(line, index);
    const state = guardStateFor(line.iface);
    // A routed line pings out through its own ISP; one plain line, as before.
    const sample = await sampleFairShare(line.table ? line : undefined, queue);
    if (!sample || sample.pingMs === null) continue;
    // Baseline = the quietest ping in the last ~30 minutes of looks.
    state.recentPings = [...state.recentPings, sample.pingMs].slice(-60);
    state.baselineMs = Math.min(...state.recentPings);
    state.highPingRun = sample.pingMs >= state.baselineMs + 20 ? state.highPingRun + 1 : 0;
    const reading = latest ? lineReadingFor(latest, line.iface, index, single) : null;
    const bounds = {
      maxMbps: reading?.linkMbps ? reading.linkMbps : FAIR_SHARE_OPEN_MBPS,
      minMbps: Math.max(FAIR_SHARE_FLOOR_MBPS, Math.round((reading?.totalMbps ?? 0) * 0.5))
    };
    const decision = guardDecision(sample, state, bounds);
    results.push({ line: line.label, sample, decision });
    if (decision.limit === null || decision.limit === sample.limitMbps) {
      recordGuardChange(state, sample.limitMbps, null);
      continue;
    }
    const set = await setFairShareLimit(decision.limit, queue);
    if (set && decision.limit < sample.limitMbps && /ISP full/.test(decision.reason)) {
      state.ispCeilingMbps = Math.round(sample.rateMbps);
      state.ispCeilingAt = Date.now();
    }
    recordGuardChange(state, sample.limitMbps, set ? decision.limit : null);
    const wait = decision.limit < sample.limitMbps ? `; next raise in ${Math.round(guardRaiseHoldMs(state) / 60000)} min` : "";
    const tag = single ? "" : ` (${line.label})`;
    if (set) console.log(`Fair share guard${tag}: ${decision.reason}: ${sample.limitMbps}M -> ${set.next} (passing ${sample.rateMbps.toFixed(1)} Mbps)${wait}`);
  }
  return results;
}
