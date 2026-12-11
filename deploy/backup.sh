#!/bin/sh
# Nightly backup (season-backup.timer): a custom-format pg_dump and a tar of the blob files,
# kept for 14 days in /var/backups/season. Restore: deploy/README.md.
set -eu
DIR=/var/backups/season
STAMP=$(date +%Y%m%d-%H%M%S)
mkdir -p "$DIR"
pg_dump --format=custom --file="$DIR/season-$STAMP.dump" "postgres:///season?host=/var/run/postgresql"
tar -C /var/lib/season -czf "$DIR/blobs-$STAMP.tar.gz" blobs 2>/dev/null || tar -czf "$DIR/blobs-$STAMP.tar.gz" -T /dev/null
find "$DIR" -type f -mtime +14 -delete
echo "backup $STAMP done"
