# Build LiteNVR Windows Setup Installer (LiteNVR-Setup-1.0.0.exe)
# Usage: powershell -ExecutionPolicy Bypass -File .\installer\build-installer.ps1

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root

Write-Host "=== [1/4] Building React Frontend (web/dist) ===" -ForegroundColor Cyan
Push-Location (Join-Path $root "web")
npm run build
if ($LASTEXITCODE -ne 0) { throw "Frontend build failed" }
Pop-Location

Write-Host "=== [2/4] Verifying bundled binaries (go2rtc.exe & rclone.exe) ===" -ForegroundColor Cyan
if (-not (Test-Path (Join-Path $root "bin\go2rtc.exe"))) {
    throw "bin\go2rtc.exe not found!"
}
if (-not (Test-Path (Join-Path $root "bin\rclone.exe"))) {
    throw "bin\rclone.exe not found!"
}

Write-Host "=== [3/4] Compiling standalone embedded nvr.exe (Windows GUI background mode) ===" -ForegroundColor Cyan
$stageDir = Join-Path $root "dist-installer\stage"
New-Item -ItemType Directory -Force -Path $stageDir | Out-Null
$stagedExe = Join-Path $stageDir "nvr.exe"
go build -tags embedui -ldflags "-H=windowsgui -s -w" -o $stagedExe ./cmd/nvr
if ($LASTEXITCODE -ne 0) { throw "Go build failed" }
Write-Host ("Built standalone nvr.exe ({0:N2} MB)" -f ((Get-Item $stagedExe).Length / 1MB)) -ForegroundColor Green

Write-Host "=== [4/4] Compiling Inno Setup Installer (LiteNVR-Setup-1.0.0.exe) ===" -ForegroundColor Cyan
$isccCandidates = @(
    "$env:LOCALAPPDATA\Programs\Inno Setup 7\ISCC.exe",
    "C:\Program Files\Inno Setup 7\ISCC.exe",
    "C:\Program Files (x86)\Inno Setup 7\ISCC.exe",
    "$env:LOCALAPPDATA\Programs\Inno Setup 6\ISCC.exe",
    "C:\Program Files (x86)\Inno Setup 6\ISCC.exe",
    "C:\Program Files\Inno Setup 6\ISCC.exe"
)
$iscc = $isccCandidates | Where-Object { Test-Path $_ } | Select-Object -First 1
if (-not $iscc) {
    throw "Inno Setup compiler (ISCC.exe) not found! Please install Inno Setup 6 or 7."
}
Write-Host "Using compiler: $iscc"
& $iscc (Join-Path $root "installer\LiteNVR.iss")
if ($LASTEXITCODE -ne 0) { throw "ISCC compilation failed" }

$outExe = Join-Path $root "dist-installer\LiteNVR-Setup-1.0.0.exe"
Write-Host ("=== DONE! Installer ready: {0} ({1:N2} MB) ===" -f $outExe, ((Get-Item $outExe).Length / 1MB)) -ForegroundColor Green

