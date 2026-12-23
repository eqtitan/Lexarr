/**
 * Shows TheTVDB didn't list yet, looked up again once a day
 * (status-checker/tvdb-relookup.ts), against a real migrated SQLite DB.
 */
import { useTestDb, testPrisma } from "./helpers/test-db";
import { describe, it, expect, beforeAll, beforeEach, vi } from "vitest";
import type { PrismaClient } from "@prisma/client";

useTestDb();

process.env.SONARR_API_KEY = "k";
process.env.ARR_HOST = "http://arr.test";
const OLD_MESSAGE = "Not on TheTVDB yet, so Sonarr can't add it — re-request once TheTVDB lists it";
const isOnTvdb = vi.fn();
vi.mock("@/lib/arr/sonarr", () => ({
  isOnTvdb: (...a: unknown[]) => isOnTvdb(...a),
  NOT_ON_TVDB_MESSAGE: "Not on TheTVDB yet, so Sonarr can't add it. Lexarr looks again once a day",
  NOT_ON_TVDB_GAVE_UP_MESSAGE: "Not on TheTVDB yet, so Sonarr can't add it. Lexarr looked for a month — re-request once TheTVDB lists it",
}));
const routeToArr = vi.fn();
vi.mock("@/lib/arr/router", () => ({ routeToArr: (...a: unknown[]) => routeToArr(...a) }));
const notify = vi.fn();
vi.mock("@/lib/notifications", () => ({ notify: (...a: unknown[]) => notify(...a) }));

const DAY = 24 * 60 * 60 * 1000;
let prisma: PrismaClient;
let mod: typeof import("@/lib/status-checker/tvdb-relookup");
let settings: typeof import("@/lib/settings");
let userId: string;
let seq = 0;

beforeAll(async () => {
  prisma = await testPrisma();
  mod = await import("@/lib/status-checker/tvdb-relookup");
  settings = await import("@/lib/settings");
});
beforeEach(async () => {
  vi.clearAllMocks();
  await prisma.request.deleteMany();
  await settings.setDailyRetryEnabled(true);
  isOnTvdb.mockResolvedValue(false);
  routeToArr.mockResolvedValue({ arrId: 42 });
  userId = (await prisma.user.create({ data: { name: `u${seq++}` } })).id;
});

const old = new Date(Date.now() - 60 * DAY);
async function notListed(data: { dailyRetryCount?: number; lastDailyRetryAt?: Date; seasons?: string } = {}) {
  return prisma.request.create({
    data: {
      userId,
      mediaType: "tv",
      externalId: String(1000 + seq++),
      title: "New Show",
      status: "failed",
      lastError: OLD_MESSAGE,
      updatedAt: old,
      ...data,
    },
  });
}
const row = (id: string) => prisma.request.findUniqueOrThrow({ where: { id } });

describe("TheTVDB re-lookup", () => {
  it("looks again once a day while it isn't listed, quietly, keeping updatedAt", async () => {
    const r = await notListed();
    const now = new Date();
    expect(await mod.runTvdbRelookups(now)).toBe(0);
    let after = await row(r.id);
    expect(after).toMatchObject({ status: "failed", dailyRetryCount: 1, updatedAt: old });
    expect(after.lastError).toMatch(/looks again once a day/);
    expect(notify).not.toHaveBeenCalled();

    // Not again the same day.
    await mod.runTvdbRelookups(new Date(now.getTime() + 60_000));
    expect(isOnTvdb).toHaveBeenCalledTimes(1);

    await mod.runTvdbRelookups(new Date(now.getTime() + DAY));
    after = await row(r.id);
    expect(after.dailyRetryCount).toBe(2);
  });

  it("sends it to Sonarr, with its seasons, once TheTVDB lists it", async () => {
    const r = await notListed({ seasons: "[1]" });
    isOnTvdb.mockResolvedValue(true);
    expect(await mod.runTvdbRelookups(new Date())).toBe(1);
    expect(routeToArr).toHaveBeenCalledWith(expect.objectContaining({ mediaType: "tv", externalId: r.externalId, seasons: [1] }));
    expect(await row(r.id)).toMatchObject({ status: "downloading", arrId: 42, lastError: null });
    expect(notify).toHaveBeenCalledWith(expect.objectContaining({ event: "retried", title: "New Show" }));
  });

  it("stops after a month and says so", async () => {
    const r = await notListed({ dailyRetryCount: 29 });
    await mod.runTvdbRelookups(new Date());
    const after = await row(r.id);
    expect(after.dailyRetryCount).toBe(30);
    expect(after.lastError).toMatch(/looked for a month/);
    await mod.runTvdbRelookups(new Date(Date.now() + 2 * DAY));
    expect(isOnTvdb).toHaveBeenCalledTimes(1);
  });

  it("looks up one show a cycle, the one looked up longest ago first", async () => {
    const a = await notListed({ dailyRetryCount: 1, lastDailyRetryAt: new Date(Date.now() - 3 * DAY) });
    const b = await notListed({ dailyRetryCount: 1, lastDailyRetryAt: new Date(Date.now() - 5 * DAY) });
    await mod.runTvdbRelookups(new Date());
    expect(isOnTvdb).toHaveBeenCalledTimes(1);
    expect((await row(b.id)).dailyRetryCount).toBe(2);
    expect((await row(a.id)).dailyRetryCount).toBe(1);
  });

  it("doesn't spend a day when Sonarr or TMDB can't be reached", async () => {
    const r = await notListed();
    isOnTvdb.mockRejectedValue(new Error("network"));
    await mod.runTvdbRelookups(new Date());
    expect(await row(r.id)).toMatchObject({ dailyRetryCount: 0, lastDailyRetryAt: null });
  });

  it("leaves other failures, shows already in Sonarr, and everything when switched off", async () => {
    await prisma.request.create({
      data: { userId, mediaType: "tv", externalId: "1", title: "Other", status: "failed", lastError: "No releases found" },
    });
    await prisma.request.create({
      data: { userId, mediaType: "tv", externalId: "2", title: "In Sonarr", status: "failed", arrId: 5, lastError: OLD_MESSAGE },
    });
    await mod.runTvdbRelookups(new Date());
    expect(isOnTvdb).not.toHaveBeenCalled();

    await notListed();
    await settings.setDailyRetryEnabled(false);
    await mod.runTvdbRelookups(new Date());
    expect(isOnTvdb).not.toHaveBeenCalled();
  });
});
