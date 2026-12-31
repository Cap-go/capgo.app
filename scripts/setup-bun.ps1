$ErrorActionPreference = 'Stop'

$BunVersion = '1.5.0'
$AssetName = 'bun-windows-x64.zip'
$AssetSha256 = 'a0d14cdac6a3b97cb232fa0786fd371f2634241067e3e6b7f0ed73dcb3054511'

$TempDir = Join-Path $env:RUNNER_TEMP "bun-$BunVersion"
$ArchivePath = Join-Path $TempDir $AssetName
$ExtractPath = Join-Path $TempDir 'extract'
$InstallDir = Join-Path $env:USERPROFILE '.bun\bin'
$MaxDownloadAttempts = 3

Remove-Item -Path $TempDir -Recurse -Force -ErrorAction SilentlyContinue
New-Item -Path $TempDir -ItemType Directory -Force | Out-Null

$AssetUrl = "https://github.com/oven-sh/bun/releases/download/bun-v$BunVersion/$AssetName"
for ($Attempt = 1; $Attempt -le $MaxDownloadAttempts; $Attempt++) {
  try {
    Invoke-WebRequest -Uri $AssetUrl -OutFile $ArchivePath

    $ActualSha256 = (Get-FileHash -Path $ArchivePath -Algorithm SHA256).Hash.ToLowerInvariant()
    if ($ActualSha256 -eq $AssetSha256) {
      break
    }

    throw "Checksum mismatch for $AssetName. Expected $AssetSha256, got $ActualSha256."
  }
  catch {
    if ($Attempt -eq $MaxDownloadAttempts) {
      throw
    }

    Remove-Item -Path $ArchivePath -Force -ErrorAction SilentlyContinue
    Start-Sleep -Seconds (2 * $Attempt)
  }
}

Expand-Archive -Path $ArchivePath -DestinationPath $ExtractPath -Force

$BunExecutable = Get-ChildItem -Path $ExtractPath -Filter 'bun.exe' -File -Recurse | Select-Object -First 1
if (-not $BunExecutable) {
  throw "bun.exe not found in $AssetName."
}

New-Item -Path $InstallDir -ItemType Directory -Force | Out-Null
Copy-Item -Path $BunExecutable.FullName -Destination (Join-Path $InstallDir 'bun.exe') -Force
Copy-Item -Path $BunExecutable.FullName -Destination (Join-Path $InstallDir 'bunx.exe') -Force

"$env:USERPROFILE\.bun\bin" | Out-File -FilePath $env:GITHUB_PATH -Append -Encoding utf8
$env:PATH = "$env:USERPROFILE\.bun\bin;$env:PATH"

bun --version
