# Deploying Season (server + web app)

One Debian 13 host (VM, LXC/Incus CT or bare metal) runs PostgreSQL, the backend and Caddy:

| Part | Where |
| --- | --- |
| Web app (built for backend mode) | `/srv/season/web`, served by Caddy |
| Backend (`server/`) | `/opt/season/server`, `season-api.service` as user `season`, `127.0.0.1:4011` |
| MCP server (BACKEND §4.7) | `/opt/season/server`, `season-mcp.service` as user `season`, `127.0.0.1:4015`, Caddy `/mcp` |
| Config | `/etc/season/season.env` (kept across upgrades; every variable in docs/BACKEND.md §7) |
| Database | PostgreSQL `season`, role `season`, peer auth over the socket |
| Blobs | `/var/lib/season/blobs` |
| HTTPS | Caddy (`deploy/Caddyfile`): `/api/*` → the backend, `/mcp` → the MCP server, the OAuth `/.well-known/*` documents → each, the rest → the app (a missing path with a file extension is a `404`, anything else falls back to `index.html`); HTTP redirects |
| MCP OAuth (BACKEND §4.8) | Off until `SEASON_OAUTH_ISSUER` is set in `season.env`; `install.sh` generates `SEASON_MCP_SECRET` |
| Backups | `season-backup.timer` 03:15: `pg_dump` + blob tar in `/var/backups/season`, 14 days |

## Install or upgrade

```sh
npm run release                                   # on a build machine → release/season-<version>-<commit>.tar.gz
scp release/season-*.tar.gz host:/root/season.tar.gz
ssh host 'tar -xzf /root/season.tar.gz ./deploy/install.sh && sh deploy/install.sh /root/season.tar.gz'
```

`install.sh` (root) installs Node 24, PostgreSQL and Caddy when missing, creates the user, database and directories,
unpacks the release next to the running one and switches (`/opt/season.old` keeps the previous one), runs
`npm ci --omit=dev`, installs the units and the Caddyfile, and restarts. It never overwrites `/etc/season/season.env`.

After the first install, open the site and create the first account: sign-up then closes
(`SEASON_SIGNUP=open` in the env file opens it for everyone).

## HTTPS

The shipped Caddyfile answers on any host name with certificates from Caddy's internal CA, so browsers warn until
that CA's root (`/var/lib/caddy/.local/share/caddy/pki/authorities/local/root.crt`) is trusted. For a public name,
put the name in place of `https://` and drop the `tls internal` block: Caddy then gets an ACME certificate.

## Backups and restore

```sh
systemctl start season-backup.service             # a backup now
# Restore into the live database (service stopped):
systemctl stop season-api
su postgres -c 'dropdb season && createdb -O season season'
su -s /bin/sh season -c 'pg_restore -d "postgres:///season?host=/var/run/postgresql" --no-owner /var/backups/season/season-<stamp>.dump'
tar -C /var/lib/season -xzf /var/backups/season/blobs-<stamp>.tar.gz
systemctl start season-api
```

Copy `/var/backups/season` off the host for an off-site copy; the timer keeps only local files.

## Operating

```sh
journalctl -u season-api -f                       # one line per request; flush failures exit (systemd restarts)
systemctl restart season-api                      # reloads all workspaces from the database
systemd-analyze security season-api               # sandbox exposure (1.8 OK)
journalctl -u season-mcp -f                       # the MCP server (errors only)
```
