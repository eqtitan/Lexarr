"use client";

import { useState } from "react";
import { ApiError, apiSend, failure, useApi } from "@/lib/use-api";
import type { AppGroup, AppSettingView } from "@/lib/app-settings";
import type { TestResult } from "@/lib/arr/test-connection";

const GROUPS: { id: AppGroup; title: string; note: string; test?: string }[] = [
  {
    id: "general",
    title: "General",
    note: "The server address is used for any app below without an address of its own, at that app's usual port (shown greyed out). The TMDB key powers movie and TV search (free at themoviedb.org → Settings → API).",
    test: "tmdb",
  },
  { id: "radarr", title: "Radarr", note: "Movies. API key: Radarr → Settings → General.", test: "radarr" },
  { id: "sonarr", title: "Sonarr", note: "TV shows. API key: Sonarr → Settings → General.", test: "sonarr" },
  { id: "lidarr", title: "Lidarr", note: "Music. API key: Lidarr → Settings → General.", test: "lidarr" },
  {
    id: "lazylibrarian",
    title: "LazyLibrarian",
    note: "Books. API key: LazyLibrarian → Config → Interface.",
    test: "lazylibrarian",
  },
  { id: "prowlarr", title: "Prowlarr", note: "Optional: indexer stats on the dashboard.", test: "prowlarr" },
  { id: "jellyfin", title: "Jellyfin", note: "Optional: Jellyfin sign-in and Watch links. With an API key (Jellyfin Dashboard → API Keys), Watch opens the title itself.", test: "jellyfin" },
];

const input =
  "w-full rounded-lg bg-[var(--background)] px-3 py-2 text-sm outline-none ring-1 ring-[var(--border)] focus:ring-[var(--accent)] disabled:opacity-60";
const btn = "rounded-lg px-3 py-1.5 text-sm font-medium transition-colors disabled:opacity-50";

function placeholder(s: AppSettingView, serverAddress: string | undefined): string {
  if (s.secret) {
    if (s.unreadable) return "Saved key can't be read, enter it again";
    return s.hint ? `Saved key ending in ${s.hint} (type to replace)` : "Paste the API key";
  }
  if (s.name === "ARR_HOST") return "http://192.168.1.100";
  if (s.port) return serverAddress ? `${serverAddress}:${s.port}` : `http://192.168.1.100:${s.port}`;
  return "";
}

/**
 * App addresses and API keys, saved in Lexarr (src/lib/app-settings.ts).
 * Anything set in .env wins and shows read-only. Used by the setup guide
 * and Admin → Settings.
 */
export default function AppConnectionsSection({ onSaved }: { onSaved?: () => void }) {
  const { data, error, mutate } = useApi<{ settings: AppSettingView[] }>("/api/admin/settings/apps");
  // Edits not saved yet: a string to save, null to clear.
  const [draft, setDraft] = useState<Record<string, string | null>>({});
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [tests, setTests] = useState<Record<string, TestResult | "running">>({});
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  if (error) return <p className="text-sm text-[var(--danger)]">Couldn&apos;t load your apps — {error.message}</p>;
  if (!data) return <p className="text-sm text-[var(--muted)]">Loading…</p>;

  const byName = new Map(data.settings.map((s) => [s.name, s]));
  const serverAddress = (draft.ARR_HOST ?? byName.get("ARR_HOST")?.value ?? "").replace(/\/+$/, "") || undefined;
  const dirty = Object.keys(draft).length > 0;

  function edit(name: string, value: string) {
    setDraft((d) => ({ ...d, [name]: value }));
    setFieldErrors((e) => {
      const { [name]: _drop, ...rest } = e;
      return rest;
    });
  }

  async function test(group: (typeof GROUPS)[number]) {
    if (!group.test) return;
    const fields = data!.settings.filter((s) => s.group === group.id);
    const urlField = fields.find((s) => !s.secret && s.name !== "ARR_HOST");
    const key = fields.find((s) => s.secret)?.name;
    // An address typed here, else a server address typed (not saved yet)
    // at this app's port, else the server uses what's in effect now.
    const typedHost = draft.ARR_HOST?.trim().replace(/\/+$/, "");
    const url =
      (urlField && draft[urlField.name]?.trim()) ||
      (urlField?.port && typedHost && !urlField.value ? `${typedHost}:${urlField.port}` : undefined);
    setTests((t) => ({ ...t, [group.id]: "running" }));
    try {
      const res = await apiSend<TestResult>("/api/admin/settings/apps/test", "POST", {
        app: group.test,
        url,
        apiKey: key ? (draft[key] ?? undefined) || undefined : undefined,
      });
      setTests((t) => ({ ...t, [group.id]: res }));
    } catch (err) {
      setTests((t) => ({ ...t, [group.id]: { ok: false, message: failure("Test", err) } }));
    }
  }

  async function save() {
    setSaving(true);
    setMsg(null);
    try {
      const res = await apiSend<{ settings: AppSettingView[] }>("/api/admin/settings/apps", "PUT", { changes: draft });
      await mutate(res, { revalidate: false });
      setDraft({});
      setFieldErrors({});
      setMsg("Saved");
      setTimeout(() => setMsg(null), 3000);
      onSaved?.();
    } catch (err) {
      const fields =
        err instanceof ApiError && err.body && typeof err.body === "object" && "fields" in err.body
          ? ((err.body as { fields: Record<string, string> }).fields ?? {})
          : {};
      setFieldErrors(fields);
      setMsg(Object.keys(fields).length > 0 ? "Fix the fields marked below" : failure("Save", err));
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="space-y-3">
      {GROUPS.map((g) => {
        const fields = data.settings.filter((s) => s.group === g.id);
        const result = tests[g.id];
        return (
          <fieldset key={g.id} className="space-y-2 rounded-xl p-4 ring-1 ring-[var(--border)]" style={{ background: "var(--card)" }}>
            <legend className="sr-only">{g.title}</legend>
            <div className="flex items-start justify-between gap-3">
              <div>
                <p className="text-sm font-semibold">{g.title}</p>
                <p className="text-xs text-[var(--muted)]">{g.note}</p>
              </div>
              {g.test && (
                <button
                  type="button"
                  onClick={() => void test(g)}
                  disabled={result === "running"}
                  className={`${btn} shrink-0 ring-1 ring-[var(--border)]`}
                >
                  {result === "running" ? "Testing…" : g.id === "general" ? "Test TMDB" : "Test"}
                </button>
              )}
            </div>
            {fields.map((s) => {
              const id = `app-${s.name}`;
              const locked = s.source === "env";
              const value = draft[s.name] ?? (s.secret ? "" : (s.value ?? ""));
              return (
                <div key={s.name} className="space-y-1">
                  <label htmlFor={id} className="flex items-center justify-between text-xs text-[var(--muted)]">
                    <span>{s.label}</span>
                    {locked ? (
                      <span>Set in .env</span>
                    ) : (
                      s.source === "app" &&
                      draft[s.name] !== null && (
                        <button type="button" className="underline-offset-2 hover:underline" onClick={() => setDraft((d) => ({ ...d, [s.name]: null }))}>
                          Clear
                        </button>
                      )
                    )}
                  </label>
                  <input
                    id={id}
                    type={s.secret ? "password" : "url"}
                    autoComplete="off"
                    spellCheck={false}
                    disabled={locked}
                    value={locked ? (s.secret ? "" : (s.value ?? "")) : value}
                    placeholder={locked && s.secret ? `Key ending in ${s.hint ?? "…"}` : draft[s.name] === null ? "Will be cleared when you save" : placeholder(s, serverAddress)}
                    onChange={(e) => edit(s.name, e.target.value)}
                    className={input}
                    aria-invalid={!!fieldErrors[s.name]}
                  />
                  {fieldErrors[s.name] && <p className="text-xs text-[var(--danger)]">This {fieldErrors[s.name]}.</p>}
                </div>
              );
            })}
            {result && result !== "running" && (
              <p className={`text-xs ${result.ok ? "text-[var(--success)]" : "text-[var(--danger)]"}`} role="status">
                {result.message}
              </p>
            )}
          </fieldset>
        );
      })}
      <div className="flex items-center justify-end gap-3">
        {msg && (
          <span className={`text-xs font-medium ${msg === "Saved" ? "text-[var(--success)]" : "text-[var(--danger)]"}`} role="status">
            {msg}
          </span>
        )}
        <button
          type="button"
          onClick={() => void save()}
          disabled={!dirty || saving}
          className={`${btn} bg-[var(--accent)] px-4 py-2 text-white`}
        >
          {saving ? "Saving…" : "Save apps"}
        </button>
      </div>
      <p className="text-xs text-[var(--muted)]">
        API keys are stored encrypted. Anything set in your <code>.env</code> file wins and can only be changed there.
      </p>
    </div>
  );
}
