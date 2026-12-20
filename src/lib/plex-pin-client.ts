/**
 * Browser side of the Plex pin flow, shared by the login page and the
 * admin "Connect Plex" button: start a pin (/api/auth/plex POST), open
 * Plex's sign-in window, and poll until Plex hands back a token. The pin
 * id stays server-side in an httpOnly cookie.
 */
export class PlexPinError extends Error {}

const POLL_MS = 2000;
const GIVE_UP_MS = 5 * 60 * 1000;

export async function getPlexTokenViaPin(): Promise<string> {
  const res = await fetch("/api/auth/plex", { method: "POST" });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    // 502/503 from Plex → their side. Otherwise generic.
    throw new PlexPinError(
      res.status === 502 || res.status === 503
        ? "Plex is currently unavailable. Try again later or sign in another way."
        : "Failed to start Plex login",
    );
  }
  const authWindow = window.open(data.authUrl, "plex-auth", "width=600,height=700");

  return new Promise<string>((resolve, reject) => {
    const started = Date.now();
    const interval = setInterval(() => {
      if (Date.now() - started > GIVE_UP_MS) {
        clearInterval(interval);
        reject(new PlexPinError("Plex sign-in timed out. Try again."));
        return;
      }
      void (async () => {
        try {
          const check = await fetch("/api/auth/plex");
          const checkData = await check.json();
          if (checkData.authenticated && checkData.plexToken) {
            clearInterval(interval);
            authWindow?.close();
            resolve(checkData.plexToken as string);
          }
        } catch {
          // Transient network error: keep polling until the cap.
        }
      })();
    }, POLL_MS);
  });
}
