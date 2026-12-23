/**
 * Addresses and API keys saved in the app (the setup guide and Admin →
 * Settings → Your apps) instead of in .env.
 *
 * - A value in .env always wins. Those fields show as read-only in the
 *   app, so an install configured through .env behaves exactly as before.
 * - Saved values live in one AppSetting row. API keys are encrypted
 *   (src/lib/secret-box.ts); addresses are stored as typed.
 * - env() reads a decrypted copy kept in memory (src/lib/env.ts), loaded
 *   at startup (instrumentation.ts) and replaced on every save, so the
 *   clients pick up a change without a restart.
 */
import { z } from "zod";
import { prisma } from "@/lib/db";
import { log } from "@/lib/log";
import { APP_SETTINGS, env, envSetNames, setSavedAppSettings, type AppSettingName } from "@/lib/env";
import { open, seal } from "@/lib/secret-box";

const STORE_KEY = "apps.connections";

export type AppGroup = "general" | "radarr" | "sonarr" | "lidarr" | "prowlarr" | "lazylibrarian" | "jellyfin";

interface FieldSpec {
  group: AppGroup;
  label: string;
  secret: boolean;
  /** Standard port, for the "defaults to ARR_HOST:port" hint. */
  port?: number;
}

export const FIELD_SPECS: Record<AppSettingName, FieldSpec> = {
  ARR_HOST: { group: "general", label: "Server address", secret: false },
  TMDB_API_KEY: { group: "general", label: "TMDB API key", secret: true },
  RADARR_URL: { group: "radarr", label: "Address", secret: false, port: 7878 },
  RADARR_API_KEY: { group: "radarr", label: "API key", secret: true },
  SONARR_URL: { group: "sonarr", label: "Address", secret: false, port: 8989 },
  SONARR_API_KEY: { group: "sonarr", label: "API key", secret: true },
  LIDARR_URL: { group: "lidarr", label: "Address", secret: false, port: 8686 },
  LIDARR_API_KEY: { group: "lidarr", label: "API key", secret: true },
  PROWLARR_URL: { group: "prowlarr", label: "Address", secret: false, port: 9696 },
  PROWLARR_API_KEY: { group: "prowlarr", label: "API key", secret: true },
  LAZYLIBRARIAN_URL: { group: "lazylibrarian", label: "Address", secret: false, port: 5299 },
  LAZYLIBRARIAN_API_KEY: { group: "lazylibrarian", label: "API key", secret: true },
  JELLYFIN_URL: { group: "jellyfin", label: "Address", secret: false, port: 8096 },
  JELLYFIN_API_KEY: { group: "jellyfin", label: "API key (optional)", secret: true },
};

const httpUrl = z.string().regex(/^https?:\/\/[^\s/]+\S*$/i);
// Keys are pasted from each app's settings page: letters, digits and a few
// separators, no spaces. Generous on length.
const apiKey = z.string().regex(/^[A-Za-z0-9._~+/=-]{8,256}$/);

/** Why a value can't be saved, or null when it's fine. */
export function invalidReason(name: AppSettingName, value: string): string | null {
  if (FIELD_SPECS[name].secret) {
    return apiKey.safeParse(value).success ? null : "doesn't look like an API key (paste it from the app's settings)";
  }
  return httpUrl.safeParse(value).success ? null : "must start with http:// or https://";
}

type Stored = Partial<Record<AppSettingName, string>>;

async function readStored(): Promise<Stored> {
  const row = await prisma.appSetting.findUnique({ where: { key: STORE_KEY } });
  if (!row) return {};
  try {
    const parsed: unknown = JSON.parse(row.value);
    if (!parsed || typeof parsed !== "object") return {};
    const out: Stored = {};
    for (const k of APP_SETTINGS) {
      const v = (parsed as Record<string, unknown>)[k];
      if (typeof v === "string" && v) out[k] = v;
    }
    return out;
  } catch {
    return {};
  }
}

/** Saved secrets that can't be decrypted (NEXTAUTH_SECRET changed). */
let unreadable = new Set<AppSettingName>();

function decrypt(stored: Stored): Partial<Record<AppSettingName, string>> {
  const values: Partial<Record<AppSettingName, string>> = {};
  const bad = new Set<AppSettingName>();
  for (const k of APP_SETTINGS) {
    const v = stored[k];
    if (!v) continue;
    if (!FIELD_SPECS[k].secret) {
      values[k] = v;
      continue;
    }
    try {
      values[k] = open(v);
    } catch {
      bad.add(k);
    }
  }
  unreadable = bad;
  return values;
}

/**
 * Read the saved settings into memory. Called at startup; safe to call
 * again. A database or decryption problem leaves .env as the only source
 * rather than stopping Lexarr.
 */
export async function loadAppSettings(): Promise<void> {
  try {
    setSavedAppSettings(decrypt(await readStored()));
    if (unreadable.size > 0) {
      log.warn("app-settings: saved API keys can't be read (was NEXTAUTH_SECRET changed?)", {
        settings: [...unreadable],
      });
    }
  } catch (err) {
    log.error("app-settings: could not load saved settings", { err });
  }
}

export interface AppSettingView {
  name: AppSettingName;
  group: AppGroup;
  label: string;
  secret: boolean;
  /** "env": set in .env (read-only here). "app": saved here. "unset". */
  source: "env" | "app" | "unset";
  /** The value, for addresses only. Never set for API keys. */
  value?: string;
  /** Last 4 characters of a saved or .env API key, to tell keys apart. */
  hint?: string;
  /** Saved, but can't be decrypted: enter it again. */
  unreadable?: boolean;
  /** Standard port, for addresses that default to the server address. */
  port?: number;
}

/** What the settings screen shows. Never contains a full API key. */
export async function appSettingsView(): Promise<AppSettingView[]> {
  const stored = await readStored();
  const values = decrypt(stored);
  const fromEnv = envSetNames();
  const e = env() as Record<string, string | undefined>;
  return APP_SETTINGS.map((name) => {
    const spec = FIELD_SPECS[name];
    const source: AppSettingView["source"] = fromEnv.has(name) ? "env" : stored[name] ? "app" : "unset";
    const current = source === "env" ? e[name] : values[name];
    const view: AppSettingView = { name, group: spec.group, label: spec.label, secret: spec.secret, source };
    if (spec.port) view.port = spec.port;
    if (current && spec.secret) view.hint = current.slice(-4);
    else if (current) view.value = current;
    if (source === "app" && unreadable.has(name)) view.unreadable = true;
    return view;
  });
}

export type SaveResult =
  | { ok: true; changed: AppSettingName[] }
  | { ok: false; errors: Partial<Record<string, string>> };

/**
 * Save changes: a string sets the value, null or "" clears it. Fields set
 * in .env, unknown names and invalid values are refused, and nothing is
 * written unless every change is valid.
 */
export async function saveAppSettings(changes: Record<string, unknown>): Promise<SaveResult> {
  const fromEnv = envSetNames();
  const errors: Partial<Record<string, string>> = {};
  const updates: Partial<Record<AppSettingName, string | null>> = {};
  for (const [name, raw] of Object.entries(changes)) {
    if (!(APP_SETTINGS as readonly string[]).includes(name)) {
      errors[name] = "isn't a setting that can be saved here";
      continue;
    }
    const n = name as AppSettingName;
    if (fromEnv.has(n)) {
      errors[n] = "is set in .env, which wins; change it there";
      continue;
    }
    if (raw === null || raw === "") {
      updates[n] = null;
      continue;
    }
    if (typeof raw !== "string") {
      errors[n] = "must be text";
      continue;
    }
    // Addresses lose a trailing slash, as with the .env values (urls.ts).
    const value = FIELD_SPECS[n].secret ? raw.trim() : raw.trim().replace(/\/+$/, "");
    const why = invalidReason(n, value);
    if (why) errors[n] = why;
    else updates[n] = value;
  }
  if (Object.keys(errors).length > 0) return { ok: false, errors };

  const stored = await readStored();
  for (const [n, v] of Object.entries(updates) as [AppSettingName, string | null][]) {
    if (v === null) delete stored[n];
    else stored[n] = FIELD_SPECS[n].secret ? seal(v) : v;
  }
  await prisma.appSetting.upsert({
    where: { key: STORE_KEY },
    create: { key: STORE_KEY, value: JSON.stringify(stored) },
    update: { value: JSON.stringify(stored) },
  });
  setSavedAppSettings(decrypt(stored));
  return { ok: true, changed: Object.keys(updates) as AppSettingName[] };
}
