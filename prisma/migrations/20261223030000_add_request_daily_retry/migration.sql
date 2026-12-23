-- Daily automatic retry of released titles that failed (additive; existing rows start at 0).
ALTER TABLE "Request" ADD COLUMN "dailyRetryCount" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "Request" ADD COLUMN "lastDailyRetryAt" DATETIME;
