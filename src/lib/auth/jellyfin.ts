import { serviceUrls } from "@/lib/arr/urls";
import { jellyfinHeaders } from "@/lib/jellyfin-header";
// JELLYFIN_URL, else ARR_HOST:8096 -- the same address the Jellyfin client uses.
const jellyfinUrl = () => serviceUrls.jellyfin();

/** Jellyfin didn't answer, or answered with a server error: not the
 *  user's fault, so it mustn't read as a wrong password (or count towards
 *  the lockout). */
export class JellyfinUnreachableError extends Error {
  constructor(reason: string) {
    super(`Jellyfin can't be reached: ${reason}`);
    this.name = "JellyfinUnreachableError";
  }
}

/** Jellyfin answered but turned the sign-in request itself down (HTTP 400
 *  and other 4xx besides 401/403): something between Lexarr and this
 *  Jellyfin version, not the user's password. */
export class JellyfinRejectedError extends Error {
  constructor(public readonly status: number) {
    super(`Jellyfin turned down the sign-in request: HTTP ${status}`);
    this.name = "JellyfinRejectedError";
  }
}

/**
 * Sign in against Jellyfin. Returns the user, or null when Jellyfin says the
 * name or password is wrong (401/403). Throws JellyfinUnreachableError when
 * Jellyfin doesn't answer (down, wrong address, 5xx), and
 * JellyfinRejectedError for any other refusal (a 400 bad request).
 */
export async function authenticateJellyfin(username: string, password: string) {
  let res: Response;
  try {
    res = await fetch(`${jellyfinUrl()}/Users/AuthenticateByName`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...jellyfinHeaders(),
      },
      body: JSON.stringify({ Username: username, Pw: password }),
      signal: AbortSignal.timeout(10_000),
    });
  } catch (err: unknown) {
    throw new JellyfinUnreachableError(err instanceof Error ? err.message : String(err));
  }
  if (res.status >= 500) throw new JellyfinUnreachableError(`HTTP ${res.status}`);

  if (res.status === 401 || res.status === 403) return null;
  if (!res.ok) throw new JellyfinRejectedError(res.status);
  const data = await res.json();

  return {
    jellyfinId: data.User?.Id,
    name: data.User?.Name,
    accessToken: data.AccessToken,
    avatar: data.User?.PrimaryImageTag
      ? `${jellyfinUrl()}/Users/${data.User.Id}/Images/Primary`
      : undefined,
  };
}
