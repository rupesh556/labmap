#!/bin/sh
# Installs what is missing, builds the frontend and starts LabMap on http://127.0.0.1:8420
# HOST=0.0.0.0 ./start.sh makes it reachable from your network.
set -e
cd "$(dirname "$0")"
if [ ! -x backend/.venv/bin/uvicorn ]; then
  python3 -m venv backend/.venv
  backend/.venv/bin/pip install -q -r backend/requirements.txt
fi
# A finished build is enough to run; node_modules is only needed to build it again
if [ -d frontend/node_modules ] || [ ! -d frontend/dist ]; then
  # An update may need more than what was installed before
  (cd frontend && { [ node_modules/.package-lock.json -nt package-lock.json ] || npm ci; } && npm run build)
fi
cd backend
exec .venv/bin/python -m uvicorn app.main:app --host "${HOST:-127.0.0.1}" --port "${PORT:-8420}"
