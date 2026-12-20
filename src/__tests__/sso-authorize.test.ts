/**
 * The Plex and Jellyfin NextAuth providers enforce their rules server-side,
 * so calling the sign-in endpoint directly can't get around the login page.
 * (Plex's rules themselves: db/plex-signin.db.test.ts.)
 */
import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";

type Authorize = (credentials: Record<string, unknown>) => Promise<unknown>;
const providers: Record<string, Authorize> = {};

vi.mock("next-auth", () => ({
  default: (config: { providers: { id: string; authorize: Authorize }[] }) => {
    for (const p of config.providers) providers[p.id] = p.authorize;
    return { handlers: {}, auth: vi.fn(), signIn: vi.fn(), signOut: vi.fn() };
  },
}));
vi.mock("next-auth/providers/credentials", () => ({ default: (opts: unknown) => opts }));
vi.mock("@/lib/db", () => ({ prisma: { user: { findUnique: vi.fn() } } }));
vi.mock("@/lib/login-lockout", () => ({
  isLockedOut: vi.fn().mockResolvedValue(false),
  recordFailure: vi.fn(),
  clearFailures: vi.fn(),
}));
vi.mock("@/lib/auth/jellyfin", () => ({ authenticateJellyfin: vi.fn(), isJellyfinEnabled: vi.fn() }));
vi.mock("@/lib/auth/plex-signin", () => ({ authorizePlex: vi.fn() }));
vi.mock("@/lib/auth/sso-user", () => ({ upsertSsoUser: vi.fn() }));

const user = { id: "u1", name: "bob", email: null, avatar: null, sessionVersion: 0 };

beforeAll(async () => {
  await import("@/lib/auth/config");
});
beforeEach(() => vi.clearAllMocks());

describe("jellyfin provider", () => {
  it("refuses when AUTH_JELLYFIN_ENABLED=false, without asking Jellyfin", async () => {
    const jf = await import("@/lib/auth/jellyfin");
    vi.mocked(jf.isJellyfinEnabled).mockReturnValue(false);
    expect(await providers.jellyfin({ username: "bob", password: "pw" })).toBeNull();
    expect(jf.authenticateJellyfin).not.toHaveBeenCalled();
  });

  it("signs in when enabled", async () => {
    const jf = await import("@/lib/auth/jellyfin");
    const { upsertSsoUser } = await import("@/lib/auth/sso-user");
    vi.mocked(jf.isJellyfinEnabled).mockReturnValue(true);
    vi.mocked(jf.authenticateJellyfin).mockResolvedValue({ jellyfinId: "jf-1", name: "bob", accessToken: "t", avatar: undefined });
    vi.mocked(upsertSsoUser).mockResolvedValue(user as never);
    expect(await providers.jellyfin({ username: "bob", password: "pw" })).toMatchObject({ id: "u1" });
    expect(upsertSsoUser).toHaveBeenCalledWith("jellyfin", expect.objectContaining({ externalId: "jf-1", name: "bob" }));
  });

  it("returns null instead of throwing when saving the user fails", async () => {
    const jf = await import("@/lib/auth/jellyfin");
    const { upsertSsoUser } = await import("@/lib/auth/sso-user");
    vi.mocked(jf.isJellyfinEnabled).mockReturnValue(true);
    vi.mocked(jf.authenticateJellyfin).mockResolvedValue({ jellyfinId: "jf-1", name: "bob", accessToken: "t", avatar: undefined });
    vi.mocked(upsertSsoUser).mockRejectedValue(new Error("db down"));
    expect(await providers.jellyfin({ username: "bob", password: "pw" })).toBeNull();
  });
});

describe("plex provider", () => {
  it("signs in whoever authorizePlex accepts", async () => {
    const { authorizePlex } = await import("@/lib/auth/plex-signin");
    vi.mocked(authorizePlex).mockResolvedValue(user as never);
    expect(await providers.plex({ plexToken: "tok" })).toMatchObject({ id: "u1" });
    expect(authorizePlex).toHaveBeenCalledWith("tok");
  });

  it("refuses when authorizePlex says no", async () => {
    const { authorizePlex } = await import("@/lib/auth/plex-signin");
    vi.mocked(authorizePlex).mockResolvedValue(null);
    expect(await providers.plex({ plexToken: "tok" })).toBeNull();
  });

  it("refuses, without throwing, when plex.tv errors", async () => {
    const { authorizePlex } = await import("@/lib/auth/plex-signin");
    vi.mocked(authorizePlex).mockRejectedValue(new Error("503"));
    expect(await providers.plex({ plexToken: "tok" })).toBeNull();
  });

  it("ignores a call with no token", async () => {
    const { authorizePlex } = await import("@/lib/auth/plex-signin");
    expect(await providers.plex({})).toBeNull();
    expect(authorizePlex).not.toHaveBeenCalled();
  });
});
