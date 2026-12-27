#!/bin/sh
# Installs LabMap on an Ubuntu or Debian server without Docker: as a service, opened through Apache on port 8080.
# Run it again after "git pull" to update. Your data in /var/lib/labmap stays.
#   sudo ./install-apache.sh        or for another port: sudo WEB_PORT=8090 ./install-apache.sh
set -eu
WEB_PORT="${WEB_PORT:-8080}"
APP=/usr/local/lib/labmap
DATA=/var/lib/labmap
SITE=/etc/apache2/sites-available/labmap.conf
stop() { echo "Stopped: $*" >&2; exit 1; }
say() { echo; echo "== $*"; }

[ "$(id -u)" = 0 ] || stop "run it with sudo: sudo ./install-apache.sh"
command -v apt-get >/dev/null || stop "this script is for Ubuntu and Debian"
cd "$(dirname "$0")"
used() { ss -ltnH "sport = :$1" | grep -q .; }

say "Installing Apache and Python"
export DEBIAN_FRONTEND=noninteractive
apt-get update -q
apt-get install -y -q apache2 python3 python3-venv iproute2 iputils-ping ieee-data curl ca-certificates

if used "$WEB_PORT" && ! grep -qs "^Listen $WEB_PORT$" "$SITE"; then
  stop "port $WEB_PORT is in use by another program. Choose another one: sudo WEB_PORT=8090 ./install-apache.sh"
fi

say "Preparing LabMap (the first time takes a few minutes)"
mkdir -p "$APP" "$DATA"
# Ubuntu 22.04 has an older Python and Node than LabMap needs: get those just for LabMap
[ -x "$APP/tools/bin/uv" ] && [ -x "$APP/tools/bin/nodeenv" ] || { python3 -m venv "$APP/tools" && "$APP/tools/bin/pip" install -q uv nodeenv; }
if [ ! -x "$APP/venv/bin/python" ]; then
  if python3 -c 'import sys; sys.exit(sys.version_info < (3, 11))'; then python3 -m venv "$APP/venv"
  else UV_PYTHON_INSTALL_DIR="$APP/python" "$APP/tools/bin/uv" venv -q --seed --python 3.12 "$APP/venv"; fi
fi
"$APP/venv/bin/python" -m pip install -q -r backend/requirements.txt
[ -x "$APP/node/bin/npm" ] || "$APP/tools/bin/nodeenv" -q --prebuilt --node=22.12.0 "$APP/node"
# Built in a folder of its own, so nothing in this one ends up belonging to root
BUILD="$(mktemp -d)"
trap 'rm -rf "${BUILD:?}"' EXIT
tar -C frontend --exclude=./node_modules --exclude=./dist -cf - . | tar -C "$BUILD" -xf -
(cd "$BUILD" && PATH="$APP/node/bin:$PATH" && npm ci --no-audit --no-fund --loglevel=error && npm run build)

if systemctl is-active -q labmap 2>/dev/null; then systemctl stop labmap; fi
# LabMap ran in Docker before: take its data along. The Docker volume is kept.
if command -v docker >/dev/null && [ -n "$(docker compose ps -q labmap 2>/dev/null)" ]; then
  say "Stopping LabMap in Docker"
  docker compose stop labmap
  [ -e "$DATA/labmap.db" ] || docker compose cp labmap:/data/labmap.db "$DATA/labmap.db"
  docker compose down
fi
# Or with start.sh
if [ ! -e "$DATA/labmap.db" ] && [ -e data/labmap.db ]; then cp data/labmap.db "$DATA/labmap.db"; fi
if used 8420; then stop "port 8420 is in use. If LabMap still runs with start.sh, end that with Ctrl+C and run this again"; fi

mkdir -p "$APP/backend" "$APP/frontend"
rm -rf "$APP/backend/app" "$APP/frontend/dist"
cp -R backend/app "$APP/backend/app"
cp -R "$BUILD/dist" "$APP/frontend/dist"
chmod -R a+rX "$APP/backend" "$APP/frontend"
id labmap >/dev/null 2>&1 || useradd --system --home-dir "$DATA" --shell /usr/sbin/nologin labmap
chown -R labmap: "$DATA"
chmod 700 "$DATA"

say "Starting LabMap"
cat > /etc/systemd/system/labmap.service <<UNIT
[Unit]
Description=LabMap
After=network-online.target
Wants=network-online.target

[Service]
User=labmap
WorkingDirectory=$APP/backend
Environment=LABMAP_DB=$DATA/labmap.db PYTHONUNBUFFERED=1 PYTHONDONTWRITEBYTECODE=1
ExecStart=$APP/venv/bin/python -m uvicorn app.main:app --host 127.0.0.1 --port 8420
Restart=always
RestartSec=3
ProtectSystem=full
PrivateTmp=yes

[Install]
WantedBy=multi-user.target
UNIT
cat > "$SITE" <<CONF
Listen $WEB_PORT
<VirtualHost *:$WEB_PORT>
    ProxyPreserveHost On
    ProxyPass / http://127.0.0.1:8420/ timeout=300
    ProxyPassReverse / http://127.0.0.1:8420/
</VirtualHost>
CONF
systemctl daemon-reload
systemctl enable -q labmap
systemctl restart labmap
a2enmod -q proxy proxy_http
a2ensite -q labmap
apache2ctl configtest
systemctl restart apache2

for _ in 1 2 3 4 5 6 7 8 9 10; do
  if curl -fs -o /dev/null "http://127.0.0.1:$WEB_PORT/api/session"; then
    say "Done. Open http://$(hostname -I | awk '{print $1}'):$WEB_PORT and choose a password right away."
    exit 0
  fi
  sleep 1
done
stop "LabMap doesn't answer. See why with: sudo journalctl -u labmap -n 50"
