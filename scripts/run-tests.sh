#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
export PYTHONPATH="${ROOT}/raspberry_pi/src"
(cd "${ROOT}/raspberry_pi" && python3 -m pytest -q)
(cd "${ROOT}/server" && npm test)
python3 "${ROOT}/scripts/integration_test.py"
