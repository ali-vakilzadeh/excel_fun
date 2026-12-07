# Puts the pinned PocketBase (pocketbase.exe) into bin/ and checks its SHA-256.
#   From a folder you already downloaded and unzipped:
#     powershell -File portable-edms2/tools/get-pocketbase.ps1 -From C:/Programs/pocketbase_0.43.0_windows_amd64
#   Or download it (needs internet):
#     powershell -File portable-edms2/tools/get-pocketbase.ps1
# Safe to run again: it does nothing when bin/pocketbase.exe is already the pinned file.
param(
  [string]$From = '',
  [string]$Dest = (Join-Path (Join-Path $PSScriptRoot '..') 'bin')
)

$ErrorActionPreference = 'Stop'
$Version = '0.43.0'
# Since v0.41 PocketBase releases are published on ganigeorgiev.com, not GitHub.
$Url = "https://ganigeorgiev.com/meta/pocketbase/pocketbase/download/v$Version/pocketbase_${Version}_windows_amd64.zip"
# SHA-256 of pocketbase.exe itself (not of the zip), so the same check covers both ways in.
$ExeSha256 = '9d41102da6dd90d6142582aa25a025e0b2a5452442254f48c7daf87de62c52a4'

function Get-ExeHash([string]$path) { (Get-FileHash -Algorithm SHA256 $path).Hash.ToLowerInvariant() }

$exe = Join-Path $Dest 'pocketbase.exe'
if ((Test-Path $exe) -and ((Get-ExeHash $exe) -eq $ExeSha256)) {
  Write-Output ((& $exe --version) -join ' ')
  exit 0
}

$tmp = Join-Path ([System.IO.Path]::GetTempPath()) ("pocketbase-" + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Force $tmp | Out-Null
try {
  if ($From) {
    $src = $From
    if (Test-Path $src -PathType Container) { $src = Join-Path $src 'pocketbase.exe' }
    if (-not (Test-Path $src)) { throw "pocketbase.exe not found in $From" }
  } else {
    $zip = Join-Path $tmp 'pocketbase.zip'
    [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
    $ProgressPreference = 'SilentlyContinue'
    Invoke-WebRequest -Uri $Url -OutFile $zip -UseBasicParsing
    $unz = Join-Path $tmp 'unzipped'
    Expand-Archive -Path $zip -DestinationPath $unz -Force
    $src = Join-Path $unz 'pocketbase.exe'
  }
  $hash = Get-ExeHash $src
  if ($hash -ne $ExeSha256) {
    throw "checksum mismatch: pocketbase.exe should have SHA-256 $ExeSha256 (v$Version windows amd64), this one has $hash"
  }
  New-Item -ItemType Directory -Force $Dest | Out-Null
  Copy-Item -Force $src $exe
} finally {
  Remove-Item -Recurse -Force $tmp -ErrorAction SilentlyContinue
}
Write-Output ((& $exe --version) -join ' ')
