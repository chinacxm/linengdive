param(
  [string]$Version = "latest",
  [string]$InstallDir = "$env:LOCALAPPDATA\linengdive",
  [switch]$DryRun
)

$ErrorActionPreference = "Stop"
$Repo = "chinacxm/linengdive"

if ($Version -eq "latest") {
  if ($DryRun) {
    $VerNum = "0.7.0"
  } else {
    $rel = Invoke-RestMethod -Uri "https://api.github.com/repos/$Repo/releases/latest" -Headers @{ "User-Agent" = "linengdive-installer" }
    $VerNum = ($rel.tag_name -replace '^v', '')
  }
} else {
  $VerNum = ($Version -replace '^v', '')
}

$Tag = "v$VerNum"
$Asset = "linengdive-$VerNum-win-x64.zip"
$BaseUrl = "https://github.com/$Repo/releases/download/$Tag"
$AssetUrl = "$BaseUrl/$Asset"
$SumsUrl = "$BaseUrl/SHA256SUMS"

if ($DryRun) {
  [PSCustomObject]@{
    ok = $true
    dryRun = $true
    platform = "windows"
    version = $VerNum
    asset = $Asset
    assetUrl = $AssetUrl
    checksumUrl = $SumsUrl
    installDir = $InstallDir
  } | ConvertTo-Json
  exit 0
}

if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
  Write-Warning "Node.js >= 22.6.0 was not found in PATH. Download from https://nodejs.org/ before launching linengdive."
}

$TmpDir = Join-Path ([System.IO.Path]::GetTempPath()) ("linengdive-install-" + [Guid]::NewGuid().ToString("N"))
New-Item -ItemType Directory -Path $TmpDir -Force | Out-Null

try {
  $ZipPath = Join-Path $TmpDir $Asset
  $SumsPath = Join-Path $TmpDir "SHA256SUMS"

  Write-Host "[linengdive] Downloading $Asset ($Tag)..."
  Invoke-WebRequest -Uri $AssetUrl -OutFile $ZipPath -UseBasicParsing
  Invoke-WebRequest -Uri $SumsUrl -OutFile $SumsPath -UseBasicParsing

  $ExpectedLine = (Get-Content $SumsPath | Where-Object { $_ -match ("\s+" + [regex]::Escape($Asset) + "$") } | Select-Object -First 1)
  if (-not $ExpectedLine) {
    throw "Security abort: $Asset not found in SHA256SUMS."
  }
  $ExpectedHash = ($ExpectedLine -split '\s+')[0].ToLowerInvariant()
  $ActualHash = (Get-FileHash -Path $ZipPath -Algorithm SHA256).Hash.ToLowerInvariant()

  if ($ExpectedHash -ne $ActualHash) {
    throw "Security abort: SHA-256 mismatch! Expected=$ExpectedHash Actual=$ActualHash"
  }
  Write-Host "[linengdive] SHA-256 verified OK ($ActualHash)."

  $ExtractDir = Join-Path $TmpDir "extracted"
  Expand-Archive -Path $ZipPath -DestinationPath $ExtractDir -Force
  $SourceRoot = Join-Path $ExtractDir ("linengdive-$VerNum-win-x64")

  if (Test-Path $InstallDir) {
    Remove-Item -Path $InstallDir -Recurse -Force
  }
  Move-Item -Path $SourceRoot -Destination $InstallDir

  # Create Start Menu shortcut
  try {
    $StartMenu = Join-Path $env:APPDATA "Microsoft\Windows\Start Menu\Programs"
    $ShortcutPath = Join-Path $StartMenu "linengdive.lnk"
    $WshShell = New-Object -ComObject WScript.Shell
    $Shortcut = $WshShell.CreateShortcut($ShortcutPath)
    $Shortcut.TargetPath = Join-Path $InstallDir "linengdive.bat"
    $Shortcut.WorkingDirectory = $InstallDir
    $Shortcut.Description = "linengdive Dual-Brain Desktop Control Agent"
    $Shortcut.Save()
  } catch {
    Write-Verbose "Skipped Start Menu shortcut creation: $($_.Exception.Message)"
  }

  Write-Host "[linengdive] Installed to $InstallDir"
  Write-Host "[linengdive] Launch with: & `"$InstallDir\start-linengdive.ps1`""
} finally {
  Remove-Item -Path $TmpDir -Recurse -Force -ErrorAction SilentlyContinue
}
