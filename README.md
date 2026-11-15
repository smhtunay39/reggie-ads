# Reggie ADS

Meta ve Google reklamları için çok işletmeli yönetim paneli. Her işletme kendi hesabıyla girer ve yalnızca kendi verisini görür; yönetici (sen) tüm işletmeleri ayrı bir yönetim panelinden yönetir.

## Bu sürümde çalışanlar

- **Hesaplar:** giriş, çıkış, şifre değiştirme, ekip üyesi ekleme/çıkarma. Şifreler bcrypt ile saklanır.
- **İşletme paneli:** ana ekran, reklam yöneticisi, kampanya oluşturma (taslak), optimizasyon kuralları, raporlar, katalog, SEO analizi, AI asistanın hazır soruları, abonelik, hesap ayarları.
- **Kural motoru:** sekiz hazır kural; açık olanlar saatte bir kendiliğinden çalışır, her işlem geçmişe yazılır. Aynı kampanyaya 24 saatte en fazla bir işlem yapılır.
- **SEO analizi:** verilen sitenin ana sayfasını gerçekten indirir ve 13 kontrol yapar.
- **Abonelik:** 14 günlük deneme, üç paket, paket limitleri (kural, kullanıcı, kampanya, kredi), fatura kaydı, iptal ve yenileme. Süresi biten işletmenin paneli salt okunur olur.
- **Yönetim paneli:** özet (aylık gelir, abone sayıları), işletmeler (yeni işletme aç, paket tanımla, süre uzat, kredi ekle, askıya al, işletme olarak gör), kullanıcılar, paketler (fiyat ve limit düzenleme), faturalar, kayıt defteri.

Herkese açık kayıt **kapalıdır**: işletmeleri yönetici, Yönetim paneli › İşletmeler › "İşletme ekle" ile açar ve giriş bilgilerini sahibine iletir. Kaydı açmak için `ALLOW_SIGNUP=1` ver.

## Henüz bağlı olmayanlar

| Konu | Durum |
|---|---|
| Meta / Google reklam hesabı bağlantısı | Yok. Kampanyalar taslak olarak kaydedilir, yayına çıkmaz. Panel, kayıt sırasında yüklenen **örnek veriyle** çalışır. |
| Gerçek ödeme | Yok. `PAYMENT_PROVIDER=mock` bir test ödeme ekranı açar, tahsilat yapmaz. Kayıt kapalıyken sorun değil; kaydı herkese açmadan önce gerçek sağlayıcı bağlanmalı. |
| Görsel / video üretimi | İstekler kaydedilir, üretim yapılmaz, kredi düşülmez. |
| AI asistanda serbest soru | Yalnızca hazır sorular cevaplanır. |
| E-posta (şifre sıfırlama, davet) | Yok. Ekip üyesi geçici şifreyle eklenir. |

## Bilgisayarında çalıştırma

[Node.js](https://nodejs.org) 22.13 ya da üstü gerekir. Veritabanı için Node'un yerleşik SQLite modülü kullanılır; açılışta bununla ilgili bir "ExperimentalWarning" satırı görürsen sorun değil.

```bash
npm install
npm start
```

Tarayıcıda `http://localhost:3000` adresini aç. İlk açılışta terminalde yönetici hesabının e-postası ve şifresi **bir kez** yazılır; not al. Kendin belirlemek istersen çalıştırmadan önce `ADMIN_EMAIL` ve `ADMIN_PASSWORD` ortam değişkenlerini ver (`.env.example` dosyasına bak).

Testleri çalıştırmak için: `npm test` (sunucuyu bellekte açar, 40 kontrol yapar).

## Sunucuya kurma

Uygulama tek bir Node.js süreci ve tek bir veritabanı dosyasından ibarettir.

1. Kodu sunucuya koy, `npm install --omit=dev` çalıştır.
2. `.env.example` içindeki değişkenleri sunucunun ortam değişkenleri olarak tanımla. `NODE_ENV=production` ve güçlü bir `ADMIN_PASSWORD` şart.
3. `DB_FILE` kalıcı bir diskteki yola işaret etmeli; aksi halde sunucu yeniden başladığında veriler silinir. Bu dosyayı düzenli yedekle.
4. Uygulamanın önüne HTTPS koy (çoğu barındırma hizmeti bunu kendisi yapar). Oturum çerezi canlı ortamda yalnızca HTTPS üzerinden gönderilir.
5. `npm start` ile başlat.

## Klasör yapısı

```
server/
  index.js    sunucu, güvenlik başlıkları, zamanlanmış işler
  db.js       veritabanı şeması, ilk paketler ve yönetici hesabı
  auth.js     kayıt, giriş, oturum, yetki kontrolleri
  panel.js    işletme panelinin tüm uçları (abonelik dahil)
  admin.js    yönetim panelinin uçları
  billing.js  paketler, deneme, limitler, fatura, ödeme sağlayıcı arayüzü
  rules.js    otomatik kurallar ve motor
  seo.js      site tarayıcı
  demo.js     örnek veri
public/
  index.html, app.css, app.js   arayüz (derleme adımı yok)
test/smoke.mjs                  uçtan uca API testi
```

## Sıradaki adımlar

1. **Gerçek ödeme sağlayıcısı.** `server/billing.js` içindeki `providers` nesnesine yeni bir sağlayıcı eklenir; sağlayıcıdan gelen ödeme bildirimi `billing.confirm()` fonksiyonunu çağırır. Bunun için sağlayıcıdan (ör. iyzico, PayTR) bir üye işyeri hesabı ve test anahtarları gerekir.
2. **Meta bağlantısı.** Önce okuma (kampanya ve rakamları çekip `campaigns` / `metrics` tablolarına yazma), sonra yazma (aç/kapa, bütçe, kampanya yayınlama). Kural motoru ve tüm ekranlar bu tablolardan okuduğu için ayrıca değişmez.
3. **Google Ads bağlantısı.**
4. **E-posta:** şifre sıfırlama, ekip daveti, fatura bildirimi.
5. **Yasal metinler:** KVKK aydınlatma metni, kullanım koşulları, mesafeli satış sözleşmesi.

