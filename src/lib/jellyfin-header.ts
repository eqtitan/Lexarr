/**
 * The header Lexarr sends Jellyfin to say who it is (and, with a token,
 * whose access it uses).
 *
 * Jellyfin 12 removed the old ways: the `X-Emby-Authorization` and
 * `X-Emby-Token` headers and the `api_key` query parameter. A sign-in sent
 * with `X-Emby-Authorization` is turned down as a bad request (HTTP 400),
 * so a correct password read as a wrong one (found live on a 12.4 server).
 * The `Authorization: MediaBrowser ...` form below is the one Jellyfin's
 * own clients use and what its developer guide recommends; 10.x servers
 * accept it too.
 * https://gist.github.com/nielsvanvelzen/ea047d9028f676185832e51ffaf12a6f
 */
import { APP_VERSION } from "@/lib/version";

/** Values are URL-encoded inside double quotes, as Jellyfin expects. */
function q(v: string): string {
  return `"${encodeURIComponent(v)}"`;
}

export function jellyfinAuthorization(token?: string): string {
  const parts = [
    `Client=${q("Lexarr")}`,
    // Same device name and id as before, so Jellyfin's Devices list keeps
    // one Lexarr entry instead of gaining a second.
    `Device=${q("Web")}`,
    `DeviceId=${q("lexarr-web")}`,
    `Version=${q(APP_VERSION)}`,
  ];
  if (token) parts.push(`Token=${q(token)}`);
  return `MediaBrowser ${parts.join(", ")}`;
}

/** Headers for a Jellyfin call. */
export function jellyfinHeaders(token?: string): Record<string, string> {
  return { Authorization: jellyfinAuthorization(token) };
}
