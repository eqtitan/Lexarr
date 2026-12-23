"use client";

import { useState } from "react";
import { useSession } from "next-auth/react";
import { apiSend, useApi } from "@/lib/use-api";

interface LinkState {
  linked: boolean;
  hasPassword: boolean;
  available: boolean;
}

/** Your account: link your Jellyfin login to it, so Jellyfin sign-in
 *  opens this account (with its requests) instead of a new one. */
export default function AccountPage() {
  const { data: session } = useSession();
  const { data, mutate } = useApi<LinkState>(session ? "/api/account/jellyfin" : null);
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  async function send(method: "POST" | "DELETE") {
    setBusy(true);
    setError(null);
    setDone(null);
    try {
      await apiSend("/api/account/jellyfin", method, method === "POST" ? { username, password } : undefined);
      setPassword("");
      setDone(
        method === "POST"
          ? "Linked. Next time, you can sign in on the Jellyfin tab and you'll land in this account."
          : "Unlinked. Sign in with your Lexarr name and password.",
      );
      await mutate();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong. Try again.");
    } finally {
      setBusy(false);
    }
  }

  if (!session) return null;

  return (
    <main className="mx-auto max-w-lg px-4 py-8">
      <h1 className="text-xl font-bold">Your account</h1>
      <p className="mt-1 text-sm text-[var(--muted)]">Signed in as {session.user?.name}</p>

      <section className="mt-6 rounded-xl bg-[var(--card)] p-5 ring-1 ring-[var(--border)]">
        <h2 className="font-semibold">Jellyfin sign-in</h2>
        {!data ? (
          <p className="mt-2 text-sm text-[var(--muted)]">Loading…</p>
        ) : !data.available ? (
          <p className="mt-2 text-sm text-[var(--muted)]">Jellyfin sign-in is turned off on this server.</p>
        ) : data.linked ? (
          <>
            <p className="mt-2 text-sm">
              Linked. Signing in on the Jellyfin tab opens this account.
            </p>
            {data.hasPassword && (
              <button
                onClick={() => void send("DELETE")}
                disabled={busy}
                className="mt-4 rounded-lg px-4 py-2 text-sm ring-1 ring-[var(--border)] hover:bg-[var(--card-hover)] disabled:opacity-60"
              >
                Unlink Jellyfin
              </button>
            )}
          </>
        ) : (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void send("POST");
            }}
          >
            <p className="mt-2 text-sm text-[var(--muted)]">
              Link your Jellyfin login, so you can sign in on the Jellyfin tab and keep this account and its
              requests. Enter your Jellyfin name and password to prove it&apos;s yours.
            </p>
            <input
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              placeholder="Jellyfin Username"
              aria-label="Jellyfin Username"
              autoComplete="off"
              className="mt-4 w-full rounded-lg bg-[var(--background)] px-3 py-2 text-sm ring-1 ring-[var(--border)] outline-none focus:ring-[var(--accent)]"
            />
            <input
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="Jellyfin Password"
              aria-label="Jellyfin Password"
              autoComplete="off"
              className="mt-2 w-full rounded-lg bg-[var(--background)] px-3 py-2 text-sm ring-1 ring-[var(--border)] outline-none focus:ring-[var(--accent)]"
            />
            <button
              type="submit"
              disabled={busy || !username || !password}
              className="mt-4 w-full rounded-lg bg-[var(--accent)] py-2.5 text-sm font-semibold text-white disabled:opacity-60"
            >
              {busy ? "Checking…" : "Link Jellyfin"}
            </button>
          </form>
        )}
        {error && (
          <p role="alert" className="mt-3 text-sm text-[var(--danger)]">
            {error}
          </p>
        )}
        {done && (
          <p role="status" className="mt-3 text-sm text-[var(--success)]">
            {done}
          </p>
        )}
      </section>
    </main>
  );
}
