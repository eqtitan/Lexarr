/**
 * Smoke test of the core Lexarr flow, end to end, through the real UI:
 * a user searches and requests a movie, an admin approves it, Radarr (the
 * stub) receives it, and once the download "finishes" the request shows
 * as available. See e2e/stub-server.mjs and e2e/seed.mjs.
 */
import { test, expect, type Page } from "@playwright/test";

const RADARR = "http://127.0.0.1:7878";
const DUNE_TMDB_ID = 438631;

// The Content-Security-Policy is enforced (next.config.ts): a blocked load
// is logged to the console ("violates the following Content Security
// Policy directive"), and any such message fails the run.
const cspViolations: string[] = [];
function watchCsp(page: Page) {
  page.on("console", (msg) => {
    const text = msg.text();
    if (/Content Security Policy|Content-Security-Policy|\[Report Only\]/i.test(text)) {
      cspViolations.push(text);
    }
  });
}

async function login(page: Page, name: string, password: string) {
  await page.goto("/login");
  await page.getByPlaceholder("Username").fill(name);
  await page.getByPlaceholder("Password").fill(password);
  await page.locator('button[type="submit"]').click();
  await page.waitForURL((url) => url.pathname === "/");
}

// Testers read the version (and build id) off the top bar to say which
// build they have, so it has to show on a phone too, for users and admins,
// without making the bar wider than the screen. Checked on pages that are
// already signed in: sign-in is rate limited.
async function expectVersionOnPhone(page: Page) {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  const version = page.getByTestId("nav-version");
  await expect(version).toBeVisible();
  await expect(version).toHaveText(/^v\d+\.\d+\.\d+( · [0-9a-f]{7})?/);
  const box = await version.boundingBox();
  expect(box && box.x + box.width).toBeLessThanOrEqual(390);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
}

test("request → approve → sent to Radarr → available", async ({ browser, request }) => {
  // ── A regular user searches and requests a movie ──────────────────
  const userCtx = await browser.newContext();
  const user = await userCtx.newPage();
  watchCsp(user);
  await login(user, "alice", "alice-pass-123");

  await user.getByRole("button", { name: "Movies", exact: true }).click();
  await user.getByPlaceholder("Search movies, TV shows, music, books...").fill("Dune");
  await expect(user.getByRole("heading", { name: /^Dune/ })).toBeVisible();
  await user.getByRole("button", { name: "Request", exact: true }).first().click();
  await expect(user.getByRole("button", { name: "Requested ✓" })).toBeVisible();

  // Not auto-approved: nothing reaches Radarr yet.
  expect((await (await request.get(`${RADARR}/__e2e/state`)).json()).movies).toHaveLength(0);

  // ── An admin approves it from the dashboard ───────────────────────
  const adminCtx = await browser.newContext();
  const admin = await adminCtx.newPage();
  watchCsp(admin);
  await login(admin, "e2e-admin", "admin-pass-123");
  await admin.goto("/admin/dashboard");
  await admin.getByRole("tab", { name: /Approvals/ }).click();
  await admin.getByRole("button", { name: "Approve", exact: true }).click();
  await admin.getByRole("button", { name: "Confirm", exact: true }).click();

  await expect
    .poll(async () => (await (await request.get(`${RADARR}/__e2e/state`)).json()).movies)
    .toEqual([expect.objectContaining({ tmdbId: DUNE_TMDB_ID, hasFile: false })]);

  // ── The download finishes; the next status check marks it available ─
  await request.post(`${RADARR}/__e2e/import?tmdbId=${DUNE_TMDB_ID}`);
  const check = await admin.request.post("/api/status");
  expect(check.ok()).toBe(true);

  const mine = await (await user.request.get("/api/requests")).json();
  expect(mine.requests).toEqual([
    expect.objectContaining({ title: "Dune", status: "available" }),
  ]);
  await user.goto("/requests");
  await expect(user.getByText("Ready", { exact: true })).toHaveCount(1);

  // ── The admin's Activity tab (dashboard notification inbox) shows it ─
  await admin.goto("/admin/dashboard");
  await admin.getByRole("tab", { name: /Activity/ }).click();
  await expect(admin.getByText("New request", { exact: true })).toBeVisible();
  await expect(admin.getByText("Now available", { exact: true })).toBeVisible();
  await expect(admin.getByText(/Dune/).first()).toBeVisible();
  await admin.getByRole("button", { name: "Problems", exact: true }).click();
  await expect(admin.getByText("Nothing here for this filter.")).toBeVisible();

  expect(cspViolations).toEqual([]);

  // Scripts need the per-request nonce: no 'unsafe-inline', a fresh nonce
  // on every page load, and Next.js's own scripts carry it.
  const csp = async () => (await request.get("/login")).headers()["content-security-policy"] ?? "";
  const [a, b] = [await csp(), await csp()];
  const scriptSrc = a.split(";").find((d) => d.trim().startsWith("script-src")) ?? "";
  expect(scriptSrc).toMatch(/'nonce-[A-Za-z0-9+/=]{16,}'/);
  expect(scriptSrc).not.toContain("'unsafe-inline'");
  expect(a).not.toBe(b);
  const html = await (await request.get("/login")).text();
  expect(html).toMatch(/<script[^>]+nonce="[^"]+"/);

  await expectVersionOnPhone(user);
  await expectVersionOnPhone(admin);

  await userCtx.close();
  await adminCtx.close();
});

test("health endpoints: liveness up, readiness sees the stub *arr apps", async ({ request }) => {
  expect((await request.get("/api/livez")).status()).toBe(200);
  const ready = await request.get("/api/healthz");
  expect(ready.status()).toBe(200);
  expect((await ready.json()).ok).toBe(true);
});

test("category chips filter the home page feed", async ({ page }) => {
  await login(page, "alice", "alice-pass-123");
  await expect(page.getByText("Stub New Movie")).toBeVisible();
  await expect(page.getByText("Stub New Show")).toBeVisible();

  await page.getByRole("button", { name: "Movies", exact: true }).click();
  await expect(page.getByText("Stub New Movie")).toBeVisible();
  await expect(page.getByText("Stub New Show")).toHaveCount(0);

  await page.getByRole("button", { name: "TV", exact: true }).click();
  await expect(page.getByText("Stub New Show")).toBeVisible();
  await expect(page.getByText("Stub New Movie")).toHaveCount(0);

  await page.getByRole("button", { name: "Music", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Popular new albums" })).toBeVisible();
  await expect(page.getByText("Stub Chart Album")).toBeVisible();
  await expect(page.getByText("Stub New Movie")).toHaveCount(0);

  await page.getByRole("button", { name: "Books", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Trending books" })).toBeVisible();
  await expect(page.getByText("Stub Trending Book")).toBeVisible();

  await page.getByRole("button", { name: "All", exact: true }).click();
  await expect(page.getByText("Stub New Movie")).toBeVisible();
  await expect(page.getByText("Stub New Show")).toBeVisible();
});

test("sign-in URLs come from the public-address allowlist, not the Host header", async ({ request, baseURL }) => {
  // playwright.config.ts lists http://localhost:<port> as the public address.
  const allowed = `http://localhost:${new URL(baseURL!).port}`;
  const callbacks = async (headers?: Record<string, string>) =>
    Object.values((await (await request.get("/api/auth/providers", { headers })).json()) as Record<string, { callbackUrl: string }>)
      .map((p) => new URL(p.callbackUrl).origin);
  expect(new Set(await callbacks())).toEqual(new Set([allowed]));
  // A forged Host (or forwarded host from a non-proxy) can't point sign-in elsewhere.
  expect(new Set(await callbacks({ host: "evil.example", "x-forwarded-host": "evil.example", "x-forwarded-proto": "https" }))).toEqual(
    new Set([allowed]),
  );
});

