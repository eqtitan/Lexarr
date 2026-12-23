import { serviceUrls } from "@/lib/arr/urls";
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

/**
 * Sign in against Jellyfin. Returns the user, or null when Jellyfin says the
 * name or password is wrong. Throws JellyfinUnreachableError when Jellyfin
 * doesn't answer (down, wrong address, 5xx).
 */
export async function authenticateJellyfin(username: string, password: string) {
  let res: Response;
  try {
    res = await fetch(`${jellyfinUrl()}/Users/AuthenticateByName`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Emby-Authorization": `MediaBrowser Client="Lexarr", Device="Web", DeviceId="lexarr-web", Version="1.0.0"`,
      },
      body: JSON.stringify({ Username: username, Pw: password }),
      signal: AbortSignal.timeout(10_000),
    });
  } catch (err: unknown) {
    throw new JellyfinUnreachableError(err instanceof Error ? err.message : String(err));
  }
  if (res.status >= 500) throw new JellyfinUnreachableError(`HTTP ${res.status}`);

  if (!res.ok) return null;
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
