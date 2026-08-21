param(
  [string]$Pattern = "gait",
  [string]$WsUrl = "ws://127.0.0.1:8080/ws/receiver"
)

$Root = Split-Path -Parent $PSScriptRoot
$env:PYTHONPATH = Join-Path $Root "raspberry_pi\src"
$Sim = Join-Path $Root "raspberry_pi\simulators\gait_simulator.py"
python $Sim --simulate --pattern $Pattern --ws-url $WsUrl
