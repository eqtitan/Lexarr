/**
 * The one place Lexarr reads its configuration.
 *
 * - `env()` returns the validated config, read from process.env at call
 *   time (not at import), so clients pick up the current values and tests
 *   can change variables between cases without import-order tricks. It
 *   never throws: if validation fails it returns the raw values, exactly as
 *   reading process.env directly used to.
 * - `validateEnvOrThrow()` is the fail-fast check. instrumentation.ts calls
 *   it once at server startup.
 *
 * Reading `process.env` anywhere else in src/ is a lint error (see
 * eslint.config.mjs) -- add the variable to the schema below instead.
 */
import { z } from "zod";

/** An http(s) address. (z.string().url() also takes "radarr:7878" as a URL
 *  with scheme "radarr", which is the mistake worth catching here.) */
const httpUrl = z.string().regex(/^https?:\/\/\S+$/i, "must start with http:// or https://");

const envObject = z.object({
  // Required
  NEXTAUTH_SECRET: z.string().min(1),
  // Needed, but each can instead be saved in the app (APP_SETTINGS below):
  // missing ones don't stop Lexarr starting, the setup guide asks for them.
  ARR_HOST: z.string().url().or(z.string().startsWith("http")),
  TMDB_API_KEY: z.string().min(1),
  // At least one of these three (see the refine below and src/lib/arr/configured.ts).
  RADARR_API_KEY: z.string().optional(),
  SONARR_API_KEY: z.string().optional(),
  LIDARR_API_KEY: z.string().optional(),
  // Where each app lives when it isn't ARR_HOST at its standard port
  // (another host or port, a Docker name, or a path behind a proxy).
  RADARR_URL: httpUrl.optional(),
  SONARR_URL: httpUrl.optional(),
  LIDARR_URL: httpUrl.optional(),
  PROWLARR_URL: httpUrl.optional(),
  LAZYLIBRARIAN_URL: httpUrl.optional(),

  // Optional
  NEXTAUTH_URL: z.string().optional(),
  // Every address Lexarr is served at, comma-separated, primary first
  // (src/lib/public-origin.ts). Replaces NEXTAUTH_URL when set.
  LEXARR_PUBLIC_URLS: z.string().optional(),
  LEXARR_WEBHOOK_SECRET: z.string().optional(),
  PROWLARR_API_KEY: z.string().optional(),
  LAZYLIBRARIAN_API_KEY: z.string().optional(),
  LAZYLIBRARIAN_PORT: z.string().optional(),
  PORT: z.string().optional(), // port Lexarr listens on (readiness self-check)
  QBITTORRENT_URL: z.string().optional(),
  QBITTORRENT_USER: z.string().optional(),
  QBITTORRENT_PASS: z.string().optional(),
  NZBGET_URL: z.string().optional(),
  NZBGET_USER: z.string().optional(),
  NZBGET_PASS: z.string().optional(),
  BAZARR_URL: z.string().optional(),
  BAZARR_API_KEY: z.string().optional(),
  LASTFM_API_KEY: z.string().optional(),
  PLEX_CLIENT_ID: z.string().optional(),
  AUTH_PLEX_ENABLED: z.string().optional(), // "true" to show the Plex login button
  AUTH_JELLYFIN_ENABLED: z.string().optional(), // default on; "false" to hide
  JELLYFIN_URL: z.string().optional(),
  // Optional: lets "Watch" open the title itself instead of a Jellyfin search.
  JELLYFIN_API_KEY: z.string().optional(),
  REGISTRATION_OPEN: z.string().optional(),
  // "false" turns off the admin-only "update available" check, which asks
  // GitHub for the latest release once a day (src/lib/update-check.ts).
  LEXARR_UPDATE_CHECK: z.string().optional(),
  // "0" or "false" stops the background health alerts (src/lib/health-alerts.ts).
  LEXARR_HEALTH_ALERTS: z.string().optional(),
  // Dead-download cleanup (src/lib/dead-downloads.ts): off | dead-only (default) | all-warnings.
  LEXARR_DEAD_DOWNLOAD_CLEANUP: z.string().optional(),
  // Hours a download must stay dead before it is removed (default 2).
  LEXARR_DEAD_DOWNLOAD_GRACE_HOURS: z.string().optional(),
  DATABASE_URL: z.string().optional(),
  // Build provenance baked in by the Dockerfile (see /api/version).
  GIT_SHA: z.string().optional(),
  BUILD_TIME: z.string().optional(),
  // Test-only: points TMDB calls at the e2e stub server (e2e/stub-server.mjs).
  TMDB_API_BASE: z.string().url().optional(),
  // Test-only: points the Music/Books discovery sources (Apple chart,
  // MusicBrainz, OpenLibrary) at the same stub, under /apple, /musicbrainz
  // and /openlibrary.
  DISCOVER_STUB_BASE: z.string().url().optional(),

  // Number of reverse-proxy hops to trust for rate-limiting's
  // X-Forwarded-For lookup. See src/lib/rate-limit.ts and .env.example.
  TRUSTED_PROXY_HOPS: z.string().optional(),
  // Comma-separated TCP peer addresses whose X-Forwarded-For is believed
  // (e.g. the Docker gateway when `tailscale serve` runs on the host).
  LEXARR_TRUSTED_PROXIES: z.string().optional(),
  // Strict-Transport-Security max-age (seconds) on HTTPS responses through
  // a trusted proxy. Default 86400; 0 tells browsers to forget it. See hsts.ts.
  LEXARR_HSTS_MAX_AGE: z.string().optional(),
  // Set to "1" by the Dockerfile, which preloads scripts/client-ip-preload.cjs
  // to stamp the real TCP peer address on each request. See rate-limit.ts.
  LEXARR_CLIENT_IP_HEADER: z.string().optional(),
  // Per-route ceiling across all clients (multiple of the per-client
  // limit) when TRUSTED_PROXY_HOPS is 0. See src/lib/rate-limit.ts.
  RATE_LIMIT_CEILING_MULTIPLIER: z.string().optional(),

  // Failover admin — ensures an admin always exists on fresh installs / DB wipes
  BOOTSTRAP_ADMIN_USERNAME: z.string().optional(),
  BOOTSTRAP_ADMIN_PASSWORD: z.string().min(6).optional(),
  BOOTSTRAP_ADMIN_RESET: z.string().optional(), // "true" to reset that admin's password on start (rescue only)

  // Where the host-side stack-healthcheck cron's JSON snapshots are mounted
  // (docker run -v .../stack-healthcheck:/stack-health:ro).
  STACK_HEALTH_DIR: z.string().optional(),

  // (M2-01) Optional SSH-to-Unraid path for fresh container logs / inspect.
  // When ALL THREE are set, the Diagnose modal exposes a "Refresh now" button
  // that runs `docker logs <name> --tail 50` and `docker inspect <name>` over
  // SSH. When unset, the modal falls back to the JSON snapshot that the host
  // stack-healthcheck cron writes to /stack-health/services/<name>.json.
  // See docs/ops/stack-healthcheck.md for the host-side script extension.
  STACK_HEALTH_SSH_HOST: z.string().optional(),
  STACK_HEALTH_SSH_USER: z.string().optional(),
  STACK_HEALTH_SSH_KEY_PATH: z.string().optional(),

  // Base URL of the Unraid web UI, for container deep links from the admin
  // dashboard (e.g. http://192.168.1.100). Unset: no deep links.
  UNRAID_BASE_URL: z.string().optional(),
});
/** Radarr, Sonarr and Lidarr are each optional, but Lexarr needs one of them. */
export const ARR_KEYS = ["RADARR_API_KEY", "SONARR_API_KEY", "LIDARR_API_KEY"] as const;

const envSchema = envObject.superRefine((e, ctx) => {
  if (ARR_KEYS.some((k) => e[k]?.trim())) return;
  for (const k of ARR_KEYS) {
    ctx.addIssue({ code: "custom", path: [k], message: "Set at least one of RADARR_API_KEY, SONARR_API_KEY, LIDARR_API_KEY" });
  }
});


export type Env = z.infer<typeof envObject>;

/**
 * Settings an admin can also save in the app (Admin → Settings → Your apps,
 * and the setup guide) instead of in .env. A value in .env always wins, so
 * an install configured through .env behaves exactly as before.
 * src/lib/app-settings.ts stores them; this file only reads the copy that
 * module keeps in memory.
 */
export const APP_SETTINGS = [
  "ARR_HOST",
  "TMDB_API_KEY",
  "RADARR_URL",
  "RADARR_API_KEY",
  "SONARR_URL",
  "SONARR_API_KEY",
  "LIDARR_URL",
  "LIDARR_API_KEY",
  "PROWLARR_URL",
  "PROWLARR_API_KEY",
  "LAZYLIBRARIAN_URL",
  "LAZYLIBRARIAN_API_KEY",
  "JELLYFIN_URL",
  "JELLYFIN_API_KEY",
] as const;
export type AppSettingName = (typeof APP_SETTINGS)[number];
const IN_APP = new Set<string>(APP_SETTINGS);

/** The saved copy lives on globalThis: Next.js bundles src/proxy.ts and the
 *  route handlers separately, and both must see the same values. */
const SAVED = Symbol.for("lexarr.savedAppSettings");
type SavedHolder = { [SAVED]?: Partial<Record<AppSettingName, string>> };

/** The app-saved settings Lexarr is using now (decrypted). */
export function savedAppSettings(): Partial<Record<AppSettingName, string>> {
  return (globalThis as SavedHolder)[SAVED] ?? {};
}

/** Replace the in-memory copy. Only src/lib/app-settings.ts (and tests) call this. */
export function setSavedAppSettings(values: Partial<Record<AppSettingName, string>>): void {
  const clean: Partial<Record<AppSettingName, string>> = {};
  for (const k of APP_SETTINGS) {
    const v = values[k];
    if (typeof v === "string" && v.trim() !== "") clean[k] = v.trim();
  }
  (globalThis as SavedHolder)[SAVED] = clean;
}

/**
 * process.env without empty values, over the settings saved in the app.
 * .env.example lists every variable as `KEY=`, and Docker's --env-file
 * passes those through as "", so an untouched line must count as unset,
 * not as an (invalid) empty value -- and lets a saved value show through.
 */
function setVars(): Record<string, string> {
  const out: Record<string, string> = { ...savedAppSettings() };
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && v.trim() !== "") out[k] = v;
  return out;
}

/** Variables that are set in process.env itself (not saved in the app). */
export function envSetNames(): Set<string> {
  const out = new Set<string>();
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && v.trim() !== "") out.add(k);
  return out;
}

/** The variables Lexarr cannot start without. ARR_HOST, TMDB_API_KEY and
 *  one of ARR_KEYS are needed too, but can be saved in the app instead. */
export const REQUIRED_ENV = ["NEXTAUTH_SECRET"] as const;

export interface EnvIssue {
  /** Variable name. Never its value: this list is shown to signed-out visitors. */
  name: string;
  problem: "missing" | "invalid";
  /** Can be saved in the app instead (see APP_SETTINGS). */
  inApp: boolean;
}

/**
 * Every configuration problem right now, empty when the config is usable.
 * Names only, never values. Unlike validateEnvOrThrow() it does not throw,
 * so the server can start in "setup needed" mode and say what is wrong
 * (src/proxy.ts, src/app/setup-needed).
 */
export function envIssues(): EnvIssue[] {
  const raw = setVars();
  const result = envSchema.safeParse(raw);
  if (result.success) return [];
  const seen = new Set<string>();
  const out: EnvIssue[] = [];
  for (const i of result.error.issues) {
    const name = String(i.path[0] ?? "");
    if (!name || seen.has(name)) continue;
    seen.add(name);
    out.push({ name, problem: raw[name] === undefined ? "missing" : "invalid", inApp: IN_APP.has(name) });
  }
  // The "one of the three *arr keys" rule only runs once everything else
  // parses, so add it here too: the setup page should list every gap at once.
  if (!ARR_KEYS.some((k) => raw[k]?.trim())) {
    for (const k of ARR_KEYS) {
      if (!seen.has(k)) out.push({ name: k, problem: "missing", inApp: true });
    }
  }
  return out;
}

/**
 * The problems that stop Lexarr starting: setup-needed mode (src/proxy.ts,
 * instrumentation.ts) is only for these. A missing ARR_HOST, TMDB key or
 * *arr key doesn't count -- the first admin can sign in and add them in the
 * setup guide. A value that is set but malformed in .env still does.
 */
export function startupIssues(): EnvIssue[] {
  const fromEnv = envSetNames();
  return envIssues().filter((i) => !i.inApp || (i.problem === "invalid" && fromEnv.has(i.name)));
}

/** The validated config, read now. Never throws (see file comment). */
export function env(): Env {
  const raw = setVars();
  const result = envSchema.safeParse(raw);
  return result.success ? result.data : (raw as unknown as Env);
}

/**
 * Fail fast on missing or malformed configuration. Called once at server
 * startup from instrumentation.ts -- not at import, because Next.js's build
 * step imports route modules without the runtime env present (that only
 * arrives via `docker run --env-file`).
 */
export function validateEnvOrThrow(): void {
  const blocking = new Set(startupIssues().map((i) => i.name));
  const result = envSchema.safeParse(setVars());
  const failures = result.success ? [] : result.error.issues.filter((i) => blocking.has(String(i.path[0] ?? "")));
  if (failures.length > 0) {
    const issues = failures
      .map((i) => `  ${i.path.join(".")}: ${i.message}`)
      .join("\n");
    throw new Error(
      `Environment validation failed:\n${issues}\n\nCopy .env.example to .env and fill in the values.`,
    );
  }

  if (!env().LEXARR_WEBHOOK_SECRET) {
    // Plain console.warn: this runs before the structured logger is
    // imported in instrumentation.ts.
    console.warn(
      "[env] LEXARR_WEBHOOK_SECRET is not set -- webhook endpoints will reject all requests. " +
        "Set it in .env and configure matching tokens in Radarr/Sonarr/Lidarr.",
    );
  }
}
