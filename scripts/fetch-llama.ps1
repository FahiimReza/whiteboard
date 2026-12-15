<# Fetches a llama.cpp Windows build into src-tauri/binaries + resources.
   Usage: scripts/fetch-llama.ps1 [-Variant vulkan|cpu|cuda] [-Tag b13269]
   Default (vulkan) works on NVIDIA/AMD/Intel; use -Variant cuda for NVIDIA
   (also downloads the matching cudart zip). #>
param(
  [ValidateSet("vulkan","cpu","cuda")][string]$Variant = "vulkan",
  [string]$Tag = "b13269"
)
$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
$binDir = Join-Path $root "src-tauri\binaries"
$resDir = Join-Path $root "src-tauri\resources"
New-Item -ItemType Directory -Force $binDir, $resDir | Out-Null
$hdr = @{ "User-Agent" = "whiteboard-build" }
$rel = Invoke-RestMethod -Uri "https://api.github.com/repos/ggml-org/llama.cpp/releases/tags/$Tag" -Headers $hdr -TimeoutSec 30
if ($Variant -eq "cuda") { $assetName = "llama-$Tag-bin-win-cuda-13.5-x64.zip"; $extraName = "cudart-llama-bin-win-cuda-13.5-x64.zip" }
elseif ($Variant -eq "cpu") { $assetName = "llama-$Tag-bin-win-cpu-x64.zip"; $extraName = $null }
else { $assetName = "llama-$Tag-bin-win-vulkan-x64.zip"; $extraName = $null }
$tmp = Join-Path $env:TEMP "llama-$Tag-$Variant"
New-Item -ItemType Directory -Force $tmp | Out-Null
foreach ($name in @($assetName, $extraName) | Where-Object { $_ }) {
  $asset = $rel.assets | Where-Object { $_.name -eq $name }
  if (-not $asset) { throw "asset $name not found in release $Tag" }
  $zip = Join-Path $tmp $name
  if (-not (Test-Path $zip)) { Write-Host "Downloading $name ($([math]::Round($asset.size/1MB,1)) MB)..."; Invoke-WebRequest -Uri $asset.browser_download_url -OutFile $zip -Headers $hdr }
  $dest = Join-Path $tmp ($name -replace '\.zip$','')
  if (-not (Test-Path $dest)) { Expand-Archive -LiteralPath $zip -DestinationPath $dest -Force }
}
# Collect exe + DLLs from all extracted dirs (cudart zip is mostly DLLs)
$files = Get-ChildItem -Recurse $tmp -Include "llama-server.exe","*.dll" | Where-Object { $_.FullName -notmatch '\\core\\' }
$exe = $files | Where-Object { $_.Name -eq "llama-server.exe" } | Select-Object -First 1
if (-not $exe) { throw "llama-server.exe not found in downloaded build" }
Copy-Item $exe.FullName (Join-Path $binDir "llama-server-x86_64-pc-windows-msvc.exe") -Force
foreach ($dll in $files | Where-Object { $_.Name -like "*.dll" }) {
  Copy-Item $dll.FullName (Join-Path $binDir $dll.Name) -Force
  Copy-Item $dll.FullName (Join-Path $resDir $dll.Name) -Force
}
Write-Host "Installed llama-server ($Variant, $Tag) -> $binDir"
Get-ChildItem $binDir | Select-Object Name, @{N='MB';E={[math]::Round($_.Length/1MB,2)}} | Format-Table -AutoSize
