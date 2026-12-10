import { Prisma, type PrismaClient } from "@prisma/client";
import { config } from "../config.js";
import { grantWifiCredit } from "./credits.js";
import { fetchHousingStanding, housingConfigured, type HousingStanding } from "./housingStanding.js";
import { getSellerRewardSettings } from "./sellerRewards.js";

// Confirming a Village Inn tenant's phone in My WiFi links it to their house.
// The first link of each tenancy earns free hours (12 unless changed on the
// admin Promo page, with the seller rewards), as a credit the tenant
// activates on the device they choose -- once nothing is overdue. A tenancy
// that had something overdue is recorded as declined and gets the reward the
// first time it's checked again with everything paid (My WiFi checks on load).

export const LINK_REWARD_SECONDS = 12 * 3600;
const ACTIVATE_WITHIN_MS = 30 * 24 * 3600 * 1000;

export type LinkRewardResult =
  | { status: "granted"; houseNumber: string; hours: number; creditId: string }
  | { status: "declined_overdue"; houseNumber: string }
  | { status: "already"; houseNumber: string };

// Pure: what the first link of a tenancy earns.
export function linkRewardOutcome(standing: Pick<HousingStanding, "eligible">): "granted" | "declined_overdue" {
  return standing.eligible ? "granted" : "declined_overdue";
}

// Best effort: a failed Housing check never blocks confirming the phone. A
// Housing link code names its building; a phone confirmed by SMS is checked
// against the promo building.
export async function rewardHousingLink(
  prisma: PrismaClient,
  phone: string,
  buildingId = config.housing.promoBuildingId
): Promise<LinkRewardResult | null> {
  if (!housingConfigured()) return null;
  let standing: HousingStanding;
  try {
    standing = await fetchHousingStanding(buildingId, phone);
  } catch (error) {
    console.warn("Link reward: Housing check failed:", error instanceof Error ? error.message : error);
    return null;
  }
  const { houseNumber, tenancyId } = standing;
  if (!houseNumber || !tenancyId) return null;

  const outcome = linkRewardOutcome(standing);
  let reward;
  try {
    reward = await prisma.wifiLinkReward.create({
      data: { tenancyId, buildingId, houseNumber, phone, outcome }
    });
  } catch (error) {
    if (!(error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002")) throw error;
    // Unique tenancyId: decided before. Only a declined one can still turn
    // into the reward, once, now that nothing is overdue.
    if (outcome !== "granted") {
      const previous = await prisma.wifiLinkReward.findUnique({ where: { tenancyId }, select: { outcome: true } });
      return previous?.outcome === "declined_overdue" ? { status: "declined_overdue", houseNumber } : { status: "already", houseNumber };
    }
    const claimed = await prisma.wifiLinkReward.updateMany({
      where: { tenancyId, outcome: "declined_overdue" },
      data: { outcome: "granted", phone, houseNumber }
    });
    if (claimed.count !== 1) return { status: "already", houseNumber };
    reward = await prisma.wifiLinkReward.findUniqueOrThrow({ where: { tenancyId } });
  }
  if (outcome === "declined_overdue") return { status: "declined_overdue", houseNumber };

  const hours = (await getSellerRewardSettings(prisma)).houseLinkHours;
  const credit = await grantWifiCredit(prisma, {
    customerPhone: phone,
    durationSeconds: hours > 0 ? hours * 3600 : LINK_REWARD_SECONDS,
    deviceLimit: 1,
    reason: "HOUSING_LINK_REWARD",
    sourceReference: `housing-link:${tenancyId}`,
    expiresAt: new Date(Date.now() + ACTIVATE_WITHIN_MS),
    createdBy: "housing-link"
  });
  await prisma.wifiLinkReward.update({ where: { id: reward.id }, data: { creditId: credit.id } });
  return { status: "granted", houseNumber, hours: credit.durationSeconds / 3600, creditId: credit.id };
}
