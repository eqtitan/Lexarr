#Requires -Version 5.1
<#
.SYNOPSIS
    Ship the current master commit to Unraid and swap the running container.

.DESCRIPTION
    Ships the committed HEAD (git archive) to a fresh build directory on
    Unraid, builds a Docker image, and swaps the running container -- with a
    database backup taken while the old container is stopped, and a rollback
    that also restores that backup if the new image migrated the schema.

    The live container is always "lexarr". Before anything is stopped, the
    deploy looks for the existing install: if "lexarr" exists it is updated
    in place (same data volume, backup first); if not, Lexarr is installed
    fresh as "lexarr". A Lexarr container under another name, or another
    container on the port, stops the deploy instead of running two side by
    side. Once the release is live and healthy, every rehearsal container
    (kept test ones such as TEST4LexArr included) is removed.

    Only a commit that is master, pushed, and green in CI is deployed (see
    -Force). The server-side steps live in scripts/deploy-remote.sh, which
    ships with the commit.

.PARAMETER Rehearse
    Build the image and run it on port 5059 against a copy of the live DB
    with dummy keys and notifications off, then tear it down. The live
    container is never touched. Works from any branch.

.PARAMETER RehearseName
    With -Rehearse: run the rehearsal container under this name (for example
    TEST4LexArr) instead of the default throwaway lexarr-rehearse.

.PARAMETER KeepRehearsal
    With -Rehearse and -RehearseName: leave the container running after the
    checks pass, so you can open it and look around before releasing. It uses
    dummy keys, has notifications off and a copy of the DB, and sign-in works
    at http://<UnraidHost>:<RehearsePort>. The live container is never
    touched; a name that is "lexarr" or starts with "lexarr-" is refused. It
    holds its port until removed, and the next real deploy removes it.

.PARAMETER RehearsePort
    Port for the rehearsal container (default 5059).

.PARAMETER Force
    Deploy even if the commit isn't master, isn't pushed, or CI hasn't
    passed for it. Prints a warning; use for emergencies only.

.PARAMETER NoSync
    Skip shipping the source (re-build from the already-shipped commit).

.PARAMETER NoBuild
    Skip the Docker build step and re-use the image already on Unraid.

.PARAMETER UnraidHost
    Optional. If left out, the script finds your server by itself: the
    LEXARR_UNRAID_HOST variable, then the address it remembered last time,
    then the usual Unraid names (tower, tower.local, unraid, unraid.local).
    If none answers it asks once and remembers the answer in
    ~/.lexarr-unraid-host (delete that file to forget it).

.EXAMPLE
    .\deploy.ps1 -Rehearse                              # simplest: finds the server itself
    .\deploy.ps1 -UnraidHost 192.168.1.100 -Rehearse   # try it first
    .\deploy.ps1 -UnraidHost 192.168.1.100 -Rehearse -RehearseName TEST4LexArr -KeepRehearsal
    .\deploy.ps1 -UnraidHost 192.168.1.100             # then deploy
    $env:LEXARR_UNRAID_HOST = "192.168.1.100"            # or set it once
#>
param(
    [switch]$Rehearse,
    [string]$RehearseName = "",
    [switch]$KeepRehearsal,
    [int]$RehearsePort = 5059,
    [switch]$Force,
    [switch]$NoSync,
    [switch]$NoBuild,
    [string]$UnraidHost = "",
    # The container being replaced. Overridable so the rollback path can be
    # exercised against a throwaway container instead of production.
    [string]$ContainerName = "lexarr",
    [int]$HostPort = 5056,
    [string]$DataVolume = "lexarr-data",
    [string]$EnvFile = "/mnt/user/appdata/lexarr/.env"
)

$ErrorActionPreference = "Stop"

# Rehearsal-name checks come first, before anything is shipped or built.
if (($RehearseName -or $KeepRehearsal) -and -not $Rehearse) { throw "-RehearseName and -KeepRehearsal only work with -Rehearse." }
if ($KeepRehearsal -and -not $RehearseName) { throw "-KeepRehearsal needs -RehearseName (for example -RehearseName TEST4LexArr)." }
if ($RehearseName -and $RehearseName -notmatch '^[A-Za-z0-9][A-Za-z0-9_.-]*$') { throw "-RehearseName may only use letters, digits, '_', '.' and '-'." }
if ($RehearseName -and ($RehearseName -ieq "lexarr" -or $RehearseName -ilike "lexarr-*")) { throw "-RehearseName '$RehearseName' is reserved for the live container. Pick another name." }

# ── Find the Unraid server ────────────────────────────────────────────────
$HostFile = Join-Path $HOME ".lexarr-unraid-host"
function Find-Ssh([string]$h) {
    # The IPv4 address of $h if something answers on its SSH port, else $null.
    # The name lookup gets its own 5 seconds: on some networks a name like
    # "tower" takes 2-3 s to resolve, which used to eat the whole connect
    # timeout. The connect itself gets 2 seconds. Returning the address
    # means every later ssh/scp call skips the slow lookup.
    if (-not $h) { return $null }
    try {
        $lookup = [System.Net.Dns]::GetHostAddressesAsync($h)
        if (-not $lookup.Wait(5000)) { return $null }
        $ip = $lookup.Result | Where-Object { $_.AddressFamily -eq 'InterNetwork' } | Select-Object -First 1
        if (-not $ip) { return $null }
        $c = New-Object System.Net.Sockets.TcpClient
        try {
            $iar = $c.BeginConnect($ip, 22, $null, $null)
            if ($iar.AsyncWaitHandle.WaitOne(2000) -and $c.Connected) { return $ip.IPAddressToString }
            return $null
        } finally { $c.Close() }
    } catch { return $null }
}
if (-not $UnraidHost) {
    $saved = if (Test-Path $HostFile) { (Get-Content $HostFile -Raw).Trim() } else { "" }
    $candidates = @($env:LEXARR_UNRAID_HOST, $saved, "tower", "tower.local", "unraid", "unraid.local") | Where-Object { $_ }
    foreach ($h in $candidates) {
        $ip = Find-Ssh $h
        if ($ip) {
            $UnraidHost = $ip
            $shown = if ($ip -eq $h) { $h } else { "$h ($ip)" }
            Write-Host "Found your Unraid server at $shown" -ForegroundColor Green
            break
        }
    }
    if (-not $UnraidHost) {
        Write-Host ""
        Write-Host "  I couldn't find your Unraid server automatically." -ForegroundColor Yellow
        Write-Host "  Please enter its IP address (for example 192.168.1.50) or name."
        Write-Host "  You can see it on the Unraid dashboard or in your router's device list."
        Write-Host "  I'll remember it, so you only have to do this once."
        for ($try = 1; $try -le 3 -and -not $UnraidHost; $try++) {
            $answer = (Read-Host "  Unraid IP or name").Trim()
            if (-not $answer) { Write-Host "  Nothing entered." -ForegroundColor Yellow; continue }
            $ip = Find-Ssh $answer
            if ($ip) { $UnraidHost = $ip }
            else { Write-Host "  Nothing answers SSH (port 22) at '$answer'. Check the address, and that SSH is turned on in Unraid (Settings > Management Access)." -ForegroundColor Yellow }
        }
        if (-not $UnraidHost) { throw "No reachable Unraid server entered. Run again, or pass it directly: .\deploy.ps1 -UnraidHost <ip> -Rehearse" }
    }
}
if ($UnraidHost -notmatch '^[A-Za-z0-9][A-Za-z0-9.:-]*$') { throw "'$UnraidHost' doesn't look like an IP address or host name." }
try { Set-Content -Path $HostFile -Value $UnraidHost -NoNewline } catch { }

# ── Config ────────────────────────────────────────────────────────────────
$UNRAID  = "root@$UnraidHost"
$SSH     = @("-o", "StrictHostKeyChecking=no", $UNRAID)
$BUILDS  = "/mnt/user/appdata/lexarr-build"    # one clean dir per deployed commit
$IMAGE   = "lexarr"
$NETWORK = "arrnet"
$REHEARSAL_PORT = $RehearsePort
# Container hardening: no Linux capabilities, no privilege gain, bounded
# memory and processes (Lexarr uses ~90 MiB and ~65). Keep in step with
# HARDENING in scripts/deploy-remote.sh, so the rehearsal runs the same way.
$HARDENING = "--cap-drop=ALL --security-opt=no-new-privileges --pids-limit=256 --memory=1g"
$VOLUMES = @(
    "/mnt/user/data/stack-healthcheck:/stack-health:ro",
    "${DataVolume}:/app/data"
)
$isProduction = ($ContainerName -eq "lexarr")

function Remote([string]$cmd) { & ssh @SSH $cmd }
function Step([string]$msg) { Write-Host $msg }
function Ok([string]$msg) { Write-Host "      $msg" -ForegroundColor Green }
function Fail([string]$msg) { Write-Host ""; Write-Host "  $msg" -ForegroundColor Red; exit 1 }

# ── Version from package.json ─────────────────────────────────────────────
if (-not (Test-Path "package.json")) {
    Write-Error "Run deploy.ps1 from the lexarr project root (package.json not found)."
    exit 1
}
$version  = (Get-Content "package.json" -Raw | ConvertFrom-Json).version
$gitSha   = (git rev-parse --short HEAD).Trim()
$fullSha  = (git rev-parse HEAD).Trim()
# Every image is tagged with its commit, so v0.20.0 built from two different
# commits can't be confused. v<version> and latest follow the live container.
$shaTag   = "v$version-$gitSha"
$BUILD_DIR = "$BUILDS/$gitSha"
$REMOTE_SCRIPT = "bash $BUILD_DIR/scripts/deploy-remote.sh"

$mode = if ($Rehearse) { "rehearsal on :$REHEARSAL_PORT" } else { "$ContainerName on :$HostPort" }
Write-Host ""
Write-Host "  Lexarr deploy  ->  ${IMAGE}:$shaTag  ->  $UNRAID  ($mode)" -ForegroundColor Cyan
Write-Host ""

# ── 0. Deploy only committed, pushed, CI-green master ─────────────────────
# The image is built from `git archive HEAD`, so uncommitted edits would be
# silently left out. Refuse instead of surprising anyone.
$dirty = (git status --porcelain --untracked-files=no) -join "`n"
if ($dirty) {
    Write-Host "Working tree has uncommitted changes -- commit or stash them first:" -ForegroundColor Red
    Write-Host $dirty
    exit 1
}

if (-not $Rehearse) {
    # There's no branch protection on this repo, so this is the gate that
    # keeps an unreviewed or red commit off the server.
    $problems = @()
    $branch = (git rev-parse --abbrev-ref HEAD).Trim()
    if ($branch -ne "master") { $problems += "on branch '$branch', not master" }
    & git fetch -q origin master
    $remoteSha = (git rev-parse origin/master).Trim()
    if ($fullSha -ne $remoteSha) { $problems += "HEAD $gitSha is not origin/master ($($remoteSha.Substring(0,7)))" }
    $ci = $null
    if (Get-Command gh -ErrorAction SilentlyContinue) {
        # try/catch: Windows PowerShell turns a native command's stderr into
        # a terminating error under ErrorActionPreference=Stop.
        try {
            $ci = (& gh run list --workflow ci.yml --commit $fullSha --event push --limit 1 --json conclusion -q '.[0].conclusion' 2>$null)
        } catch { $ci = $null }
    }
    if ($ci -ne "success") {
        $state = if ($ci) { $ci } else { "no finished run found (or gh missing)" }
        $problems += "CI for $gitSha is not green: $state"
    }
    if ($problems.Count -gt 0) {
        if (-not $Force) {
            Write-Host "Refusing to deploy:" -ForegroundColor Red
            $problems | ForEach-Object { Write-Host "  - $_" }
            Write-Host "Rehearse with -Rehearse, or override with -Force (emergencies only)."
            exit 1
        }
        Write-Host "WARNING: deploying anyway (-Force):" -ForegroundColor Yellow
        $problems | ForEach-Object { Write-Host "  - $_" -ForegroundColor Yellow }
        Write-Host ""
    }
}

# ── 1. Ship the commit ────────────────────────────────────────────────────
# A fresh directory per commit, so files removed from the repo can't linger
# into an image. core.autocrlf=false: with autocrlf on (the Windows default),
# git archive writes CRLF line endings, which breaks shell scripts on Linux.
if (-not $NoSync) {
    Step "[1/4] Shipping commit $gitSha..."
    $archive = Join-Path ([System.IO.Path]::GetTempPath()) "lexarr-$gitSha.tar"
    & git -c core.autocrlf=false archive --format=tar -o $archive HEAD
    if ($LASTEXITCODE -ne 0) { Fail "git archive failed" }
    # Via a temp file, not a pipe: Windows PowerShell can mangle binary
    # data piped between native commands.
    & scp -o StrictHostKeyChecking=no $archive "${UNRAID}:/tmp/lexarr-$gitSha.tar"
    if ($LASTEXITCODE -ne 0) { Remove-Item $archive; Fail "SCP failed" }
    Remove-Item $archive
    Remote "rm -rf $BUILD_DIR && mkdir -p $BUILD_DIR && tar -xf /tmp/lexarr-$gitSha.tar -C $BUILD_DIR && rm -f /tmp/lexarr-$gitSha.tar"
    if ($LASTEXITCODE -ne 0) { Fail "Extracting on Unraid failed" }
    # Keep the three most recent build directories. Only directories named
    # like a commit sha are ever pruned -- anything else under $BUILDS is
    # someone's, not ours (a stale hand-copied source tree once sat there).
    Remote "find $BUILDS -mindepth 1 -maxdepth 1 -type d -regextype posix-extended -regex '.*/[0-9a-f]{7,40}' -printf '%T@ %p\n' | sort -rn | tail -n +4 | cut -d' ' -f2- | xargs -r rm -rf"
    Ok "Done."
    Write-Host ""
}

# ── 2. Docker build ───────────────────────────────────────────────────────
if (-not $NoBuild) {
    Step "[2/4] Building ${IMAGE}:$shaTag on Unraid (this takes ~1 min)..."
    # GIT_SHA/BUILD_TIME are baked in so /api/version reports real provenance.
    $buildTime = (Get-Date).ToUniversalTime().ToString("yyyy-MM-ddTHH:mm:ssZ")
    # pipefail: without it the exit code is grep's, not docker build's -- a
    # masked failure that once tore down the live container (2026-07-06).
    Remote "set -o pipefail; cd $BUILD_DIR && docker build --build-arg GIT_SHA=$gitSha --build-arg BUILD_TIME=$buildTime -t ${IMAGE}:${shaTag} . 2>&1 | grep -E --color=never 'error|Error|ERROR|writing image|naming to|^#[0-9]+ ERROR'"
    if ($LASTEXITCODE -ne 0) {
        Write-Host "Build failed. Run with full output:" -ForegroundColor Red
        Write-Host "  ssh $UNRAID `"cd $BUILD_DIR && docker build -t ${IMAGE}:${shaTag} .`"" -ForegroundColor Yellow
        exit 1
    }
}
# Confirm the image exists before touching anything, whatever the build said.
if ([string]::IsNullOrWhiteSpace((Remote "docker images -q ${IMAGE}:${shaTag}"))) {
    Fail "${IMAGE}:$shaTag does not exist on Unraid. Nothing was changed."
}
Ok "Image ${IMAGE}:$shaTag present."
Write-Host ""

# ── Rehearsal: run against a copy of the live DB, then stop ───────────────
if ($Rehearse) {
    Step "[3/4] Rehearsing..."
    $rehearseArgs = "${IMAGE}:${shaTag} $REHEARSAL_PORT"
    if ($RehearseName) { $rehearseArgs += " $RehearseName" + $(if ($KeepRehearsal) { " keep" } else { "" }) }
    # The address you'll open it at, so sign-in redirects come back there.
    Remote "LEXARR_REHEARSE_URL=http://${UnraidHost}:$REHEARSAL_PORT $REMOTE_SCRIPT rehearse $rehearseArgs"
    if ($LASTEXITCODE -ne 0) { Fail "Rehearsal FAILED (reason above) -- don't deploy until it passes. The live container was not touched." }
    Write-Host ""
    Write-Host "  Rehearsal passed. Deploy with: .\deploy.ps1" -ForegroundColor Green
    if ($RehearseName -and $KeepRehearsal) {
        Write-Host "  $RehearseName is running: http://${UnraidHost}:$REHEARSAL_PORT (testing only; the real deploy removes it)" -ForegroundColor Green
    }
    Write-Host ""
    exit 0
}

# ── Update or fresh install? Decided before anything is stopped ──────────
$previous = "$ContainerName-previous"
if (Remote "docker ps -aq --filter name=^/$previous$") {
    Fail "A '$previous' container already exists (a past deploy didn't finish). Inspect it and remove it before deploying."
}
$preflight = Remote "$REMOTE_SCRIPT preflight $ContainerName $HostPort $EnvFile $NETWORK $DataVolume"
if ($LASTEXITCODE -ne 0) { Fail "Not deploying (reason above). Nothing was changed." }
$preflight | Select-Object -SkipLast 1 | ForEach-Object { Ok $_ }
$installState = ($preflight | Select-Object -Last 1)
$freshInstall = ($installState -eq "fresh")
if ($freshInstall) {
    Ok "No existing install: installing Lexarr fresh as '$ContainerName' on :$HostPort."
} else {
    Ok "Existing install found: updating '$ContainerName' ($($installState -replace '^update ', '')) in place."
}
Write-Host ""

# ── 3. Back up the DB with the old container stopped ──────────────────────
# Stopped first, so no request can land between the backup and the swap.
Step "[3/4] Stopping $ContainerName and backing up its database..."
Remote "docker stop $ContainerName >/dev/null 2>&1; docker rename $ContainerName $previous >/dev/null 2>&1; true"

$backupOut = Remote "$REMOTE_SCRIPT backup $DataVolume $ContainerName-$gitSha $EnvFile"
if ($LASTEXITCODE -ne 0) {
    Remote "docker rename $previous $ContainerName >/dev/null 2>&1; docker start $ContainerName >/dev/null"
    Fail "Database backup failed -- restarted the old container, nothing was changed."
}
$backupPath, $migrationsBefore = (($backupOut | Select-Object -Last 1) -split " ")
Ok "Backup: $backupPath ($migrationsBefore migrations)"
Write-Host ""

# ── 4. Start the new container; roll back (DB too) if it isn't healthy ───
Step "[4/4] Starting ${IMAGE}:$shaTag..."
$volFlags = ($VOLUMES | ForEach-Object { "-v $_" }) -join " "
Remote "docker run -d --name $ContainerName --network $NETWORK -p ${HostPort}:5056 --env-file $EnvFile $volFlags $HARDENING --restart unless-stopped ${IMAGE}:${shaTag}"
$healthy = ($LASTEXITCODE -eq 0)
if ($healthy) {
    # Polls /api/livez for up to 90s (migrations run first), then requires
    # healthz's DB check. An unreachable *arr app only warns.
    Remote "$REMOTE_SCRIPT wait-healthy $HostPort 90 $ContainerName"
    $healthy = ($LASTEXITCODE -eq 0)
}

if (-not $healthy) {
    Write-Host ""
    Write-Host "  New container failed to start or isn't healthy -- rolling back." -ForegroundColor Red
    Remote "docker logs $ContainerName --tail 30 2>&1"
    Remote "docker rm -f $ContainerName >/dev/null 2>&1; true"
    if ($freshInstall) {
        Fail "Fresh install failed to start or isn't healthy (log above). There was no previous install to roll back to; the $DataVolume volume was kept. Check $EnvFile and deploy again."
    }
    # The new image runs `prisma migrate deploy` before the app starts, so a
    # failed deploy may still have changed the schema. The old app can't be
    # trusted on a newer schema: put the pre-deploy DB back first.
    $migrationsAfter = (Remote "$REMOTE_SCRIPT migrations $DataVolume" | Select-Object -Last 1)
    if ($backupPath -ne "none" -and $migrationsAfter -ne $migrationsBefore) {
        Write-Host "  Schema changed ($migrationsBefore -> $migrationsAfter migrations); restoring the pre-deploy DB." -ForegroundColor Yellow
        Remote "$REMOTE_SCRIPT restore $DataVolume $backupPath"
        if ($LASTEXITCODE -ne 0) { Fail "RESTORE FAILED. The old container is stopped as '$previous'. Restore $backupPath by hand before starting it." }
    }
    Remote "docker rename $previous $ContainerName >/dev/null 2>&1; docker start $ContainerName >/dev/null"
    Remote "$REMOTE_SCRIPT wait-healthy $HostPort 90 $ContainerName"
    $oldOk = if ($LASTEXITCODE -eq 0) { "and is healthy" } else { "BUT IS NOT HEALTHY -- check it now" }
    Fail "Deploy failed. Rolled back to the previous container, which is running $oldOk."
}

# Healthy: drop the old container and move the moving tags.
Remote "docker rm $previous >/dev/null 2>&1; true"
if ($isProduction) {
    # Rehearsals (TEST4LexArr and the like) were for testing this release
    # before it went out. It's out: remove them and their DB copies.
    Remote "$REMOTE_SCRIPT retire-rehearsals" | ForEach-Object { Ok $_ }
    Remote "docker tag ${IMAGE}:${shaTag} ${IMAGE}:v$version && docker tag ${IMAGE}:${shaTag} ${IMAGE}:latest"
    # Record what's live in git too. Not a v* tag, so it doesn't look like a
    # release.
    $deployTag = "deployed/$((Get-Date).ToString('yyyyMMdd-HHmm'))-$gitSha"
    & git tag -a $deployTag -m "Deployed v$version ($gitSha) to $UnraidHost" HEAD
    & git push -q origin $deployTag
    if ($LASTEXITCODE -ne 0) { Write-Host "  (couldn't push git tag $deployTag -- push it by hand)" -ForegroundColor Yellow }

    # Keep the 3 newest Lexarr images (this one, the previous one for
    # rollback, one more) and remove older tags plus untagged leftovers
    # from rebuilds. Each image is ~330 MB. An image a container still
    # uses can't be removed, so a failed rmi is fine. Untagged leftovers
    # are matched by the label the Dockerfile sets, so other projects'
    # images are never touched.
    $prune = @'
keep=$(docker image ls lexarr --format '{{.ID}}' | awk '!s[$1]++' | head -n 3); docker image ls lexarr --format '{{.Repository}}:{{.Tag}} {{.ID}}' | while read ref id; do echo $keep | grep -qw $id || { docker rmi $ref >/dev/null 2>&1 && echo "      removed old image $ref"; }; done; docker image prune -f --filter label=org.opencontainers.image.title=lexarr >/dev/null 2>&1; true
'@
    Remote $prune
}

Write-Host ""
$installed = if ($freshInstall) { "installed" } else { "updated" }
Write-Host "  Lexarr v$version ($gitSha) $installed as '$ContainerName', live and healthy at http://${UnraidHost}:$HostPort" -ForegroundColor Green
Write-Host "  Pre-deploy backup: $backupPath" -ForegroundColor Green
Write-Host "  Record this deploy in your deploy log." -ForegroundColor Green
Write-Host ""
