/**
 * The qBittorrent client against a small in-memory qBittorrent: adding,
 * looking up, completion, deleting, and staying quiet when it's down.
 * (Login across versions and the circuit breaker: qbittorrent.test.ts.)
 */
import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";
import { _resetAllBreakers } from "@/lib/arr/circuit-breaker";

process.env.QBITTORRENT_URL = "http://qbit.test";
process.env.QBITTORRENT_USER = "admin";
process.env.QBITTORRENT_PASS = "pw";

const realFetch = globalThis.fetch;
type Torrent = { hash: string; name: string; save_path: string; state: string; progress: number; size: number; category: string };
let torrents: Torrent[];
let addAnswer: () => Response;
let down: boolean;
let sent: { path: string; form: URLSearchParams | null; cookie: string | null }[];

const t = (hash: string, state: string, progress: number, category = "lexarr"): Torrent => ({
  hash,
  name: `Book ${hash}`,
  save_path: "/data/torrents/books",
  state,
  progress,
  size: 1000,
  category,
});

beforeEach(() => {
  _resetAllBreakers();
  torrents = [t("aaa", "downloading", 0.4), t("bbb", "stalledUP", 1), t("ccc", "pausedDL", 0.99, "other")];
  addAnswer = () => new Response(JSON.stringify({ success_count: 1, failure_count: 0, added_torrent_ids: ["new1"] }));
  down = false;
  sent = [];
  globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    if (down) throw new TypeError("fetch failed");
    const url = new URL(String(input));
    const headers = new Headers(init?.headers);
    const form = init?.body instanceof URLSearchParams ? init.body : null;
    sent.push({ path: url.pathname, form, cookie: headers.get("Cookie") });
    const p = url.pathname;
    if (p === "/api/v2/auth/login") return new Response(null, { status: 204, headers: { "set-cookie": "QBT_SID_8080=s1; path=/" } });
    if (headers.get("Cookie") !== "QBT_SID_8080=s1") return new Response("Forbidden", { status: 403 });
    if (p === "/api/v2/torrents/info") {
      const hashes = url.searchParams.get("hashes");
      const category = url.searchParams.get("category");
      const list = torrents.filter((x) => (!hashes || x.hash === hashes) && (category === null || x.category === category));
      return new Response(JSON.stringify(list), { headers: { "content-type": "application/json" } });
    }
    if (p === "/api/v2/torrents/add") return addAnswer();
    if (p === "/api/v2/torrents/delete") {
      torrents = torrents.filter((x) => x.hash !== form?.get("hashes"));
      return new Response(null, { status: 200 });
    }
    if (p === "/api/v2/app/version") return new Response("v5.0.0");
    throw new Error(`unexpected ${p}`);
  }) as typeof fetch;
});
afterEach(() => {
  globalThis.fetch = realFetch;
  vi.useRealTimers();
  _resetAllBreakers();
});

const qb = () => import("@/lib/arr/qbittorrent");

describe("qBittorrent client", () => {
  it("adds a torrent with its save path and category, and returns the id qBittorrent gives back", async () => {
    const { addTorrentFromUrl } = await qb();
    expect(await addTorrentFromUrl("magnet:?xt=urn:btih:new1", "/data/torrents/books", "lexarr")).toBe("new1");
    const add = sent.find((s) => s.path === "/api/v2/torrents/add")!;
    expect(Object.fromEntries(add.form!)).toEqual({ urls: "magnet:?xt=urn:btih:new1", savepath: "/data/torrents/books", category: "lexarr" });
    expect(add.cookie).toBe("QBT_SID_8080=s1");
  });

  it("finds the new torrent's hash from its category when qBittorrent only answers \"Ok.\"", async () => {
    vi.useFakeTimers();
    addAnswer = () => new Response("Ok.");
    const { addTorrentFromUrl } = await qb();
    const pending = addTorrentFromUrl("http://x/y.torrent", "/data/torrents", "lexarr");
    await vi.advanceTimersByTimeAsync(1600);
    expect(await pending).toBe("aaa");
  });

  it("refuses an add qBittorrent turned down", async () => {
    addAnswer = () => new Response(JSON.stringify({ success_count: 0, failure_count: 1 }));
    const { addTorrentFromUrl } = await qb();
    await expect(addTorrentFromUrl("magnet:?bad")).rejects.toThrow(/add failed/);
    addAnswer = () => new Response("Fails.");
    await expect(addTorrentFromUrl("magnet:?bad")).rejects.toThrow(/add failed/);
  });

  it("looks a torrent up by hash, and says when it's complete", async () => {
    const { getTorrentInfo, isTorrentComplete } = await qb();
    expect(await getTorrentInfo("aaa")).toEqual({
      name: "Book aaa",
      savePath: "/data/torrents/books",
      state: "downloading",
      progress: 0.4,
      size: 1000,
      hash: "aaa",
    });
    expect(await isTorrentComplete("aaa")).toBe(false);
    expect(await isTorrentComplete("bbb")).toBe(true); // seeding
    expect(await getTorrentInfo("zzz")).toBeNull();
    expect(await isTorrentComplete("zzz")).toBe(false);
  });

  it("counts a finished download as complete whatever its state", async () => {
    torrents.push(t("ddd", "queuedUP", 1));
    const { isTorrentComplete } = await qb();
    expect(await isTorrentComplete("ddd")).toBe(true);
  });

  it("lists by category, and everything", async () => {
    const { getTorrentsByCategory, getAllTorrents } = await qb();
    expect((await getTorrentsByCategory("lexarr")).map((x) => x.hash)).toEqual(["aaa", "bbb"]);
    expect((await getAllTorrents()).map((x) => x.hash)).toEqual(["aaa", "bbb", "ccc"]);
  });

  it("deletes a torrent, files too when asked", async () => {
    const { deleteTorrent } = await qb();
    await deleteTorrent("aaa", true);
    const del = sent.find((s) => s.path === "/api/v2/torrents/delete")!;
    expect(Object.fromEntries(del.form!)).toEqual({ hashes: "aaa", deleteFiles: "true" });
    expect(torrents.map((x) => x.hash)).toEqual(["bbb", "ccc"]);
  });

  it("stays quiet when qBittorrent is down: empty lists, no torrent, unhealthy", async () => {
    down = true;
    const { getAllTorrents, getTorrentsByCategory, getTorrentByHash, health } = await qb();
    expect(await getAllTorrents()).toEqual([]);
    expect(await getTorrentsByCategory("lexarr")).toEqual([]);
    expect(await getTorrentByHash("aaa")).toBeNull();
    expect(await health()).toBe(false);
  });

  it("is healthy when it signs in and answers", async () => {
    const { health } = await qb();
    expect(await health()).toBe(true);
  });
});
