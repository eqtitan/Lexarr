import { env } from "@/lib/env";
const PLEX_AUTH_URL = "https://app.plex.tv/auth#";
const PLEX_API = "https://plex.tv";
const clientId = () => env().PLEX_CLIENT_ID || "lexarr";
const PRODUCT = "Lexarr";

/**
 * The Plex Media Server(s) whose users may sign in: PLEX_SERVER_ID, the
 * server's machine identifier (open http://<plex-host>:32400/identity and
 * copy `machineIdentifier`). Comma-separated for more than one server.
 */
export function plexServerIds(): string[] {
  return (env().PLEX_SERVER_ID ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

/** AUTH_PLEX_ENABLED is on but PLEX_SERVER_ID is missing, so Plex stays off. */
export function plexNeedsServerId(): boolean {
  return env().AUTH_PLEX_ENABLED === "true" && plexServerIds().length === 0;
}

/**
 * Whether Plex sign-in is turned on: AUTH_PLEX_ENABLED=true and a
 * PLEX_SERVER_ID to check members against. The login page only shows the
 * Plex button when this is true (see /api/config), and the pin endpoints
 * and the NextAuth "plex" provider call it too, so Plex is fully inert,
 * not just hidden, when the operator hasn't opted in.
 *
 * PLEX_SERVER_ID is required because a plex.tv token only proves that
 * someone has *a* Plex account -- anyone in the world can make one. Without
 * a server to check against, every Plex user could create a Lexarr account.
 */
export function isPlexEnabled(): boolean {
  return env().AUTH_PLEX_ENABLED === "true" && plexServerIds().length > 0;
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

/**
 * Does this Plex account own, or have been shared, one of the servers in
 * PLEX_SERVER_ID? plex.tv lists every server an account can reach (its
 * own and the ones friends shared with it) under /api/v2/resources, each
 * with the server's machine identifier as `clientIdentifier`.
 *
 * Throws when plex.tv can't be asked, so a Plex outage refuses the
 * sign-in rather than letting it through.
 */
export async function hasPlexServerAccess(authToken: string): Promise<boolean> {
  const allowed = plexServerIds();
  if (allowed.length === 0) return false;
  const res = await fetch(`${PLEX_API}/api/v2/resources?includeHttps=1`, {
    headers: {
      Accept: "application/json",
      "X-Plex-Token": authToken,
      "X-Plex-Client-Identifier": clientId(),
      "X-Plex-Product": PRODUCT,
    },
  });
  if (!res.ok) throw new Error(`Failed to list Plex servers (${res.status})`);
  const resources: unknown = await res.json();
  if (!Array.isArray(resources)) throw new Error("Unexpected Plex resources response");
  return resources.some(
    (r) =>
      typeof r === "object" &&
      r !== null &&
      typeof (r as { clientIdentifier?: unknown }).clientIdentifier === "string" &&
      allowed.includes((r as { clientIdentifier: string }).clientIdentifier),
  );
}
