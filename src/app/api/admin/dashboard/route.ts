import { NextResponse } from "next/server";
import { auth } from "@/lib/auth/config";
import { prisma } from "@/lib/db";
import { log } from "@/lib/log";
import * as radarr from "@/lib/arr/radarr";
import * as sonarr from "@/lib/arr/sonarr";
import * as lidarr from "@/lib/arr/lidarr";
import * as prowlarr from "@/lib/arr/prowlarr";
import { computeAnalytics } from "@/lib/dashboard/analytics";
import { generateWarnings } from "@/lib/dashboard/warnings";
import { activeServices } from "@/lib/dashboard/services";
import { arrConfigured, availableMediaTypes } from "@/lib/arr/configured";
import { lastRetryTimes, laterOf } from "@/lib/dashboard/request-times";
import { lateArrivalLastChecked, lateArrivalWatched } from "@/lib/status-checker/late-arrivals";
import { readStackHealth } from "@/lib/stack-health";
import type {
  DashboardData,
  PipelineRequestDTO,
  PipelineEventDTO,
  QueueItemDTO,
  ServiceHealthDTO,
} from "@/types/dashboard";
import type { ArrQueueRecord } from "@/types/external-apis";
import { classifyQueueItem } from "@/lib/dead-downloads";

// ── Helpers ──────────────────────────────────────────────────────────────

function normalizeQueueItem(
  record: ArrQueueRecord,
  source: "radarr" | "sonarr" | "lidarr",
): QueueItemDTO {
  const sizeBytes = record.size || 0;
  const remainingBytes = record.sizeleft || 0;
  const downloadedBytes = sizeBytes - remainingBytes;
  const progress = sizeBytes > 0 ? (downloadedBytes / sizeBytes) * 100 : 0;

  return {
    id: record.id,
    title: record.title || "Unknown",
    status: (record.status || "unknown").toLowerCase(),
    progress: Math.round(progress * 10) / 10,
    sizeGB: Math.round((sizeBytes / 1073741824) * 100) / 100,
    downloadedGB: Math.round((downloadedBytes / 1073741824) * 100) / 100,
    eta: record.timeleft || null,
    indexer: record.indexer || null,
    downloadClient: record.downloadClient || null,
    source,
    contentId: record.movieId || record.seriesId || record.artistId || null,
    statusMessages: (record.statusMessages || []).flatMap(
      (m) => m.messages || (m.title ? [m.title] : []),
    ),
    verdict: classifyQueueItem(record),
  };
}

async function checkServiceHealth(
  name: string,
  healthFn: () => Promise<unknown>,
): Promise<ServiceHealthDTO> {
  const start = Date.now();
  try {
    await healthFn();
    return { name, healthy: true, responseMs: Date.now() - start };
  } catch (err: unknown) {
    return {
      name,
      healthy: false,
      responseMs: Date.now() - start,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

// ── GET /api/admin/dashboard ─────────────────────────────────────────────

export async function GET() {
  const session = await auth();
  const role = session?.user?.role;
  if (role !== "admin") {
    return NextResponse.json({ error: "Unauthorized" }, { status: 403 });
  }

  const registry = activeServices();
  // Fetch everything in parallel with allSettled so one failure doesn't break all
  const [
    radarrQueueResult,
    sonarrQueueResult,
    lidarrQueueResult,
    prowlarrIndexerResult,
    ...healthSettled
  ] = await Promise.allSettled([
    // An app this install doesn't use reads as an empty queue.
    arrConfigured("radarr") ? radarr.getQueueDetails() : Promise.resolve({ records: [] }),
    arrConfigured("sonarr") ? sonarr.getQueue() : Promise.resolve({ records: [] }),
    arrConfigured("lidarr") ? lidarr.getQueue() : Promise.resolve({ records: [] }),
    prowlarr.getIndexerStats(),
    // Health checks for the services this install uses, in registry order
    ...registry.map((svc) => checkServiceHealth(svc.name, svc.health)),
  ]);

  // ── Queue ──────────────────────────────────────────────────────────
  const queue: QueueItemDTO[] = [];

  const radarrRecords =
    radarrQueueResult.status === "fulfilled"
      ? radarrQueueResult.value.records || []
      : [];
  const sonarrRecords =
    sonarrQueueResult.status === "fulfilled"
      ? sonarrQueueResult.value.records || []
      : [];
  const lidarrRecords =
    lidarrQueueResult.status === "fulfilled"
      ? lidarrQueueResult.value.records || []
      : [];

  for (const r of radarrRecords) queue.push(normalizeQueueItem(r, "radarr"));
  for (const r of sonarrRecords) queue.push(normalizeQueueItem(r, "sonarr"));
  for (const r of lidarrRecords) queue.push(normalizeQueueItem(r, "lidarr"));

  // ── Services ───────────────────────────────────────────────────────
  const services: ServiceHealthDTO[] = registry.map((svc, i) => {
    const result = healthSettled[i];
    if (result.status === "fulfilled") {
      return {
        ...result.value,
        url: svc.url,
        category: svc.category,
        unraidContainerName: svc.unraidContainerName,
      };
    }
    return {
      name: svc.name,
      healthy: false,
      responseMs: 0,
      error: "Health check failed",
      url: svc.url,
      category: svc.category,
      unraidContainerName: svc.unraidContainerName,
    };
  });

  // ── Pipeline (DB) ──────────────────────────────────────────────────
  const pendingRequests = await prisma.request.findMany({
    where: { status: "pending" },
    include: {
      user: { select: { name: true, avatar: true } },
      events: { orderBy: { createdAt: "asc" } },
    },
    orderBy: { createdAt: "desc" },
  });

  const activeRequests = await prisma.request.findMany({
    where: { status: { in: ["approved", "downloading"] } },
    include: {
      user: { select: { name: true, avatar: true } },
      events: { orderBy: { createdAt: "asc" } },
    },
    orderBy: { updatedAt: "desc" },
  });

  const recentRequests = await prisma.request.findMany({
    where: { status: { in: ["available", "denied", "failed", "stalled"] } },
    include: {
      user: { select: { name: true, avatar: true } },
      events: { orderBy: { createdAt: "asc" } },
    },
    orderBy: { updatedAt: "desc" },
    take: 25,
  });

  type RequestWithRelations = (typeof pendingRequests)[number];
  const now = new Date();
  const usedTypes = availableMediaTypes();

  /** Last check and how often, told truthfully: failed/stalled rows are
   *  re-checked by the late-arrival sweep, which keeps its times in memory
   *  (writing the row would move Tier C's "stalled since"), so their DB
   *  lastCheckedAt can be older than the real last look. */
  function checkTimes(r: RequestWithRelations): Pick<PipelineRequestDTO, "lastCheckedAt" | "checkedEvery"> {
    if (r.status === "approved" || r.status === "downloading") {
      return { lastCheckedAt: r.lastCheckedAt?.toISOString() ?? null, checkedEvery: "minute" };
    }
    if (r.status === "failed" || r.status === "stalled") {
      const last = laterOf(r.lastCheckedAt, lateArrivalLastChecked(r.id));
      return {
        lastCheckedAt: last?.toISOString() ?? null,
        checkedEvery: lateArrivalWatched(r, usedTypes, now) ? "6h" : "never",
      };
    }
    return { lastCheckedAt: r.lastCheckedAt?.toISOString() ?? null, checkedEvery: "never" };
  }

  function toPipelineDTO(r: RequestWithRelations): PipelineRequestDTO {
    const retries = lastRetryTimes(r.events);
    const dto: PipelineRequestDTO = {
      id: r.id,
      title: r.title,
      year: r.year,
      mediaType: r.mediaType as PipelineRequestDTO["mediaType"],
      status: r.status,
      posterPath: r.posterPath,
      arrId: r.arrId,
      createdAt: r.createdAt.toISOString(),
      approvedAt: r.approvedAt?.toISOString() || null,
      availableAt: r.availableAt?.toISOString() || null,
      user: { name: r.user.name, avatar: r.user.avatar },
      events: r.events.map((e): PipelineEventDTO => ({
        id: e.id,
        event: e.event,
        detail: e.detail,
        createdAt: e.createdAt.toISOString(),
      })),
      retryCount: r.retryCount ?? 0,
      lastRetriedAt: retries.lastRetriedAt?.toISOString() ?? null,
      autoRetryCount: r.autoRetryCount ?? 0,
      lastAutoRetryAt: retries.lastAutoRetryAt?.toISOString() ?? null,
      dailyRetryCount: r.dailyRetryCount ?? 0,
      lastDailyRetryAt: r.lastDailyRetryAt?.toISOString() ?? null,
      ...checkTimes(r),
      lastError: r.lastError ?? null,
      checkFailingSince: r.checkFailingSince?.toISOString() ?? null,
      adminNote: r.adminNote ?? null,
      queueItem: null,
    };

    // Merge live queue item if this request has an arrId
    if (r.arrId != null) {
      const match = queue.find((q) => q.contentId === r.arrId);
      if (match) dto.queueItem = match;
    }

    return dto;
  }

  const pending = pendingRequests.map(toPipelineDTO);
  const active = activeRequests.map(toPipelineDTO);
  const recent = recentRequests.map(toPipelineDTO);

  // ── Analytics ──────────────────────────────────────────────────────
  const indexerStatsRaw = {
    prowlarr:
      prowlarrIndexerResult.status === "fulfilled"
        ? prowlarrIndexerResult.value
        : undefined,
  };

  const analytics = await computeAnalytics(indexerStatsRaw);

  // ── Warnings ───────────────────────────────────────────────────────
  const warnings = generateWarnings({
    queue,
    pending,
    active,
    services,
    indexers: analytics.indexers.indexers,
  });

  // Read-only: this GET used to kick off a full status sweep on every
  // poll (every 10s while downloads were active), driving *arr traffic
  // from a read endpoint. The 60s background poller and *arr webhooks keep
  // statuses fresh; the dashboard's force-refresh calls POST /api/status
  // for an immediate check.

  // ── Response ──────────��────────────────────────────────────────────
  // ── Stack health (from host cron via mounted file) ─────────────────
  const healthReport = await readStackHealth().catch((err: unknown) => {
    log.debug("dashboard: stack-health report unavailable", { err });
    return null;
  });
  const stackHealth = healthReport
    ? {
        lastRunAt: healthReport.lastRunAt,
        staleMinutes: healthReport.staleMinutes,
        issueCount: healthReport.issueCount,
        cleanedCount: healthReport.cleanedCount,
      }
    : null;

  const data: DashboardData = {
    pipeline: { pending, active, recent },
    queue,
    services,
    analytics,
    warnings,
    stackHealth,
    generatedAt: new Date().toISOString(),
  };

  return NextResponse.json(data);
}
