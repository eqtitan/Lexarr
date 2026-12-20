import { serviceUrls } from "@/lib/arr/urls";
import { env } from "@/lib/env";

/**
 * Whether Jellyfin sign-in is on (default on; AUTH_JELLYFIN_ENABLED=false
 * turns it off). Checked by the NextAuth "jellyfin" provider as well as
 * the login page, so turning it off can't be bypassed by calling the
 * sign-in endpoint directly.
 */
export function isJellyfinEnabled(): boolean {
  return env().AUTH_JELLYFIN_ENABLED !== "false";
}
// JELLYFIN_URL, else ARR_HOST:8096 -- the same address the Jellyfin client uses.
const jellyfinUrl = () => serviceUrls.jellyfin();

export async function authenticateJellyfin(username: string, password: string) {
  const res = await fetch(`${jellyfinUrl()}/Users/AuthenticateByName`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Emby-Authorization": `MediaBrowser Client="Lexarr", Device="Web", DeviceId="lexarr-web", Version="1.0.0"`,
    },
    body: JSON.stringify({ Username: username, Pw: password }),
  });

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
