#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
if ! command -v python3 >/dev/null 2>&1; then
  echo "python3 not found on PATH. Install Python 3.11+ and retry." >&2
  exit 1
fi
echo "Starting SolarTwin 3D AI server at http://localhost:8000"
python3 server.py
