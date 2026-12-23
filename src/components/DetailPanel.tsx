"use client";

import { solidBadge } from "@/lib/badge";
import { useEffect, useState, useCallback } from "react";
import type { SearchResult, LibraryStatusValue, BookFormat } from "@/types";

interface CastMember {
  name: string;
  character?: string;
  photo?: string;
}

interface Album {
  id: string;
  title: string;
  year?: string;
}

interface DetailData {
  // Common
  overview?: string;
  posterUrl?: string;
  backdropUrl?: string;
  genres?: string[];
  rating?: number;
  // Movie/TV
  runtime?: number;
  cast?: CastMember[];
  // TV
  seasons?: number;
  episodes?: number;
  network?: string;
  status?: string;
  // Music
  albums?: Album[];
}

interface QualityProfile {
  id: number;
  name: string;
}

export default function DetailPanel({
  result,
  libraryStatus,
  onClose,
  onRequest,
}: {
  result: SearchResult;
  libraryStatus?: LibraryStatusValue;
  onClose: () => void;
  onRequest: (opts: { qualityProfileId?: number; bookFormat?: BookFormat; seasons?: number[] }) => void;
}) {
  const [detail, setDetail] = useState<DetailData | null>(null);
  const [detailLoading, setDetailLoading] = useState(true);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [qualityProfiles, setQualityProfiles] = useState<QualityProfile[]>([]);
  const [selectedProfileId, setSelectedProfileId] = useState<number | undefined>(undefined);
  const [profileFetchFailed, setProfileFetchFailed] = useState(false);
  // Books-only: which format to request. Default ebook; user toggles to
  // audiobook before hitting Request. Not persisted — one-shot choice.
  const [bookFormat, setBookFormat] = useState<BookFormat>("ebook");
  // TV: null = the whole series (the default, as before), else the seasons picked.
  const [pickedSeasons, setPickedSeasons] = useState<number[] | null>(null);

  const fetchDetail = useCallback(async () => {
    setDetailLoading(true);
    setDetailError(null);
    setDetail(null);
    try {
      // Use the search result's own id as the detail fetch key.
      // Historically music pivoted to the artist UUID here — that caused
      // clicking "The Nothing" to load the full Korn discography.
      // /api/detail's music branch now treats the id as a release-group
      // MBID and returns that release's context instead.
      const res = await fetch(
        `/api/detail?type=${result.mediaType}&id=${encodeURIComponent(result.id)}`,
      );
      if (!res.ok) {
        setDetailError(`Couldn't load extra details (HTTP ${res.status})`);
      } else {
        setDetail(await res.json());
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "Network error";
      setDetailError(`Couldn't load extra details — ${msg}`);
    } finally {
      setDetailLoading(false);
    }
  }, [result.id, result.mediaType, result.artistId]);

  useEffect(() => {
    void fetchDetail();
  }, [fetchDetail]);

  // Fetch quality profiles for movie/tv
  useEffect(() => {
    if (result.mediaType !== "movie" && result.mediaType !== "tv") return;
    let cancelled = false;
    void (async () => {
      try {
        const res = await fetch(`/api/quality-profiles?type=${result.mediaType}`);
        if (cancelled) return;
        if (res.ok) {
          const profiles: QualityProfile[] = await res.json();
          setQualityProfiles(profiles);
          // No default pick: left unset, Radarr/Sonarr get Lexarr's capped
          // standard profile (lib/arr/radarr.ts pickDefaultProfile). Picking
          // the first in the list sent "Any" on many installs, which
          // allows CAM copies and huge remuxes.
        } else {
          setProfileFetchFailed(true);
        }
      } catch {
        if (!cancelled) setProfileFetchFailed(true);
      }
    })();
    return () => { cancelled = true; };
  }, [result.mediaType]);

  // Close on Escape
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("keydown", handler);
    return () => document.removeEventListener("keydown", handler);
  }, [onClose]);

  const mediaTypeColor: Record<string, string> = {
    movie: "var(--movie)",
    tv: "var(--tv)",
    music: "var(--music)",
    book: "var(--book)",
  };

  const mediaTypeLabel: Record<string, string> = {
    movie: "Movie",
    tv: "TV Show",
    music: "Release",
    book: "Book",
  };

  // For music, prefer the specific release-type label (Album / Single /
  // EP) over the generic "Release". Historic: this badge said "Artist"
  // because music requests used to be artist-level — since we now
  // request at the release-group level, the badge describes the thing
  // the user is actually requesting.
  const musicReleaseLabels: Record<string, string> = {
    album: "Album",
    single: "Single",
    ep: "EP",
    other: "Release",
  };
  const detailTypeLabel =
    result.mediaType === "music" && result.releaseType
      ? musicReleaseLabels[result.releaseType]
      : mediaTypeLabel[result.mediaType];

  const accentColor = mediaTypeColor[result.mediaType] || "var(--accent)";

  return (
    <>
      {/* Backdrop */}
      <div
        className="fixed inset-0 z-40 bg-black/60 backdrop-blur-sm"
        onClick={onClose}
      />

      {/* Drawer */}
      <div className="fixed right-0 top-0 z-50 flex h-full w-full max-w-lg flex-col bg-[var(--background)] shadow-2xl overflow-hidden animate-slide-in-right">
        {/* Header */}
        <div className="relative flex-shrink-0">
          {detail?.backdropUrl && (
            <img
              src={detail.backdropUrl}
              alt=""
              className="h-40 w-full object-cover opacity-40"
            />
          )}
          <div
            className={`absolute inset-0 bg-gradient-to-b from-transparent to-[var(--background)] ${detail?.backdropUrl ? "" : "hidden"}`}
          />
          <button
            onClick={onClose}
            aria-label="Close"
            className="absolute right-4 top-4 rounded-full bg-black/50 p-2 text-white hover:bg-black/70 transition-colors"
          >
            <svg
              className="h-5 w-5"
              fill="none"
              viewBox="0 0 24 24"
              stroke="currentColor"
              strokeWidth={2}
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                d="M6 18L18 6M6 6l12 12"
              />
            </svg>
          </button>
        </div>

        {/* Scrollable content */}
        <div className="flex-1 overflow-y-auto p-6 space-y-6">
          {/* Detail fetch error — non-blocking; we still show what we have from the search result */}
          {detailError && (
            <div
              className="rounded-lg px-3 py-2 text-xs ring-1"
              style={{
                background: "rgba(239,68,68,0.08)",
                color: "var(--danger)",
                borderColor: "rgba(239,68,68,0.3)",
              }}
              role="alert"
            >
              <div className="flex items-center justify-between gap-2">
                <span>{detailError}</span>
                <button
                  onClick={fetchDetail}
                  disabled={detailLoading}
                  className="shrink-0 rounded px-2 py-0.5 text-[11px] font-medium ring-1 ring-current hover:bg-black/10 disabled:opacity-50"
                >
                  {detailLoading ? "…" : "Retry"}
                </button>
              </div>
            </div>
          )}

          {/* Title block */}
          <div className="flex gap-4">
            {result.posterUrl && (
              <img
                src={result.posterUrl}
                alt={result.title}
                className="h-32 flex-shrink-0 rounded-xl object-cover shadow-lg"
                style={{ width: "5.5rem" }}
              />
            )}
            <div className="flex-1 min-w-0">
              <div className="flex items-center gap-2 mb-1">
                <span
                  className="rounded px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider"
                  style={solidBadge(accentColor)}
                >
                  {detailTypeLabel}
                </span>
                {result.year && (
                  <span className="text-xs text-[var(--muted)]">
                    {result.year}
                  </span>
                )}
                {detail?.rating != null && (
                  <span className="text-xs text-yellow-400">
                    ★ {(detail.rating as number).toFixed(1)}
                  </span>
                )}
              </div>
              <h2 className="text-xl font-bold leading-tight">
                {result.title}
              </h2>
              {result.artist && (
                <p className="text-sm text-[var(--muted)] mt-0.5">
                  {result.artist}
                </p>
              )}
              {detail?.network && (
                <p className="text-xs text-[var(--muted)] mt-0.5">
                  {detail.network}
                </p>
              )}
              {((detail?.seasons != null && detail.seasons > 0) ||
                (detail?.runtime != null && detail.runtime > 0)) && (
                <p className="text-xs text-[var(--muted)] mt-1">
                  {detail?.runtime != null && detail.runtime > 0
                    ? `${detail.runtime} min`
                    : null}
                  {detail?.seasons != null &&
                  typeof detail.seasons === "number" &&
                  detail.seasons > 0
                    ? `${detail.seasons} season${detail.seasons !== 1 ? "s" : ""}`
                    : null}
                </p>
              )}
            </div>
          </div>

          {/* Genres */}
          {detail?.genres && detail.genres.length > 0 && (
            <div className="flex flex-wrap gap-2">
              {detail.genres.map((g) => (
                <span
                  key={g}
                  className="rounded-full bg-[var(--card)] px-3 py-1 text-xs text-[var(--muted)]"
                >
                  {g}
                </span>
              ))}
            </div>
          )}

          {/* Overview */}
          {(result.overview || detail?.overview) && (
            <p className="text-sm leading-relaxed text-[var(--muted)]">
              {result.overview || detail?.overview}
            </p>
          )}

          {/* Cast */}
          {detail?.cast && detail.cast.length > 0 && (
            <div>
              <h3 className="mb-3 text-sm font-semibold uppercase tracking-wider text-[var(--muted)]">
                Cast
              </h3>
              <div className="flex gap-3 overflow-x-auto pb-2">
                {detail.cast.map((c, i) => (
                  <div key={i} className="flex-shrink-0 w-16 text-center">
                    {c.photo ? (
                      <img
                        src={c.photo}
                        alt={c.name}
                        className="mx-auto mb-1 h-14 w-14 rounded-full object-cover"
                      />
                    ) : (
                      <div
                        className="mx-auto mb-1 flex h-14 w-14 items-center justify-center rounded-full bg-[var(--card)] text-lg font-bold"
                        style={{ color: accentColor }}
                      >
                        {c.name[0]}
                      </div>
                    )}
                    <p className="text-[10px] font-medium leading-tight">
                      {c.name}
                    </p>
                    {c.character && (
                      <p className="text-[10px] text-[var(--muted)] leading-tight">
                        {c.character}
                      </p>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Album discography list deliberately removed — music detail
              is now release-group level, not artist level. Showing the
              whole catalog when the user clicked a specific album was
              confusing (and made it unclear what Request actually did). */}

          {/* TV info */}
          {result.mediaType === "tv" && typeof detail?.seasons === "number" && (
            <div className="flex gap-4">
              <div className="rounded-xl bg-[var(--card)] px-4 py-3 text-center flex-1">
                <p
                  className="text-2xl font-bold"
                  style={{ color: accentColor }}
                >
                  {detail.seasons}
                </p>
                <p className="text-xs text-[var(--muted)]">Seasons</p>
              </div>
              {typeof detail.episodes === "number" && (
                <div className="rounded-xl bg-[var(--card)] px-4 py-3 text-center flex-1">
                  <p
                    className="text-2xl font-bold"
                    style={{ color: accentColor }}
                  >
                    {detail.episodes}
                  </p>
                  <p className="text-xs text-[var(--muted)]">Episodes</p>
                </div>
              )}
              {detail.status && (
                <div className="rounded-xl bg-[var(--card)] px-4 py-3 text-center flex-1">
                  <p
                    className="text-sm font-bold"
                    style={{ color: accentColor }}
                  >
                    {detail.status}
                  </p>
                  <p className="text-xs text-[var(--muted)]">Status</p>
                </div>
              )}
            </div>
          )}
        </div>

        {/* Request button footer */}
        <div className="flex-shrink-0 border-t border-[var(--border)] p-4 space-y-3">
          {result.mediaType === "tv" && typeof detail?.seasons === "number" && detail.seasons > 1 && (
            <div>
              <div className="mb-1 flex items-center justify-between">
                <span id="season-label" className="text-xs font-medium text-[var(--muted)]">
                  Seasons
                </span>
                <button
                  type="button"
                  onClick={() => setPickedSeasons(pickedSeasons === null ? [] : null)}
                  className="text-xs font-medium text-[var(--accent)]"
                >
                  {pickedSeasons === null ? "Choose seasons" : "Whole series"}
                </button>
              </div>
              {pickedSeasons === null ? (
                <p className="text-sm">All {detail.seasons} seasons, and new ones as they come out</p>
              ) : (
                <div role="group" aria-labelledby="season-label" className="flex flex-wrap gap-1.5">
                  {Array.from({ length: detail.seasons }, (_, i) => i + 1).map((n) => {
                    const on = pickedSeasons.includes(n);
                    return (
                      <button
                        key={n}
                        type="button"
                        aria-pressed={on}
                        onClick={() =>
                          setPickedSeasons(on ? pickedSeasons.filter((x) => x !== n) : [...pickedSeasons, n].sort((a, b) => a - b))
                        }
                        className="min-h-9 min-w-9 rounded-md px-2 text-sm font-medium ring-1 ring-[var(--border)]"
                        style={on ? { background: accentColor, color: "white" } : undefined}
                      >
                        {n}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          )}
          {result.mediaType === "book" && (
            <div>
              <label className="mb-1 block text-xs font-medium text-[var(--muted)]">
                Format
              </label>
              <div
                className="flex gap-1 rounded-lg p-1 ring-1 ring-[var(--border)]"
                style={{ background: "var(--card)" }}
                role="radiogroup"
                aria-label="Book format"
              >
                {(["ebook", "audiobook"] as const).map((fmt) => {
                  const active = bookFormat === fmt;
                  return (
                    <button
                      key={fmt}
                      type="button"
                      role="radio"
                      aria-checked={active}
                      onClick={() => setBookFormat(fmt)}
                      className="flex-1 rounded-md px-3 py-1.5 text-sm font-medium transition-colors"
                      style={{
                        background: active ? accentColor : "transparent",
                        color: active
                          ? "white"
                          : "var(--foreground)",
                      }}
                    >
                      {fmt === "ebook" ? "eBook" : "Audiobook"}
                    </button>
                  );
                })}
              </div>
            </div>
          )}
          {(result.mediaType === "movie" || result.mediaType === "tv") && qualityProfiles.length > 0 && (
            <div>
              <label
                htmlFor="quality-profile"
                className="mb-1 block text-xs font-medium text-[var(--muted)]"
              >
                Quality
              </label>
              <select
                id="quality-profile"
                value={selectedProfileId ?? ""}
                onChange={(e) => setSelectedProfileId(e.target.value ? Number(e.target.value) : undefined)}
                className="w-full rounded-lg border border-[var(--border)] bg-[var(--card)] px-3 py-2 text-sm text-[var(--foreground)] outline-none focus:ring-2 focus:ring-[var(--accent)]"
              >
                <option value="">Standard (recommended)</option>
                {qualityProfiles.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </div>
          )}
          {(result.mediaType === "movie" || result.mediaType === "tv") &&
            qualityProfiles.length === 0 &&
            profileFetchFailed && (
              <p className="text-xs text-[var(--muted)]">
                Quality: standard
              </p>
            )}
          <button
            onClick={() =>
              onRequest({
                qualityProfileId: selectedProfileId,
                bookFormat: result.mediaType === "book" ? bookFormat : undefined,
                seasons: result.mediaType === "tv" && pickedSeasons?.length ? pickedSeasons : undefined,
              })
            }
            disabled={
              libraryStatus === "available" ||
              libraryStatus === "monitored" ||
              libraryStatus === "requested" ||
              (result.mediaType === "tv" && pickedSeasons !== null && pickedSeasons.length === 0)
            }
            className="w-full rounded-xl py-3 text-sm font-semibold transition-all hover:opacity-90 active:scale-[0.98] disabled:opacity-60"
            style={solidBadge(
              libraryStatus === "available"
                ? "var(--success)"
                : libraryStatus === "monitored"
                  ? "var(--tv)"
                  : libraryStatus === "requested"
                    ? "var(--warning)"
                    // The app's own colour, not the media type's: red read
                    // like the "Not approved" badge.
                    : "var(--accent)",
            )}
          >
            {libraryStatus === "available"
              ? "Already in Library"
              : libraryStatus === "monitored"
                ? "Already on the way"
                : libraryStatus === "requested"
                  ? "Already Requested"
                  : result.mediaType === "book" && bookFormat === "audiobook"
                    ? `Request Audiobook: ${result.title}`
                    : `Request ${result.title}`}
          </button>
        </div>
      </div>
    </>
  );
}
