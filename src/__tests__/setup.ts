import "@testing-library/jest-dom/vitest";

// A typical install uses all three *arr apps. Radarr, Sonarr and Lidarr are
// each optional (src/lib/arr/configured.ts), and an app without an API key
// is never called, so tests that exercise them need the keys set. Tests of
// the optional behaviour delete them.
process.env.RADARR_API_KEY ??= "test-radarr-key";
process.env.SONARR_API_KEY ??= "test-sonarr-key";
process.env.LIDARR_API_KEY ??= "test-lidarr-key";
