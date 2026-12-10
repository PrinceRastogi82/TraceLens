# Stops what dev.ps1 started: the three windows it opened, and the ClickHouse container (data stays in the chdata volume).
# Windows that were already running before dev.ps1 are NOT touched, because dev.ps1 never recorded them.
# Run from the repo root:  powershell -ExecutionPolicy Bypass -File .\scripts\stop.ps1
$ErrorActionPreference = "Stop"
$root = Split-Path $PSScriptRoot -Parent
$pidFile = Join-Path $PSScriptRoot ".pids"

if (Test-Path $pidFile) {
    foreach ($line in Get-Content $pidFile) {
        $name, $id, $ticks = $line -split "\|"
        $p = Get-Process -Id ([int]$id) -ErrorAction SilentlyContinue
        # Same PID is not enough (PIDs get reused): the process name and the start time must match too.
        if ($p -and $p.ProcessName -eq "powershell" -and $p.StartTime.Ticks -eq [int64]$ticks) {
            & taskkill /PID $id /T /F | Out-Null   # /T also ends node, the child of that window
            Write-Host "stopped $name"
        } else {
            Write-Host "$name window was already closed"
        }
    }
    Remove-Item $pidFile
} else {
    Write-Host "no .pids file: dev.ps1 started nothing that this script can stop"
}

Push-Location $root; docker compose stop; Pop-Location   # stop, not down: data is kept
