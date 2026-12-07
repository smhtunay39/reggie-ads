#!/usr/bin/env bash
# Yönetici şifresini veriye dokunmadan sıfırlar (hesap yoksa oluşturur):  sudo bash deploy/admin-sifre.sh sen@ornek.com
set -euo pipefail
[ -n "${1:-}" ] || { echo "Kullanım: sudo bash deploy/admin-sifre.sh <e-posta>"; exit 1; }
APP_DIR="$(cd "$(dirname "$0")/.." && pwd)"
read -r -s -p "Yeni şifre (en az 8 karakter): " PASS; echo
DB="$(grep -E '^DB_FILE=' /etc/reggie-ads.env | cut -d= -f2)"
cd "$APP_DIR" && sudo -u reggie env DB_FILE="$DB" NEW_ADMIN_PASSWORD="$PASS" node server/admin-sifre.js "$1"
