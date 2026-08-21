$Root = Split-Path -Parent $PSScriptRoot
$fail = 0

Write-Host "=== Python tests ==="
$env:PYTHONPATH = Join-Path $Root "raspberry_pi\src"
Push-Location (Join-Path $Root "raspberry_pi")
python -m pytest -q
if ($LASTEXITCODE -ne 0) { $fail = 1 }
Pop-Location

Write-Host "=== Node tests ==="
Push-Location (Join-Path $Root "server")
npm test
if ($LASTEXITCODE -ne 0) { $fail = 1 }
Pop-Location

Write-Host "=== Integration simulator ==="
python (Join-Path $Root "scripts\integration_test.py")
if ($LASTEXITCODE -ne 0) { $fail = 1 }

exit $fail
