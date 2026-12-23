/**
 * Daily retry of released titles that failed (status-checker/daily-retry.ts),
 * run through the late-arrival sweep against a real migrated SQLite DB.
 */
import { useTestDb, testPrisma } from "./helpers/test-db";
import { describe, it, expect, beforeAll, beforeEach, vi } from "vitest";
import type { PrismaClient } from "@prisma/client";

useTestDb();

const getMovie = vi.fn();
const searchMovie = vi.fn();
vi.mock("@/lib/arr/radarr", () => ({
  getMovie: (...a: unknown[]) => getMovie(...a),
  searchMovie: (...a: unknown[]) => searchMovie(...a),
  getQueue: vi.fn().mockResolvedValue({ records: [] }),
}));
vi.mock("@/lib/arr/sonarr", () => ({}));
vi.mock("@/lib/arr/lidarr", () => ({}));
vi.mock("@/lib/arr/lazylibrarian", () => ({}));
vi.mock("@/lib/arr/router", () => ({ routeToArr: vi.fn() }));
const notify = vi.fn();
vi.mock("@/lib/notifications", () => ({ notify: (...a: unknown[]) => notify(...a) }));

const HOUR = 60 * 60 * 1000;
let prisma: PrismaClient;
let lateArrivals: typeof import("@/lib/status-checker/late-arrivals");
let dailyRetry: typeof import("@/lib/status-checker/daily-retry");
let settings: typeof import("@/lib/settings");
let userId: string;
let seq = 0;

beforeAll(async () => {
  prisma = await testPrisma();
  lateArrivals = await import("@/lib/status-checker/late-arrivals");
  dailyRetry = await import("@/lib/status-checker/daily-retry");
  settings = await import("@/lib/settings");
});

beforeEach(async () => {
  vi.clearAllMocks();
  lateArrivals._resetLateArrivalCache();
  getMovie.mockResolvedValue({ hasFile: false, monitored: true, status: "released" });
  userId = (await prisma.user.create({ data: { name: `u${seq++}` } })).id;
});

async function failed(data: { lastError?: string; dailyRetryCount?: number; lastDailyRetryAt?: Date } = {}) {
  const old = new Date(Date.now() - 3 * 24 * HOUR);
  return prisma.request.create({
    data: {
      userId,
      mediaType: "movie",
      externalId: String(1000 + seq++),
      title: "Dune",
      status: "failed",
      arrId: 7,
      lastError: data.lastError ?? "No releases found after 12h — indexers returned nothing",
      dailyRetryCount: data.dailyRetryCount ?? 0,
      lastDailyRetryAt: data.lastDailyRetryAt ?? null,
      updatedAt: old,
    },
  });
}

/** What one status cycle does: the late-arrival sweep, then the daily retry. */
async function cycle(now: Date) {
  await lateArrivals.sweepLateArrivals(now);
  return dailyRetry.runDailyRetries(now);
}

describe("daily retry", () => {
  it("asks the app to search, counts it apart from manual retries, keeps updatedAt and stays quiet", async () => {
    const req = await failed();
    const now = new Date();

    await cycle(now);

    expect(searchMovie).toHaveBeenCalledWith(7);
    const row = await prisma.request.findUnique({ where: { id: req.id } });
    expect(row).toMatchObject({ status: "failed", dailyRetryCount: 1, retryCount: 0, autoRetryCount: 0 });
    expect(row?.lastDailyRetryAt?.getTime()).toBe(now.getTime());
    expect(row?.updatedAt.getTime()).toBe(req.updatedAt.getTime());
    expect(notify).not.toHaveBeenCalled();
    const ev = await prisma.pipelineEvent.findFirst({ where: { requestId: req.id, event: "daily_retry" } });
    expect(JSON.parse(ev!.detail!)).toEqual({ outcome: "searched", attempt: 1, of: 7 });
  });

  it("waits a day between tries", async () => {
    await failed({ dailyRetryCount: 1, lastDailyRetryAt: new Date(Date.now() - 7 * HOUR) });
    await cycle(new Date());
    expect(searchMovie).not.toHaveBeenCalled();
  });

  it("stops after seven tries", async () => {
    await failed({ dailyRetryCount: 7, lastDailyRetryAt: new Date(Date.now() - 48 * HOUR) });
    await cycle(new Date());
    expect(searchMovie).not.toHaveBeenCalled();
  });

  it("never retries a failure that can't fix itself", async () => {
    await failed({ lastError: "Tracker drift — please re-request." });
    await cycle(new Date());
    expect(searchMovie).not.toHaveBeenCalled();
  });

  it("never retries a title that isn't out yet; the sweep parks it as waiting instead", async () => {
    getMovie.mockResolvedValue({ hasFile: false, monitored: true, digitalRelease: "2099-01-01T00:00:00Z" });
    const req = await failed();
    await cycle(new Date());
    expect(searchMovie).not.toHaveBeenCalled();
    expect(await prisma.request.findUnique({ where: { id: req.id } })).toMatchObject({
      status: "approved",
      lastError: "Awaiting release: 2099-01-01",
      dailyRetryCount: 0,
    });
  });

  it("says so, once, when the app no longer monitors the title", async () => {
    getMovie.mockResolvedValue({ hasFile: false, monitored: false, status: "released" });
    const req = await failed();
    await cycle(new Date());
    expect(searchMovie).not.toHaveBeenCalled();
    const row = await prisma.request.findUnique({ where: { id: req.id } });
    expect(row?.lastError).toMatch(/Not monitored in Radarr/);
    expect(row?.dailyRetryCount).toBe(7);
  });

  it("doesn't spend a try when the app can't be reached", async () => {
    searchMovie.mockRejectedValueOnce(new Error("Radarr down"));
    const req = await failed();
    await cycle(new Date());
    expect((await prisma.request.findUnique({ where: { id: req.id } }))?.dailyRetryCount).toBe(0);
  });

  it("does nothing when an admin turns it off", async () => {
    await settings.setDailyRetryEnabled(false);
    await failed();
    await cycle(new Date());
    expect(searchMovie).not.toHaveBeenCalled();
    expect(await settings.getDailyRetryEnabled()).toBe(false);
  });

  it("is on by default", async () => {
    expect(await settings.getDailyRetryEnabled()).toBe(true);
    expect(dailyRetry.DAILY_RETRY_MAX).toBe(7);
  });

  it("paces a backlog: two searches a cycle, newest failures first, nothing repeated", async () => {
    const rows = [];
    for (let i = 0; i < 7; i++) rows.push(await failed());
    const now = new Date();

    expect(await cycle(now)).toBe(2);
    expect(searchMovie).toHaveBeenCalledTimes(2);
    expect(await cycle(new Date(now.getTime() + 60_000))).toBe(2);
    expect(searchMovie).toHaveBeenCalledTimes(4);
    for (let i = 0; i < 5; i++) await cycle(new Date(now.getTime() + (i + 2) * 60_000));
    expect(searchMovie).toHaveBeenCalledTimes(7);
    const counts = await prisma.request.findMany({ where: { id: { in: rows.map((r) => r.id) } }, select: { dailyRetryCount: true } });
    expect(counts.every((c) => c.dailyRetryCount === 1)).toBe(true);
  });

  it("leaves failures older than 30 days to the late-arrival sweep", async () => {
    const r = await failed();
    await prisma.request.update({ where: { id: r.id }, data: { updatedAt: new Date(Date.now() - 40 * 24 * HOUR) } });
    await cycle(new Date());
    expect(searchMovie).not.toHaveBeenCalled();
  });

  it("waits for the late-arrival check to look at a row first", async () => {
    await failed();
    expect(await dailyRetry.runDailyRetries(new Date())).toBe(0);
    expect(searchMovie).not.toHaveBeenCalled();
  });
});
