/**
 * Where each service lives: its own *_URL when set (any host, port or
 * path, e.g. http://radarr:7878 on a Docker network or
 * https://example.lan/radarr behind a proxy), otherwise ARR_HOST at the
 * service's standard port -- which is all older installs ever set, so they
 * keep working unchanged. Used by the API clients and by the admin
 * dashboard's links, so both always agree.
 */
import { env } from "@/lib/env";

const host = () => (env().ARR_HOST ?? "").replace(/\/+$/, "");
const on = (port: number | string) => `${host()}:${port}`;
/** A *_URL override without its trailing slash, or undefined when unset. */
const url = (v: string | undefined) => (v?.trim() ? v.trim().replace(/\/+$/, "") : undefined);

export const serviceUrls = {
  radarr: () => url(env().RADARR_URL) ?? on(7878),
  sonarr: () => url(env().SONARR_URL) ?? on(8989),
  lidarr: () => url(env().LIDARR_URL) ?? on(8686),
  prowlarr: () => url(env().PROWLARR_URL) ?? on(9696),
  lazylibrarian: () => url(env().LAZYLIBRARIAN_URL) ?? on(env().LAZYLIBRARIAN_PORT || 5299),
  bazarr: () => env().BAZARR_URL || on(6767),
  qbittorrent: () => env().QBITTORRENT_URL || on(8080),
  nzbget: () => env().NZBGET_URL || on(6789),
  jellyfin: () => env().JELLYFIN_URL || on(8096),
};
