"use client";

import { useState, useCallback, useRef, useEffect, useLayoutEffect } from "react";
import type { MediaType } from "@/types";

const FILTERS: { value: MediaType | "all"; label: string; color: string }[] = [
  { value: "all", label: "All", color: "var(--accent)" },
  { value: "movie", label: "Movies", color: "var(--movie)" },
  { value: "tv", label: "TV", color: "var(--tv)" },
  { value: "music", label: "Music", color: "var(--music)" },
  { value: "book", label: "Books", color: "var(--book)" },
];

/** Music sub-filter. `album` is the default when Music is first selected. */
export type MusicSubFilter = "album" | "ep" | "single";
const MUSIC_SUB_FILTERS: { value: MusicSubFilter; label: string }[] = [
  { value: "album", label: "Albums" },
  { value: "ep", label: "EPs" },
  { value: "single", label: "Singles" },
];

export default function SearchBar({
  onSearch,
  onFilterChange,
  available,
}: {
  onSearch: (
    query: string,
    filter: MediaType | null,
    sub: MusicSubFilter | null,
  ) => void;
  /** Fires whenever a category chip is picked, search box empty or not, so
   *  the page can filter what it shows when nothing is being searched. */
  onFilterChange?: (filter: MediaType | null) => void;
  isAdmin?: boolean;
  /** Media types this install offers (see /api/config); all when unknown. */
  available?: MediaType[];
}) {
  const filters = FILTERS.filter((f) => f.value === "all" || !available || available.includes(f.value));
  const [query, setQuery] = useState("");
  const [activeFilter, setActiveFilter] = useState<MediaType | "all">("all");
  const [activeSub, setActiveSub] = useState<MusicSubFilter>("album");
  const debounceRef = useRef<ReturnType<typeof setTimeout>>(undefined);

  // Track the Music chip's horizontal center so we can anchor the
  // sub-chip row directly beneath it via transform: translateX(-50%).
  // Measurement runs on mount + on ResizeObserver so the anchor stays
  // correct across viewport resizes and font-load reflows.
  const filterRowRef = useRef<HTMLDivElement>(null);
  const musicButtonRef = useRef<HTMLButtonElement>(null);
  const [musicCenterPx, setMusicCenterPx] = useState<number | null>(null);

  const runSearch = useCallback(
    (q: string, f: MediaType | "all", s: MusicSubFilter) => {
      onSearch(q, f === "all" ? null : f, f === "music" ? s : null);
    },
    [onSearch],
  );

  const handleChange = useCallback(
    (value: string) => {
      setQuery(value);
      clearTimeout(debounceRef.current);
      debounceRef.current = setTimeout(() => {
        runSearch(value, activeFilter, activeSub);
      }, 250);
    },
    [activeFilter, activeSub, runSearch],
  );

  const handleFilter = useCallback(
    (f: MediaType | "all") => {
      setActiveFilter(f);
      onFilterChange?.(f === "all" ? null : f);
      if (query.length >= 2) runSearch(query, f, activeSub);
    },
    [query, activeSub, runSearch, onFilterChange],
  );

  const handleSub = useCallback(
    (s: MusicSubFilter) => {
      setActiveSub(s);
      if (query.length >= 2 && activeFilter === "music") {
        runSearch(query, activeFilter, s);
      }
    },
    [query, activeFilter, runSearch],
  );

  // When switching to Music, reset the sub back to the default `album`
  // so the user starts from a predictable place each time.
  useEffect(() => {
    if (activeFilter === "music") setActiveSub("album");
  }, [activeFilter]);

  useLayoutEffect(() => {
    const recalc = () => {
      const m = musicButtonRef.current;
      const r = filterRowRef.current;
      if (!m || !r) return;
      const mr = m.getBoundingClientRect();
      const rr = r.getBoundingClientRect();
      setMusicCenterPx(mr.left + mr.width / 2 - rr.left);
    };
    recalc();
    const ro = new ResizeObserver(recalc);
    if (filterRowRef.current) ro.observe(filterRowRef.current);
    return () => ro.disconnect();
  }, []);


  return (
    <div className="space-y-3">
      <div className="relative">
        <svg
          className="absolute left-4 top-1/2 -translate-y-1/2 h-5 w-5 text-[var(--muted)]"
          fill="none"
          viewBox="0 0 24 24"
          stroke="currentColor"
          strokeWidth={2}
        >
          <path
            strokeLinecap="round"
            strokeLinejoin="round"
            d="M21 21l-4.35-4.35M11 19a8 8 0 100-16 8 8 0 000 16z"
          />
        </svg>
        <input
          type="text"
          placeholder="Search movies, TV shows, music, books..."
          value={query}
          onChange={(e) => handleChange(e.target.value)}
          className="w-full rounded-xl bg-[var(--card)] py-4 pl-12 pr-4 text-lg outline-none ring-1 ring-[var(--border)] transition-all placeholder:text-[var(--muted)] focus:ring-2 focus:ring-[var(--accent)]"
        />
      </div>
      {/* Chip row group — main chips + optional music sub-row.
          Uses gap-3 (12px) both horizontally (between chips in a row)
          and vertically (between main row and sub row) for consistent
          visual rhythm. User feedback: the previous gap-2 (8px) was
          too tight and chips felt cramped. */}
      <div className="space-y-3">
      <div
        ref={filterRowRef}
        className="flex gap-3 overflow-x-auto scrollbar-none"
      >
        {filters.map((f) => (
          <button
            key={f.value}
            ref={f.value === "music" ? musicButtonRef : undefined}
            onClick={() => handleFilter(f.value)}
            aria-pressed={activeFilter === f.value}
            className="shrink-0 rounded-lg px-3 py-1.5 text-sm font-medium transition-all"
            style={{
              background: activeFilter === f.value ? f.color : "var(--card)",
              color: activeFilter === f.value ? "white" : "var(--muted)",
            }}
          >
            {f.label}
          </button>
        ))}
      </div>
      {/* Music sub-filter row — only visible when Music is active.
          Anchored directly under the Music chip: measure Music's
          horizontal center (one number), then render the sub-row
          absolutely-positioned at `left: X` with translateX(-50%)
          so the browser centers it on that point. Sub-chips use the
          exact same padding + text size as main chips so the rows
          feel like siblings. The outer relative container reserves
          the sub-row's vertical space so the results grid below
          doesn't jump when sub-row appears. */}
      {/* Only while searching: the sub-chips narrow search results, and
          the discovery lists shown with an empty box ignore them. */}
      {activeFilter === "music" && query.trim().length >= 2 && (
        <div className="relative h-9">
          <div
            className="absolute top-0 flex gap-3 whitespace-nowrap"
            style={
              musicCenterPx !== null
                ? {
                    left: `${musicCenterPx}px`,
                    transform: "translateX(-50%)",
                  }
                : { left: "50%", transform: "translateX(-50%)" }
            }
          >
            {MUSIC_SUB_FILTERS.map((s) => (
              <button
                key={s.value}
                onClick={() => handleSub(s.value)}
                className="shrink-0 rounded-lg px-3 py-1.5 text-sm font-medium transition-all"
                style={{
                  background:
                    activeSub === s.value ? "var(--music)" : "var(--card)",
                  color: activeSub === s.value ? "white" : "var(--muted)",
                }}
              >
                {s.label}
              </button>
            ))}
          </div>
        </div>
      )}
      </div>
    </div>
  );
}
