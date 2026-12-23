"use client";

import { useState } from "react";
import { apiSend, failure, useApi } from "@/lib/use-api";

interface DailyRetrySetting {
  enabled: boolean;
  maxTries: number;
}

/** Switch for the daily retry of released titles that failed
 *  (src/lib/status-checker/daily-retry.ts). */
export default function DailyRetrySection() {
  const { data, error, mutate } = useApi<DailyRetrySetting>("/api/admin/settings/daily-retry");
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  async function toggle(next: boolean) {
    setSaving(true);
    setMsg(null);
    try {
      const res = await apiSend<DailyRetrySetting>("/api/admin/settings/daily-retry", "PUT", { enabled: next });
      await mutate(res, { revalidate: false });
      setMsg("Saved");
      setTimeout(() => setMsg(null), 3000);
    } catch (err) {
      setMsg(failure("Save", err));
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="space-y-3">
      <div>
        <h2 className="text-lg font-semibold">Daily retry</h2>
        <p className="mt-0.5 text-xs text-[var(--muted)]">
          When a title that&apos;s already out fails to download, ask Radarr, Sonarr, Lidarr or LazyLibrarian
          to search for it again once a day{data ? `, up to ${data.maxTries} days` : ""}. Titles that aren&apos;t
          out yet are never retried: they wait for release, and their app is asked to search on release day.
        </p>
      </div>

      {error ? (
        <p className="text-sm text-[var(--danger)]">Couldn&apos;t load this setting — {error.message}</p>
      ) : !data ? (
        <p className="text-sm text-[var(--muted)]">Loading…</p>
      ) : (
        <div
          className="flex items-center justify-between gap-3 rounded-xl p-4 ring-1 ring-[var(--border)]"
          style={{ background: "var(--card)" }}
        >
          <label htmlFor="daily-retry" className="text-sm font-medium">
            Retry failed titles once a day
          </label>
          <div className="flex items-center gap-2">
            {msg && (
              <span className={`text-xs font-medium ${msg === "Saved" ? "text-[var(--success)]" : "text-[var(--danger)]"}`}>
                {msg}
              </span>
            )}
            <input
              id="daily-retry"
              type="checkbox"
              role="switch"
              className="h-5 w-5 accent-[var(--accent)]"
              checked={data.enabled}
              disabled={saving}
              onChange={(e) => void toggle(e.target.checked)}
            />
          </div>
        </div>
      )}
    </section>
  );
}
