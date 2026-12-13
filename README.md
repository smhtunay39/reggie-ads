# Reggie ADS

Meta ve Google reklamları için çok işletmeli yönetim paneli. Her işletme kendi hesabıyla girer ve yalnızca kendi verisini görür; yönetici (sen) tüm işletmeleri ayrı bir yönetim panelinden yönetir.

## Bu sürümde çalışanlar

- **Hesaplar:** giriş, çıkış, şifre değiştirme, ekip üyesi ekleme/çıkarma. Şifreler bcrypt ile saklanır.
- **İşletme paneli:** ana ekran, reklam yöneticisi, kampanya oluşturma (taslak), optimizasyon kuralları, raporlar, katalog, SEO analizi, AI asistanın hazır soruları, abonelik, hesap ayarları.
- **Kural motoru:** sekiz hazır kural; açık olanlar saatte bir kendiliğinden çalışır, her işlem geçmişe yazılır. Güvenlik sınırları: aynı kampanyaya 24 saatte en fazla bir işlem, bütçesine 72 saatte en fazla bir değişiklik; isteğe bağlı günlük bütçe tavanı; yeniden açma kuralı yalnızca kuralın kendi kapattığı kampanyalara uygulanır.
- **SEO analizi:** verilen sitenin ana sayfasını gerçekten indirir ve 13 kontrol yapar.
- **Abonelik:** 14 günlük deneme, üç paket, paket limitleri (kural, kullanıcı, kampanya, kredi), fatura kaydı, iptal ve yenileme. Süresi biten işletmenin paneli salt okunur olur.
- **Yönetim paneli:** özet (aylık gelir, abone sayıları), işletmeler (yeni işletme aç, sil, paket tanımla, süre uzat, kredi ekle, askıya al, işletme olarak gör), kullanıcılar, paketler (fiyat ve limit düzenleme), faturalar, kayıt defteri.

Herkese açık kayıt **kapalıdır**: işletmeleri yönetici, Yönetim paneli › İşletmeler › "İşletme ekle" ile açar ve giriş bilgilerini sahibine iletir. Kaydı açmak için `ALLOW_SIGNUP=1` ver.

## Henüz bağlı olmayanlar

| Konu | Durum |
|---|---|
| Meta reklam hesabı | **Okuma ve yazma var.** Kampanyalar ve son 30 günün günlük rakamları çekilir, saatte bir yenilenir. Yönetme izni verilmişse panelden kampanya açılıp kapatılır ve kampanya düzeyindeki günlük bütçe değiştirilir. Otomatik kurallar Meta kampanyaları için üç modda çalışır: kapalı (varsayılan), öneri, canlı. Reklam setleri ve reklamlar da rakamlarıyla çekilir; reklam seti bütçesi ve reklam seti/reklam aç-kapa yazılabilir. Raporlarda yaş, cinsiyet, bölge, yerleşim ve cihaz kırılımları vardır (6 saatte bir yenilenir). Kampanya okuma gerçek hesapla denendi; yazma, reklam seti/reklam düzeyi ve kırılımlar yalnızca sahte Meta sunucusuna karşı test edildi. Panelden kampanya yayınlama yok. |
| Google Ads bağlantısı | Yok. |
| Panelden kampanya yayınlama | Yok. Panelde oluşturulan kampanyalar taslak olarak kaydedilir. |
| Gerçek ödeme | Yok. `PAYMENT_PROVIDER=mock` bir test ödeme ekranı açar, tahsilat yapmaz. Kayıt kapalıyken sorun değil; kaydı herkese açmadan önce gerçek sağlayıcı bağlanmalı. |
| Görsel / video üretimi | İstekler kaydedilir, üretim yapılmaz, kredi düşülmez. |
| AI asistanda serbest soru | Yalnızca hazır sorular cevaplanır. |
| E-posta (şifre sıfırlama, davet) | Yok. Ekip üyesi geçici şifreyle eklenir; unutulan şifreyi yönetici, Yönetim paneli › Kullanıcılar ekranından sıfırlar. |

## Bilgisayarında çalıştırma

[Node.js](https://nodejs.org) 22.13 ya da üstü gerekir. Veritabanı için Node'un yerleşik SQLite modülü kullanılır; açılışta bununla ilgili bir "ExperimentalWarning" satırı görürsen sorun değil.

```bash
npm install
npm start
```

Tarayıcıda `http://localhost:3000` adresini aç. İlk açılışta terminalde yönetici hesabının e-postası ve şifresi **bir kez** yazılır; not al. Kendin belirlemek istersen çalıştırmadan önce `ADMIN_EMAIL` ve `ADMIN_PASSWORD` ortam değişkenlerini ver (`.env.example` dosyasına bak).

Testleri çalıştırmak için: `npm test` (sunucuyu bellekte açar, 102 kontrol yapar).

## Sunucuya kurma

Adım adım anlatım: [deploy/KURULUM.md](deploy/KURULUM.md). Özetle sunucuda depoyu indirip `sudo bash deploy/kur.sh <alan-adı> <yönetici-e-postası>` çalıştırılır; güncelleme için `sudo bash deploy/guncelle.sh`.

## Klasör yapısı

```
server/
  index.js    sunucu, güvenlik başlıkları, zamanlanmış işler
  db.js       veritabanı şeması, ilk paketler ve yönetici hesabı
  auth.js     kayıt, giriş, oturum, yetki kontrolleri
  panel.js    işletme panelinin tüm uçları (abonelik dahil)
  admin.js    yönetim panelinin uçları
  billing.js  paketler, deneme, limitler, fatura, ödeme sağlayıcı arayüzü
  meta.js     Meta bağlantısı: giriş, hesap seçimi, kampanya ve rakam eşitleme (salt okuma)
  rules.js    otomatik kurallar ve motor
  seo.js      site tarayıcı
  demo.js     örnek veri
public/
  index.html, app.css, app.js   arayüz (derleme adımı yok)
deploy/                         sunucu kurulum, güncelleme, yedek ve şifre sıfırlama betikleri
test/smoke.mjs                  uçtan uca API testi
test/mock-meta.mjs              testlerde kullanılan sahte Meta sunucusu
```

## Sıradaki adımlar

1. **Gerçek ödeme sağlayıcısı.** `server/billing.js` içindeki `providers` nesnesine yeni bir sağlayıcı eklenir; sağlayıcıdan gelen ödeme bildirimi `billing.confirm()` fonksiyonunu çağırır. Bunun için sağlayıcıdan (ör. iyzico, PayTR) bir üye işyeri hesabı ve test anahtarları gerekir.
2. **Meta'da kalanlar.** Panelden kampanya yayınlama; kuralların reklam seti düzeyinde çalışması.
3. **Google Ads bağlantısı.**
4. **E-posta:** şifre sıfırlama, ekip daveti, fatura bildirimi.
5. **Yasal metinler:** KVKK aydınlatma metni, kullanım koşulları, mesafeli satış sözleşmesi.

