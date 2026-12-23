"use client";

import { solidBadge } from "@/lib/badge";
import { useState, useCallback, useEffect } from "react";
import { apiSend, useApi } from "@/lib/use-api";
import PipelineTimeline from "@/components/dashboard/PipelineTimeline";
import type { PipelineEventDTO } from "@/types/dashboard";
import { deriveBadge, statusHint } from "@/lib/request-badge";
import { describeSeasons, parseSeasons } from "@/lib/seasons";

interface RequestItem {
  id: string;
  mediaType: string;
  title: string;
  year?: string;
  posterPath?: string;
  status: string;
  lastError?: string | null;
  /** Admin's reason, shown on a denied or cancelled request */
  adminNote?: string | null;
  createdAt: string;
  updatedAt?: string;
  /** TV: JSON list of the seasons asked for; null = the whole series. */
  seasons?: string | null;
  /** The owner can cancel it themselves (nothing has reached an app yet). */
  canCancel?: boolean;
}

const statusColors: Record<string, string> = {
  pending: "var(--warning)",
  approved: "var(--accent)",
  downloading: "var(--tv)",
  available: "var(--success)",
  denied: "var(--danger)",
  failed: "var(--danger)",
  stalled: "var(--warning)",
  cancelled: "var(--muted)",
};

const typeLabels: Record<string, string> = {
  movie: "Movie",
  tv: "TV",
  music: "Music",
  book: "Book",
};

/** Opens the title in Jellyfin (the server finds its page, or falls back
 *  to a Jellyfin search): src/app/api/watch/[id]/route.ts. */
function watchLink(requestId: string): string {
  return `/api/watch/${encodeURIComponent(requestId)}`;
}

function timeAgo(dateStr: string): string {
  const diff = Date.now() - new Date(dateStr).getTime();
  const mins = Math.floor(diff / 60000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  const days = Math.floor(hrs / 24);
  return `${days}d ago`;
}

const typeIcons: Record<string, string> = { movie: "🎬", tv: "📺", music: "🎵", book: "📚" };

/** The poster, or a tile with the media type's icon when there's none or
 *  it doesn't load, so every row lines up the same. */
function RequestPoster({ src, mediaType }: { src?: string | null; mediaType: string }) {
  const [broken, setBroken] = useState(false);
  if (src && !broken) {
    return (
      <img
        src={src}
        alt=""
        onError={() => setBroken(true)}
        className="h-16 w-11 shrink-0 rounded object-cover"
      />
    );
  }
  return (
    <div
      aria-hidden="true"
      className="flex h-16 w-11 shrink-0 items-center justify-center rounded bg-[var(--card-hover)] text-xl"
    >
      {typeIcons[mediaType] ?? "•"}
    </div>
  );
}

export default function RequestsPage() {
  const [lastRefresh, setLastRefresh] = useState<number>(Date.now());
  // Auto-refresh every 30 seconds while any request is in an active state.
  // A failed refresh keeps showing the last known data.
  const { data, isLoading, mutate } = useApi<{ requests: RequestItem[] }>("/api/requests", {
    refreshInterval: (d) =>
      d?.requests.some((r) => ["pending", "approved", "downloading"].includes(r.status)) ? 30_000 : 0,
    onSuccess: () => setLastRefresh(Date.now()),
  });
  const { data: config, isLoading: configLoading } = useApi<{ jellyfinUrl?: string }>("/api/config");
  const requests = data?.requests ?? [];
  const jellyfinUrl = config?.jellyfinUrl || null;
  const loading = isLoading || configLoading;
  const fetchRequests = () => void mutate();
  const [expandedId, setExpandedId] = useState<string | null>(null);
  // Two-step cancel: the first press asks, the second cancels.
  const [confirmCancelId, setConfirmCancelId] = useState<string | null>(null);
  const [cancelling, setCancelling] = useState(false);
  const [cancelError, setCancelError] = useState<{ id: string; message: string } | null>(null);
  async function cancelRequest(id: string) {
    setCancelling(true);
    setCancelError(null);
    try {
      await apiSend(`/api/requests/${id}`, "DELETE");
      setConfirmCancelId(null);
      await mutate();
    } catch (err) {
      setCancelError({ id, message: err instanceof Error ? err.message : "Something went wrong. Try again." });
    } finally {
      setCancelling(false);
    }
  }
  // Cached timeline events, keyed by request id.
  // `null` sentinel = fetch failed; undefined = never fetched.
  const [timelines, setTimelines] = useState<
    Record<string, PipelineEventDTO[] | null>
  >({});

  const toggleTimeline = useCallback(
    async (req: RequestItem) => {
      const next = expandedId === req.id ? null : req.id;
      setExpandedId(next);
      // Only fetch the first time a row is expanded
      if (next && timelines[req.id] === undefined) {
        try {
          const res = await fetch(`/api/requests/${req.id}/events`);
          if (res.ok) {
            const d = await res.json();
            setTimelines((prev) => ({ ...prev, [req.id]: d.events || [] }));
          } else {
            setTimelines((prev) => ({ ...prev, [req.id]: null }));
          }
        } catch {
          setTimelines((prev) => ({ ...prev, [req.id]: null }));
        }
      }
    },
    [expandedId, timelines],
  );

  // Opened from a notification (/requests?open=<id>): expand that request
  // and scroll to it, once.
  const [openedFromLink, setOpenedFromLink] = useState(false);
  useEffect(() => {
    if (openedFromLink || requests.length === 0) return;
    const id = new URLSearchParams(window.location.search).get("open");
    setOpenedFromLink(true);
    const req = id ? requests.find((r) => r.id === id) : undefined;
    if (!req) return;
    void toggleTimeline(req);
    requestAnimationFrame(() => document.getElementById(`request-${req.id}`)?.scrollIntoView({ block: "center" }));
  }, [openedFromLink, requests, toggleTimeline]);

  if (loading) {
    return (
      <div className="flex justify-center py-16">
        <div className="h-8 w-8 animate-spin rounded-full border-2 border-[var(--accent)] border-t-transparent" />
      </div>
    );
  }

  if (requests.length === 0) {
    return (
      <p className="py-16 text-center text-[var(--muted)]">
        No requests yet. Search for something and hit Request!
      </p>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-bold">Requests</h1>
        <button
          onClick={fetchRequests}
          className="min-h-9 rounded-lg px-3 py-1.5 text-xs font-medium text-[var(--muted)] ring-1 ring-[var(--border)] transition-colors hover:text-[var(--foreground)] hover:ring-[var(--accent)]/50"
          title="Refresh requests"
        >
          <span className="flex items-center gap-1.5">
            <svg
              className="h-3.5 w-3.5"
              fill="none"
              viewBox="0 0 24 24"
              stroke="currentColor"
              strokeWidth={2}
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15"
              />
            </svg>
            Updated {timeAgo(new Date(lastRefresh).toISOString())}
          </span>
        </button>
      </div>
      <div className="space-y-2">
        {requests.map((req) => {
          const badge = deriveBadge(req);
          const isProblem = req.status === "stalled" || req.status === "failed";
          const isExpanded = expandedId === req.id;
          const events = timelines[req.id];
          const statusEl = req.status === "available" && jellyfinUrl ? (
                <a
                  href={watchLink(req.id)}
                  target="_blank"
                  rel="noopener noreferrer"
                  onClick={(e) => e.stopPropagation()}
                  className="inline-flex min-h-9 items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-semibold transition-opacity hover:opacity-80"
                  style={solidBadge(statusColors.available)}
                  title="Open in Jellyfin"
                >
                  <svg
                    className="h-3.5 w-3.5"
                    fill="none"
                    viewBox="0 0 24 24"
                    stroke="currentColor"
                    strokeWidth={2.5}
                  >
                    <path
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      d="M14.752 11.168l-3.197-2.132A1 1 0 0010 9.87v4.263a1 1 0 001.555.832l3.197-2.132a1 1 0 000-1.664z"
                    />
                    <path
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      d="M21 12a9 9 0 11-18 0 9 9 0 0118 0z"
                    />
                  </svg>
                  Watch
                </a>
              ) : (
                <span
                  className="inline-block shrink-0 whitespace-nowrap rounded-full px-3 py-1 text-xs font-semibold"
                  style={solidBadge(statusColors[req.status] || "var(--muted)")}
                  title={badge.tooltip}
                >
                  {badge.label}
                  {req.status === "downloading" && (
                    <span className="ml-1 inline-block h-1.5 w-1.5 animate-pulse rounded-full bg-white" />
                  )}
                </span>
              );
          return (
            <div
              key={req.id}
              id={`request-${req.id}`}
              className="overflow-hidden rounded-xl bg-[var(--card)] ring-1 ring-[var(--border)]"
            >
              <button
                type="button"
                onClick={() => toggleTimeline(req)}
                className="flex w-full items-center gap-4 p-4 text-left transition-colors hover:bg-[var(--card-hover)]/50"
                aria-expanded={isExpanded}
                aria-controls={`timeline-${req.id}`}
              >
              <RequestPoster src={req.posterPath} mediaType={req.mediaType} />
              <div className="min-w-0 flex-1">
                {/* Two lines, then cut: one line hid most of a long title on a phone. */}
                <p className="line-clamp-2 break-words font-medium" title={req.title}>
                  {req.title}
                  {req.year && (
                    <span className="ml-1 text-sm text-[var(--muted)]">
                      ({req.year})
                    </span>
                  )}
                </p>
                <p className="text-xs text-[var(--muted)]">
                  {typeLabels[req.mediaType] || req.mediaType}
                  {req.mediaType === "tv" && parseSeasons(req.seasons) && ` (${describeSeasons(parseSeasons(req.seasons)!)})`}{" "}
                  &middot;{" "}
                  {new Date(req.createdAt).toLocaleDateString()}
                  {req.status === "downloading" && (
                    <span className="ml-1 text-[var(--tv)]">
                      &middot; {timeAgo(req.updatedAt || req.createdAt)}
                    </span>
                  )}
                </p>
                {(req.status === "denied" || req.status === "cancelled") && (
                  <p className="mt-1 line-clamp-2 break-words text-xs text-[var(--muted)]" title={badge.tooltip}>
                    {badge.tooltip}
                  </p>
                )}
                {statusHint(req) && (
                  <p
                    className="mt-1 text-xs text-[var(--muted)]"
                    title={isProblem && req.lastError ? req.lastError : undefined}
                  >
                    {statusHint(req)}
                  </p>
                )}
                {/* Under the title, which gets the full width: beside it, long
                    titles were cut to a word or two on a phone. */}
                <div className="mt-2">{statusEl}</div>
              </div>
              <svg
                className={`h-4 w-4 text-[var(--muted)] transition-transform ${
                  isExpanded ? "rotate-180" : ""
                }`}
                fill="none"
                viewBox="0 0 24 24"
                stroke="currentColor"
                strokeWidth={2}
                aria-hidden="true"
              >
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  d="M19 9l-7 7-7-7"
                />
              </svg>
              </button>
              {isExpanded && (
                <div
                  id={`timeline-${req.id}`}
                  className="border-t border-[var(--border)] bg-[var(--background)]/40 px-4 py-3"
                >
                  {events === undefined ? (
                    <div className="flex items-center gap-2 py-2 text-xs text-[var(--muted)]">
                      <span className="h-3 w-3 animate-spin rounded-full border-2 border-[var(--accent)] border-t-transparent" />
                      Loading lifecycle…
                    </div>
                  ) : events === null ? (
                    <p className="py-2 text-xs text-[var(--danger)]">
                      Couldn&apos;t load lifecycle events.
                    </p>
                  ) : events.length === 0 ? (
                    <p className="py-2 text-xs text-[var(--muted)]">
                      No lifecycle events recorded yet.
                    </p>
                  ) : (
                    <PipelineTimeline
                      events={events}
                      currentStatus={req.status}
                    />
                  )}
                  {req.canCancel && (
                    <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-[var(--border)] pt-3 text-sm">
                      {confirmCancelId === req.id ? (
                        <>
                          <span>Cancel this request?</span>
                          <button
                            type="button"
                            onClick={() => void cancelRequest(req.id)}
                            disabled={cancelling}
                            className="min-h-9 rounded-lg px-3 text-xs font-medium text-white disabled:opacity-60"
                            style={{ background: "#dc2626" }}
                          >
                            {cancelling ? "Cancelling…" : "Yes, cancel it"}
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmCancelId(null)}
                            disabled={cancelling}
                            className="min-h-9 rounded-lg px-3 text-xs font-medium ring-1 ring-[var(--border)]"
                          >
                            Keep it
                          </button>
                        </>
                      ) : (
                        <button
                          type="button"
                          onClick={() => {
                            setCancelError(null);
                            setConfirmCancelId(req.id);
                          }}
                          className="min-h-9 rounded-lg px-3 text-xs font-medium text-[var(--muted)] ring-1 ring-[var(--border)] hover:text-[var(--foreground)]"
                        >
                          Cancel request
                        </button>
                      )}
                      {cancelError?.id === req.id && (
                        <span role="alert" className="text-xs text-[var(--danger)]">
                          {cancelError.message}
                        </span>
                      )}
                    </div>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
