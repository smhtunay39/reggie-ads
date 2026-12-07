#!/usr/bin/env bash
# Veritabanının tutarlı bir kopyasını alır ve son 14 yedeği saklar.
set -euo pipefail
DB="$(grep -E '^DB_FILE=' /etc/reggie-ads.env | cut -d= -f2)"
DEST="$(dirname "$DB")/yedek"
[ -f "$DB" ] || { echo "Veritabanı bulunamadı: $DB"; exit 1; }
mkdir -p "$DEST"
OUT="$DEST/panel-$(date +%F-%H%M).db"
sqlite3 "$DB" ".backup '$OUT'"
ls -1t "$DEST"/panel-*.db | tail -n +15 | xargs -r rm -f
echo "Yedek alındı: $OUT"
