#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
VENV="${ROOT}/.venv"
INSTALL_USER="${SUDO_USER:-$(id -un)}"

if [[ "${INSTALL_USER}" == "root" ]]; then
  echo "Run this installer as the non-root account that will operate the collector." >&2
  exit 1
fi

INSTALL_GROUP="$(id -gn "${INSTALL_USER}")"
UNIT_TMP="$(mktemp)"
trap 'rm -f "${UNIT_TMP}"' EXIT

echo "Installing gait RSSI collector into ${ROOT}"
sudo apt-get update
sudo apt-get install -y python3 python3-venv python3-pip bluetooth bluez libbluetooth-dev

python3 -m venv "${VENV}"
# shellcheck disable=SC1091
source "${VENV}/bin/activate"
pip install --upgrade pip
pip install -e "${ROOT}/raspberry_pi[dev]"
sudo usermod -aG bluetooth "${INSTALL_USER}"

if [[ ! -f /etc/gait-rssi-collector.env ]]; then
  sudo cp "${ROOT}/.env.example" /etc/gait-rssi-collector.env
  echo "Created /etc/gait-rssi-collector.env — set RECEIVER_TOKEN and WS_SERVER_URL before starting."
fi

sudo mkdir -p /opt
if [[ ! -e /opt/smart-sandal-gait-rssi-test ]]; then
  sudo ln -s "${ROOT}" /opt/smart-sandal-gait-rssi-test
fi

sed \
  -e "s/__GAIT_RSSI_USER__/${INSTALL_USER}/g" \
  -e "s/__GAIT_RSSI_GROUP__/${INSTALL_GROUP}/g" \
  "${ROOT}/raspberry_pi/systemd/gait-rssi-collector.service" > "${UNIT_TMP}"
sudo install -m 0644 "${UNIT_TMP}" /etc/systemd/system/gait-rssi-collector.service
sudo systemctl daemon-reload
echo "Install complete for ${INSTALL_USER}. Re-login for Bluetooth group membership, edit /etc/gait-rssi-collector.env, then enable the service."
