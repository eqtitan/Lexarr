"use client";

// Dynamic rendering is forced at the root layout — see src/app/layout.tsx.
// Route-segment config in a "use client" file is silently ignored by Next.js.

import { useState, useCallback } from "react";
import { useSession } from "next-auth/react";
import SearchBar from "@/components/SearchBar";
import MediaCard from "@/components/MediaCard";
import DetailPanel from "@/components/DetailPanel";
import ReleasesFeed from "@/components/ReleasesFeed";
import { useToast } from "@/components/Toast";
import { useApi } from "@/lib/use-api";
import type {
  SearchResult,
  MediaType,
  LibraryStatusValue,
} from "@/types";

export default function Home() {
  const { data: session } = useSession();
  const isAdmin = session?.user?.role === "admin";
  const [results, setResults] = useState<SearchResult[]>([]);
  const [loading, setLoading] = useState(false);
  const [searched, setSearched] = useState(false);
  // Why the last search came back short: the whole search failed, or some
  // sources didn't answer. Shown instead of a bare "No results".
  const [searchProblem, setSearchProblem] = useState<{ message: string; partial: boolean } | null>(null);
  const [lastSearch, setLastSearch] = useState<[string, MediaType | null, "album" | "ep" | "single" | null] | null>(null);
  // The category chip picked in the search bar, kept here so the feed shown
  // with an empty search box follows it too (it used to ignore the chips).
  const [category, setCategory] = useState<MediaType | null>(null);
  const [selectedResult, setSelectedResult] = useState<SearchResult | null>(
    null,
  );
  const [libraryStatuses, setLibraryStatuses] = useState<
    Record<string, LibraryStatusValue>
  >({});
  const { toast } = useToast();
  // Which media types this install offers (Radarr/Sonarr/Lidarr are optional).
  const { data: config } = useApi<{ mediaTypes?: MediaType[] }>("/api/config");

  const handleSearch = useCallback(
    async (
      query: string,
      filter: MediaType | null,
      sub: "album" | "ep" | "single" | null,
    ) => {
      if (query.length < 2) {
        setResults([]);
        setSearched(false);
        setLibraryStatuses({});
        return;
      }
      setLoading(true);
      setSearched(true);
      setLibraryStatuses({});
      setSearchProblem(null);
      setLastSearch([query, filter, sub]);
      try {
        const params = new URLSearchParams({ q: query });
        if (filter) params.set("type", filter);
        if (sub) params.set("sub", sub);
        const res = await fetch(`/api/search?${params}`);
        const data = await res.json().catch(() => ({}));
        const searchResults: SearchResult[] = data.results || [];
        setResults(searchResults);
        if (res.status === 429) {
          setSearchProblem({ message: "That's a lot of searches in a row. Wait a minute, then try again.", partial: false });
        } else if (!res.ok) {
          setSearchProblem({ message: "Search isn't working right now. Try again in a moment.", partial: false });
        } else if (Array.isArray(data.failedSources) && data.failedSources.length) {
          const what = (data.failedSources as string[]).join(", ");
          const lead = `${what[0].toUpperCase()}${what.slice(1)} search isn't answering right now`;
          setSearchProblem(
            searchResults.length
              ? { message: `${lead}, so some results may be missing.`, partial: true }
              : { message: `${lead}. Try again in a moment.`, partial: false },
          );
        }

        // Fetch library statuses asynchronously (don't block search rendering)
        if (searchResults.length > 0) {
          void fetchLibraryStatuses(searchResults);
        }
      } catch {
        setResults([]);
        setSearchProblem({ message: "Couldn't reach Lexarr. Check your connection and try again.", partial: false });
      } finally {
        setLoading(false);
      }
    },
    [],
  );

  const fetchLibraryStatuses = useCallback(
    async (searchResults: SearchResult[]) => {
      try {
        const items = searchResults.map((r) => ({
          id: r.id,
          mediaType: r.mediaType,
          artistId: r.artistId,
          releaseType: r.releaseType,
        }));
        const res = await fetch("/api/library-status", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ items }),
        });
        if (res.ok) {
          const data = await res.json();
          // Merge: the feed loads Movies/TV, Music and Books lists
          // separately, and a new search clears the map before calling this.
          setLibraryStatuses((prev) => ({ ...prev, ...(data.statuses || {}) }));
        }
      } catch {
        // Library status is enhancement, not critical
      }
    },
    [],
  );

  /** After any successful or already-requested POST, mark the item in
   *  libraryStatuses so the affected card (and any sibling with the same
   *  key) re-renders its button without a page refresh. */
  const markRequested = useCallback((r: SearchResult) => {
    setLibraryStatuses((prev) => ({
      ...prev,
      [`${r.mediaType}:${r.id}`]: "requested",
    }));
  }, []);

  const handleDetailRequest = useCallback(async (opts: { qualityProfileId?: number; bookFormat?: "ebook" | "audiobook"; seasons?: number[] }) => {
    if (!selectedResult) return;
    const target = selectedResult;
    setSelectedResult(null);
    try {
      const res = await fetch("/api/request", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          mediaType: target.mediaType,
          externalId: target.id,
          title: target.title,
          year: target.year,
          posterUrl: target.posterUrl,
          artist: target.artist,
          artistId: target.artistId,
          qualityProfileId: opts.qualityProfileId,
          releaseType: target.releaseType,
          bookFormat: opts.bookFormat,
          seasons: opts.seasons,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.status === 409) {
        markRequested(target);
        toast("Already requested", "info");
      } else if (!res.ok) {
        toast(data.error || "Request failed", "error");
      } else if (data.arrError) {
        // POST /api/request returns 200 even when the *arr dispatch
        // itself failed (createRequest -> sendToArrAndUpdateStatus) --
        // the request row was saved, but nothing was sent to download.
        // A plain success toast here would hide a real failure; the
        // request was created, the download wasn't.
        markRequested(target);
        toast(
          `Request saved, but couldn't start the download: ${data.arrError}`,
          "warning",
        );
      } else {
        markRequested(target);
        toast(`Requested: ${target.title}`, "success");
      }
    } catch {
      toast("Network error", "error");
    }
  }, [selectedResult, toast, markRequested]);

  return (
    <div className="space-y-6">
      <div className="text-center">
        <h1 className="text-3xl font-bold">
          <span className="text-[var(--accent)]">Lex</span>arr
        </h1>
        <p className="mt-1 text-sm text-[var(--muted)]">
          Search and request movies, TV, music, and books
        </p>
      </div>

      <SearchBar onSearch={handleSearch} onFilterChange={setCategory} isAdmin={isAdmin} available={config?.mediaTypes} />

      {loading && (
        <div className="space-y-3">
          <p className="text-center text-sm text-[var(--muted)]">
            Searching...
          </p>
          <div className="grid gap-3 sm:grid-cols-2">
            {[1, 2, 3, 4].map((i) => (
              <div
                key={i}
                className="flex gap-4 rounded-xl p-3 ring-1 ring-[var(--border)]"
                style={{ background: "var(--card)" }}
              >
                <div className="skeleton h-36 w-24 shrink-0 rounded-lg" />
                <div className="flex flex-1 flex-col gap-2 py-1">
                  <div className="skeleton h-4 w-3/4 rounded" />
                  <div className="skeleton h-3 w-1/2 rounded" />
                  <div className="skeleton mt-auto h-8 w-24 rounded-lg" />
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {!loading && results.length > 0 && (
        <div className="grid gap-3 overflow-hidden sm:grid-cols-2">
          {results.map((r) => (
            <MediaCard
              key={`${r.mediaType}-${r.id}`}
              result={r}
              libraryStatus={libraryStatuses[`${r.mediaType}:${r.id}`]}
              onClick={() => setSelectedResult(r)}
              onRequested={markRequested}
            />
          ))}
        </div>
      )}

      {!loading && searchProblem && (
        <div
          role="status"
          className={`flex flex-wrap items-center justify-center gap-3 text-center text-sm ${searchProblem.partial ? "py-2 text-[var(--muted)]" : "py-12"}`}
        >
          <span>{searchProblem.message}</span>
          {lastSearch && (
            <button
              type="button"
              onClick={() => void handleSearch(...lastSearch)}
              className="min-h-9 rounded-lg px-3 py-1.5 text-xs font-medium ring-1 ring-[var(--border)] hover:ring-[var(--accent)]/50"
            >
              Try again
            </button>
          )}
        </div>
      )}

      {!loading && searched && results.length === 0 && !searchProblem && (
        <p className="py-12 text-center text-[var(--muted)]">
          No results found. Try a different search term.
        </p>
      )}

      {!searched && (
        <ReleasesFeed
          isAdmin={isAdmin}
          category={category}
          libraryStatuses={libraryStatuses}
          onSelect={setSelectedResult}
          onRequested={markRequested}
          onLoaded={fetchLibraryStatuses}
        />
      )}

      {selectedResult && (
        <DetailPanel
          result={selectedResult}
          libraryStatus={libraryStatuses[`${selectedResult.mediaType}:${selectedResult.id}`]}
          onClose={() => setSelectedResult(null)}
          onRequest={handleDetailRequest}
        />
      )}
    </div>
  );
}
