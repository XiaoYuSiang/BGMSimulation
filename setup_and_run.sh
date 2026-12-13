#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")"

echo "=============================================================="
echo "  BGMSimulation — Auto-Configure & Launch (macOS / Linux)"
echo "=============================================================="

PY_BIN=""
for cand in python3 python; do
  if command -v "$cand" >/dev/null 2>&1; then
    if "$cand" -c "import sys; assert sys.version_info >= (3, 10)" >/dev/null 2>&1; then
      PY_BIN="$cand"
      break
    fi
  fi
done

if [ -z "$PY_BIN" ]; then
  echo "[Auto-Setup] Python 3.10+ not found. Attempting automatic install..."
  if [[ "$OSTYPE" == "darwin"* ]] && command -v brew >/dev/null 2>&1; then
    brew install python@3.12
    PY_BIN="python3"
  elif command -v apt-get >/dev/null 2>&1; then
    sudo apt-get update && sudo apt-get install -y python3
    PY_BIN="python3"
  elif command -v dnf >/dev/null 2>&1; then
    sudo dnf install -y python3
    PY_BIN="python3"
  else
    echo "[Error] Please install Python 3.10+ and re-run ./setup_and_run.sh"
    exit 1
  fi
fi

echo "[1/3] Python: $($PY_BIN --version)"
echo "[2/3] Syncing database..."
"$PY_BIN" tools/db_manager.py sync-sqlite >/dev/null 2>&1 || true
echo "[3/3] Detecting hardware & launching BGMSimulation App..."
exec "$PY_BIN" app_launcher.py "$@"
