#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
VENV="${ROOT}/.venv"

echo "Installing gait RSSI collector into ${ROOT}"
sudo apt-get update
sudo apt-get install -y python3 python3-venv python3-pip bluetooth bluez libbluetooth-dev

python3 -m venv "${VENV}"
# shellcheck disable=SC1091
source "${VENV}/bin/activate"
pip install --upgrade pip
pip install -e "${ROOT}/raspberry_pi[dev]"

if [[ ! -f /etc/gait-rssi-collector.env ]]; then
  sudo cp "${ROOT}/.env.example" /etc/gait-rssi-collector.env
  echo "Created /etc/gait-rssi-collector.env — set RECEIVER_TOKEN and WS_SERVER_URL before starting."
fi

sudo mkdir -p /opt
if [[ ! -e /opt/smart-sandal-gait-rssi-test ]]; then
  sudo ln -s "${ROOT}" /opt/smart-sandal-gait-rssi-test
fi

sudo cp "${ROOT}/raspberry_pi/systemd/gait-rssi-collector.service" /etc/systemd/system/gait-rssi-collector.service
sudo systemctl daemon-reload
echo "Install complete. Edit /etc/gait-rssi-collector.env then: sudo systemctl enable --now gait-rssi-collector"
