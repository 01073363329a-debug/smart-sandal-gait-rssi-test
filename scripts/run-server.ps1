param(
  [int]$Port = 8080
)

$Root = Split-Path -Parent $PSScriptRoot
$Server = Join-Path $Root "server"
$EnvFile = Join-Path $Root ".env"

if (-not (Test-Path (Join-Path $Server "node_modules"))) {
  Write-Host "Installing server dependencies..."
  Push-Location $Server
  npm install
  Pop-Location
}

if (-not (Test-Path $EnvFile)) {
  Copy-Item (Join-Path $Root ".env.example") $EnvFile
  Write-Host "Created .env from .env.example. Set RECEIVER_TOKEN before connecting a Pi."
}

$env:SERVER_PORT = "$Port"
Set-Location $Server
node src/index.js
