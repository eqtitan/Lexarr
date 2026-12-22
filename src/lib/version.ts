import pkg from "../../package.json";

/**
 * The current app version, sourced from package.json at build time.
 * Bumped in a release PR (see .changelog-rules.md).
 */
export const APP_VERSION: string = pkg.version;

/**
 * Short git commit of this build (7 characters), or "" when the build had
 * no GIT_SHA (npm run dev). Inlined by next.config.ts at build time, so it
 * works in client components too.
 */
// Not env(): this is a build-time constant that also runs in the browser.
// eslint-disable-next-line no-restricted-syntax
export const BUILD_SHA: string = process.env.NEXT_PUBLIC_BUILD_SHA ?? "";

/** "v0.34.0 · 3e73487", or "v0.34.0" without a build id. */
export function versionLabel(): string {
  return BUILD_SHA ? `v${APP_VERSION} · ${BUILD_SHA}` : `v${APP_VERSION}`;
}

export type ReleaseChannel = "alpha" | "beta" | "rc" | "stable";

/**
 * Derive the release channel from a SemVer string.
 *
 *   0.x.y           → "beta"   (pre-1.0)
 *   x.y.z-alpha.N   → "alpha"
 *   x.y.z-rc.N      → "rc"
 *   x.y.z           → "stable" (1.0.0 and up with no pre-release tag)
 *
 * Derivation happens at runtime from {@link APP_VERSION} so bumping
 * package.json flips the channel automatically — no second field to
 * keep in sync.
 */
export function getChannel(v: string = APP_VERSION): ReleaseChannel {
  if (/-alpha(\b|\.)/.test(v)) return "alpha";
  if (/-rc(\b|\.)/.test(v)) return "rc";
  if (/^0\./.test(v)) return "beta";
  return "stable";
}
