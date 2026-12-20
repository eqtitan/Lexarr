/**
 * The Plex and Jellyfin NextAuth providers enforce their switches and the
 * Plex server-membership check server-side, so calling the sign-in
 * endpoint directly can't get around the login page.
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
vi.mock("@/lib/auth/plex", () => ({ getPlexUser: vi.fn(), hasPlexServerAccess: vi.fn(), isPlexEnabled: vi.fn() }));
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
  beforeEach(async () => {
    const plex = await import("@/lib/auth/plex");
    vi.mocked(plex.isPlexEnabled).mockReturnValue(true);
    vi.mocked(plex.getPlexUser).mockResolvedValue({ plexId: "42", name: "stranger", email: "s@example.com", avatar: undefined } as never);
  });

  it("refuses a Plex account that has no access to the configured server", async () => {
    const plex = await import("@/lib/auth/plex");
    const { upsertSsoUser } = await import("@/lib/auth/sso-user");
    vi.mocked(plex.hasPlexServerAccess).mockResolvedValue(false);
    expect(await providers.plex({ plexToken: "tok" })).toBeNull();
    expect(upsertSsoUser).not.toHaveBeenCalled();
  });

  it("refuses when plex.tv can't confirm access", async () => {
    const plex = await import("@/lib/auth/plex");
    const { upsertSsoUser } = await import("@/lib/auth/sso-user");
    vi.mocked(plex.hasPlexServerAccess).mockRejectedValue(new Error("503"));
    expect(await providers.plex({ plexToken: "tok" })).toBeNull();
    expect(upsertSsoUser).not.toHaveBeenCalled();
  });

  it("signs in a member of the server", async () => {
    const plex = await import("@/lib/auth/plex");
    const { upsertSsoUser } = await import("@/lib/auth/sso-user");
    vi.mocked(plex.hasPlexServerAccess).mockResolvedValue(true);
    vi.mocked(upsertSsoUser).mockResolvedValue(user as never);
    expect(await providers.plex({ plexToken: "tok" })).toMatchObject({ id: "u1" });
    expect(upsertSsoUser).toHaveBeenCalledWith("plex", expect.objectContaining({ externalId: "42" }));
  });

  it("does nothing when Plex sign-in is off", async () => {
    const plex = await import("@/lib/auth/plex");
    vi.mocked(plex.isPlexEnabled).mockReturnValue(false);
    expect(await providers.plex({ plexToken: "tok" })).toBeNull();
    expect(plex.getPlexUser).not.toHaveBeenCalled();
  });
});
