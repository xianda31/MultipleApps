param(
    [string]$OutputDirectory
)

$ErrorActionPreference = 'Stop'
$root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path

if (-not (Get-Command npm -ErrorAction SilentlyContinue)) {
    throw 'npm introuvable. Installez Node.js et npm sur le poste de developpement.'
}
if (-not (Test-Path (Join-Path $root 'node_modules\@angular\cli\bin\ng.js') -PathType Leaf)) {
    throw 'Dependances du projet absentes. Installez-les avant de generer BCSTO Formation.'
}
if (-not $OutputDirectory) {
    $OutputDirectory = Join-Path $root 'dist\bcsto-formation'
} elseif (-not [System.IO.Path]::IsPathRooted($OutputDirectory)) {
    $OutputDirectory = Join-Path $root $OutputDirectory
}
$OutputDirectory = [System.IO.Path]::GetFullPath($OutputDirectory)

Push-Location $root
try {
    Write-Host 'Construction de BCSTO Formation :'
    Write-Host "  Sortie : $OutputDirectory"
    Write-Host 'Le dossier win-unpacked de cette sortie sera reconstruit.'
    & npm run training:package -- "-c.directories.output=$OutputDirectory"
    if ($LASTEXITCODE -ne 0) {
        throw "Echec de la generation BCSTO Formation (code $LASTEXITCODE)."
    }

    $package = Join-Path $OutputDirectory 'win-unpacked'
    foreach ($file in @('BCSTO Formation.exe', 'README-FORMATION.md')) {
        if (-not (Test-Path (Join-Path $package $file) -PathType Leaf)) {
            throw "Generation incomplete : fichier manquant $file dans $package."
        }
    }

    Write-Host ''
    Write-Host "BCSTO Formation genere : $package"
    Write-Host 'Copiez tout le dossier win-unpacked sur la cle USB.'
} finally {
    Pop-Location
}
