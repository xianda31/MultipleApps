param(
    [string]$DeviceId,
    [string]$ApkPath = "android/app/build/outputs/apk/debug/app-debug.apk",
    [string]$RemoteNamePrefix = "wisepad-refresh",
    [switch]$BuildApk,
    [switch]$Release,
    [switch]$Prod
)

$ErrorActionPreference = "Stop"

function Require-Command {
    param([string]$Name)
    if (-not (Get-Command $Name -ErrorAction SilentlyContinue)) {
        throw "Missing required command: $Name"
    }
}

function Invoke-Checked {
    param(
        [string]$Command,
        [string[]]$Arguments,
        [string]$WorkingDirectory
    )
    Push-Location $WorkingDirectory
    try {
        & $Command @Arguments
        if ($LASTEXITCODE -ne 0) {
            throw "Command failed with exit code ${LASTEXITCODE}: $Command $($Arguments -join ' ')"
        }
    }
    finally {
        Pop-Location
    }
}

function Resolve-DeviceId {
    param([string]$RequestedDeviceId)
    if ($RequestedDeviceId) { return $RequestedDeviceId }
    $devices = @(
        adb devices |
            Select-String "^\S+\s+device$" |
            ForEach-Object { (($_.Line -split "\s+")[0]).Trim() }
    )
    if (-not $devices -or $devices.Count -eq 0) {
        throw "No Android device detected (adb devices)."
    }
    if ($devices.Count -gt 1) {
        throw "Multiple Android devices detected. Re-run with -DeviceId <serial>."
    }
    return [string]$devices[0]
}

Require-Command "adb"

# Stable paths shared between self-heal and BuildApk block
$_rootDir          = (Resolve-Path "$PSScriptRoot\..").Path
$_outputsFile      = Join-Path $_rootDir "amplify_outputs.json"
$_outputsBackup    = Join-Path $_rootDir "amplify_outputs.backup.json"
# Dedicated ppTPE outputs dir -- never confused with the dev/sandbox file
$_pptpeOutputsDir  = Join-Path $PSScriptRoot ".pptpe-outputs"
$_pptpeProdOutputs = Join-Path $_pptpeOutputsDir "amplify_outputs.json"
$_bundleProdOutputs = Join-Path $_rootDir "amplify_outputs.production.json"

# Self-heal: if a previous run was interrupted (Ctrl+C) the backup is still here
if (Test-Path $_outputsBackup) {
    Write-Warning "Found leftover amplify_outputs.backup.json -- restoring (previous run was interrupted)."
    Copy-Item $_outputsBackup $_outputsFile -Force
    Remove-Item $_outputsBackup -Force
    Write-Host "amplify_outputs.json restored from leftover backup."
}

if ($BuildApk) {
    Require-Command "npm"
    Require-Command "npx"

    New-Item -ItemType Directory -Force -Path $_pptpeOutputsDir | Out-Null

    if (-not (Test-Path $_outputsFile)) {
        throw "Sandbox amplify_outputs.json not found. Generate the intended sandbox outputs first."
    }
    Write-Host "Fetching production outputs for the combined Test/Production APK..."
    Invoke-Checked -Command "npx" -Arguments @(
        "ampx", "generate", "outputs", "--branch", "master", "--app-id", "d129hzsf6g08ma",
        "--profile", "amplify-dev", "--out-dir", $_pptpeOutputsDir
    ) -WorkingDirectory $_rootDir
    if (-not (Test-Path $_pptpeProdOutputs)) {
        throw "Production outputs were not generated."
    }
    $sandbox = Get-Content $_outputsFile -Raw | ConvertFrom-Json
    $production = Get-Content $_pptpeProdOutputs -Raw | ConvertFrom-Json
    if (-not $sandbox.auth.user_pool_id -or -not $production.auth.user_pool_id -or
        -not $sandbox.data.url -or -not $production.data.url -or
        $sandbox.auth.user_pool_id -eq $production.auth.user_pool_id -or
        $sandbox.data.url -eq $production.data.url) {
        throw "Sandbox and production outputs must be valid and distinct."
    }
    Copy-Item $_pptpeProdOutputs $_bundleProdOutputs -Force
    if ($Prod) { Write-Host "-Prod is no longer needed: the APK includes both environments." }

    $buildDate = (Get-Date).ToString("yyMMdd")
    $envFile = Join-Path $_rootDir "projects\pptpe\src\environments\environment.ts"
    $envContent = Get-Content $envFile -Raw
    $envContent = $envContent -replace "buildDate: '[^']*'", "buildDate: '$buildDate'"
    [System.IO.File]::WriteAllText($envFile, $envContent, [System.Text.Encoding]::UTF8)
    Write-Host "Build date set to $buildDate"

    Write-Host "Building ppBCSTO web assets..."
    Invoke-Checked -Command "npm" -Arguments @("run", "ng", "--", "build", "pptpe", "--configuration", "production") -WorkingDirectory $_rootDir

    Write-Host "Syncing Capacitor Android project..."
    Invoke-Checked -Command "npx" -Arguments @("cap", "sync", "android") -WorkingDirectory $_rootDir

    $gradleTask = if ($Release) { "assembleRelease" } else { "assembleDebug" }
    $buildKind  = if ($Release) { "release" } else { "debug" }
    Write-Host "Assembling Android $buildKind APK..."
    Invoke-Checked -Command ".\gradlew.bat" -Arguments @($gradleTask) -WorkingDirectory $PSScriptRoot\..\android

    if ($Release -and $ApkPath -eq "android/app/build/outputs/apk/debug/app-debug.apk") {
        $releaseDir = "android/app/build/outputs/apk/release"
        $candidates = @(
            "$releaseDir/app-arm64-v8a-release.apk",
            "$releaseDir/app-release.apk",
            "$releaseDir/app-release-unsigned.apk",
            "$releaseDir/app-armeabi-v7a-release.apk"
        )
        $ApkPath = $candidates | Where-Object { Test-Path $_ } | Select-Object -First 1
        if (-not $ApkPath) { $ApkPath = "$releaseDir/app-arm64-v8a-release.apk" }
    } elseif (-not $Release) {
        $debugDir = "android/app/build/outputs/apk/debug"
        $candidates = @(
            "$debugDir/app-arm64-v8a-debug.apk",
            "$debugDir/app-debug.apk",
            "$debugDir/app-armeabi-v7a-debug.apk"
        )
        $ApkPath = $candidates | Where-Object { Test-Path $_ } | Select-Object -First 1
        if (-not $ApkPath) { $ApkPath = "$debugDir/app-debug.apk" }
    }
}

# Resolve APK path even when not rebuilding
if ($Release -and $ApkPath -eq "android/app/build/outputs/apk/debug/app-debug.apk") {
    $releaseDir = "android/app/build/outputs/apk/release"
    $candidates = @(
        "$releaseDir/app-arm64-v8a-release.apk",
        "$releaseDir/app-release.apk",
        "$releaseDir/app-armeabi-v7a-release.apk"
    )
    $ApkPath = $candidates | Where-Object { Test-Path $_ } | Select-Object -First 1
    if (-not $ApkPath) { $ApkPath = "$releaseDir/app-arm64-v8a-release.apk" }
} elseif (-not $Release -and $ApkPath -eq "android/app/build/outputs/apk/debug/app-debug.apk") {
    $debugDir = "android/app/build/outputs/apk/debug"
    $candidates = @(
        "$debugDir/app-arm64-v8a-debug.apk",
        "$debugDir/app-debug.apk",
        "$debugDir/app-armeabi-v7a-debug.apk"
    )
    $ApkPath = $candidates | Where-Object { Test-Path $_ } | Select-Object -First 1
    if (-not $ApkPath) { $ApkPath = "$debugDir/app-debug.apk" }
}

if (-not (Test-Path $ApkPath)) {
    throw "APK not found: $ApkPath"
}

$resolvedDeviceId = Resolve-DeviceId -RequestedDeviceId $DeviceId
Write-Host "Using device: $resolvedDeviceId"
Write-Host "Installing APK: $ApkPath"

adb -s "$resolvedDeviceId" install -r $ApkPath | Out-Host
if ($LASTEXITCODE -ne 0) { throw "APK installation failed with exit code $LASTEXITCODE." }

Write-Host ""
Write-Host "Installation complete."