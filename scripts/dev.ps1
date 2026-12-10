# One command to start TraceLens locally (Windows PowerShell): ClickHouse (Docker), ingest, API and web.
# Does NOT start the OpenTelemetry Demo (separate repo). Safe to run twice: anything already running is left alone.
# Run from the repo root:  powershell -ExecutionPolicy Bypass -File .\scripts\dev.ps1
$ErrorActionPreference = "Stop"             # a failing PowerShell command stops the script (docker and npm are checked by hand)
$root = Split-Path $PSScriptRoot -Parent    # repo root = parent of the scripts folder
$pidFile = Join-Path $PSScriptRoot ".pids"  # remembers the windows we open, so stop.ps1 can close exactly those
Remove-Item $pidFile -ErrorAction SilentlyContinue  # start fresh: old entries from earlier runs would only make stop.ps1 print "already closed"
$ch = @{ "X-ClickHouse-User" = "dev"; "X-ClickHouse-Key" = "dev" }  # local throwaway user from docker-compose.yml

# True if the URL answers with HTTP 200 within 2 s. curl.exe prints 000 when nothing listens.
function Test-Url($url) {
    $code = & curl.exe -s -o NUL -w "%{http_code}" --max-time 2 $url
    return ($code -eq "200")
}

# Polls a URL once per second until it answers, or throws after $seconds (the limits are guesses).
function Wait-Url($name, $url, $seconds) {
    $deadline = (Get-Date).AddSeconds($seconds)
    while ((Get-Date) -lt $deadline) {
        if (Test-Url $url) { Write-Host "  $name ready"; return }
        Start-Sleep -Seconds 1
    }
    throw "$name did not answer within $seconds s ($url). Look at its window for the error."
}

# Opens a new PowerShell window in a repo folder, runs one command there and records the window for stop.ps1.
# PID plus start time is stored, so stop.ps1 never kills an unrelated process that reused the same PID.
function Start-Window($name, $dir, $cmd) {
    $full = "`$Host.UI.RawUI.WindowTitle = 'TraceLens $name'; $cmd"
    $p = Start-Process powershell -WorkingDirectory (Join-Path $root $dir) -ArgumentList "-NoExit", "-Command", $full -PassThru
    Add-Content -Path $pidFile -Value "$name|$($p.Id)|$($p.StartTime.Ticks)"
    Write-Host "  $name started in a new window"
}

# 1. Docker must be running (the script does not start Docker Desktop).
$ErrorActionPreference = "Continue"; docker info *> $null; $dockerOk = ($LASTEXITCODE -eq 0); $ErrorActionPreference = "Stop"
if (-not $dockerOk) { throw "Docker is not running. Start Docker Desktop, wait until it says running, then run this again." }

# 2. ClickHouse
Write-Host "ClickHouse..."
Push-Location $root; docker compose up -d; $composeExit = $LASTEXITCODE; Pop-Location
if ($composeExit -ne 0) { throw "docker compose up failed" }
Wait-Url "ClickHouse" "http://localhost:8123/ping" 60

# 3. Table: a fresh ClickHouse volume is empty, so create `spans` from the schema file if it is missing.
$exists = Invoke-RestMethod -Uri "http://localhost:8123/" -Method Post -Headers $ch -ContentType "text/plain" -Body "EXISTS TABLE spans"
if ("$exists".Trim() -ne "1") {
    Write-Host "  table spans is missing: creating it from schema\001_spans.sql"
    $ddl = Get-Content (Join-Path $root "schema\001_spans.sql") -Raw
    Invoke-RestMethod -Uri "http://localhost:8123/" -Method Post -Headers $ch -ContentType "text/plain" -Body $ddl | Out-Null
}

# 4. Dependencies: npm install only where node_modules does not exist yet.
foreach ($d in "ingest", "api", "web") {
    if (-not (Test-Path (Join-Path $root "$d\node_modules"))) {
        Write-Host "npm install in $d (first run only)..."
        Push-Location (Join-Path $root $d); npm install; $npmExit = $LASTEXITCODE; Pop-Location
        if ($npmExit -ne 0) { throw "npm install failed in $d" }
    }
}

# 5. Start ingest, API and web. The batch values are my guesses, not tuned. Child windows inherit these variables.
$env:BATCH_ROWS = "2000"
$env:BATCH_WAIT_MS = "50"
Write-Host "Services..."
if (Test-Url "http://localhost:4318/stats") { Write-Host "  ingest already running, left alone" } else { Start-Window "ingest" "ingest" "npx tsx src\index.ts" }
if (Test-Url "http://localhost:4320/api/health") { Write-Host "  api already running, left alone" } else { Start-Window "api" "api" "npx tsx src\index.ts" }
if (Test-Url "http://127.0.0.1:5173/") { Write-Host "  web already running, left alone" } else { Start-Window "web" "web" "npm run dev" }

# 6. Wait until all three answer.
Wait-Url "ingest" "http://localhost:4318/stats" 30
Wait-Url "api" "http://localhost:4320/api/health" 30
Wait-Url "web" "http://127.0.0.1:5173/" 60

Write-Host ""
Write-Host "TraceLens is up:"
Write-Host "  Web     http://127.0.0.1:5173/"
Write-Host "  API     http://localhost:4320/api/health"
Write-Host "  Ingest  http://localhost:4318/stats   (send OTLP JSON to /v1/traces)"
Write-Host "Stop with: powershell -ExecutionPolicy Bypass -File .\scripts\stop.ps1"