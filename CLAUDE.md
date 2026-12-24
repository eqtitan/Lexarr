# Lexarr — Claude Code Context

## Project Overview
Lexarr is a unified media request portal (Next.js 16 / React 19 / TypeScript / Prisma SQLite) that lets users search and request movies, TV shows, music, and books. Requests route to Radarr, Sonarr, Lidarr, and LazyLibrarian on an Unraid media server at your-server-ip.

## Architecture
Counts are left out on purpose: they go stale. `find src/app/api -name route.ts`
lists the API routes, `find src -name "*.test.ts*"` the tests.
```
src/
├── app/                    # Next.js App Router
│   ├── api/                # Route handlers (thin; logic lives in lib/services)
│   │   ├── admin/          # Admin-only: activity, audit, dashboard, notifications, orphans, queue,
│   │   │                   #   readiness, requests, retry, services, settings, setup, stack-health,
│   │   │                   #   update-check, users, arr-breakers
│   │   ├── auth/           # NextAuth, register (rate limited), Plex pin flow
│   │   ├── webhooks/       # Radarr/Sonarr/Lidarr import webhooks → lib/status-checker/webhook.ts
│   │   ├── livez, healthz, version   # Probes (Docker health check, deploy.ps1, readiness)
│   │   └── config, search, detail, discover, releases, library-status, quality-profiles,
│   │       music-preview, notifications, request, requests, status
│   ├── admin/              # Admin pages: dashboard, settings, users, audit, readiness
│   ├── setup/              # First-run setup guide (first admin)
│   ├── setup-needed/       # Shown while required env vars are missing (src/proxy.ts)
│   ├── login/, requests/   # Sign-in page; the user's requests (with Jellyfin deep links)
│   └── page.tsx            # Home: search, discover feed, request
├── components/             # Nav, SearchBar, MediaCard, DetailPanel, Toast, NotificationBell,
│                           #   ErrorBoundary, ReleasesFeed; admin/, dashboard/, setup/ subfolders
├── lib/
│   ├── arr/                # *arr clients (radarr, sonarr, lidarr, lazylibrarian, prowlarr,
│   │                       #   qbittorrent, nzbget, bazarr, jellyfin), router, media-state,
│   │                       #   circuit-breaker, urls, queue-pages, orphans
│   ├── auth/               # NextAuth config, Plex and Jellyfin sign-in
│   ├── dashboard/          # Analytics, service health, warnings
│   ├── search/             # TMDB, MusicBrainz, OpenLibrary (+ Google Books covers), Last.fm
│   ├── services/           # Business logic: request, admin, retry, users, discover, library-status
│   ├── status-checker/     # Background polling and webhook-triggered status updates:
│   │                       #   index.ts (one cycle), poll.ts, escalation.ts (Tiers A-D),
│   │                       #   late-arrivals.ts, webhook.ts, shared.ts
│   ├── dead-downloads.ts   # Removes dead *arr downloads (issue 28)
│   ├── env.ts              # Zod env validation (`env()`, `envIssues()`)
│   ├── readiness.ts, health.ts, health-alerts.ts   # Readiness report and alerts
│   ├── pipeline-rules.ts   # Shared thresholds for the escalation tiers and dashboard
│   ├── request-transition.ts # Status writes guarded on the status they read
│   ├── cache.ts, persistent-cache.ts, rate-limit.ts, login-lockout.ts
│   ├── csp.ts, hsts.ts, public-origin.ts, trusted-proxy.ts, webhook-auth.ts
│   ├── db.ts               # Prisma 7 client: better-sqlite3 adapter, dates stored as
│   │                       #   unixepoch-ms like Prisma 5; the CLI's URL is in prisma.config.ts
│   ├── notifications.ts, audit.ts, log.ts, settings.ts, setup.ts
│   └── update-check.ts, version.ts, build-info.ts
├── proxy.ts                # Per-request CSP + setup-needed redirect (Next.js middleware)
├── types/                  # index.ts, external-apis.ts, dashboard.ts, next-auth.d.ts
├── __tests__/              # Vitest: unit and route tests at the top level, api/ route tests,
│                           #   db/ real-SQLite tests (helpers/test-db.ts), helpers/
└── instrumentation.ts      # Starts background status polling (60s, backs off after failures)
e2e/                        # Playwright smoke against a stub *arr/TMDB server (stub-server.mjs)
```

## Key Commands
```bash
npm run dev          # Start dev server with Turbopack
npm run build        # Build for production (prisma generate + next build)
npm run test         # Run vitest test suite
npm run build && npm run e2e  # Playwright end-to-end smoke (see README "Tests")
npm run test:watch   # Run tests in watch mode
npm run test:coverage # Run tests with coverage (@vitest/coverage-istanbul; read coverage/coverage-summary.json)
npm run lint         # Run ESLint
npx tsc --noEmit     # Type check
```

## Quality Gates
- Type errors, lint errors and lint warnings: 0 (CI enforces all three)
- Tests: vitest unit/route tests plus a Playwright end-to-end smoke; CI runs both
- Vitest runs in Node by default. Component tests (`*.test.tsx`) start with
  `// @vitest-environment jsdom`; a new one without it fails with "document is not defined"
- Pre-commit hooks: husky + lint-staged (auto lint + related tests)

## Key Features
- **Library availability detection**: Search results show "In Library" / "Monitored" / "Requested" badges via POST /api/library-status (checks Radarr, Sonarr, Lidarr in parallel; music singles/EPs check release-group level, not artist)
- **Music singles support**: MusicBrainz search accepts `releaseType` filter (album/single/ep). Singles/EPs route to a narrow Lidarr flow — artist is added `monitored: false`, only the requested release-group is monitored, targeted `AlbumSearch` is triggered. Implemented in `lidarr.addSingleReleaseGroup()`. `releaseType` is stored on the Request record so admin manual-approves preserve the narrow-monitor intent.
- **Quality profile picker**: Movie/TV requests include a quality profile dropdown (fetched from Radarr/Sonarr)
- **Jellyfin deep linking**: "Watch" button on available items links to Jellyfin search
- **User notifications**: Bell icon shows recently available content (polls every 60s)
- **Google Books fallback**: Book covers sourced from Google Books API when OpenLibrary lacks covers
- **Error boundaries**: Graceful error handling wrapping all pages
- **Admin dashboard tabs**: Overview (KPIs + Indexer Performance), Approvals (badge count), Pipeline (active + recent, badge), Analytics (requests, fulfillment, top requesters), Warnings (tab turns red when critical). Indexer stats pulled from Prowlarr's `/api/v1/indexerstats` — Radarr/Sonarr/Lidarr v6 dropped the equivalent endpoint.

## Security Hardening (completed 2026-04-11)
- Webhook token validation: rejects when secret undefined (`!SECRET || token !== SECRET`)
- Registration gate: blocks signups when admin exists (unless `REGISTRATION_OPEN=true`)
- Input validation on all POST routes (mediaType, title, externalId, year, posterUrl)
- Detail route ID format validation per media type (numeric/UUID/OpenLibrary format)
- Rate limiting on search (30/min), request (10/min), and auth (5/min) endpoints
- Session type safety: proper NextAuth type declarations, no `as any` casts
- Background status checker has circuit breaker (backs off after 10 failures)
- Zod-based startup env validation fails fast on missing/malformed vars

## Deployment
- **How:** `deploy.ps1` is the one release path. Always rehearse first:
  ```powershell
  .\deploy.ps1 -Rehearse                   # finds the Unraid host itself (or add -UnraidHost <host>); port 5059, copy of live DB, dummy keys, notifications off
  # To keep a rehearsal container for testing before the release (never named lexarr or lexarr-*):
  .\deploy.ps1 -Rehearse -RehearseName TEST4LexArr -KeepRehearsal
  # sign-in works at http://<host>:5059; the real deploy removes it
  .\deploy.ps1                                # the real deploy
  ```
  A kept rehearsal holds its port: another rehearsal on that port is refused
  with the command to remove it (or use `-RehearsePort`). With no live
  install yet, the rehearsal runs against an empty DB, as a fresh install
  would.
  It refuses to deploy unless HEAD is `master`, pushed, and green in CI
  (`-Force` overrides, emergencies only). Before stopping anything it looks
  for the existing install: `lexarr` is updated in place, or with none
  Lexarr is installed fresh as `lexarr` (never a rehearsal name). It refuses
  if a Lexarr container exists under another name, another container holds
  port 5056, the existing `lexarr` keeps its data outside `lexarr-data`, or
  (fresh install) `/mnt/user/appdata/lexarr/.env` is missing; it creates the
  `arrnet` network if needed. It stops the old container, backs
  up the DB (`lexarr-backups/pre-deploy-lexarr-<sha>-<time>.db`, newest 5
  kept), starts the new image, and waits up to 90s for `/api/livez` plus
  healthz's DB check (an unreachable *arr only warns). On failure it rolls
  back, and **restores the backup if the new image had migrated the
  schema**. Once the release is healthy it removes every rehearsal
  container (kept ones such as TEST4LexArr too) and its `/tmp` DB copy.
  Server-side steps live in `scripts/deploy-remote.sh`.
- **Container:** `lexarr` on Unraid (port 5056), image
  `lexarr:v<package.json version>-<sha>`; `lexarr:v<version>` and
  `lexarr:latest` point at whatever is live. Each production deploy pushes a
  git tag `deployed/<yyyymmdd-hhmm>-<sha>`. When building by hand, keep the
  `package.json` version in the tag, never an arbitrary counter.
- **Volume:** `lexarr-data:/app/data` (SQLite DB)
- **DB migrations:** `prisma migrate deploy` (runs on container start)
- **Build:** must pass `GIT_SHA` and `BUILD_TIME` build args so
  `/api/version` reports real provenance instead of `"unknown"`:
  ```bash
  docker build \
    --build-arg GIT_SHA=$(git rev-parse --short HEAD) \
    --build-arg BUILD_TIME=$(date -u +%Y-%m-%dT%H:%M:%SZ) \
    -t lexarr:$(node -p "require('./package.json').version") .
  ```
  from `/mnt/user/appdata/lexarr/`. If these args are omitted the build
  still succeeds — `src/lib/build-info.ts` falls back to `"unknown"` for
  both fields rather than failing.
- **Version metadata:** `GET /api/version` returns `{ version, gitSha,
  buildTime }` for the running container — use it to confirm what's
  actually deployed without SSHing in and reading image tags.
- **Deploy log:** keep a record of every production deploy (date, version,
  git SHA, notes) outside this repo, using the same version/SHA baked into
  the image. Applies whether the deploy is run by a human or an agent.
- **GitHub:** github.com/eqtitan/Lexarr

## Service Layer Pattern
API routes are thin HTTP handlers. Business logic lives in `src/lib/services/`:
- `request.ts` — createRequest() returns discriminated union `{ ok, status, error?, request? }`
- `admin.ts` — approveRequest(), denyRequest(), listPendingRequests()
- Shared helper: `sendToArrAndUpdateStatus()` (used by both request creation and admin approval)

## Environment Variables
Only `NEXTAUTH_SECRET` is required to start (plus `LEXARR_WEBHOOK_SECRET` for
webhooks). `ARR_HOST`, `TMDB_API_KEY`, the *arr keys and URLs, and
`JELLYFIN_URL` (`APP_SETTINGS` in `src/lib/env.ts`) can be in `.env` or saved
in the app (`src/lib/app-settings.ts`, keys encrypted by `src/lib/secret-box.ts`).
`env()` merges them, `.env` winning; always read them through `env()`.
Each *arr app is optional; gate any call to one with `arrConfigured()` /
`mediaTypeAvailable()` from `@/lib/arr/configured`. Addresses come from
`serviceUrls` (`@/lib/arr/urls`): `RADARR_URL` etc., else `ARR_HOST:<port>`.

## Conventions
- Use typed imports from `@/types/external-apis` for all external API responses
- Use `session?.user?.role` (never `as any`) — types are extended in `next-auth.d.ts`
- Use `err: unknown` with `instanceof Error` checks (never `err: any`)
- Route handlers should be thin — delegate to `@/lib/services/` for business logic
- Rate limit all public-facing endpoints using `@/lib/rate-limit`
- Log admin actions via `logAudit()` from `@/lib/audit`
- Fire-and-forget notifications via `notify()` from `@/lib/notifications`
- Use Zod `env` object from `@/lib/env` for validated env access
- Cached arr library lookups via `sonarr.getAllSeriesCached()`, `lidarr.getAllArtistsCached()`

## Owner approval and reporting

Do anything that can be undone. Ask the owner before anything that can't. Where another rule in this repository already
allows a step without asking, that rule wins.

- **No need to ask:** reading, planning, testing, writing code on your own branch, and opening or updating a draft pull
  request.
- **Ask first:** merging, releases and deployments, changes to live servers, money, new accounts and installing system
  software, art direction and game balance, security fixes (before they appear in public), deleting anything you didn't
  make, messages to other people, and overnight work.
- **How to ask:** one decision at a time, in plain language, with options and your recommended pick.
- **Where to report:** when a pull request needs the owner, add a `## Waiting on owner` heading to its description, with
  one line per decision and your pick first. Remove a line once it is answered. The owner's daily check reads that
  heading.
