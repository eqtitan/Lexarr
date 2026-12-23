/**
 * Jellyfin sign-in: a Jellyfin that doesn't answer must not read as a wrong
 * password (the login page said "Invalid Jellyfin credentials" either way)
 * and must not count towards the account lockout.
 */
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from "vitest";

type Authorize = (c: Record<string, unknown>) => Promise<unknown>;
let providers: { id: string; authorize: Authorize }[] = [];

class FakeCredentialsSignin extends Error {
  code = "credentials";
}
vi.mock("next-auth", () => ({
  default: (config: { providers: { id: string; authorize: Authorize }[] }) => {
    providers = config.providers;
    return { handlers: {}, auth: vi.fn(), signIn: vi.fn(), signOut: vi.fn() };
  },
  CredentialsSignin: FakeCredentialsSignin,
}));
vi.mock("next-auth/providers/credentials", () => ({ default: (opts: unknown) => opts }));
vi.mock("@/lib/db", () => ({ prisma: { user: { findUnique: vi.fn() }, $transaction: vi.fn() } }));
vi.mock("@/lib/auth/plex", () => ({ getPlexUser: vi.fn(), isPlexEnabled: vi.fn() }));
const lockout = vi.hoisted(() => ({
  isLockedOut: vi.fn().mockResolvedValue(false),
  recordFailure: vi.fn(),
  clearFailures: vi.fn(),
}));
vi.mock("@/lib/login-lockout", () => lockout);

beforeAll(async () => {
  await import("@/lib/auth/config");
});
beforeEach(() => {
  vi.clearAllMocks();
  lockout.isLockedOut.mockResolvedValue(false);
});
afterEach(() => vi.unstubAllGlobals());

const jellyfin = () => providers.find((p) => p.id === "jellyfin")!;

describe("authenticateJellyfin", () => {
  it("returns null for a wrong name or password", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("", { status: 401 })));
    const { authenticateJellyfin } = await import("@/lib/auth/jellyfin");
    expect(await authenticateJellyfin("bob", "nope")).toBeNull();
  });

  it("throws JellyfinUnreachableError when Jellyfin doesn't answer or errors", async () => {
    const { authenticateJellyfin, JellyfinUnreachableError } = await import("@/lib/auth/jellyfin");
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("fetch failed")));
    await expect(authenticateJellyfin("bob", "pw")).rejects.toBeInstanceOf(JellyfinUnreachableError);
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("", { status: 503 })));
    await expect(authenticateJellyfin("bob", "pw")).rejects.toBeInstanceOf(JellyfinUnreachableError);
  });
});

describe("Jellyfin provider", () => {
  it("signals jellyfin_unreachable and leaves the lockout alone when Jellyfin is down", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("fetch failed")));
    const err = await jellyfin().authorize({ username: "bob", password: "pw" }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(FakeCredentialsSignin);
    expect((err as { code: string }).code).toBe("jellyfin_unreachable");
    expect(lockout.recordFailure).not.toHaveBeenCalled();
  });

  it("signals jellyfin_rejected, not a wrong password, when Jellyfin turns the request down", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("", { status: 400 })));
    const err = await jellyfin().authorize({ username: "bob", password: "pw" }).catch((e: unknown) => e);
    expect((err as { code: string }).code).toBe("jellyfin_rejected");
    expect(lockout.recordFailure).not.toHaveBeenCalled();
  });

  it("counts a wrong password as a failure, as before", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("", { status: 401 })));
    expect(await jellyfin().authorize({ username: "bob", password: "nope" })).toBeNull();
    expect(lockout.recordFailure).toHaveBeenCalledWith("jf:bob");
  });
});
