param(
    [string]$DeviceId
)

$ErrorActionPreference = 'Stop'
$root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$adb = Join-Path $env:LOCALAPPDATA 'Android\Sdk\platform-tools\adb.exe'
if (-not (Test-Path $adb)) {
    $adbCommand = Get-Command adb -ErrorAction SilentlyContinue
    if (-not $adbCommand) { throw 'ADB introuvable. Installez Android SDK Platform-Tools ou ajoutez adb au PATH.' }
    $adb = $adbCommand.Source
}

if (-not $DeviceId) {
    $devices = @(& $adb devices | Select-String '^\S+\s+device$' | ForEach-Object { ($_.Line -split '\s+')[0] })
    if ($devices.Count -ne 1) {
        throw 'Aucune tablette unique connectee. Indiquez son adresse et son port avec -DeviceId.'
    }
    $DeviceId = $devices[0]
}
if ($DeviceId -notmatch '^[A-Za-z0-9._:-]+$') { throw 'Identifiant ADB invalide.' }

if (-not $env:JAVA_HOME) {
    $studioJava = Join-Path ${env:ProgramFiles} 'Android\Android Studio\jbr'
    if (Test-Path (Join-Path $studioJava 'bin\java.exe')) {
        $env:JAVA_HOME = $studioJava
        $env:Path = "$env:JAVA_HOME\bin;$env:Path"
    } elseif (-not (Get-Command java -ErrorAction SilentlyContinue)) {
        throw 'Java introuvable. Definissez JAVA_HOME ou installez Android Studio.'
    }
}

$sandboxPath = Join-Path $root 'amplify_outputs.json'
$productionPath = Join-Path $root 'amplify_outputs.production.json'
if (-not (Test-Path $sandboxPath) -or -not (Test-Path $productionPath)) {
    throw 'Configurations Amplify Test et Production manquantes.'
}
$sandbox = Get-Content $sandboxPath -Raw | ConvertFrom-Json
$production = Get-Content $productionPath -Raw | ConvertFrom-Json
if (-not $sandbox.auth.user_pool_id -or -not $production.auth.user_pool_id -or
    -not $sandbox.data.url -or -not $production.data.url -or
    $sandbox.auth.user_pool_id -eq $production.auth.user_pool_id -or
    $sandbox.data.url -eq $production.data.url) {
    throw 'Les configurations Amplify Test et Production doivent etre valides et distinctes.'
}

Push-Location $root
try {
    Write-Host 'Construction de ppBCSTO...'
    & npx ng build pptpe --configuration production
    if ($LASTEXITCODE -ne 0) { throw 'Echec du build ppBCSTO.' }
    & npx cap copy android
    if ($LASTEXITCODE -ne 0) { throw 'Echec de la copie Capacitor.' }

    Push-Location (Join-Path $root 'android')
    try {
        & .\gradlew.bat assembleDebug
        if ($LASTEXITCODE -ne 0) { throw 'Echec du build Android.' }
    } finally {
        Pop-Location
    }

    if ($DeviceId.Contains(':')) {
        & $adb disconnect $DeviceId | Out-Host
        & $adb connect $DeviceId | Out-Host
    }
    $state = & $adb -s $DeviceId get-state
    if ($LASTEXITCODE -ne 0 -or $state -ne 'device') {
        throw 'Tablette inaccessible. Reveiller et deverrouiller la tablette, puis verifier le debogage sans fil.'
    }
    $abis = (& $adb -s $DeviceId shell getprop ro.product.cpu.abilist).Trim() -split ','
    if ($LASTEXITCODE -ne 0) { throw 'Impossible de lire les architectures de la tablette.' }

    $apkDir = Join-Path $root 'android\app\build\outputs\apk\debug'
    $metadata = Get-Content (Join-Path $apkDir 'output-metadata.json') -Raw | ConvertFrom-Json
    $element = $null
    foreach ($abi in $abis) {
        $element = $metadata.elements | Where-Object { $_.filters | Where-Object { $_.filterType -eq 'ABI' -and $_.value -eq $abi } } | Select-Object -First 1
        if ($element) { break }
    }
    if (-not $element) { throw "Aucune APK compatible avec la tablette : $($abis -join ', ')." }
    if ($element.versionName -notmatch '^[A-Za-z0-9._-]+$' -or "$($element.versionCode)" -notmatch '^\d+$') {
        throw 'Version APK invalide.'
    }
    $apk = Join-Path $apkDir $element.outputFile
    if (-not (Test-Path $apk)) { throw "APK introuvable : $apk" }
    $remote = "/storage/emulated/0/Download/ppBCSTO-$($element.versionName)-$($element.versionCode)-debug.apk"
    Write-Host "Transfert vers $remote ..."
    & $adb -s $DeviceId push $apk $remote
    if ($LASTEXITCODE -ne 0) { throw 'Echec du transfert ADB.' }
    $localHash = (Get-FileHash -Algorithm SHA256 $apk).Hash.ToLowerInvariant()
    $remoteHash = ((& $adb -s $DeviceId shell sha256sum $remote) -split '\s+')[0]
    if ($LASTEXITCODE -ne 0 -or $localHash -ne $remoteHash) {
        throw 'Verification SHA-256 du fichier sur la tablette impossible ou incorrecte.'
    }
    & $adb -s $DeviceId shell am broadcast -a android.intent.action.MEDIA_SCANNER_SCAN_FILE -d "file://$remote" | Out-Host
    if ($LASTEXITCODE -ne 0) { throw 'APK transferee, mais actualisation des telechargements impossible.' }
    Write-Host "APK verifiee dans Telechargements : ppBCSTO-$($element.versionName)-$($element.versionCode)-debug.apk"
    Write-Host 'Ouvrez ce fichier sur la tablette pour installer la mise a jour.'
} finally {
    Pop-Location
}
