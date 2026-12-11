#!/bin/sh
# Installs or upgrades Season on a Debian 13 host, as root, from a release bundle
# (deploy/README.md: `npm run release` builds season-<version>.tar.gz).
#   sh install.sh season-<version>.tar.gz
set -eu
BUNDLE=${1:?usage: install.sh season-<version>.tar.gz}
export DEBIAN_FRONTEND=noninteractive

# Packages: Node 24 (NodeSource), PostgreSQL, Caddy.
if ! command -v node >/dev/null || ! node -v | grep -q '^v24\.'; then
  apt-get update -qq && apt-get install -y -qq curl ca-certificates >/dev/null
  curl -fsSL https://deb.nodesource.com/setup_24.x | bash - >/dev/null
  apt-get install -y -qq nodejs >/dev/null
fi
apt-get install -y -qq postgresql caddy >/dev/null

# User, database (peer auth over the socket), directories.
id season >/dev/null 2>&1 || useradd --system --home /var/lib/season --shell /usr/sbin/nologin season
su postgres -c "psql -tAc \"select 1 from pg_roles where rolname='season'\"" | grep -q 1 \
  || su postgres -c "psql -qc 'create role season login'"
su postgres -c "psql -tAc \"select 1 from pg_database where datname='season'\"" | grep -q 1 \
  || su postgres -c "createdb -O season season"
install -d -o season -g season -m 0750 /var/lib/season /var/lib/season/blobs /var/backups/season
install -d -m 0755 /etc/season /srv/season

# Code: unpack next to the running one, then switch.
NEW=/opt/season.new
rm -rf "$NEW" && mkdir -p "$NEW"
tar -xzf "$BUNDLE" -C "$NEW"
(cd "$NEW/server" && npm ci --omit=dev --no-audit --no-fund --loglevel=error)
rm -rf /opt/season.old
[ -d /opt/season ] && mv /opt/season /opt/season.old
mv "$NEW" /opt/season
rm -rf /srv/season/web && cp -r /opt/season/web /srv/season/web
chmod +x /opt/season/deploy/backup.sh

# Config (kept across upgrades), units, Caddy.
[ -f /etc/season/season.env ] || install -m 0640 -g season /opt/season/deploy/season.env.example /etc/season/season.env
grep -q '^SEASON_MCP_SECRET=.' /etc/season/season.env ||
  echo "SEASON_MCP_SECRET=$(head -c 32 /dev/urandom | base64 | tr -d '/+=')" >> /etc/season/season.env
install -m 0644 /opt/season/deploy/season-api.service /opt/season/deploy/season-mcp.service \
  /opt/season/deploy/season-backup.service \
  /opt/season/deploy/season-backup.timer /etc/systemd/system/
install -m 0644 /opt/season/deploy/Caddyfile /etc/caddy/Caddyfile
systemctl daemon-reload
systemctl enable -q season-api season-mcp season-backup.timer caddy
systemctl restart season-api season-mcp
systemctl start season-backup.timer
systemctl reload caddy || systemctl restart caddy
sleep 2
systemctl is-active season-api season-mcp caddy
curl -fsk https://127.0.0.1/api/capabilities >/dev/null && echo "season up: https://season.test/"
