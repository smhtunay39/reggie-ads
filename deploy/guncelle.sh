#!/usr/bin/env bash
# Yeni sürümü GitHub'dan çekip servisi yeniden başlatır:  sudo bash deploy/guncelle.sh
set -euo pipefail
[ "$(id -u)" -eq 0 ] || { echo "Root olarak çalıştır (başına sudo yaz)."; exit 1; }
APP_DIR="$(cd "$(dirname "$0")/.." && pwd)"
cd "$APP_DIR"
"$APP_DIR/deploy/yedekle.sh" || echo "Uyarı: güncelleme öncesi yedek alınamadı."
git pull --ff-only
npm ci --omit=dev --no-audit --no-fund >/dev/null
chmod +x deploy/*.sh
systemctl restart reggie-ads
PORT="$(grep -E '^PORT=' /etc/reggie-ads.env | cut -d= -f2)"
for _ in 1 2 3 4 5 6 7 8 9 10; do curl -fsS "http://127.0.0.1:$PORT/api/auth/config" >/dev/null 2>&1 && { echo "Güncellendi: $(git log -1 --format='%h %s')"; exit 0; }; sleep 1; done
echo "Uygulama yanıt vermiyor. Günlüğe bak: journalctl -u reggie-ads -n 50"; exit 1
