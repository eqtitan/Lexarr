import * as radarr from "@/lib/arr/radarr";
import * as sonarr from "@/lib/arr/sonarr";
import * as lidarr from "@/lib/arr/lidarr";
import * as prowlarr from "@/lib/arr/prowlarr";
import * as qbittorrent from "@/lib/arr/qbittorrent";
import * as nzbget from "@/lib/arr/nzbget";
import * as bazarr from "@/lib/arr/bazarr";
import * as lazylibrarian from "@/lib/arr/lazylibrarian";
import * as jellyfin from "@/lib/arr/jellyfin";
import { serviceUrls } from "@/lib/arr/urls";
import { arrConfigured } from "@/lib/arr/configured";

export type ServiceCategory = "arr" | "download" | "media" | "utility";

export interface ServiceDefinition {
  name: string;
  category: ServiceCategory;
  /** Where the service lives (ARR_HOST or its *_URL); read at call time. */
  readonly url: string;
  health: () => Promise<unknown>;
  /**
   * (M2-01/M2-02) Docker container name on the Unraid host. Optional for
   * back-compat — when omitted, callers default to `name.toLowerCase()`,
   * which matches the convention on this stack ("Radarr" → "radarr").
   * M2-02 populates this for every entry once verified against
   * `docker ps --format '{{.Names}}'`.
   */
  unraidContainerName?: string;
  /** False when this install doesn't use the service (no API key); left off the dashboard. */
  configured?: () => boolean;
}

/**
 * Full registry of all services Lexarr monitors.
 * To add a new service: add one entry to this array.
 */
export const SERVICE_REGISTRY: ServiceDefinition[] = [
  // ── Arr apps ──────────────────────────────────────────────────────
  {
    name: "Radarr",
    category: "arr",
    get url() {
      return serviceUrls.radarr();
    },
    health: radarr.health,
    unraidContainerName: "radarr",
    configured: () => arrConfigured("radarr"),
  },
  {
    name: "Sonarr",
    category: "arr",
    get url() {
      return serviceUrls.sonarr();
    },
    health: sonarr.health,
    unraidContainerName: "sonarr",
    configured: () => arrConfigured("sonarr"),
  },
  {
    name: "Lidarr",
    category: "arr",
    get url() {
      return serviceUrls.lidarr();
    },
    health: lidarr.health,
    unraidContainerName: "lidarr",
    configured: () => arrConfigured("lidarr"),
  },
  {
    name: "Prowlarr",
    category: "arr",
    get url() {
      return serviceUrls.prowlarr();
    },
    health: prowlarr.health,
    unraidContainerName: "prowlarr",
  },
  {
    name: "Bazarr",
    category: "arr",
    get url() {
      return serviceUrls.bazarr();
    },
    health: bazarr.health,
    unraidContainerName: "bazarr",
  },
  {
    name: "LazyLibrarian",
    category: "arr",
    get url() {
      return serviceUrls.lazylibrarian();
    },
    health: lazylibrarian.health,
    unraidContainerName: "lazylibrarian",
  },
  // ── Download clients ──────────────────────────────────────────────
  {
    name: "qBittorrent",
    category: "download",
    get url() {
      return serviceUrls.qbittorrent();
    },
    health: qbittorrent.health,
    unraidContainerName: "qbittorrent",
  },
  {
    name: "NZBGet",
    category: "download",
    get url() {
      return serviceUrls.nzbget();
    },
    health: nzbget.health,
    unraidContainerName: "nzbget",
  },
  // ── Media servers ─────────────────────────────────────────────────
  {
    name: "Jellyfin",
    category: "media",
    get url() {
      return serviceUrls.jellyfin();
    },
    health: jellyfin.health,
    unraidContainerName: "jellyfin",
  },
];

/** The registry entries this install uses. A service with no address at
 *  all (no ARR_HOST and no URL of its own, possible on a new install that
 *  is still being set up in the browser) is left out rather than shown down. */
export function activeServices(): ServiceDefinition[] {
  return SERVICE_REGISTRY.filter((s) => s.configured?.() !== false && /^https?:\/\//i.test(s.url));
}
