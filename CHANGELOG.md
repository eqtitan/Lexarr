# Changelog

All notable changes to Lexarr are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

Lexarr is in the **pre-1.0** phase — APIs, schemas, and configuration may
change between minor versions. See the README roadmap for what 1.0.0 requires.

## [Unreleased]

### Fixed
- **Movies still in theaters are left alone until they're out at home.** Radarr was told it could grab a movie Lexarr added at any time, so it picked up mislabeled uploads of films that only exist in cinemas. Movies Lexarr adds from now on wait for their digital or disc release (or 90 days after cinemas when Radarr knows neither date). Movies already in Radarr keep their setting: change **Minimum Availability** to **Released** there.
- **A title that isn't found on release day is searched again daily for a week.** It was searched once when it came out, and after that only Radarr's, Sonarr's or Lidarr's own feed could find it. The week starts on release day, even if the title used up its daily searches earlier.
- **A home-release date announced late puts a movie back to waiting,** and it's searched again on that date.

## [0.35.0] — 2026-12-24

### Added
- **Link Jellyfin to the account you already have.** Under **Your account** (account menu), enter your Jellyfin name and password; after that, signing in on the Jellyfin tab opens that account, with its requests and role, instead of a new empty one. Never linked just because names match, and a Jellyfin login that already has its own Lexarr account is refused. The Jellyfin tab on the sign-in page says how to link.
- **Request only some seasons of a show.** A show with more than one season has a **Seasons** row in its details: the default is still the whole series, and **Choose seasons** picks seasons one by one. Sonarr then monitors and searches only those, and doesn't add seasons that come out later. My Requests shows "TV (Seasons 1–2)". A show Sonarr already has is left as the admin set it up.
- **Failed titles get a daily second look.** Once a day, for up to 7 days, Lexarr asks Radarr, Sonarr or Lidarr to run its own search again for a released title that failed, since their feeds only show new uploads. A title that isn't out yet waits instead of failing, and is handed to its app on release day. At most two of these searches a minute, and only for titles that failed in the last 30 days. Quiet (no notification per try), shown on the dashboard as "daily n/7", and switched off under Admin → Settings → Daily retry.
- **Shows TheTVDB doesn't list yet are looked up again daily,** for up to a month, instead of staying failed until someone requests them again. That's a lookup, not a search. Once TheTVDB lists the show, the request goes to Sonarr with the seasons it was made with.
- **Cancel your own request** from My Requests while it's waiting for approval, or if it failed before reaching an app. Admins see it in the audit log.
- **The bell says more:** besides "ready to watch", it tells you when a request wasn't approved, couldn't be found or got stuck, and each item opens the title in Jellyfin or the request in My Requests.
- **Watch works for albums and books too,** and matches titles with a bracketed suffix such as "(Deluxe Edition)". When two items match equally well, it falls back to a Jellyfin search rather than guessing.
- **Watch opens the title itself in Jellyfin,** not a Jellyfin search. Lexarr finds the item by its TMDB or MusicBrainz id, then by the TheTVDB or IMDb id, folder and title Sonarr or Radarr has for it (which helps with anime), or by an exact title and year, and falls back to a search when it can't. Works without changes; an optional Jellyfin API key (`JELLYFIN_API_KEY`, or Admin → Settings → Your apps) lets Lexarr look items up on servers that don't allow anonymous browsing.
- **The admin dashboard says when each request was last retried and last checked.** "Retried 7×" now reads "Retried 7× · last 5h ago", automatic attempts show their time too, and active, failed and stalled requests show "Checked 1m ago" (hover for the exact time and how often it's checked: every minute while active, every 6 hours for failed and stalled ones that might still turn up, or not at all). Failed and stalled checks are kept in memory, as before, so the stalled timer isn't disturbed.
- **Set up your apps in the browser.** The setup guide's Connections step (and Admin → Settings → Your apps) now has fields for the server address, the TMDB key, and each app's address and API key (Radarr, Sonarr, Lidarr, LazyLibrarian, Prowlarr, Jellyfin), with a **Test** button per app that says plainly what worked or what didn't. Changes apply without a restart. API keys are stored encrypted with a key derived from `NEXTAUTH_SECRET` and are never shown again, only their last 4 characters. **A value in `.env` always wins** and shows read-only, so installs configured through `.env` work exactly as before.
- A new install now needs only `NEXTAUTH_SECRET` to start; the first admin adds the rest in the setup guide. A missing `ARR_HOST`, TMDB key or *arr key no longer sends everyone to the "setup needed" page (a malformed value in `.env` still does). `.env.example` now leaves `ARR_HOST` empty instead of a placeholder address.
- **Radarr, Sonarr and Lidarr are each optional.** Lexarr starts with any one of `RADARR_API_KEY`, `SONARR_API_KEY` or `LIDARR_API_KEY` (the Quick Start always said one was enough, but all three were required). A media type whose app isn't set up isn't offered: its search chip, search results and home-page section are hidden, a request for it is refused with a clear message, and the app is left off the dashboard, readiness and health checks instead of showing as down. The setup guide asks for the apps you use.
- **Each app can have its own address:** `RADARR_URL`, `SONARR_URL`, `LIDARR_URL`, `PROWLARR_URL` and `LAZYLIBRARIAN_URL`, for an app on another machine or port, a Docker container name (`http://radarr:7878`) or a path behind a reverse proxy (`https://media.lan/sonarr`). Unset, an app is still reached at `ARR_HOST` on its standard port.
- **Add Lexarr to your phone's home screen.** Lexarr now has a web app manifest and home-screen icons, so "Add to Home Screen" opens it full-screen like an app, with its own icon and name.

### Fixed
- **Sign-in and Watch work with Jellyfin 12.** Lexarr sends the `Authorization: MediaBrowser …` header Jellyfin 12 requires (it removed `X-Emby-Authorization`, `X-Emby-Token` and `api_key`, which made every Jellyfin sign-in fail). When Jellyfin turns the request down for a reason other than the password, the sign-in page says so instead of "wrong password", and it doesn't count towards the lockout.
- **`AUTH_JELLYFIN_ENABLED=false` turns Jellyfin sign-in off,** not only its button.
- **A Jellyfin user whose name is taken by a Lexarr account can sign in.** They get "name (Jellyfin)" instead of an unexplained failure.
- **No internal details in messages to users.** A failed request, a details page that won't load and a webhook error show a plain message; the technical reason goes to the log and the admin dashboard.
- **The quality picker defaults to "Standard (recommended)",** the profile Lexarr would pick, instead of the first one in the list (often "Any").
- **My Requests is easier to scan on a phone:** a placeholder when a poster is missing, titles on up to two lines, one status badge under the title, and "Couldn't find it" for failed requests.
- **A search that fails says so,** with a **Try again** button, instead of showing "No results". When only part of it failed (say the book source was down), the results that did come back show with a note naming what's missing, and that half-answer isn't cached.
- **Easier to read and to use with a keyboard or screen reader.** Badges and buttons use solid colours with readable text, the grey secondary text is lighter on the dark background, small tap targets are bigger, search results can be opened with Tab and Enter, and the notification bell and close buttons say what they are.
- **Sign-in opens on the Jellyfin tab** once at least one account uses Jellyfin. A browser that last used the Lexarr tab keeps it.
- **"Jellyfin isn't answering" instead of "Invalid Jellyfin credentials"** when Jellyfin is down or unreachable, so people don't think their password is wrong. That case no longer counts towards the account lockout either.
- **The version now has the build id beside it** (for example "v0.34.0 · 3e73487"), on phones too. The build id tells apart two builds of the same version.
- **The top bar fits on a phone.** It was wider than the screen (409px on a 390px phone, 481px for admins), so the browser zoomed the whole page out and the account menu was cut off. On a phone, Search, Requests and Admin now sit in their own row under the logo. Desktop looks the same.
- **"Requested ✓" is readable.** The button no longer fades to low contrast after a request.

### Changed
- **Request statuses use plain words.** My Requests shows "Waiting for approval", "Ready", "Not approved", "Stuck", "Not found yet", "Not out yet" and "Request again" instead of "Pending", "Available", "Denied", "Stalled", "Not Found", "Unreleased" and "Tracker drift — re-request". Each request has a one-line note saying what's happening and whether anyone needs to act (for example "An admin needs to approve this first."). The technical reason is still in the badge's tooltip and the request's timeline.
- **Search results say "On the way" instead of "Monitored",** and something already requested shows a quiet grey "Requested" instead of an orange button that looked tappable.
- Nothing to do when upgrading: an install that sets all three keys and only `ARR_HOST` works exactly as before. (A trailing slash on `ARR_HOST` no longer breaks the Radarr, Sonarr, Lidarr, Prowlarr and LazyLibrarian addresses.)
- **Tidier sign-in page.** The mode buttons read "Lexarr", "Sign up" and "Jellyfin", and are hidden when Lexarr accounts are the only way in. A line under the form says to ask the Lexarr admin to reset a forgotten password (or, on the Jellyfin tab, to use the Jellyfin name and password).
- **The README Quick Start uses the published image** (`ghcr.io/eqtitan/lexarr`), so there's nothing to build. Building from source is still covered, and `docker-compose.yml` is unchanged.
- **Prisma 5 → 7.** The database layer is on Prisma 7.10 with the `better-sqlite3` driver. The switch itself changes nothing in an existing database: dates are still stored as whole milliseconds, the same as Prisma 5 wrote them. The database settings for the Prisma command line moved from `schema.prisma` to `prisma.config.ts`; `DATABASE_URL` works as before. CI now starts the last published image, creates an account, then starts the new image on the same data and checks the account is still there.
- **Upgrading:** two small migrations (new columns for the daily retry and the season choice) run by themselves at start-up, and existing requests keep their settings. As with any minor version, back up the database first; see [`docs/upgrading.md`](docs/upgrading.md).
- The image is bigger (roughly 250 MB), because Prisma 7's command line, which applies migrations at start-up, brings more packages with it. Security fixes for some of those packages are pinned with `overrides` in `package.json`.

## [0.34.0] — 2026-12-14

### Fixed
- **The dead-download cleanup no longer deletes downloads that only need a manual import** ([#28](https://github.com/eqtitan/Lexarr/issues/28), reported with a detailed analysis by @matthew-hakes). Every queue item marked "warning" used to be removed and blocklisted once its grab was 2 hours old, including finished downloads Sonarr or Radarr was only waiting to import. Now each download is sorted: **dead** (the client failed it, lost files, or it stalled before finishing) is removed and blocklisted as before; **needs a manual import** (finished, `importPending`/`importBlocked`) is never removed in the default mode and shows on the admin dashboard as "Needs manual import" instead of a critical "Failed download" with a Blocklist button.
- **The 2-hour wait counts from when the problem appears,** not from the grab, so a long download that finishes with a warning gets its full grace period. A restart starts the clock again, which can only delay a removal.
- **A season pack is removed once,** not once per episode record, which ended bursts of failed-delete warnings.
- **The cleanup reads the whole queue.** It only ever saw the first 50 records.

### Added
- **Removals are visible.** Each removal is logged with the release, the reason and how long it was dead, and is added to the request's history and the admin Activity feed ("Download removed", under Problems).
- **Settings:** `LEXARR_DEAD_DOWNLOAD_CLEANUP` = `dead-only` (default), `all-warnings` (also removes finished downloads waiting for an import, the old behaviour) or `off`; `LEXARR_DEAD_DOWNLOAD_GRACE_HOURS` (default 2).

## [0.33.0] — 2026-11-30

### Added
- **Health alerts** ([#5](https://github.com/eqtitan/Lexarr/issues/5)). Every 5 minutes Lexarr reads its readiness report and posts to notification channels that have **Health alerts** on when a check starts failing (Radarr unreachable, nightly backup missed, a weak session secret...) and again when it recovers, with what was found and the fix. A check must fail two runs in a row to alert and pass two in a row to recover, and alerts at most once every 6 hours, so a flapping service doesn't spam. Only failing checks alert, not warnings. Alerts are opt-in per channel: **All Events** doesn't include them, so a shared #requests channel never gets server alerts. Each channel has a **Health** switch and a **Test health** button. What has already been sent is remembered in the database, so a restart or deploy doesn't repeat alerts. Anything shaped like a credential is masked before an alert leaves the server. `LEXARR_HEALTH_ALERTS=0` turns it off.

### Changed
- **Channel event lists are checked.** Adding or editing a notification channel with an unknown event name now answers 400 instead of saving a list that never matches.

## [0.32.1] — 2026-11-30

### Changed
- **`deploy.ps1` finds your Unraid server by itself.** `-UnraidHost` is now optional. The script tries `LEXARR_UNRAID_HOST`, the address it remembered last time, then `tower`, `tower.local`, `unraid` and `unraid.local`; if none answers on SSH it asks once and remembers the answer in `~/.lexarr-unraid-host`. A plain `.\deploy.ps1 -Rehearse` now works with no setup.

### Added
- **A rehearsal can be kept running.** `deploy.ps1 -Rehearse -RehearseName <name> -KeepRehearsal` leaves the rehearsal container up under that name (dummy keys, notifications off, a copy of the database) so you can open it and look around, instead of tearing it down once the checks pass. The live container is never touched, and `lexarr` or `lexarr-*` names are refused. `-RehearsePort` changes the port from 5059.
- **The real deploy finds the existing install, or installs fresh.** Before anything is stopped, `deploy.ps1` checks the server: an existing `lexarr` container is updated in place, and with none Lexarr is installed fresh as `lexarr` (never under a rehearsal name such as TEST4LexArr). It stops with a clear message instead of carrying on if a Lexarr container exists under another name, another container holds the port, the existing install keeps its database outside the `lexarr-data` volume, or a fresh install has no `.env`. It creates the `arrnet` network if it is missing, and a fresh install that fails no longer reports a rollback to a container that never existed.
- **The release retires rehearsal containers.** Once a production deploy is live and healthy, every rehearsal container (kept test ones such as TEST4LexArr included) and its database copy is removed.

### Fixed
- **Signing in to a kept rehearsal works.** Sign-in redirects went to the container's own `http://0.0.0.0:5056`, so logging in at `http://<host>:5059` failed. The rehearsal now sets `LEXARR_PUBLIC_URLS` to the address you open it at, and checks that sign-in returns there.
- **A kept rehearsal no longer breaks the next one.** Rehearsing on a port a kept rehearsal (or any other container) holds now stops before anything starts and names the container, with the command to remove it, instead of failing halfway through `docker run`.
- **A rehearsal works before the first install.** With no live database yet, the rehearsal runs against an empty one, as a fresh install would, instead of failing.

## [0.32.0] — 2026-11-21

### Added
- **A pre-built Docker image.** Each release is now published to `ghcr.io/eqtitan/lexarr` (`:X.Y.Z`, `:X.Y` and `:latest`, `linux/amd64`), so you can `docker pull` instead of building from source, and Watchtower or Unraid can update it for you. The release workflow refuses a tag that does not match the app version and starts the image before pushing it. Building from source still works as before.
- **A first-run setup guide.** On a new or reset install (the guide was never finished or skipped, and no one has made a request yet), the first admin lands on a short guide: it checks the connection to Radarr, Sonarr and Lidarr, explains who can sign in, offers notification channels, shows the webhook URLs to paste into each app, and asks whether to turn on update notices. Every step can be skipped, and it opens by itself once per browser session. An install that upgrades (it already has requests) is never interrupted; run it any time from Admin → Settings → Run setup guide.
- **A missing setting gets a setup page, not a crash.** If a required variable (`NEXTAUTH_SECRET`, `ARR_HOST`, the Radarr, Sonarr, Lidarr or TMDB key) is missing or malformed, Lexarr now starts anyway and shows a "needs a little setup" page that flags what is wrong and builds a ready-to-paste `.env` block, with a button to generate secrets. Nothing typed there is sent or stored. APIs answer 503 until it is fixed, `/api/livez` stays up so the container is not restart-looped, and `/api/healthz` still fails so `deploy.ps1` rolls back. Restart with the variables set and it goes away.
- **Admins can be told when a new release is out (opt-in).** Turn on Admin → Settings → Update notices and a badge in the top bar (and a line in the account menu, for phones) links to the release notes when GitHub's latest release is newer than the running version. It is off until you turn it on. Once on, Lexarr checks once a day, sends nothing about the install, and the check fails quietly if GitHub is unreachable. `LEXARR_UPDATE_CHECK=false` forces it off whatever the setting says. The README has a new "Staying up to date" section covering this, GitHub release notifications and the releases feed.

## [0.31.0] — 2026-11-19

### Fixed
- **A fresh install from `.env.example` starts.** Copying `.env.example` and filling in only the README minimum left lines like `BOOTSTRAP_ADMIN_PASSWORD=` empty, and startup validation rejected the empty value, so Lexarr answered every request with a 500. Empty values now count as unset.
- **Admin links and optional services find the server.** Bazarr, qBittorrent, NZBGet and Jellyfin defaulted to a literal `your-server-ip` placeholder (or `localhost` for Jellyfin sign-in), and the dashboard's Diagnose links always did. Each now uses its own `*_URL` when set and otherwise `ARR_HOST` on its standard port, the same address the client uses. `.env.example` ships those URLs empty.
- **The login page hides Register once sign-up is closed.** After the first admin exists, sign-up is closed unless `REGISTRATION_OPEN=true`, but the Register tab still showed and only failed on submit. `/api/config` now reports `registrationOpen`, and the tab appears only when an account can actually be created.

### Changed
- **Ready for a public repository.** New README status, roadmap and screenshots (demo data), a `CONTRIBUTING.md` and pull-request template, and an updated `SECURITY.md`. Deployment-specific notes moved out of the repository, and examples use placeholder addresses.

## [0.30.3] — 2026-11-18

### Security
- **HSTS on the HTTPS address.** Responses that reach the visitor over HTTPS through a trusted proxy (`tailscale serve`) now carry `Strict-Transport-Security`, so a browser that has used it once won't fall back to plain HTTP. It is never sent on the plain-HTTP LAN address, and a forged `X-Forwarded-Proto` from a LAN client is ignored. It starts at 1 day, because browsers keep it past any rollback; `LEXARR_HSTS_MAX_AGE` raises it, and `0` tells browsers to forget it.
- **The container runs locked down.** `deploy.ps1` starts Lexarr with no Linux capabilities, no privilege gain, and caps of 1 GB memory and 256 processes (it uses about 90 MB and 65). The deploy rehearsal runs with the same settings, so an image that needs more fails the rehearsal instead of the deploy. `docker-compose.yml` and the README's `docker run` example have the same settings.

## [0.30.2] — 2026-11-17

### Fixed
- **A title imported after Lexarr gave up shows as available in seconds.** Radarr, Sonarr and Lidarr notify Lexarr on every import, but Lexarr only acted on that for approved or downloading requests; a failed or stalled one waited for the late-arrival sweep, which re-checks each row at most every 6 hours (one title stayed "failed" for hours after it imported). The import webhooks now run the same late-arrival check right away, with the same exclusions (tracker drift, deleted from the *arr, failed over 120 days ago). A failed request whose *arr id now tracks a different title is left as it is.
- **Failed movies, shows and music the *arr is downloading again show as downloading.** Books already did this; for the others the request said "failed" until the file landed.
- **A failed show's "partial at N%" stays current** as episodes keep arriving (it read 5% at 56%). The row's age is unchanged.
- **Lidarr's import webhook finds the right music requests.** Lidarr names the artist, but album, EP and single requests store the Lidarr album id. Every music request was matched on the artist id, so release requests were never updated by the webhook, and a release whose album id happened to equal the artist id was checked against the wrong album and could be flagged as tracker drift. Artist-wide requests now match the artist id; release requests match the artist's MusicBrainz id and are checked by their own album id. **Operators:** enable "On Release Import" on Lidarr's Lexarr webhook.

## [0.30.1] — 2026-11-17

### Fixed
- **Sign-in works from every address Lexarr is served at.** `NEXTAUTH_URL` pins all sign-in redirects to one address, so signing in through `tailscale serve` (https://server.<tailnet>.ts.net:8443) sent people back to the LAN URL; without it Auth.js used the server's own `http://0.0.0.0:5056`. New `LEXARR_PUBLIC_URLS` lists every public address (primary first); the sign-in route hands Auth.js the one the request arrived on. Only listed addresses are ever used, so a forged Host header can't redirect anyone elsewhere, and the scheme/host a proxy reports are believed only from a trusted local proxy (`LEXARR_TRUSTED_PROXIES`). **Operators using it:** set `LEXARR_PUBLIC_URLS` and remove `NEXTAUTH_URL`.

## [0.30.0] — 2026-11-17

### Added
- **Admin → Readiness page.** One place to see whether Lexarr is safe and working, with a fix for anything that isn't. Read-only, admin only, refreshed every minute; it never shows a secret value (only "set", a length or a count).
  - **Security:** bootstrap credentials left in the environment, session-secret and webhook-secret strength, open sign-ups, and the live Content-Security-Policy (Lexarr fetches its own page and checks scripts need a nonce).
  - **Backups:** age of the newest nightly backup, owner-only permissions, cache-pool and NAS copies. Read from `backup-status.json`, which the host's nightly backup job writes into the stack-health folder.
  - **Services:** Radarr, Sonarr, Lidarr, LazyLibrarian, Prowlarr, qBittorrent and NZBGet reachable; stack-health report fresh and clean.
  - **Pipeline:** stalled requests by type with the oldest, failures in the last 7 days, requests whose status check keeps failing.
  - **Books:** LazyLibrarian ranks Usenet above torrents with a non-zero priority weight and torrent seeders of at least 5, and Prowlarr's LazyLibrarian sync doesn't overwrite them. Indexer hosts and API keys from LazyLibrarian and Prowlarr are dropped where they're read.

### Security
- **Visitors through a proxy on the Docker host no longer share one rate-limit bucket.** A proxy such as `tailscale serve` forwarding to `127.0.0.1:5056` reaches Lexarr from the Docker gateway, so every visitor through it looked like one address. New `LEXARR_TRUSTED_PROXIES` lists such proxy addresses; for connections from exactly those, Lexarr uses the address the proxy appended to X-Forwarded-For. Anyone else's X-Forwarded-For is still ignored, and LAN visitors keep their own address through Docker, so they can't forge one (measured on the dev server).

## [0.29.0] — 2026-11-17

### Security
- **Scripts need a per-request nonce.** The Content-Security-Policy is now built for each request in `src/proxy.ts`: `script-src 'self' 'nonce-…' 'strict-dynamic'`, with no `'unsafe-inline'`. Next.js stamps the nonce on its own scripts, so a script injected into a page no longer runs. Styles keep `'unsafe-inline'` (React style attributes; styles can't run code). The policy moved out of `next.config.ts`, since a second, nonce-less policy would block Next.js's scripts. The e2e smoke test now checks for the nonce, a fresh one per load, and no `'unsafe-inline'` in script-src.

## [0.28.5] — 2026-11-17

### Changed
- Dependency patch updates (#87): Next.js 16.4.6, TypeScript 6.0.3, Tailwind CSS 4.3.5, PostCSS 8.5.33, ESLint 10.15.0, typescript-eslint 8.72.2, Playwright 1.65.1, @types/node 25.9.9. `npm audit`: 0 vulnerabilities.

## [0.28.4] — 2026-11-17

### Security
- **The bootstrap admin password reset itself on every start.** While `BOOTSTRAP_ADMIN_PASSWORD` was set, each start set the matching admin's password back to it, so a password changed in Lexarr reverted at the next restart or deploy, and the environment value (readable through `docker inspect` and in `.env` backups) stayed a working admin password. Now the bootstrap credentials only create an admin when none exists. Resetting a password needs `BOOTSTRAP_ADMIN_RESET=true` as well, and Lexarr logs a warning while the bootstrap password is still set. **Operators:** remove `BOOTSTRAP_ADMIN_PASSWORD` from the container once an admin exists.
- **Pre-deploy database backups are root-only (600).** They hold user accounts and password hashes, and were world-readable (644).

### Fixed
- **Books stalled before 0.28.3 kept the old "indexers returned nothing" reason.** The late-arrival sweep rewrites it once with what LazyLibrarian actually did, without restarting the 48-hour stalled-to-failed clock.

## [0.28.3] — 2026-11-17

### Fixed
- **Stalled books said "indexers returned nothing" when they hadn't.** Usually LazyLibrarian had found copies and every download died. A stalled book now says what happened, for the requester and the admin: "Tried 7 downloads in 2d, none finished — LazyLibrarian is still searching", or "No copy found after 2d — …" when nothing was tried. Only counts come back from LazyLibrarian's history; its download URLs, which carry indexer API keys, never leave the server module.
- **A book could be marked stalled while it was downloading.** LazyLibrarian's "Snatched" (a download running now) now counts as in the queue.
- **A stalled or failed book stayed stalled after LazyLibrarian found a working copy.** It now goes back to "downloading" (new lifecycle move: stalled/failed → downloading), so the 48-hour stalled-to-failed rule can't fail it mid-download.

## [0.28.2] — 2026-11-16

### Fixed
- **Downloaded ebooks never showed as available.** After a download LazyLibrarian sets an ebook to "Open"; Lexarr only accepted "Have", which LazyLibrarian sets only on a library scan. No ebook request had ever become available. Both now count.
- **Books with OpenLibrary ids were never status-checked.** Their LazyLibrarian id is text, so `arrId` stays empty, and every status check skipped requests without an `arrId`. They sat at "downloading" after the book arrived. The checks now treat a book with a LazyLibrarian id as sent.
- **Book requests for generic titles timed out, and re-sends could queue the wrong edition.** Lexarr now adds a book by the OpenLibrary work the user picked first, then by any id stored from an earlier send, and only then searches by title. LazyLibrarian's OpenLibrary title search on titles like "Poems" or "Meditations" can take minutes, longer than Lexarr waits. Trying the user's pick first also stops a stored GoodReads-era id, often a different edition, from being queued again. If LazyLibrarian is unreachable the send stops instead of trying more.

## [0.28.1] — 2026-11-15

### Fixed
- **Book requests showed "downloading" for books LazyLibrarian never added.** Since LazyLibrarian moved to OpenLibrary, its book ids look like `OL15992072W`. Lexarr stored a book's id as a number, so these became `0` and Lexarr could never see the book finish. Worse, older LazyLibrarian builds answered "OK" to an OpenLibrary add they had silently dropped. Lexarr now stores the id as text, and after adding a book it checks that LazyLibrarian really has it. If not, the request fails with a clear reason instead of looking sent. A stored `0` from earlier versions is treated as "no id", so a retry searches again.
- **Book adds pick the edition the user chose and fall back to other matches.** Lexarr passes the OpenLibrary work the user picked, and LazyLibrarian's matching result wins. If adding a match fails on LazyLibrarian's side, the next two matches are tried before giving up.
- **Book adds go to LazyLibrarian one at a time,** so a batch approval or the auto-retry sweep no longer floods it with parallel adds.

### Added
- **"Retry all failed" on the admin Pipeline tab.** It re-sends every failed request, one at a time, up to 25 per press, then reports how many went through and which failed again.
- **MusicBrainz chart matches are saved in the database** (new `CacheEntry` table), so the music Discover list no longer needs about 30 seconds to rebuild after every restart.

### Changed
- `deploy.ps1` keeps the 3 newest Lexarr images on the server and removes older ones and untagged leftovers from rebuilds (about 330 MB each). The image now carries an `org.opencontainers.image.title=lexarr` label, so only Lexarr's own leftovers are pruned.

## [0.28.0] — 2026-11-14

### Security
- **Login guessing is really rate-limited now.** With no reverse proxy, Lexarr identified a client by a hash of its User-Agent and Accept-Language headers, which a script can change on every attempt; only a shared cap of 20 attempts a minute across *everyone* held (about 29,000 guesses a day, and a flood locked everyone out). The production image now preloads a small hook (`scripts/client-ip-preload.cjs`) that stamps the real TCP peer address on every request (`x-lexarr-client-ip`, overwriting anything the client sent), so the 5-per-minute limit applies per real address and the shared cap is no longer needed. Next.js itself only fills in X-Forwarded-For when the client didn't send one, so that header couldn't be trusted.
- **Per-account lockout.** After 20 wrong passwords for the same account within about 15 minutes, further attempts for it are refused until they age out, whichever addresses they come from. Applies to Lexarr accounts and, separately, to Jellyfin sign-in (so Jellyfin passwords can't be guessed through Lexarr). A successful sign-in clears the count.
- **Browsing needs an account.** Search, new releases, title details and the Music/Books lists answered anyone on the network, using the server's TMDB/MusicBrainz/OpenLibrary access and hinting at what's in the library. They now return 401 when not signed in, and every page except sign-in sends a logged-out visitor to `/login`. A new test fails if any API route lacks a caller check and isn't on the short, documented public list (health checks, version, sign-in).
- **Users no longer see raw internal errors.** A failed request's reason could be a whole error from LazyLibrarian or Radarr (internal address and port, an HTML error page) or a database error. Reasons are now plain English ("LazyLibrarian couldn't look this book up. An admin can retry it."), both when saved and when a non-admin reads one saved earlier, including in the request's event timeline. Admins still see the full detail.
- **Content-Security-Policy is enforced** (it was report-only, with the end-to-end test failing on any violation), and the `X-Powered-By: Next.js` header is gone.
- **Notification webhook URLs must be http(s).**
- `POST /api/request` with a malformed body returns 400 instead of 500.

## [0.27.0] — 2026-11-14

### Added
- **Books: "From authors you follow".** The most-read OpenLibrary books (English editions, one per title, with covers) by the authors marked Active in LazyLibrarian or with books there, up to 10 authors and 3 books each, taken in turns. Requested books are hidden like the other lists.
- **Music: "Coming soon from your artists".** Albums and EPs by Lidarr artists due in the next 90 days, soonest first. Unlike the other lists it keeps albums Lidarr already monitors (with their badge), so it works as a release calendar; the row is hidden while nothing is scheduled.
- **"Updated 3 h ago" on the Music / Books lists, and a "Refresh now" button for admins** (`POST /api/discover`, admin only) that rebuilds both lists at once instead of waiting for the 12-hour refresh.

### Changed
- **"New from your artists" covers only the last 60 days** (upcoming albums moved to the new row).
- **Dev dependencies:** lint-staged 17; `@types/eslint__js` removed (`@eslint/js` ships its own types); `minimatch` overridden to ^11.0.1 for a dev-only DoS advisory. Dependabot now skips `@types/node` majors (types follow the image's Node 22) and TypeScript majors (typescript-eslint doesn't support 7 yet).

## [0.26.3] — 2026-11-14

### Changed
- **Requesting a single or EP is faster.** After adding the artist, Lexarr found the requested release in Lidarr by reading the artist's whole album list (8 s for a big catalog, up to 4 tries). It now asks Lidarr for that one release by its MusicBrainz id, like the library check in 0.26.2.
- **My Requests shows why a request was closed.** A cancelled request now reads **Cancelled** (it showed the raw status word, with no colour), and cancelled or denied requests show the admin's note under the title, falling back to "Cancelled by an admin". A leftover poller error such as "No releases found" is no longer shown as the reason.

### Fixed
- **Albums / EPs / Singles chips showed on the Music tab with an empty search box,** where they did nothing: the discovery lists don't use them. They now appear once you start typing.

## [0.26.2] — 2026-11-14

### Fixed
- **Music tab took 5–10 s about once a minute.** The per-album library check (0.26.0) fetched each Lidarr artist's whole album list, which takes 8 s for a big catalog, and the "New from your artists" albums are all by Lidarr artists. It now asks Lidarr for just that album by its MusicBrainz id (~5 ms). Music search results for singles and EPs used the same slow path and get faster too.

## [0.26.1] — 2026-11-14

### Fixed
- **Music tab empty on the dev server.** About 1 in 5 connections from the dev server to Apple's chart feed hang until the timeout (curl and Node alike), and the one try at startup hit one, so "Popular new albums" stayed empty. The chart is now fetched from its direct address (skipping a 301), with an 8s timeout and up to 3 tries, and if the chart or trending list still comes back empty the background refresh tries again in 15 minutes instead of 12 hours.

## [0.26.0] — 2026-11-13

### Added
- **Music and Books tabs have real lists.** With an empty search box, the Music chip shows **Popular new albums** (Apple Music's public US most-played albums chart, each album matched to its MusicBrainz release group, so the card requests exactly like a search hit; unmatched albums are dropped, never guessed) and **New from your artists** (albums and EPs by artists already in Lidarr from the last 60 days or due in the next 30). The Books chip shows **Trending books** (OpenLibrary's weekly trending works, same ids as book search). Titles already in the library or requested are hidden, like the movie/TV feed. `GET /api/discover?type=music|book`.
  - The lists are built in the background at startup and every 12 hours (matching the chart takes ~30s at MusicBrainz's 1 request/second limit), so opening a tab doesn't wait. MusicBrainz matches are cached for 7 days; a 503 is retried once and never cached as a miss; edition titles ("…: The Encore") fall back to the base title.
  - If a source is down or a list is empty, the tab shows the "what to search for" card as before.

### Fixed
- **Failed requests for titles that aren't out yet go back to waiting.** The late-arrival sweep moved a *stalled* unreleased title back to `approved`, but not a *failed* one, so a movie given up on before "in theaters" counted as unreleased stayed failed. Both now move to `approved` with the release date, and the *arr grabs them on release day. Pipeline event reason: `unreleased_from_failed` / `unreleased_from_stalled`.
- **An album by an artist already in Lidarr no longer shows as "monitored" when it isn't.** The library check marked any album by a known artist as monitored, though requests monitor one album, not the artist's catalog. It now checks the album itself, as it already did for singles and EPs. This affects search results too.

### Tests
- `discover.test.ts`: chart matching (wrong-artist same-title skipped, edition fallback, 503 retry, misses cached but outages not, 1 req/s pacing), Lidarr list, OpenLibrary list, the route's in-library filtering, empty-but-200 on outages, and the background refresh keeping old lists on failure. Chip tests now cover the lists and the fallback card. A test for failed→approved, and one for the per-album library check.
- e2e: the stub server serves the Apple chart, MusicBrainz and OpenLibrary under `DISCOVER_STUB_BASE`, and the chip smoke test checks both lists.

## [0.25.0] — 2026-11-13

### Fixed
- **Category chips on the home page now change what's shown.** With an empty search box every chip (All / Movies / TV / Music / Books) showed the same New Movies + New TV feed, because the chips only filtered search results. Now Movies shows only new movies, TV only new TV, All both, and Music / Books show a short "what to search for" card instead of the movie/TV lists (there's no new-releases source for them yet). Chips expose `aria-pressed`.

### Tests
- `category-tabs.test.tsx`: the first React component test, clicking the chips. Mutation-checked: dropping the chip → feed link fails 2.
- e2e: the stub TMDB server serves `/discover/movie|tv`, and a smoke test clicks every chip.

## [0.24.0] — 2026-11-13

### Fixed
- **TV requests could add the wrong show to Sonarr.** Sonarr's `term=tmdb:<id>` lookup, when TheTVDB has no mapping for that TMDB id, returns the show whose *TVDB* id equals the number, and Lexarr added `lookup[0]` blindly. 5 of 33 production TV requests got a different show (e.g. "V: The Final Battle" → "Intervention", "The Mandalorian and Grogu" → "Outlander"). `addSeries` now resolves the TVDB id through TMDB (`/tv/{id}/external_ids`), looks up `tvdb:<id>`, reuses a series Sonarr already has under that TVDB id, and only falls back to `tmdb:` (when TMDB is unreachable) for a result whose tmdbId matches. If the show isn't on TheTVDB, the request fails with "Not on TheTVDB yet…" instead of adding a stranger.
- The TV identity check now also catches that signature (a Sonarr series with no tmdbId whose TVDB id equals the request's TMDB id), so such a request fails as tracker drift instead of tracking the wrong show.

## [0.23.0] — 2026-11-13

### Added
- **Activity tab on the admin dashboard:** a notification inbox listing new requests, available, failed, stalled, denied and cancelled events for every user (last 14 days; `GET /api/admin/activity?days=1..90`), with filters (All / Problems / Available / Requests), a "new" marker and a tab badge counting events since the admin last opened it. It works with no webhook channel configured.

### Fixed
- **Upcoming TV:** a show Sonarr marks `upcoming` (not premiered) is parked at `approved` as "Awaiting release: <premiere date>" instead of stalling at 12h and auto-failing (Blade Runner 2099 sat "stuck" for 107 days). It's never treated as available before it premieres. The late-arrival sweep also moves a `stalled` title that turns out not to be out yet back to `approved`, so Tier C doesn't fail it.

## [0.22.0] — 2026-11-13

### Fixed
- **Late arrivals:** a request Lexarr had marked `failed` or `stalled` now flips to `available` when Radarr/Sonarr/Lidarr import the title later. The *arr apps keep searching after Lexarr gives up, but `failed` used to be final, so titles that downloaded days later still showed as failed (21 of 51 failed requests in production were on disk). The status checker re-checks each one at most every 6 hours, for 120 days after the last update. It skips tracker drift and items deleted from the *arr, and leaves the row untouched (no `updatedAt` bump) until the title arrives. The requester is notified only if the request failed in the last 30 days. Lifecycle: `failed → available` and `stalled → available` are now allowed.
- **Movies in theaters** with no digital or physical release date are parked at `approved` with "In theaters — waiting for digital release" instead of stalling at 12h and auto-failing at about 60h (Toy Story 5, Supergirl, Avengers: Secret Wars).
- **SQLite lock timeouts:** writes now wait up to 15s for the database lock (`socket_timeout=15` added to a `file:` `DATABASE_URL` that doesn't set one) instead of Prisma's ~5s default. When the poller, a webhook and an admin retry wrote at once, the loser failed with "Operations timed out after `N/A`" (4 requests in production).

## [0.21.0] — 2026-11-13

### Fixed
- qBittorrent 5.x: login answers `204` with an empty body and names the session cookie per port (`QBT_SID_8080`), so every qBittorrent call failed with "qBittorrent login failed: ". Login now accepts any 2xx that isn't `Fails.` plus any `*SID*` cookie, and still works with 4.x (`200 "Ok."` + `SID`). Torrent add also accepts the newer JSON answer.

### Changed
- Frontend data layer: pages read the API through one SWR `useApi` hook and write through `apiSend`, which shows the server's own error message. The dashboard, requests page and notification bell poll via `refreshInterval` instead of hand-rolled timers.
- Admin users and settings pages split into feature components (`src/components/admin/`).
- Dashboard approve / deny / retry / status-check failures now show an error banner instead of failing silently.

### Deploy (`deploy.ps1`)
- Refuses to deploy unless HEAD is `master`, pushed, and green in CI (`-Force` to override).
- Backs up the DB with the old container stopped before every deploy; a rollback restores that backup if the failed image had migrated the schema.
- Health gate polls `/api/livez` for up to 90s and requires healthz's DB check; an unreachable *arr app warns instead of rolling back a good release.
- `-Rehearse`: runs the new image on port 5059 against a copy of the live DB (dummy keys, notifications off), then tears it down.
- Images are tagged `v<version>-<sha>`; each production deploy pushes a `deployed/<time>-<sha>` git tag.
- Fixed: `git archive` shipped CRLF line endings to the server on Windows (`core.autocrlf`); build-dir pruning only touches sha-named dirs.

### CI and tooling
- Dependabot: weekly grouped npm updates (core-stack majors excluded), monthly GitHub Actions and base-image updates; repo Dependabot alerts on.
- CI audits production dependencies (`npm audit --omit=dev --audit-level=high`) and builds the Docker image on every PR, then starts it against an empty DB and probes `/api/livez`.
- Lint now also covers `e2e/` and `scripts/`.
- `.dockerignore` keeps docs, tests, `e2e/` and scripts out of the build context.

### Removed
- `publish-image.yml` and `scripts/release.js` / `npm run release`: `deploy.ps1` is the one release path (see `.changelog-rules.md` → Cutting a release).
- `npm run db:push`, which bypassed migrations. Use `npx prisma migrate deploy`.

### Tests
- E2E: admin users (create, promote, reset password, delete) and settings (music regions, notification channel add/test/toggle/delete).

## [0.20.0] — 2026-10-20

From the 2026-10-20 senior code review (#23–#29).

### Breaking
- **P-06 removed** (#24): the unused `ServiceConnection` encrypted-config
  model, its provider registry and `LEXARR_DATA_KEY` are gone. Migration
  `drop_unused_service_tables` drops `ServiceConnection` and the legacy
  `ServiceConfig` table (both were never used). Config comes from the
  environment only.

### Added
- End-to-end smoke tests (Playwright) against a stub TMDB/*arr server,
  run in CI on every PR (#23)
- Webhooks accept the secret as the HTTP Basic auth password, keeping it
  out of URLs and logs; `?token=` still works (#29)
- `Content-Security-Policy-Report-Only` header; the e2e run fails on any
  violation (#29)

### Changed
- One validated config accessor (`env()`); reading `process.env`
  elsewhere is a lint error (#24)
- Request lifecycle has a single owner: an explicit status-transition
  table enforced on every write, and one per-media `getMediaState()`
  adapter (#25)
- User, registration and retry rules moved into services (#27)
- `GET /api/admin/dashboard` is read-only; force-refresh runs a status
  check (#27)
- Errors that used to be swallowed silently are logged; type-aware
  promise lint (#26)
- `deploy.ps1` ships the exact commit (`git archive`) to a fresh build
  directory and refuses a dirty working tree (#29)

### Fixed
- Auto-retry of approved requests never actually retried (failed on the
  first attempt); now up to 3 hourly attempts before failing (#25)
- Stall detection, the 48h auto-fail and auto-retry were skipped entirely
  when nothing was downloading (#25)
- Admin retry re-sent a single as a full album and an audiobook as an
  ebook (#27)
- `/api/auth/register` returned 500 on a malformed JSON body (#27)
- Request `posterUrl` must come from a known image host (#29)

### Chore
- Shared real-SQLite test fixture; six mocked-Prisma suites moved onto
  it (#28). Two time-dependent test flakes fixed (#25, #28)

## [0.19.0] — 2026-10-20

0.18.1 and 0.18.2 were hotfix builds deployed straight to the reference
Unraid host and never tagged; their one code change (below, under Fixed)
is now on master.

### Added
- `/api/livez` liveness endpoint (app + DB only), now used by the Docker
  and docker-compose `HEALTHCHECK` (#21)
- Session revocation: a password reset or role change signs that user out
  of every existing session (`User.sessionVersion`, new migration) (#21)

### Changed
- Docker base image and CI moved to **Node 22 LTS** (Node 20 is
  end-of-life); `engines.node` is `>=22` (#19)
- `/api/healthz` is now readiness only (DB + at least one *arr), cached for
  10s; `deploy.ps1` still gates on it (#21)

### Fixed
- Container no longer starts on a half-migrated schema when
  `prisma migrate deploy` fails — it exits instead (#21)
- Duplicate "available" notifications and admin cancels being overwritten
  when the poller, webhooks and admin actions raced; status writes are now
  guarded on the expected status (#18, #20)
- Titles that were denied or cancelled can be requested again (#20)
- Background status poller no longer overlaps itself on slow cycles
  (self-rescheduling timer; the 0.18.1/0.18.2 hotfix) and concurrent
  callers share one in-flight check (#20)
- *arr integration hardening: secret redaction in logs, Jellyfin timeout,
  qBittorrent/NZBGet circuit breaking, duplicate-add race, library-status
  cache invalidation (#17)
- Docker HEALTHCHECK binding and IPv6 localhost issues (#10, #11); build-time
  env validation crash and a `deploy.ps1` outage risk (#9)

### Security
- Plex PIN token theft, first-user-becomes-admin race, login brute-force
  and username-timing gaps closed; Plex pin creation rate-limited (#15)
- Rate limiter no longer trusts spoofable `X-Forwarded-For`, adds a
  per-route ceiling across clients, and covers `/api/detail` (#16)
- Last admin can no longer be demoted (#21)
- Dependency advisories patched: 3 critical, 4 high → 0 (`next` 16.4.2,
  `next-auth` beta.32, `postcss`, `sharp`, …) (#19)

### Chore
- API route coverage raised to 73% and remaining zero-coverage admin
  routes covered; coverage provider switched to istanbul (#8, #13, #14)

## [0.18.0] — 2026-07-06

### Added
- New Releases feed: rolling 6-month US Movies + TV discovery (#4, c83b14b)
- Stack Health hover-action (M2): Diagnose modal now shows live container
  status + log tail (451727c), an Unraid deep link straight to the
  container (0283541), and a `service_diagnose_opened` telemetry hook
  (d7f59ed)
- Orphan cleanup panel in the admin Warnings tab, with wiring for
  retry/pipeline actions (447be1b, e391447)
- DB-backed rate-limit buckets, replacing the in-memory limiter, so limits
  survive restarts and scale across instances (c2225cb)
- Structured JSON logger, migrated across 19 call sites for consistent,
  greppable log output (60568e8)
- `ServiceConnection` model + AES-256-GCM crypto scaffolding for
  encrypting secrets at rest ahead of BYO-service support (d5e9bf3)
- Docker image-level `HEALTHCHECK` (`/api/healthz`), so `docker run` users
  get liveness/readiness checks without relying on compose (e3d0fac)

### Changed
- `/api/request` gained route-level tests covering the full POST flow
  (2bcbd23)
- Removed `typescript.ignoreBuildErrors` from the Next.js build config —
  type errors now fail the build instead of being silently ignored
  (6ab5224)

### Fixed
- Login now uses `findUnique` against a unique `User.name` constraint,
  closing a race where duplicate usernames could be created concurrently
  (a2e87a1)
- Request creation race: dedupe now happens inside a transaction with a
  supporting index on `(externalId, mediaType)`, closing a residual
  concurrent-duplicate window (dc8ada6, faa4e95 — partial unique index)

### Security
- Replaced hardcoded LAN IP references with a `your-server-ip` placeholder
  throughout docs and config examples (bc60b79, fb4eeb1, 7b57dc3)

## [0.17.1] — 2026-04-18

### Fixed
- fix(books): prevent race + handle LL Open state for audiobooks (b1e8c8c)

## [0.17.0] — 2026-04-18

### Added
- feat(books): add audiobook support alongside ebooks (1b8be12)

## [0.16.2] — 2026-04-18

### Fixed
- fix(music): release-group requests no longer fail on status-check or cache (9ceaead)

## [0.16.1] — 2026-04-18

### Fixed
- fix(music): request the clicked release-group, not the whole artist (d5032db)

## [0.16.0] — 2026-04-18

### Added
- feat(dashboard): Blocklist action on Failed / Stalled download warnings (3826fee)

## [0.15.1] — 2026-04-18

### Fixed
- fix(ui): remove negative mb on chip row so full 12px vertical gap shows (ba8f086)

## [0.15.0] — 2026-04-18

### Added
- feat(dashboard): actionable Warnings panel — Retry / Approve / Deny (89b1ec6)
- feat(admin): password reset via PATCH /api/admin/users (6a6dafb)
- feat(ui): LivePill — hover-to-refresh, drop timestamp + refresh icon (6f1d658)

### Fixed
- fix(ui): bump chip row gaps from 8px to 12px for breathing room (16df472)

## [0.14.0] — 2026-04-18

### Added
- feat(admin): Users CRUD — add + delete + maxRequests in PATCH (0567c2f)

### Fixed
- fix(arr): prefer strict 'WEB 1080p' profile as default for new requests (aa52ea6)

## [0.13.6] — 2026-04-18

### Fixed
- fix(arr): never fall back to \"Any\" quality profile (bd4feb6)

## [0.13.5] — 2026-04-17

### Fixed
- fix(ui): re-anchor sub-chips centered under Music + match main padding (ca0ebb5)

## [0.13.4] — 2026-04-17

### Fixed
- fix(ui): music sub-chips adopt main-chip visual language (8f10645)

## [0.13.3] — 2026-04-17

### Fixed
- fix(ui): left-align music sub-chips to match main chip rhythm (dbbc6f5)

## [0.13.2] — 2026-04-17

### Fixed
- fix(ui): anchor music sub-chips under Music via transform centering (985c0ea)

## [0.13.1] — 2026-04-17

### Fixed
- fix(ui): match music sub-row gap to main chip gap (d287527)

## [0.13.0] — 2026-04-17

### Added
- feat(music): Last.fm artist-popularity tiebreak for exact-title matches (48c377a)

### Fixed
- fix(ui): center music sub-filter chips under Music button (fa16385)

## [0.12.3] — 2026-04-17

### Fixed
- fix: move force-dynamic to root layout (page.tsx export was a no-op) (48db163)

## [0.12.2] — 2026-04-17

### Fixed
- fix: force-dynamic home page + center music sub-filter chips (a2df07f)

## [0.12.1] — 2026-04-17

### Fixed
- fix(music): remove country: clause from MB query; region filter is a no-op (2e8c274)

## [0.12.0] — 2026-04-17

### Added
- feat(music): releaseType sub-filter + admin-configurable regions (d268920)

## [0.11.0] — 2026-04-17

### Added
- feat(music): 30-second preview snippets on music search results (1be2b6e)

### Chore
- ci: publish image to ghcr.io on every v* tag (ce4b959)

## [0.10.1] — 2026-04-17

### Fixed
- fix(docs): healthz endpoint path is /api/healthz (not /healthz) (017d3ca)

## [0.10.0] — 2026-04-17

### Added
- feat(security): baseline HTTP headers + operator security checklist (1de9409)
- feat(ci): migration smoke test — empty DB → current schema (e79e160)
- feat(search): rank music results by score; surface singles/EPs/live variants (b1467b4)
- feat: /healthz endpoint validating DB + at least one *arr (fc8a45c)

### Chore
- docs: check off 0.10.0 Release-readiness milestone (8a88299)
- docs: 0.10.0 release-readiness documentation block (9f4ac82)
- docs: add security-audit.md with dated CVE history (9d91381)
- docs: add SECURITY.md with private disclosure policy (9573ff5)

## [0.9.1] — 2026-04-17

### Fixed
- fix(search): don't cache empty results — fixes music cache poisoning (83a3320)

### Chore
- docs: tighten 0.10.0 and 1.0.0 exit criteria (219c881)
- docs: check off 0.7.0 items now that 0.9.0 completed them (f2cd80d)

## [0.9.0] — 2026-04-17

### Added
- feat: audit every POST route for idempotency + dedupe notification channels (9408c33)
- feat(dashboard): Diagnose action on down-service pills (3bd1674)
- feat(arr): per-service circuit breakers on every *arr call (68a01be)
- feat(audit): date buckets + collapse runs of repeat events (7391c63)
- feat(dashboard): Stack Health tile deep-links to full report (4708a58)
- feat(requests): expandable lifecycle timeline per row (36e344d)

### Chore
- docs: check off 0.9.0 Observability milestone in roadmap (7161a88)
- docs: update Roadmap to 1.0.0 to reflect shipped milestones (ef5ae29)
- ci: add GitHub Actions workflow for typecheck, lint, and test (d1042d9)

## [0.8.0] — 2026-04-17

### Added
- feat: inline version label in nav (v0.x.y [channel]) (6a72d27)

## [0.7.1] — 2026-04-17

### Fixed
- fix(status-checker): automate stuck-download detection + surface reasons (19d589f)

## [0.7.0] — 2026-04-17

### Fixed
- fix: Lidarr single-release-group retry bails immediately on network error (4e82374)
- fix: dashboard fire-and-forget status-check logs errors instead of swallowing (2cd6844)
- fix: status-checker logs per-request failures instead of silent skip (6d58134)
- fix: LazyLibrarian post-add errors bubble instead of silently nulling (163ebc4)

### Changed
- refactor: extract shared arrFetch() helper for all *arr integrations (056a2a3)

### Chore
- test: arrFetch helper — timeout, error shape, content-type handling (b37106c)

## [0.6.0] — 2026-04-17

### Fixed
- fix: dashboard tab row doesn't cut off tabs on mobile (fbf0189)
- fix: NotificationBell shows stale indicator when polling fails (aca9249)
- fix: approve/deny buttons block spam-clicks during in-flight requests (dd8ba7f)
- fix: audit log page shows error state instead of infinite spinner (ec668bd)
- fix: admin settings resilience (surface errors, per-row loading) (648d2e8)
- fix: DetailPanel surfaces detail-fetch errors instead of silent failure (1c853d4)

## [0.5.0] — 2026-04-16

Adoption of Semantic Versioning. From here forward every change gets a version
bump and CHANGELOG entry per [Conventional Commits](.changelog-rules.md)
conventions. Earlier history is back-filled from Docker-tag-only releases.

### Added
- Semantic versioning — `MAJOR.MINOR.PATCH` from `package.json`
- `CHANGELOG.md` — this file, with full history back to initial release
- `scripts/release.js` — CLI that bumps version, updates CHANGELOG, git-tags,
  builds Docker image, reminds to push
- `.changelog-rules.md` — how commit prefixes map to semver bumps
- Roadmap to 1.0.0 in README with exit-criteria milestones (0.6, 0.7, 0.8, 0.9)

### Changed
- Docker tag scheme: `lexarr:0.X.Y` (immutable) + `lexarr:0.X` (latest patch)
  + `lexarr:latest` (most recent stable). Dropping sequential `vN` tags.
- Unraid template `Repository` field updated to `lexarr:0.5.0`

## [0.4.8] — 2026-04-16 (was `v17`)

### Fixed
- TV/Movies filter chips actually filter by type. TMDB returns both movies
  and TV in one response; route now post-filters by `mediaType` when
  either chip is active. Music and Books were unaffected (separate APIs).
  Reported via "Dinosaurs" TV search showing movie results.

## [0.4.7] — 2026-04-16 (was `v16`)

### Fixed
- Request button now updates to "Already Requested" without a page refresh.
  `MediaCard` gained an `onRequested` callback; page maintains authoritative
  `libraryStatuses` map; both the inline button path and DetailPanel path
  call it on success / 409.

## [0.4.6] — 2026-04-16 (was `v15`)

### Fixed
- Dockerfile copies `public/` into the runner stage (Next.js standalone
  output doesn't include it by default). `/icon.svg` and `/lexarr-icon.png`
  now serve HTTP 200; browser favicon picks up the P3 icon automatically.

## [0.4.5] — 2026-04-16

### Added
- Lexarr brand identity — "gold-entry" P3 icon (L built from stacked catalog
  rows, emerging from darkness, one gold row marking the found entry).
  `src/app/icon.svg` drives the favicon; `public/lexarr-icon.png` is the
  256×256 render used by the Unraid Docker tab.

## [0.4.4] — 2026-04-16 (was `v14`)

### Added
- `AUTH_PLEX_ENABLED` / `AUTH_JELLYFIN_ENABLED` feature flags — Plex SSO
  button is opt-in. Defaults: Plex off, Jellyfin on.
- `BOOTSTRAP_ADMIN_USERNAME` / `BOOTSTRAP_ADMIN_PASSWORD` env vars — failover
  admin auto-created on startup if none exists. Also refreshes an existing
  matching admin's password as a rescue path.
- `src/lib/bootstrap-admin.ts` + Next.js instrumentation hook

### Fixed
- Plex error message differentiates 502/503 (their outage) from generic
  failure — more honest than "Failed to start Plex login" for every case.

## [0.4.3] — 2026-04-16 (was `v13`)

### Added
- `LivePill` component — compact pulsing-dot status indicator replacing the
  H1 + timestamp + auto-refresh checkbox + Refresh button
- Adaptive dashboard polling: 10s when downloads active, 60s when idle,
  paused when browser tab is hidden; immediate fetch on tab refocus

### Removed
- Dashboard H1 heading (redundant with nav)

## [0.4.2] — 2026-04-16 (was `v12`)

### Added
- Smart music search — two-pass strategy:
  - **Pass A** — artist detection via MusicBrainz `/artist?query=`; strong
    match requires score ≥ 90, ≥ 10-pt gap to runner-up, name-normalized
    exact match. On strong hit: fetch `/release-group?artist=<mbid>` (with
    `inc=artist-credits`) → that artist's discography, Albums first then
    EPs then Singles, newest first.
  - **Pass B** — text fallback `/release-group?query=<q>&limit=100&inc=releases`,
    ranked by release count desc → primary-type (Album > EP > Single) →
    year desc. `limit=100` matters: Fleetwood Mac's "Rumours" has 80
    releases but sits at MB position #24 for the query.

### Removed
- Music sub-filter row (All / Albums / Singles / EPs) — the filter was a
  crutch for MusicBrainz's near-useless text-relevance `score`. Smart search
  returns the right results without filtering.

## [0.4.1] — 2026-04-16 (was `v11`)

### Added
- Stack-healthcheck KPI — dashboard Stack Health tile shows last-run
  timestamp and issue count from the host cron's report
  (`/mnt/user/data/stack-healthcheck/latest-report.txt`, mounted read-only
  at `/stack-health`). `src/lib/stack-health.ts` parses the header;
  `/api/admin/stack-health` exposes the body.
- Indexer Performance "% grab" column (grabs ÷ queries — the operationally
  useful metric)
- Renamed "% fail" → "% errors" with tooltip showing raw counts

### Fixed
- Indexer stats source: Radarr/Sonarr/Lidarr v6 dropped `/api/v3/indexerstats`;
  switched to Prowlarr's `/api/v1/indexerstats` which is the actual source
  of truth. Aggregation handles direct + RSS query/failure counts.

## [0.4.0] — 2026-04-16 (was `v4`–`v10` batch)

### Added
- Admin dashboard refactor — tabbed layout: Overview / Approvals (with
  badge) / Pipeline (active + recent, with badge) / Analytics / Warnings
  (turns red on critical)
- KPI strip: Stack Health (with down-service chips), Pending Approvals,
  Active Downloads, Download Queue (with progress bar)
- Music singles support (Phase 1–3):
  - MusicBrainz `releaseType` filter (album / single / ep)
  - UI sub-filter chips with SINGLE / EP / ALBUM badges on cards
  - Lidarr narrow-monitor flow via `addSingleReleaseGroup()`: adds artist
    `monitored: false`, enables monitoring on just the requested release
    group, triggers scoped `AlbumSearch`
  - Library-status checks release-group level for singles (not just artist)
  - `releaseType` persisted on `Request` row → admin manual-approves
    preserve narrow-monitor intent
- Service layer extracted: `src/lib/services/{request,admin}.ts`
- Vitest + lint-staged + husky pre-commit; 96 → 106 tests
- Rate limiting (search 30/min, request 10/min, auth 5/min)
- ErrorBoundary wrapping pages; Zod env validation; TTLCache
- `NotificationBell` with 60s poll
- `/api/library-status` merging *arr state into search results
- `/api/quality-profiles` for the request picker
- Prisma migration `20260416163826_add_release_type`

### Fixed
- Admin manual-approve was dropping `releaseType` → singles fell back to
  full-artist monitoring. Now carried end-to-end.

## [0.3.0] — 2026-04-11 (was `v3`)

### Added
- Webhook receivers for Radarr / Sonarr / Lidarr (instant status updates)
- Background status checker with 60s polling + circuit breaker
- Input validation on all POST routes
- NextAuth type declarations (zero `as any` session casts)
- Startup env validation via Zod

### Security
- Webhook token validation: reject when secret undefined (not just
  mismatched)
- Registration gate: block new signups when an admin already exists
- ID format validation on `/api/detail`
- Prisma singleton pattern for production

### Removed
- Whisparr integration (service removed from the stack)

## [0.2.0] — 2026-04-02 → 04 (was `v2`)

### Added
- Notifications (Discord / Slack / generic webhook)
- Audit log for admin actions
- Retry button for stuck approved requests with no `arrId`
- Caching layer (TTLCache — search 5m, detail 15m, health 30s, library 60s)
- Admin UI — pending approvals, live queue, pipeline tracking, analytics

### Fixed
- LazyLibrarian API: plain-text responses on write ops (not JSON)
- LazyLibrarian: books were added as `Skipped` → now explicitly set
  `Wanted` via `queueBook` after `addBook`
- Search UX: faster debounce (350ms → 250ms), shimmer skeletons, "Already
  Requested" shows amber not red

## [0.1.1] — 2026-03-29

### Added
- Whisparr integration (later removed in 0.3.0)
- Detail drawer for search results
- Full service health dashboard

### Fixed
- Docker production build: TS/ESLint errors no longer block builds

## [0.1.0] — 2026-03-27

### Added
- Initial release — unified media request portal
- Next.js 16 + React 19 + TypeScript + Prisma SQLite
- Radarr / Sonarr / Lidarr / LazyLibrarian request routing
- TMDB / MusicBrainz / OpenLibrary search
- Plex SSO + Jellyfin + standalone credential auth
- Docker build + MIT license + README
