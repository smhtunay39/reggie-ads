// Uygulama girişi: HTTP sunucusu, güvenlik başlıkları, rotalar ve zamanlanmış işler.
const path = require('path');
const express = require('express');
const auth = require('./auth');
const billing = require('./billing');
const rules = require('./rules');
const meta = require('./meta');
const strategy = require('./strategy');
const playbooks = require('./playbooks');
const catalog = require('./catalog');
const design = require('./design');

const app = express();
app.set('trust proxy', 1);
app.disable('x-powered-by');
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'same-origin');
  res.setHeader('Content-Security-Policy', "default-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src 'self' data: blob: https:; frame-ancestors 'none'");
  next();
});
// Kampanya yayınlama isteği reklam görselini taşır; yalnızca o uç daha büyük gövde kabul eder.
app.use('/api/meta/publish', express.json({ limit: '1mb' }));
app.use('/api/meta/image', express.json({ limit: '1mb' }));
// Video parçaları ham bayt olarak gelir.
app.use('/api/meta/video', express.raw({ type: 'application/octet-stream', limit: '800kb' }));
app.use('/api/studio/logo', express.json({ limit: '1mb' }));
app.use('/api/studio/images', express.json({ limit: '2mb' }));
// Meta'nın tasarımlı katalog beslemesini ve görsellerini okuduğu herkese açık adresler (oturum gerektirmez).
app.use('/d', design.pub);
app.use(express.json({ limit: '100kb' }));

// Çerezle çalışan API'de siteler arası istek koruması: veri değiştiren istekler özel başlık taşımalı.
app.use('/api', (req, res, next) => {
  if (!['GET', 'HEAD'].includes(req.method) && req.headers['x-requested-with'] !== 'panel') return res.status(403).json({ error: 'Geçersiz istek.' });
  res.setHeader('Cache-Control', 'no-store');
  next();
});
app.use('/api', auth.load);
app.use('/api/auth', auth.router);
app.use('/api/admin', require('./admin'));
app.use('/api/meta', meta.router);
app.use('/api/strategy', strategy.router);
app.use('/api/playbooks', playbooks.router);
app.use('/api/catalog', catalog.router);
// Katalog tasarımı uçları '/api/studio' altındadır; '/api/design' Tasarım (istek) ekranına aittir.
app.use('/api/studio', design.router);
app.use('/api', require('./panel'));
app.use('/api', (req, res) => res.status(404).json({ error: 'Bulunamadı.' }));

app.use(express.static(path.join(__dirname, '..', 'public'), { extensions: ['html'] }));

app.use((err, req, res, next) => {
  const status = err.status || 500;
  if (!err.status) console.error(err);
  res.status(status).json({ error: status >= 500 && !err.status ? 'Beklenmeyen bir hata oluştu.' : err.message });
});

// Zamanlanmış işler: kurallar saatte bir, abonelik kontrolü 6 saatte bir (ve açılışta) çalışır.
function jobs() {
  const safe = (name, fn) => { try { fn(); } catch (e) { console.error('[is] ' + name, e); } };
  safe('abonelik', () => billing.tick());
  setInterval(() => rules.runAll((id) => billing.state(id).locked, meta).catch((e) => console.error('[is] kurallar', e)), 3600000).unref();
  setInterval(() => safe('abonelik', () => billing.tick()), 6 * 3600000).unref();
  // Strateji kararları taze rakamlarla verilsin diye Meta eşitlemesinin hemen ardından çalışır.
  setInterval(() => meta.syncAll().catch((e) => console.error('[is] meta', e)).then(() => strategy.tickAll((id) => billing.state(id).locked)).catch((e) => console.error('[is] strateji', e))
    .then(() => catalog.syncAll((id) => billing.state(id).locked)).catch((e) => console.error('[is] katalog', e)), 3600000).unref();
}

if (require.main === module) {
  const port = Number(process.env.PORT) || 3000;
  app.listen(port, () => { console.log(`Reggie ADS çalışıyor: http://localhost:${port}`); jobs(); });
}
module.exports = app;
