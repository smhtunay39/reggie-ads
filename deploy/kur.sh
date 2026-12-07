#!/usr/bin/env bash
# Reggie ADS sunucu kurulumu (Ubuntu 22.04 / 24.04). Root olarak, depo klasörünün içinden çalıştırılır:
#   sudo bash deploy/kur.sh ads.alanadin.com sen@ornek.com
# Tekrar çalıştırmak güvenlidir: var olan ayar dosyasına ve veritabanına dokunmaz.
set -euo pipefail

DOMAIN="${1:-}"; ADMIN_EMAIL="${2:-}"
[ -n "$DOMAIN" ] && [ -n "$ADMIN_EMAIL" ] || { echo "Kullanım: sudo bash deploy/kur.sh <alan-adı> <yönetici-e-postası>"; exit 1; }
[ "$(id -u)" -eq 0 ] || { echo "Bu betik root olarak çalıştırılmalı (başına sudo yaz)."; exit 1; }

APP_DIR="$(cd "$(dirname "$0")/.." && pwd)"
DATA_DIR=/var/lib/reggie-ads
ENV_FILE=/etc/reggie-ads.env
PORT="${PORT:-3010}"          # yalnızca sunucunun içinden erişilir; dışarıya Caddy açar
SVC=reggie-ads
say() { printf '\n== %s\n' "$1"; }

say "Gerekli paketler kuruluyor"
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y -qq curl ca-certificates openssl sqlite3 gnupg >/dev/null
if ! command -v caddy >/dev/null; then
  # Önce Ubuntu'nun kendi deposu; orada yoksa Caddy'nin resmi deposu denenir.
  apt-get install -y -qq caddy >/dev/null 2>&1 || {
    curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | gpg --dearmor --yes -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
    curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' > /etc/apt/sources.list.d/caddy-stable.list
    apt-get update -qq && apt-get install -y -qq caddy >/dev/null
  }
fi
command -v caddy >/dev/null || { echo "Caddy kurulamadı. 'apt-get install caddy' çıktısını kontrol et."; exit 1; }

say "Node.js kontrol ediliyor"
node_ok() { command -v node >/dev/null && node -e 'const [a,b]=process.versions.node.split(".").map(Number);process.exit(a>22||(a===22&&b>=13)?0:1)'; }
if ! node_ok; then
  curl -fsSL https://deb.nodesource.com/setup_22.x | bash - >/dev/null
  apt-get install -y -qq nodejs >/dev/null
fi
node_ok || { echo "Node.js 22.13 ya da üstü kurulamadı. 'node -v' çıktısını kontrol et."; exit 1; }
echo "Node $(node -v)"

say "Uygulama kullanıcısı ve veri klasörü"
id reggie >/dev/null 2>&1 || useradd --system --home-dir "$DATA_DIR" --shell /usr/sbin/nologin reggie
mkdir -p "$DATA_DIR/yedek"
chown -R reggie:reggie "$DATA_DIR"; chmod 750 "$DATA_DIR"

say "Bağımlılıklar kuruluyor"
( cd "$APP_DIR" && npm ci --omit=dev --no-audit --no-fund >/dev/null )

NEW_PASS=""
if [ ! -f "$ENV_FILE" ]; then
  say "Ayar dosyası oluşturuluyor: $ENV_FILE"
  NEW_PASS="$(openssl rand -base64 18 | tr -d '/+=' | cut -c1-20)"
  umask 077
  cat > "$ENV_FILE" <<ENV
NODE_ENV=production
PORT=$PORT
DB_FILE=$DATA_DIR/panel.db
ADMIN_EMAIL=$ADMIN_EMAIL
ADMIN_PASSWORD=$NEW_PASS
ALLOW_SIGNUP=0
PAYMENT_PROVIDER=mock
ENV
  umask 022
else
  say "Ayar dosyası zaten var, dokunulmadı: $ENV_FILE"
  PORT="$(grep -E '^PORT=' "$ENV_FILE" | cut -d= -f2 || echo "$PORT")"
fi
chown root:reggie "$ENV_FILE"; chmod 640 "$ENV_FILE"

say "Servis kuruluyor"
cat > /etc/systemd/system/$SVC.service <<UNIT
[Unit]
Description=Reggie ADS
After=network.target

[Service]
User=reggie
Group=reggie
WorkingDirectory=$APP_DIR
EnvironmentFile=$ENV_FILE
ExecStart=$(command -v node) server/index.js
Restart=always
RestartSec=3
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=strict
ProtectHome=true
ReadWritePaths=$DATA_DIR

[Install]
WantedBy=multi-user.target
UNIT
systemctl daemon-reload
systemctl enable -q $SVC
systemctl restart $SVC

say "Web sunucusu (HTTPS) ayarlanıyor"
# Her proje /etc/caddy/sites altında kendi dosyasıyla durur; başka projeler de aynı şekilde eklenebilir.
mkdir -p /etc/caddy/sites
grep -q 'import /etc/caddy/sites/\*.caddy' /etc/caddy/Caddyfile 2>/dev/null || {
  [ -f /etc/caddy/Caddyfile ] && cp /etc/caddy/Caddyfile "/etc/caddy/Caddyfile.yedek.$(date +%s)"
  printf '\nimport /etc/caddy/sites/*.caddy\n' >> /etc/caddy/Caddyfile
}
cat > /etc/caddy/sites/$SVC.caddy <<CADDY
$DOMAIN {
	encode gzip
	reverse_proxy 127.0.0.1:$PORT
}
CADDY
caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile >/dev/null
systemctl enable -q caddy
systemctl reload caddy 2>/dev/null || systemctl restart caddy

say "Günlük yedek zamanlanıyor (her gece 03:15)"
chmod +x "$APP_DIR"/deploy/*.sh
echo "15 3 * * * root $APP_DIR/deploy/yedekle.sh >/dev/null 2>&1" > /etc/cron.d/$SVC

# Güvenlik duvarı açıksa web portlarına izin ver; kapalıysa dokunma (SSH bağlantını kesmemek için).
if command -v ufw >/dev/null && ufw status | grep -q 'Status: active'; then ufw allow 80/tcp >/dev/null; ufw allow 443/tcp >/dev/null; fi

say "Kontrol"
ok=0; for _ in 1 2 3 4 5 6 7 8 9 10; do curl -fsS "http://127.0.0.1:$PORT/api/auth/config" >/dev/null 2>&1 && { ok=1; break; }; sleep 1; done
[ "$ok" -eq 1 ] || { echo "Uygulama yanıt vermiyor. Günlüğe bak: journalctl -u $SVC -n 50"; exit 1; }

echo
echo "Kurulum tamam. Adres: https://$DOMAIN"
echo "(Alan adının A kaydı bu sunucunun IP adresini göstermeli; HTTPS sertifikası ilk açılışta 1-2 dakika sürebilir.)"
if [ -n "$NEW_PASS" ]; then
  echo
  echo "Yönetici girişi:  $ADMIN_EMAIL"
  echo "Yönetici şifresi: $NEW_PASS"
  echo "Bu şifreyi not al ve ilk girişte Hesabım ekranından değiştir. Ayrıca $ENV_FILE dosyasında yazılıdır."
fi
