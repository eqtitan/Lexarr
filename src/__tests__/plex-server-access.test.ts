/**
 * Plex sign-in is limited to people who own or were shared the operator's
 * Plex server (PLEX_SERVER_ID). A plex.tv token alone only proves someone
 * has *a* Plex account, which anyone can make.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { hasPlexServerAccess, isPlexEnabled, plexNeedsServerId, plexServerIds } from "@/lib/auth/plex";

const saved = { ...process.env };
const fetchMock = vi.fn();

beforeEach(() => {
  delete process.env.AUTH_PLEX_ENABLED;
  delete process.env.PLEX_SERVER_ID;
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  process.env = { ...saved };
  vi.unstubAllGlobals();
});

function resources(body: unknown, ok = true, status = 200) {
  fetchMock.mockResolvedValue({ ok, status, json: async () => body });
}

describe("isPlexEnabled", () => {
  it("is off by default", () => {
    expect(isPlexEnabled()).toBe(false);
    expect(plexNeedsServerId()).toBe(false);
  });

  it("stays off when AUTH_PLEX_ENABLED is on but no server is named", () => {
    process.env.AUTH_PLEX_ENABLED = "true";
    expect(isPlexEnabled()).toBe(false);
    expect(plexNeedsServerId()).toBe(true);
  });

  it("is on with both AUTH_PLEX_ENABLED and PLEX_SERVER_ID", () => {
    process.env.AUTH_PLEX_ENABLED = "true";
    process.env.PLEX_SERVER_ID = "abc123";
    expect(isPlexEnabled()).toBe(true);
    expect(plexNeedsServerId()).toBe(false);
  });

  it("reads a comma-separated server list", () => {
    process.env.PLEX_SERVER_ID = " abc , def ,";
    expect(plexServerIds()).toEqual(["abc", "def"]);
  });
});

describe("hasPlexServerAccess", () => {
  beforeEach(() => {
    process.env.AUTH_PLEX_ENABLED = "true";
    process.env.PLEX_SERVER_ID = "my-server";
  });

  it("allows an account that can reach the server (owned or shared)", async () => {
    resources([
      { clientIdentifier: "someone-elses", provides: "server" },
      { clientIdentifier: "my-server", provides: "server", owned: false },
    ]);
    await expect(hasPlexServerAccess("tok")).resolves.toBe(true);
    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toContain("plex.tv/api/v2/resources");
    expect(init.headers["X-Plex-Token"]).toBe("tok");
  });

  it("refuses an account with no access to the server", async () => {
    resources([{ clientIdentifier: "someone-elses", provides: "server" }]);
    await expect(hasPlexServerAccess("tok")).resolves.toBe(false);
  });

  it("refuses an account with no servers at all", async () => {
    resources([]);
    await expect(hasPlexServerAccess("tok")).resolves.toBe(false);
  });

  it("matches any server in the list", async () => {
    process.env.PLEX_SERVER_ID = "first,second";
    resources([{ clientIdentifier: "second" }]);
    await expect(hasPlexServerAccess("tok")).resolves.toBe(true);
  });

  it("throws (so sign-in is refused) when plex.tv errors", async () => {
    resources(null, false, 503);
    await expect(hasPlexServerAccess("tok")).rejects.toThrow(/503/);
  });

  it("throws on an unexpected response shape", async () => {
    resources({ error: "nope" });
    await expect(hasPlexServerAccess("tok")).rejects.toThrow();
  });

  it("never asks plex.tv when no server is configured", async () => {
    delete process.env.PLEX_SERVER_ID;
    await expect(hasPlexServerAccess("tok")).resolves.toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
