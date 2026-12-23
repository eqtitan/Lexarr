/**
 * TV requests for some seasons of a show. Stored on the request as a JSON
 * array of season numbers ("[1,2]"); null means the whole series, which
 * is what every request was before, and still the default.
 */

/** Most seasons a show can have here; anything above is refused. */
const MAX_SEASON = 200;

/** Seasons from the request row; null for the whole series or unreadable. */
export function parseSeasons(raw: string | null | undefined): number[] | null {
  if (!raw) return null;
  try {
    const v: unknown = JSON.parse(raw);
    return Array.isArray(v) && v.length > 0 && v.every((n) => Number.isInteger(n)) ? (v as number[]) : null;
  } catch {
    return null;
  }
}

/**
 * Check what a client sent. undefined/null/[] → whole series (null).
 * Otherwise whole numbers 1..MAX_SEASON (specials, season 0, aren't
 * offered), deduplicated and sorted. Returns "invalid" for anything else.
 */
export function normalizeSeasons(input: unknown): number[] | null | "invalid" {
  if (input === undefined || input === null) return null;
  if (!Array.isArray(input)) return "invalid";
  if (input.length === 0) return null;
  if (input.length > MAX_SEASON) return "invalid";
  if (!input.every((n) => Number.isInteger(n) && n >= 1 && n <= MAX_SEASON)) return "invalid";
  return [...new Set(input as number[])].sort((a, b) => a - b);
}

/** "Season 2", "Seasons 1–3", "Seasons 1, 3 and 5–6". */
export function describeSeasons(seasons: number[]): string {
  const runs: string[] = [];
  for (let i = 0; i < seasons.length; ) {
    let j = i;
    while (j + 1 < seasons.length && seasons[j + 1] === seasons[j] + 1) j++;
    runs.push(j > i ? `${seasons[i]}–${seasons[j]}` : `${seasons[i]}`);
    i = j + 1;
  }
  const label = seasons.length === 1 ? "Season" : "Seasons";
  const list = runs.length > 1 ? `${runs.slice(0, -1).join(", ")} and ${runs[runs.length - 1]}` : runs[0];
  return `${label} ${list}`;
}
