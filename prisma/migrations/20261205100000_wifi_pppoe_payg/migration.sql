-- PPPoE pay as you go: the days a payment bought (null = the plan length).
ALTER TABLE "WifiPaymentIntent" ADD COLUMN "durationSeconds" INTEGER;
