-- "Sell on CAPTYN, get free WiFi": settings, residents who started selling, rewards paid.
CREATE TABLE "WifiSellerRewardSetting" (
    "id" TEXT NOT NULL DEFAULT 'default',
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "firstListingHours" INTEGER NOT NULL DEFAULT 24,
    "firstListingHoldHours" INTEGER NOT NULL DEFAULT 24,
    "firstSaleHours" INTEGER NOT NULL DEFAULT 72,
    "weeklyHours" INTEGER NOT NULL DEFAULT 12,
    "weeklyNeedsSale" BOOLEAN NOT NULL DEFAULT true,
    "onePerHouse" BOOLEAN NOT NULL DEFAULT true,
    "houseLinkHours" INTEGER NOT NULL DEFAULT 12,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "WifiSellerRewardSetting_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "WifiSellerLink" (
    "id" TEXT NOT NULL,
    "phone" TEXT NOT NULL,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastCheckedAt" TIMESTAMP(3),
    CONSTRAINT "WifiSellerLink_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "WifiSellerLink_phone_key" ON "WifiSellerLink"("phone");

CREATE TABLE "WifiSellerReward" (
    "id" TEXT NOT NULL,
    "phone" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "period" TEXT NOT NULL DEFAULT '',
    "houseKey" TEXT,
    "creditId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "WifiSellerReward_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "WifiSellerReward_phone_kind_period_key" ON "WifiSellerReward"("phone", "kind", "period");
CREATE INDEX "WifiSellerReward_kind_houseKey_idx" ON "WifiSellerReward"("kind", "houseKey");
