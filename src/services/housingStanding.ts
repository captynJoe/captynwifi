import { createHash } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { config } from "../config.js";

// Tenants-only promos: CAPTYN Housing owns "is this house in good standing?"
// (nothing overdue, rent or utilities). WiFi links a device to a tenant only
// through a confirmed M-PESA payment phone and, for promo claims, an ID that
// Housing matches to the tenancy. WiFi gets a result, house number and reason,
// never the stored ID or amounts.

export type HousingStandingReason = "good_standing" | "rent_overdue" | "utilities_overdue" | "deposit_due" | "not_a_tenant" | "identity_mismatch";
export type HousingStanding = { eligible: boolean; reason: HousingStandingReason; blockers?: HousingStandingReason[]; houseNumber?: string; tenancyId?: string; buildingName?: string };

const PHONE_LOOKBACK_DAYS = 60;
const CACHE_MS = 2 * 60 * 1000;
const cache = new Map<string, { at: number; standing: HousingStanding }>();

export function housingConfigured() {
  return Boolean(config.housing.apiUrl && config.integrationToken);
}

// The phone that most recently paid by M-PESA from this device.
export async function confirmedPhoneForDevice(prisma: PrismaClient, deviceMac: string, now = new Date()) {
  const intent = await prisma.wifiPaymentIntent.findFirst({
    where: {
      deviceMac, provider: "mpesa", status: "activated", amountKsh: { gt: 0 },
      createdAt: { gte: new Date(now.getTime() - PHONE_LOOKBACK_DAYS * 86400 * 1000) }
    },
    orderBy: { createdAt: "desc" },
    select: { customerPhone: true }
  });
  return intent?.customerPhone || null;
}

// Throws when Housing can't be asked; callers say so rather than guess.
export async function fetchHousingStanding(buildingId: string, phone: string, identityNumber?: string): Promise<HousingStanding> {
  if (!housingConfigured()) throw new Error("CAPTYN Housing link is not configured");
  const identity = String(identityNumber ?? "").trim();
  const identityKey = identity ? createHash("sha256").update(identity.replace(/[\s-]/g, "").toUpperCase()).digest("hex") : "";
  const key = `${buildingId}|${phone}|${identityKey}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.standing;
  const response = await fetch(`${config.housing.apiUrl}/api/internal/wifi/house-standing`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-captyn-wifi-token": config.integrationToken },
    body: JSON.stringify({ buildingId, phone, ...(identity ? { identityNumber: identity } : {}) }),
    signal: AbortSignal.timeout(6000)
  });
  const payload = await response.json().catch(() => ({})) as { data?: HousingStanding; error?: string };
  if (!response.ok || !payload.data) throw new Error(`CAPTYN Housing ${response.status}: ${payload.error ?? "no answer"}`);
  // Only a yes is remembered: a tenant who has just paid what was overdue
  // must be let in on the very next try, not after the cache runs out.
  if (payload.data.eligible) cache.set(key, { at: Date.now(), standing: payload.data });
  else cache.delete(key);
  return payload.data;
}

export type PromoGate =
  | { allowed: true; houseNumber?: string }
  | { allowed: false; code: "no_phone" | HousingStandingReason | "housing_unavailable"; message: string };

// What the customer is told when a tenants-only promo turns them away.
export function promoGateResult(buildingName: string, phone: string | null, standing: HousingStanding | null, unavailable = false): PromoGate {
  if (!phone) {
    // The CAPTYN Housing app's "Get free WiFi" code proves who they are (no
    // SMS needed); entering it here links this device and claims the offer.
    return { allowed: false, code: "no_phone", message: `This offer is for ${buildingName} tenants. In the CAPTYN Housing app, tap Get free WiFi, then enter the code here.` };
  }
  if (unavailable || !standing) {
    return { allowed: false, code: "housing_unavailable", message: `We couldn't check your ${buildingName} account just now. Try again in a minute.` };
  }
  if (standing.eligible) return { allowed: true, houseNumber: standing.houseNumber };
  const house = standing.houseNumber ? `House ${standing.houseNumber}` : "Your house";
  // Each says what to do: pay in the CAPTYN Housing app (where the amounts
  // are -- WiFi never sees them), then Check again unlocks it at once.
  if (standing.reason === "identity_mismatch") {
    return {
      allowed: false,
      code: "identity_mismatch",
      message: `That ID doesn't match the tenancy linked to this phone. Check the number or ask management to update it in CAPTYN Housing.`
    };
  }
  const blockerMessages: Partial<Record<HousingStandingReason, string>> = {
    rent_overdue: `${house} has overdue rent`,
    utilities_overdue: `${house} has an overdue utility bill`,
    deposit_due: `${house} has an outstanding agreed deposit balance`
  };
  const blockers = standing.blockers?.length ? standing.blockers : [standing.reason];
  const explanations = blockers.map((reason) => blockerMessages[reason]).filter((message): message is string => Boolean(message));
  if (explanations.length) {
    const code = blockers[0] === "rent_overdue" || blockers[0] === "utilities_overdue" || blockers[0] === "deposit_due"
      ? blockers[0]
      : standing.reason;
    const depositOnly = explanations.length === 1 && blockers[0] === "deposit_due";
    const next = depositOnly
      ? "Complete the deposit payment in the CAPTYN Housing app, then tap Confirm deposit here."
      : "Clear all listed balances in the CAPTYN Housing app, then tap Check again.";
    return { allowed: false, code, message: `${explanations.join("; ")}. This offer isn't available yet. ${next}` };
  }
  return { allowed: false, code: "not_a_tenant", message: `This offer is for ${buildingName} tenants, and this phone's M-PESA number isn't on a ${buildingName} tenancy. Renting here with another number? In the CAPTYN Housing app, tap Get free WiFi, then enter the code here.` };
}
