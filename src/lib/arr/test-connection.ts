/**
 * "Test" button on the Your apps settings: can Lexarr reach this app at
 * this address with this key? Uses the values typed in the form when
 * given, otherwise the ones in use now (from .env or saved in the app).
 * Admin-only (the route checks). Never returns the key or the app's
 * response body, only whether it worked and the app's version.
 */
import { jellyfinHeaders } from "@/lib/jellyfin-header";
import { env } from "@/lib/env";
import { serviceUrls } from "@/lib/arr/urls";
import type { AppGroup } from "@/lib/app-settings";

const TIMEOUT_MS = 8_000;

export type TestableApp = Exclude<AppGroup, "general"> | "tmdb";

export interface TestResult {
  ok: boolean;
  /** One plain sentence: what was found, or what went wrong. */
  message: string;
}

const LABEL: Record<TestableApp, string> = {
  radarr: "Radarr",
  sonarr: "Sonarr",
  lidarr: "Lidarr",
  prowlarr: "Prowlarr",
  lazylibrarian: "LazyLibrarian",
  jellyfin: "Jellyfin",
  tmdb: "TMDB",
};

const KEY_VAR: Partial<Record<TestableApp, keyof ReturnType<typeof env>>> = {
  radarr: "RADARR_API_KEY",
  sonarr: "SONARR_API_KEY",
  lidarr: "LIDARR_API_KEY",
  prowlarr: "PROWLARR_API_KEY",
  lazylibrarian: "LAZYLIBRARIAN_API_KEY",
  tmdb: "TMDB_API_KEY",
};

/** The *arr apps' status endpoint and API version. */
const STATUS_PATH: Partial<Record<TestableApp, string>> = {
  radarr: "/api/v3/system/status",
  sonarr: "/api/v3/system/status",
  lidarr: "/api/v1/system/status",
  prowlarr: "/api/v1/system/status",
};

export const TESTABLE_APPS = Object.keys(LABEL) as TestableApp[];

function currentUrl(app: TestableApp): string {
  if (app === "tmdb") return env().TMDB_API_BASE || "https://api.themoviedb.org/3";
  return serviceUrls[app]();
}

export async function testConnection(
  app: TestableApp,
  input: { url?: string; apiKey?: string } = {},
): Promise<TestResult> {
  const label = LABEL[app];
  const current = currentUrl(app).replace(/\/+$/, "");
  const base = (input.url?.trim() || current).replace(/\/+$/, "");
  const keyVar = KEY_VAR[app];
  // The key in use is only ever sent to the address in use: testing a new
  // address takes the key typed with it, so this can't post a stored key
  // to some other server.
  const storedKey = keyVar && base === current ? String(env()[keyVar] ?? "") : "";
  const key = input.apiKey?.trim() || storedKey;
  if (!/^https?:\/\/[^\s/]+/i.test(base)) {
    return { ok: false, message: `${label} has no address yet. Enter one, or set the server address.` };
  }
  // Jellyfin's key is optional; with one, test it too.
  const jfKey = app === "jellyfin" ? input.apiKey?.trim() || (base === current ? env().JELLYFIN_API_KEY?.trim() ?? "" : "") : "";
  if (keyVar && !key) {
    return {
      ok: false,
      message: env()[keyVar] ? `Enter ${label}'s API key to test a new address.` : `Enter ${label}'s API key first.`,
    };
  }

  let url: string;
  const headers: Record<string, string> = { Accept: "application/json" };
  if (STATUS_PATH[app]) {
    url = base + STATUS_PATH[app];
    headers["X-Api-Key"] = key;
  } else if (app === "lazylibrarian") {
    url = `${base}/api?${new URLSearchParams({ cmd: "getVersion", apikey: key })}`;
  } else if (app === "tmdb") {
    url = `${base}/configuration?${new URLSearchParams({ api_key: key })}`;
  } else if (jfKey) {
    url = `${base}/System/Info`;
    Object.assign(headers, jellyfinHeaders(jfKey));
  } else {
    url = `${base}/System/Info/Public`;
  }

  let res: Response;
  try {
    res = await fetch(url, { headers, signal: AbortSignal.timeout(TIMEOUT_MS), cache: "no-store" });
  } catch (err) {
    const timedOut = err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError");
    return {
      ok: false,
      message: timedOut
        ? `No answer from ${base} within ${TIMEOUT_MS / 1000}s. Check the address and that ${label} is running.`
        : `Couldn't connect to ${base}. Check the address and that Lexarr can reach it.`,
    };
  }
  if (res.status === 401 || res.status === 403) {
    return { ok: false, message: `${label} answered, but refused the API key.` };
  }
  if (!res.ok) return { ok: false, message: `${label} answered with an error (HTTP ${res.status}). Check the address.` };

  const body = (await res.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body || typeof body !== "object") {
    return { ok: false, message: `Something answered at ${base}, but it doesn't look like ${label}.` };
  }
  if (app === "lazylibrarian") {
    // LazyLibrarian answers 200 with a plain error for a wrong key.
    if (body.Success === false || typeof body.current_version !== "string") {
      return { ok: false, message: "LazyLibrarian answered, but refused the API key." };
    }
    return { ok: true, message: `Connected to LazyLibrarian ${body.current_version}.` };
  }
  if (app === "tmdb") return { ok: true, message: "TMDB accepted the key." };
  const version = typeof body.version === "string" ? body.version : typeof body.Version === "string" ? body.Version : "";
  if (!version) return { ok: false, message: `Something answered at ${base}, but it doesn't look like ${label}.` };
  return { ok: true, message: `Connected to ${label} ${version}.` };
}
