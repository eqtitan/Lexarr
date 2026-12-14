/**
 * Dead-download cleanup (issue 28): which queue items are dead, which only
 * need a manual import, the problem clock, one removal per download, the
 * modes, paging through the whole queue, and what gets recorded.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { ArrQueueRecord } from "@/types/external-apis";

vi.mock("@/lib/arr/radarr", () => ({ getFullQueue: vi.fn(), deleteQueueItem: vi.fn() }));
vi.mock("@/lib/arr/sonarr", () => ({ getFullQueue: vi.fn(), deleteQueueItem: vi.fn() }));
vi.mock("@/lib/arr/lidarr", () => ({ getFullQueue: vi.fn(), deleteQueueItem: vi.fn() }));
vi.mock("@/lib/db", () => ({
  prisma: {
    request: { findMany: vi.fn() },
    pipelineEvent: { createMany: vi.fn() },
  },
}));
vi.mock("@/lib/log", () => ({ log: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }));

import * as radarr from "@/lib/arr/radarr";
import * as sonarr from "@/lib/arr/sonarr";
import * as lidarr from "@/lib/arr/lidarr";
import { prisma } from "@/lib/db";
import { log } from "@/lib/log";
import { ArrApiError } from "@/lib/arr/_fetch";
import {
  classifyQueueItem,
  cleanupMode,
  graceMs,
  groupDownloads,
  decide,
  problemText,
  cleanDeadDownloads,
  _resetDeadDownloadMemory,
} from "@/lib/dead-downloads";
import { fetchAllQueuePages, QUEUE_PAGE_SIZE } from "@/lib/arr/queue-pages";
import type { Env } from "@/lib/env";

const HOUR = 60 * 60 * 1000;

function rec(over: Partial<ArrQueueRecord> = {}): ArrQueueRecord {
  return {
    id: 1,
    title: "Some.Release.1080p",
    status: "downloading",
    trackedDownloadStatus: "ok",
    trackedDownloadState: "downloading",
    size: 1000,
    sizeleft: 500,
    downloadId: "DL1",
    ...over,
  };
}

/** The issue's example: a finished season pack Sonarr won't import on its own. */
const needsImport = (over: Partial<ArrQueueRecord> = {}) =>
  rec({
    status: "completed",
    trackedDownloadStatus: "warning",
    trackedDownloadState: "importPending",
    sizeleft: 0,
    statusMessages: [{ title: "x", messages: ["Single episode file contains all episodes in seasons. Review file name or manually import"] }],
    ...over,
  });

/** A torrent that stalled and will never finish. */
const dead = (over: Partial<ArrQueueRecord> = {}) =>
  rec({
    status: "warning",
    trackedDownloadStatus: "warning",
    trackedDownloadState: "downloading",
    statusMessages: [{ title: "x", messages: ["The download is stalled with no connections"] }],
    ...over,
  });

describe("classifyQueueItem()", () => {
  it("finished + importPending/importBlocked with a warning = needs a manual import", () => {
    expect(classifyQueueItem(needsImport())).toBe("needs-import");
    expect(classifyQueueItem(needsImport({ trackedDownloadState: "importBlocked" }))).toBe("needs-import");
  });

  it("finished counts by sizeleft too, and an error status on a finished download still waits for a person", () => {
    expect(classifyQueueItem(needsImport({ status: "downloading", sizeleft: 0 }))).toBe("needs-import");
    expect(classifyQueueItem(needsImport({ trackedDownloadStatus: "error" }))).toBe("needs-import");
  });

  it("stalled / errored / missing files before finishing = dead", () => {
    expect(classifyQueueItem(dead())).toBe("dead");
    expect(classifyQueueItem(rec({ status: "failed", trackedDownloadStatus: "error" }))).toBe("dead");
    expect(classifyQueueItem(rec({ trackedDownloadStatus: "warning", errorMessage: "missingFiles" }))).toBe("dead");
  });

  it("the *arr's own failedPending / failed = dead, even when finished", () => {
    expect(classifyQueueItem(rec({ trackedDownloadState: "failedPending" }))).toBe("dead");
    expect(classifyQueueItem(needsImport({ trackedDownloadState: "failed" }))).toBe("dead");
  });

  it("healthy, importing and imported items are ok", () => {
    expect(classifyQueueItem(rec())).toBe("ok");
    expect(classifyQueueItem(needsImport({ trackedDownloadState: "importing" }))).toBe("ok");
    expect(classifyQueueItem(needsImport({ trackedDownloadState: "imported" }))).toBe("ok");
    expect(classifyQueueItem(rec({ status: "completed", sizeleft: 0, trackedDownloadState: "importPending" }))).toBe("ok");
  });

  it("is case-insensitive about *arr spellings", () => {
    expect(classifyQueueItem(needsImport({ status: "Completed", trackedDownloadState: "ImportPending", trackedDownloadStatus: "Warning" }))).toBe("needs-import");
  });
});

describe("settings", () => {
  const e = (mode?: string, hours?: string) =>
    ({ LEXARR_DEAD_DOWNLOAD_CLEANUP: mode, LEXARR_DEAD_DOWNLOAD_GRACE_HOURS: hours }) as unknown as Env;

  it("defaults to dead-only, 2 hours", () => {
    expect(cleanupMode(e())).toBe("dead-only");
    expect(graceMs(e())).toBe(2 * HOUR);
  });
  it("reads the modes; anything unknown is dead-only", () => {
    expect(cleanupMode(e("off"))).toBe("off");
    expect(cleanupMode(e("FALSE"))).toBe("off");
    expect(cleanupMode(e(" all-warnings "))).toBe("all-warnings");
    expect(cleanupMode(e("dead-only"))).toBe("dead-only");
    expect(cleanupMode(e("bogus"))).toBe("dead-only");
  });
  it("reads fractional hours; zero, negative or junk fall back to 2", () => {
    expect(graceMs(e(undefined, "0.5"))).toBe(0.5 * HOUR);
    expect(graceMs(e(undefined, "6"))).toBe(6 * HOUR);
    for (const bad of ["0", "-1", "abc", ""]) expect(graceMs(e(undefined, bad))).toBe(2 * HOUR);
  });
});

describe("groupDownloads()", () => {
  it("a 20-episode season pack is one download", () => {
    const records = Array.from({ length: 20 }, (_, i) => needsImport({ id: 100 + i, downloadId: "PACK" }));
    const groups = groupDownloads("sonarr", records);
    expect(groups).toHaveLength(1);
    expect(groups[0].records).toHaveLength(20);
    expect(groups[0].verdict).toBe("needs-import");
  });

  it("an importable record keeps a mixed download from being treated as dead", () => {
    const g = groupDownloads("sonarr", [dead({ id: 1, downloadId: "P" }), needsImport({ id: 2, downloadId: "P" })]);
    expect(g[0].verdict).toBe("needs-import");
  });

  it("records without a downloadId stay separate", () => {
    const g = groupDownloads("radarr", [dead({ id: 1, downloadId: undefined }), dead({ id: 2, downloadId: undefined })]);
    expect(g).toHaveLength(2);
  });

  it("the same downloadId in two *arrs is two downloads", () => {
    const a = groupDownloads("radarr", [dead({ downloadId: "X" })]);
    const b = groupDownloads("sonarr", [dead({ downloadId: "X" })]);
    expect(a[0].key).not.toBe(b[0].key);
  });
});

describe("decide(): the problem clock", () => {
  beforeEach(() => _resetDeadDownloadMemory());

  it("waits for the grace period, counted from first sight, not from the grab", () => {
    // Grabbed 10 hours ago; Lexarr only now sees it dead.
    const d = groupDownloads("radarr", [dead({ added: new Date(Date.now() - 10 * HOUR).toISOString() })]);
    expect(decide(d, "dead-only", 2 * HOUR, 0)[0].action).toBe("wait");
    expect(decide(d, "dead-only", 2 * HOUR, 1 * HOUR)[0].action).toBe("wait");
    const later = decide(d, "dead-only", 2 * HOUR, 2 * HOUR)[0];
    expect(later.action).toBe("remove");
    expect(later.problemForMs).toBe(2 * HOUR);
  });

  it("never removes needs-import in dead-only, even after days", () => {
    const d = groupDownloads("sonarr", [needsImport()]);
    decide(d, "dead-only", 2 * HOUR, 0);
    expect(decide(d, "dead-only", 2 * HOUR, 72 * HOUR)[0].action).toBe("keep");
  });

  it("all-warnings removes needs-import too, after the grace period", () => {
    const d = groupDownloads("sonarr", [needsImport()]);
    expect(decide(d, "all-warnings", 2 * HOUR, 0)[0].action).toBe("wait");
    expect(decide(d, "all-warnings", 2 * HOUR, 2 * HOUR)[0].action).toBe("remove");
  });

  it("a download that recovers is forgotten, and its clock restarts if it goes bad again", () => {
    const bad = groupDownloads("radarr", [dead()]);
    decide(bad, "dead-only", 2 * HOUR, 0);
    decide(groupDownloads("radarr", [rec()]), "dead-only", 2 * HOUR, 1 * HOUR); // healthy again
    expect(decide(bad, "dead-only", 2 * HOUR, 2.5 * HOUR)[0].action).toBe("wait");
    expect(decide(bad, "dead-only", 2 * HOUR, 4.5 * HOUR)[0].action).toBe("remove");
  });

  it("ok downloads get no decision", () => {
    expect(decide(groupDownloads("radarr", [rec()]), "dead-only", 2 * HOUR, 0)).toEqual([]);
  });
});

describe("problemText()", () => {
  it("joins the error and status messages", () => {
    expect(problemText(dead({ errorMessage: "client error" }))).toBe("client error; The download is stalled with no connections");
  });
  it("falls back to the states", () => {
    expect(problemText(rec({ status: "warning", trackedDownloadStatus: "warning" }))).toBe("status warning, downloading/warning");
  });
});

describe("fetchAllQueuePages()", () => {
  it("reads every page until totalRecords", async () => {
    const total = QUEUE_PAGE_SIZE * 2 + 5;
    const fetchPage = vi.fn(async (page: number, size: number) => {
      const start = (page - 1) * size;
      const n = Math.max(0, Math.min(size, total - start));
      return { totalRecords: total, records: Array.from({ length: n }, (_, i) => rec({ id: start + i })) };
    });
    const all = await fetchAllQueuePages(fetchPage);
    expect(all).toHaveLength(total);
    expect(fetchPage).toHaveBeenCalledTimes(3);
  });

  it("stops on a short page even if totalRecords is wrong", async () => {
    const fetchPage = vi.fn(async () => ({ totalRecords: 99999, records: [rec()] }));
    expect(await fetchAllQueuePages(fetchPage)).toHaveLength(1);
    expect(fetchPage).toHaveBeenCalledTimes(1);
  });
});

describe("cleanDeadDownloads()", () => {
  const T0 = 1_000_000_000_000;

  beforeEach(() => {
    vi.clearAllMocks();
    _resetDeadDownloadMemory();
    delete process.env.LEXARR_DEAD_DOWNLOAD_CLEANUP;
    delete process.env.LEXARR_DEAD_DOWNLOAD_GRACE_HOURS;
    vi.mocked(radarr.getFullQueue).mockResolvedValue([]);
    vi.mocked(sonarr.getFullQueue).mockResolvedValue([]);
    vi.mocked(lidarr.getFullQueue).mockResolvedValue([]);
    vi.mocked(radarr.deleteQueueItem).mockResolvedValue({});
    vi.mocked(sonarr.deleteQueueItem).mockResolvedValue({});
    vi.mocked(lidarr.deleteQueueItem).mockResolvedValue({});
    vi.mocked(prisma.request.findMany).mockResolvedValue([]);
  });
  afterEach(() => {
    delete process.env.LEXARR_DEAD_DOWNLOAD_CLEANUP;
  });

  /** Run once to start the clock, then again past the grace period. */
  async function twoPasses() {
    await cleanDeadDownloads(T0);
    return cleanDeadDownloads(T0 + 2 * HOUR);
  }

  it("the issue's scenario: dead pack removed once, importable pack kept and logged once", async () => {
    vi.mocked(sonarr.getFullQueue).mockResolvedValue([
      ...Array.from({ length: 20 }, (_, i) => dead({ id: 200 + i, downloadId: "DEAD-PACK", seriesId: 7 })),
      ...Array.from({ length: 12 }, (_, i) => needsImport({ id: 300 + i, downloadId: "GOOD-PACK", seriesId: 8 })),
    ]);
    expect(await cleanDeadDownloads(T0)).toBe(0); // clock starts, nothing removed
    expect(await cleanDeadDownloads(T0 + 2 * HOUR)).toBe(1);

    expect(sonarr.deleteQueueItem).toHaveBeenCalledTimes(1);
    expect(sonarr.deleteQueueItem).toHaveBeenCalledWith(200, true);

    const keepLogs = vi.mocked(log.info).mock.calls.filter((c) => String(c[0]).includes("needs a manual import"));
    expect(keepLogs).toHaveLength(1);
    expect(keepLogs[0][1]).toMatchObject({ service: "sonarr", release: "Some.Release.1080p" });
  });

  it("logs each removal with reason and duration", async () => {
    vi.mocked(radarr.getFullQueue).mockResolvedValue([dead({ id: 5, movieId: 3 })]);
    await twoPasses();
    const removed = vi.mocked(log.info).mock.calls.find((c) => String(c[0]).includes("removed and blocklisted"));
    expect(removed?.[1]).toMatchObject({
      service: "radarr",
      verdict: "dead",
      reason: "The download is stalled with no connections",
      problemMinutes: 120,
      records: 1,
    });
  });

  it("writes a download_removed event on the matching Lexarr request", async () => {
    vi.mocked(radarr.getFullQueue).mockResolvedValue([dead({ id: 5, movieId: 3 })]);
    vi.mocked(prisma.request.findMany).mockResolvedValue([{ id: "req-1" }] as never);
    await twoPasses();
    expect(prisma.request.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ mediaType: "movie", arrId: 3 }) }),
    );
    const data = vi.mocked(prisma.pipelineEvent.createMany).mock.calls[0]![0]!.data as { requestId: string; event: string; detail: string }[];
    expect(data).toHaveLength(1);
    expect(data[0]).toMatchObject({ requestId: "req-1", event: "download_removed" });
    expect(JSON.parse(data[0].detail)).toMatchObject({ service: "radarr", blocklisted: true, problemMinutes: 120 });
  });

  it("matches Lidarr downloads by album or artist", async () => {
    vi.mocked(lidarr.getFullQueue).mockResolvedValue([dead({ id: 9, albumId: 11, artistId: 4 })]);
    await twoPasses();
    expect(prisma.request.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ mediaType: "music", arrId: { in: [11, 4] } }) }),
    );
  });

  it("all-warnings removes the importable download too (old behaviour, new clock)", async () => {
    process.env.LEXARR_DEAD_DOWNLOAD_CLEANUP = "all-warnings";
    vi.mocked(sonarr.getFullQueue).mockResolvedValue([needsImport({ id: 300, downloadId: "GOOD" })]);
    expect(await twoPasses()).toBe(1);
    expect(sonarr.deleteQueueItem).toHaveBeenCalledWith(300, true);
  });

  it("off does nothing at all, not even read the queues", async () => {
    process.env.LEXARR_DEAD_DOWNLOAD_CLEANUP = "off";
    vi.mocked(radarr.getFullQueue).mockResolvedValue([dead()]);
    expect(await twoPasses()).toBe(0);
    expect(radarr.getFullQueue).not.toHaveBeenCalled();
    expect(radarr.deleteQueueItem).not.toHaveBeenCalled();
  });

  it("honours the grace setting", async () => {
    process.env.LEXARR_DEAD_DOWNLOAD_GRACE_HOURS = "6";
    vi.mocked(radarr.getFullQueue).mockResolvedValue([dead()]);
    expect(await twoPasses()).toBe(0);
    expect(await cleanDeadDownloads(T0 + 6 * HOUR)).toBe(1);
  });

  it("a 404 means already gone: no warning, nothing counted", async () => {
    vi.mocked(radarr.getFullQueue).mockResolvedValue([dead()]);
    vi.mocked(radarr.deleteQueueItem).mockRejectedValue(new ArrApiError("Radarr", "/api/v3/queue/1", 404, "NotFound"));
    expect(await twoPasses()).toBe(0);
    expect(log.warn).not.toHaveBeenCalled();
  });

  it("another delete failure is a warning, and the next pass tries again", async () => {
    vi.mocked(radarr.getFullQueue).mockResolvedValue([dead()]);
    vi.mocked(radarr.deleteQueueItem).mockRejectedValueOnce(new ArrApiError("Radarr", "/api/v3/queue/1", 500, "boom"));
    expect(await twoPasses()).toBe(0);
    expect(log.warn).toHaveBeenCalledTimes(1);
    expect(await cleanDeadDownloads(T0 + 2.25 * HOUR)).toBe(1);
  });

  it("one *arr failing to answer doesn't stop the others", async () => {
    vi.mocked(radarr.getFullQueue).mockRejectedValue(new Error("down"));
    vi.mocked(lidarr.getFullQueue).mockResolvedValue([dead({ id: 9 })]);
    expect(await twoPasses()).toBe(1);
    expect(lidarr.deleteQueueItem).toHaveBeenCalledWith(9, true);
  });

  it("a removed download that reappears starts a fresh clock", async () => {
    vi.mocked(radarr.getFullQueue).mockResolvedValue([dead()]);
    expect(await twoPasses()).toBe(1);
    expect(await cleanDeadDownloads(T0 + 2.25 * HOUR)).toBe(0);
  });
});
