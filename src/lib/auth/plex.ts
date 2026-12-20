import { env } from "@/lib/env";
import { prisma } from "@/lib/db";
import { getPlexServers, type PlexServer } from "@/lib/settings";

const PLEX_AUTH_URL = "https://app.plex.tv/auth#";
const PLEX_API = "https://plex.tv";
const clientId = () => env().PLEX_CLIENT_ID || "lexarr";
const PRODUCT = "Lexarr";

export type { PlexServer };

/**
 * How Plex sign-in behaves right now:
 *
 * - "on": a Plex server is connected. Only accounts that own or were
 *   shared it may sign in.
 * - "claim": no server connected yet, on a fresh install (no admin) or
 *   with AUTH_PLEX_ENABLED=true. Only the person setting Lexarr up may
 *   sign in -- the first user, or an existing admin -- and the servers
 *   their Plex account owns are saved as the allowed ones. Nobody edits
 *   .env for this.
 * - "off": AUTH_PLEX_ENABLED=false, or an install with an admin that
 *   never connected Plex. Admins can still connect it from the setup
 *   guide or Admin → Settings, which turns it "on".
 *
 * A plex.tv token on its own only proves someone has *a* Plex account,
 * which anyone can make, so "on" always checks server access.
 */
export type PlexMode = "off" | "claim" | "on";

/** PLEX_SERVER_ID: optional override, the server machine identifier(s). */
export function envPlexServerIds(): string[] {
  return (env().PLEX_SERVER_ID ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

/** The servers whose users may sign in: PLEX_SERVER_ID if set, else the saved ones. */
export async function allowedPlexServers(): Promise<PlexServer[]> {
  const fromEnv = envPlexServerIds();
  if (fromEnv.length > 0) return fromEnv.map((id) => ({ id, name: id }));
  return getPlexServers();
}

export async function plexMode(): Promise<PlexMode> {
  const flag = env().AUTH_PLEX_ENABLED;
  if (flag === "false") return "off";
  if ((await allowedPlexServers()).length > 0) return "on";
  if (flag === "true") return "claim";
  const admin = await prisma.user.findFirst({ where: { role: "admin" }, select: { id: true } });
  return admin ? "off" : "claim";
}

/**
 * Whether the login page offers Plex, and the pin endpoints and the
 * NextAuth "plex" provider work at all. Checked server-side too, so Plex
 * is inert, not just hidden, when it's off.
 */
export async function isPlexEnabled(): Promise<boolean> {
  return (await plexMode()) !== "off";
}

export function getPlexAuthUrl(forwardUrl: string) {
  const params = new URLSearchParams({
    clientID: clientId(),
    "context[device][product]": PRODUCT,
    forwardUrl,
    code: "", // will be replaced with pin
  });
  return `${PLEX_AUTH_URL}?${params}`;
}

export async function createPlexPin() {
  const res = await fetch(`${PLEX_API}/api/v2/pins`, {
    method: "POST",
    headers: {
      Accept: "application/json",
      "X-Plex-Client-Identifier": clientId(),
      "X-Plex-Product": PRODUCT,
    },
    body: new URLSearchParams({ strong: "true" }),
  });
  if (!res.ok) throw new Error("Failed to create Plex pin");
  return res.json() as Promise<{ id: number; code: string }>;
}

export async function checkPlexPin(pinId: number) {
  const res = await fetch(`${PLEX_API}/api/v2/pins/${pinId}`, {
    headers: {
      Accept: "application/json",
      "X-Plex-Client-Identifier": clientId(),
    },
  });
  if (!res.ok) return null;
  const data = await res.json();
  return data.authToken || null;
}

export async function getPlexUser(authToken: string) {
  const res = await fetch(`${PLEX_API}/api/v2/user`, {
    headers: {
      Accept: "application/json",
      "X-Plex-Token": authToken,
    },
  });
  if (!res.ok) throw new Error("Failed to get Plex user");
  const user = await res.json();
  return {
    plexId: String(user.id),
    name: user.title || user.username,
    email: user.email,
    avatar: user.thumb,
  };
}

interface PlexResource {
  clientIdentifier: string;
  name?: string;
  provides?: string;
  owned?: boolean;
}

/**
 * Every Plex server an account can reach -- its own and the ones friends
 * shared with it -- from plex.tv's /api/v2/resources. A server's machine
 * identifier is its `clientIdentifier` there. Throws when plex.tv can't be
 * asked, so an outage refuses a sign-in rather than letting it through.
 */
async function plexResources(authToken: string): Promise<PlexResource[]> {
  const res = await fetch(`${PLEX_API}/api/v2/resources?includeHttps=1`, {
    headers: {
      Accept: "application/json",
      "X-Plex-Token": authToken,
      "X-Plex-Client-Identifier": clientId(),
      "X-Plex-Product": PRODUCT,
    },
  });
  if (!res.ok) throw new Error(`Failed to list Plex servers (${res.status})`);
  const body: unknown = await res.json();
  if (!Array.isArray(body)) throw new Error("Unexpected Plex resources response");
  return body.filter(
    (r): r is PlexResource =>
      typeof r === "object" && r !== null && typeof (r as PlexResource).clientIdentifier === "string",
  );
}

/** Does this account own, or have been shared, one of these servers? */
export async function hasPlexServerAccess(authToken: string, serverIds: string[]): Promise<boolean> {
  if (serverIds.length === 0) return false;
  return (await plexResources(authToken)).some((r) => serverIds.includes(r.clientIdentifier));
}

/** The Plex Media Servers this account owns (not ones shared with it). */
export async function ownedPlexServers(authToken: string): Promise<PlexServer[]> {
  return (await plexResources(authToken))
    .filter((r) => r.owned === true && (r.provides ?? "").split(",").includes("server"))
    .map((r) => ({ id: r.clientIdentifier, name: r.name || r.clientIdentifier }));
}
