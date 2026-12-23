-- TV requests for chosen seasons (additive; existing rows stay null = whole series).
ALTER TABLE "Request" ADD COLUMN "seasons" TEXT;
