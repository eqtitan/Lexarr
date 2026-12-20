/**
 * Typed key/value store backed by the `AppSetting` table.
 *
 * Each setting has a well-known key (namespaced by feature, e.g.
 * `music.allowedRegions`), a default, and a validator. Callers get a
 * typed value or the default — never a raw DB read.
 *
 * Keep this file the single source of truth for setting keys + defaults.
 * Adding a new setting? Add an entry to SETTING_SPECS and export a
 * dedicated accessor.
 */
import { prisma } from "./db";

// ── Region codes (ISO 3166-1 alpha-2) ────────────────────────────────

/**
 * Regions Lexarr offers for music-release filtering. Order = display
 * order in the admin UI. First two (US, GB) are the default-selected
 * set when no setting has been written yet.
 */
export const SUPPORTED_REGIONS = [
  { code: "US", label: "United States" },
  { code: "GB", label: "United Kingdom" },
  { code: "CA", label: "Canada" },
  { code: "AU", label: "Australia" },
  { code: "IE", label: "Ireland" },
  { code: "NZ", label: "New Zealand" },
  { code: "DE", label: "Germany" },
  { code: "FR", label: "France" },
  { code: "JP", label: "Japan" },
  { code: "IT", label: "Italy" },
  { code: "ES", label: "Spain" },
  { code: "NL", label: "Netherlands" },
  { code: "SE", label: "Sweden" },
  { code: "BR", label: "Brazil" },
  { code: "MX", label: "Mexico" },
  { code: "KR", label: "South Korea" },
] as const;

export type RegionCode = (typeof SUPPORTED_REGIONS)[number]["code"];

/**
 * Default is empty (no filter) because MusicBrainz's `release-group`
 * search index doesn't support a `country:` field. Any non-empty
 * value applied as a Lucene clause silently zeros the result set.
 * The admin UI still exposes the setting for forward-compatibility
 * with a post-fetch filter approach planned for 0.13.x. Until that
 * lands, the setting is a no-op.
 */
export const DEFAULT_ALLOWED_REGIONS: RegionCode[] = [];

const SUPPORTED_REGION_SET = new Set<string>(
  SUPPORTED_REGIONS.map((r) => r.code),
);

function sanitizeRegions(raw: unknown): RegionCode[] {
  if (!Array.isArray(raw)) return DEFAULT_ALLOWED_REGIONS;
  const filtered = raw.filter(
    (r): r is RegionCode => typeof r === "string" && SUPPORTED_REGION_SET.has(r),
  );
  // An empty array is *valid* and means "no region filter" — preserve it.
  // The default only kicks in for malformed / missing data.
  return filtered;
}

// ── Generic get/set ──────────────────────────────────────────────────

async function readRaw(key: string): Promise<unknown | null> {
  const row = await prisma.appSetting.findUnique({ where: { key } });
  if (!row) return null;
  try {
    return JSON.parse(row.value);
  } catch {
    return null;
  }
}

async function writeRaw(key: string, value: unknown): Promise<void> {
  const encoded = JSON.stringify(value);
  await prisma.appSetting.upsert({
    where: { key },
    create: { key, value: encoded },
    update: { value: encoded },
  });
}

// ── Typed accessors (one per setting) ────────────────────────────────

/**
 * Read the admin-configured allowed-regions list. Empty array means
 * "no region filter" (show results from everywhere). Default when
 * unset: ["US", "GB"].
 */
export async function getAllowedRegions(): Promise<RegionCode[]> {
  const raw = await readRaw("music.allowedRegions");
  if (raw === null) return DEFAULT_ALLOWED_REGIONS;
  return sanitizeRegions(raw);
}

export async function setAllowedRegions(regions: RegionCode[]): Promise<void> {
  // Sanitize before persisting so the DB never holds malformed input.
  const clean = regions.filter((r) => SUPPORTED_REGION_SET.has(r));
  await writeRaw("music.allowedRegions", clean);
}

/**
 * Whether the admin "update available" check may call GitHub. Opt-in:
 * off until an admin turns it on (setup guide or Admin → Settings).
 * LEXARR_UPDATE_CHECK=false still forces it off regardless (see
 * src/lib/update-check.ts).
 */
export async function getUpdateCheckEnabled(): Promise<boolean> {
  return (await readRaw("updates.check")) === true;
}

export async function setUpdateCheckEnabled(enabled: boolean): Promise<void> {
  await writeRaw("updates.check", enabled === true);
}

export type SetupStatus = "pending" | "completed" | "skipped";

/**
 * Where the first-run setup guide stands. "pending" until an admin finishes
 * or skips it; the guide can be re-run any time from Admin → Settings.
 * Lives in the database, so wiping the database brings the guide back.
 */
export async function getSetupStatus(): Promise<SetupStatus> {
  const raw = await readRaw("setup.status");
  return raw === "completed" || raw === "skipped" ? raw : "pending";
}

export async function setSetupStatus(status: "completed" | "skipped"): Promise<void> {
  await writeRaw("setup.status", status);
}

/**
 * Health-alert memory (src/lib/health-alerts.ts): per readiness check,
 * whether it is failing, for how many runs, and whether an alert went out.
 * Kept in the database so a restart or deploy doesn't re-send old alerts.
 * Malformed data reads as "nothing remembered".
 */
export async function getHealthAlertState(): Promise<Record<string, unknown>> {
  const raw = await readRaw("healthAlerts.state");
  return raw && typeof raw === "object" && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : {};
}

export async function setHealthAlertState(state: Record<string, unknown>): Promise<void> {
  await writeRaw("healthAlerts.state", state);
}

/**
 * The Plex Media Server(s) whose users may sign in with Plex, saved when
 * an admin connects their Plex account (setup guide, Admin → Settings, or
 * the first admin's own Plex sign-in). See src/lib/auth/plex.ts.
 */
export interface PlexServer {
  /** The server's machine identifier (plex.tv calls it clientIdentifier). */
  id: string;
  name: string;
}

export async function getPlexServers(): Promise<PlexServer[]> {
  const raw = await readRaw("auth.plexServers");
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((r) =>
    r && typeof r === "object" && typeof (r as PlexServer).id === "string" && (r as PlexServer).id
      ? [{ id: (r as PlexServer).id, name: typeof (r as PlexServer).name === "string" ? (r as PlexServer).name : (r as PlexServer).id }]
      : [],
  );
}

export async function setPlexServers(servers: PlexServer[]): Promise<void> {
  await writeRaw(
    "auth.plexServers",
    servers.filter((s) => s.id).map((s) => ({ id: s.id, name: s.name || s.id })),
  );
}

// ── Test-only helpers ────────────────────────────────────────────────

export const __testing = {
  sanitizeRegions,
};
