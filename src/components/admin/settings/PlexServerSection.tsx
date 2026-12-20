"use client";

import { useState } from "react";
import { apiSend, failure, useApi } from "@/lib/use-api";
import { getPlexTokenViaPin, PlexPinError } from "@/lib/plex-pin-client";
import type { PlexMode, PlexServer } from "@/lib/auth/plex";

interface PlexState {
  mode: PlexMode;
  servers: PlexServer[];
  lockedByEnv: boolean;
}

const btn = "rounded-lg px-4 py-2 text-sm font-medium transition-colors disabled:opacity-50";

/**
 * Connect the Plex server whose users may sign in with Plex: the admin
 * signs in to Plex once and every server that account owns is saved
 * (src/app/api/admin/settings/plex). No .env change needed.
 */
export default function PlexServerSection({ heading = true }: { heading?: boolean }) {
  const { data, error, mutate } = useApi<PlexState>("/api/admin/settings/plex");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  async function connect() {
    setBusy(true);
    setMsg(null);
    try {
      const plexToken = await getPlexTokenViaPin();
      await mutate(await apiSend<PlexState>("/api/admin/settings/plex", "PUT", { plexToken }), { revalidate: false });
    } catch (err) {
      setMsg(err instanceof PlexPinError ? err.message : failure("Connecting Plex", err));
    } finally {
      setBusy(false);
    }
  }

  async function disconnect() {
    setBusy(true);
    setMsg(null);
    try {
      await mutate(await apiSend<PlexState>("/api/admin/settings/plex", "DELETE"), { revalidate: false });
    } catch (err) {
      setMsg(failure("Disconnecting Plex", err));
    } finally {
      setBusy(false);
    }
  }

  const connected = (data?.servers.length ?? 0) > 0;

  return (
    <section className="space-y-3">
      {heading && (
        <div>
          <h2 className="text-lg font-semibold">Plex sign-in</h2>
          <p className="mt-0.5 text-xs text-[var(--muted)]">
            Let people sign in with their Plex account. Only people who own or were shared your Plex server can get in.
          </p>
        </div>
      )}
      <div className="space-y-3 rounded-xl p-4 ring-1 ring-[var(--border)]" style={{ background: "var(--card)" }}>
        {error ? (
          <p className="text-sm text-[var(--danger)]">Couldn&apos;t load this setting — {error.message}</p>
        ) : !data ? (
          <p className="text-sm text-[var(--muted)]">Loading…</p>
        ) : (
          <>
            {connected ? (
              <p className="text-sm">
                <span className="font-medium">Connected:</span> {data.servers.map((s) => s.name).join(", ")}
              </p>
            ) : data.mode === "claim" ? (
              <p className="text-sm text-[var(--muted)]">
                No Plex server connected yet. Connect yours now, or sign in with Plex as the admin and it connects by itself.
              </p>
            ) : (
              <p className="text-sm text-[var(--muted)]">Off. Connect your Plex server to turn it on.</p>
            )}
            {data.lockedByEnv ? (
              <p className="text-xs text-[var(--muted)]">
                Set by <code>PLEX_SERVER_ID</code> on this server. Remove it to manage the server here.
              </p>
            ) : (
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => void connect()}
                  disabled={busy}
                  className={`${btn} bg-[var(--accent)] text-white`}
                >
                  {busy ? "Waiting for Plex…" : connected ? "Reconnect Plex" : "Connect Plex server"}
                </button>
                {connected && (
                  <button
                    type="button"
                    onClick={() => void disconnect()}
                    disabled={busy}
                    className={`${btn} ring-1 ring-[var(--border)]`}
                  >
                    Disconnect
                  </button>
                )}
              </div>
            )}
            {msg && (
              <p className="text-sm text-[var(--danger)]" role="alert">
                {msg}
              </p>
            )}
          </>
        )}
      </div>
    </section>
  );
}
