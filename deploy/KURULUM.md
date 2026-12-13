# Sunucuya kurulum

Ubuntu 22.04 ya da 24.04 kurulu bir sunucu ve bu sunucunun IP adresini gösteren bir alan adı (ya da alt alan adı) gerekir.

Kurulum şunları yapar: Node.js 22, uygulama servisi (çökerse kendiliğinden yeniden başlar), HTTPS, her gece veritabanı yedeği. Sunucuda nginx çalışıyorsa site ona eklenir ve sertifika certbot ile alınır (mevcut sitelere dokunulmaz); nginx yoksa Caddy kurulur.

## 1. Alan adını sunucuya yönlendir

Alan adını aldığın yerin DNS ayarlarında bir **A kaydı** ekle:

| Ad | Tür | Değer |
|---|---|---|
| `ads` (ya da istediğin alt alan adı) | A | sunucunun IP adresi |

## 2. Sunucuya bağlan

Kendi bilgisayarında terminal (Windows'ta PowerShell) aç:

```
ssh root@SUNUCU_IP
```

## 3. Sunucuya depoyu okuma izni ver

Depo özel olduğu için sunucunun bir anahtarı olmalı. Sunucuda:

```
ssh-keygen -t ed25519 -N "" -f ~/.ssh/id_ed25519
cat ~/.ssh/id_ed25519.pub
```

Ekrana çıkan `ssh-ed25519 ...` satırını kopyala. GitHub'da `reggie-ads` deposu › **Settings › Deploy keys › Add deploy key** ile yapıştır. "Allow write access" kutusunu **işaretleme**.

## 4. Kodu indir ve kur

```
apt-get update && apt-get install -y git
git clone git@github.com:smhtunay39/reggie-ads.git /opt/reggie-ads
cd /opt/reggie-ads
sudo bash deploy/kur.sh ads.alanadin.com sen@ornek.com
```

İlk `git clone` "Are you sure you want to continue connecting?" diye sorarsa `yes` yaz.

Kurulum bitince ekranda adres ve **yönetici şifresi** yazar. Şifre bir kez gösterilir; not al.

## Meta bağlantısını açma

1. [developers.facebook.com](https://developers.facebook.com) üzerinde bir uygulama oluştur; Marketing API ve Facebook Login ürünlerini ekle.
2. Facebook Login ayarlarında **Valid OAuth Redirect URIs** alanına panel adresinin sonuna `/api/meta/callback` ekleyerek yaz. Örnek: `https://ads.alanadin.com/api/meta/callback`. Adres harfi harfine aynı olmalı.
3. Sunucuda `/etc/reggie-ads.env` dosyasının sonuna şu üç satırı ekle (`nano /etc/reggie-ads.env`):

```
APP_URL=https://ads.alanadin.com
META_APP_ID=uygulama-kimliği
META_APP_SECRET=uygulama-gizli-anahtarı
```

4. `sudo systemctl restart reggie-ads` ile servisi yeniden başlat.
5. Panelde Entegrasyon ekranından "Meta hesabını bağla"ya bas.

Panel `ads_read` ve `ads_management` izinlerini ister. Yönetme izni verilmezse panel yalnızca okur. Otomatik kurallar Meta kampanyaları için varsayılan olarak kapalıdır; Optimizasyon ekranından "Öneri" ya da "Canlı" moda alınır. Uygulama "geliştirme" modundayken yalnızca uygulamada rolü olan kişiler (yönetici, geliştirici, test kullanıcısı) bağlanabilir. Gizli anahtarı değiştirirsen bağlı hesapların yeniden bağlanması gerekir.

## Sonradan

| İş | Komut (sunucuda, `/opt/reggie-ads` içinde) |
|---|---|
| Yeni sürüme güncelle | `sudo bash deploy/guncelle.sh` |
| Elle yedek al | `sudo bash deploy/yedekle.sh` |
| Yönetici şifresini sıfırla | `sudo bash deploy/admin-sifre.sh sen@ornek.com` |
| Günlüğe bak | `journalctl -u reggie-ads -n 100` |
| Servisi yeniden başlat | `sudo systemctl restart reggie-ads` |

- Ayarlar: `/etc/reggie-ads.env` (değiştirince servisi yeniden başlat).
- Veritabanı: `/var/lib/reggie-ads/panel.db`; yedekler `/var/lib/reggie-ads/yedek/` altında, son 14 tanesi saklanır. Yedekler aynı sunucuda durur; arada bir kendi bilgisayarına da indir.
- Site ayarı: nginx'te `/etc/nginx/sites-available/reggie-ads`, Caddy'de `/etc/caddy/sites/reggie-ads.caddy`.
