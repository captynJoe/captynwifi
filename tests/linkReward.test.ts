import test from "node:test";
import assert from "node:assert/strict";
import { Prisma } from "@prisma/client";

process.env.CAPTYN_WIFI_HOUSING_API_URL ??= "http://housing.test";
const { rewardHousingLink } = await import("../src/services/linkReward.js");

const duplicate = () => new Prisma.PrismaClientKnownRequestError("dup", { code: "P2002", clientVersion: "test" });

function fakePrisma(previous: { outcome: string } | null) {
  const calls = { updated: 0, credits: 0 };
  let row = previous ? { id: "reward-1", tenancyId: "t-1", outcome: previous.outcome } : null;
  const prisma = {
    wifiLinkReward: {
      create: async ({ data }: { data: { outcome: string } }) => {
        if (row) throw duplicate();
        row = { id: "reward-1", tenancyId: "t-1", outcome: data.outcome };
        return row;
      },
      findUnique: async () => row,
      findUniqueOrThrow: async () => row,
      updateMany: async ({ where, data }: { where: { outcome: string }; data: { outcome: string } }) => {
        if (!row || row.outcome !== where.outcome) return { count: 0 };
        row.outcome = data.outcome;
        calls.updated++;
        return { count: 1 };
      },
      update: async () => row
    },
    wifiSellerRewardSetting: { findUnique: async () => null },
    $transaction: async (run: (tx: unknown) => unknown) => run({
      wifiCredit: { create: async ({ data }: { data: { durationSeconds: number } }) => { calls.credits++; return { id: "credit-1", ...data }; } },
      wifiNotification: { create: async () => ({}) }
    })
  };
  return { prisma: prisma as never, calls };
}

function answerHousing(eligible: boolean) {
  globalThis.fetch = (async () => new Response(JSON.stringify({
    data: { eligible, reason: eligible ? "good_standing" : "rent_overdue", houseNumber: "4", tenancyId: "t-1" }
  }), { status: 200 })) as typeof fetch;
}

test("a tenancy declined while overdue gets its link reward once it's clear, and only once", async () => {
  const { prisma, calls } = fakePrisma({ outcome: "declined_overdue" });
  answerHousing(false);
  assert.equal((await rewardHousingLink(prisma, "254700000001"))?.status, "declined_overdue");
  answerHousing(true);
  assert.equal((await rewardHousingLink(prisma, "254700000002"))?.status, "granted");
  assert.equal((await rewardHousingLink(prisma, "254700000003"))?.status, "already");
  assert.equal(calls.updated, 1);
  assert.equal(calls.credits, 1);
});
