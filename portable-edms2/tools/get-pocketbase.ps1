# Downloads the pinned PocketBase release, checks its SHA-256 and puts pocketbase.exe into bin/.
# Run from anywhere: powershell -File portable-edms2/tools/get-pocketbase.ps1
# Safe to run again: it does nothing when bin/pocketbase.exe is already the pinned version.
param([string]$Dest = (Join-Path (Join-Path $PSScriptRoot '..') 'bin'))

$ErrorActionPreference = 'Stop'
$Version = '0.40.6'
$Url = "https://github.com/pocketbase/pocketbase/releases/download/v$Version/pocketbase_${Version}_windows_amd64.zip"
$Sha256 = '33a2a1d255cadded77346fc7f5de37dca21ba4bad0d9cae0235a50b3b703d6d9'

$exe = Join-Path $Dest 'pocketbase.exe'
if (Test-Path $exe) {
  $have = (& $exe --version) -join ' '
  if ($have -match [regex]::Escape($Version)) {
    Write-Output $have
    exit 0
  }
}

$tmp = Join-Path ([System.IO.Path]::GetTempPath()) ("pocketbase-" + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Force $tmp | Out-Null
try {
  $zip = Join-Path $tmp 'pocketbase.zip'
  [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
  $ProgressPreference = 'SilentlyContinue'
  Invoke-WebRequest -Uri $Url -OutFile $zip -UseBasicParsing
  $hash = (Get-FileHash -Algorithm SHA256 $zip).Hash.ToLowerInvariant()
  if ($hash -ne $Sha256) {
    Remove-Item -Force $zip
    throw "checksum mismatch: expected $Sha256, got $hash"
  }
  $unz = Join-Path $tmp 'unzipped'
  Expand-Archive -Path $zip -DestinationPath $unz -Force
  New-Item -ItemType Directory -Force $Dest | Out-Null
  Copy-Item -Force (Join-Path $unz 'pocketbase.exe') $exe
} finally {
  Remove-Item -Recurse -Force $tmp -ErrorAction SilentlyContinue
}
Write-Output ((& $exe --version) -join ' ')
