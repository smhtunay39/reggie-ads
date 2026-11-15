// Uçtan uca API testi: bellekte veritabanı ile sunucuyu açar ve ana akışları dener.
process.env.DB_FILE = ':memory:'; process.env.ADMIN_EMAIL = 'admin@test.local'; process.env.ADMIN_PASSWORD = 'admin-sifre-1'; process.env.SEO_ALLOW_PRIVATE = '1'; process.env.ALLOW_SIGNUP = '1';
import http from 'node:http';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const app = require('../server/index.js');
const { db } = require('../server/db.js');
const billing = require('../server/billing.js');
const server = app.listen(0); const base = 'http://127.0.0.1:' + server.address().port;
// SEO testi için küçük bir yerel site
const site = http.createServer((q, s) => { if (q.url === '/robots.txt') return s.end('User-agent: *'); if (q.url !== '/') { s.statusCode = 404; return s.end(); } s.setHeader('content-type', 'text/html'); s.end('<html><head><title>Deneme sitesi ana sayfa başlığı</title><meta name="viewport" content="width=device-width"></head><body><h1>Merhaba</h1><img src="a.png"><a href="/x">x</a></body></html>'); }).listen(0);
const client = () => { let cookie = ''; return async (method, path, body) => {
  const r = await fetch(base + '/api' + path, { method, headers: { 'content-type': 'application/json', 'x-requested-with': 'panel', cookie }, body: body ? JSON.stringify(body) : undefined });
  const sc = r.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0];
  return { status: r.status, body: await r.json() }; }; };
let n = 0; const ok = (name, cond) => { assert.ok(cond, name); n++; };
try {
  const a = client(), b = client(), adm = client(), anon = client();
  ok('oturumsuz 401', (await anon('GET', '/overview')).status === 401);
  ok('başlıksız POST 403', (await fetch(base + '/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).status === 403);
  ok('zayıf şifre reddi', (await a('POST', '/auth/register', { name: 'Ali', email: 'ali@a.com', password: '123', business: 'A Kafe' })).status === 400);
  ok('kayıt A', (await a('POST', '/auth/register', { name: 'Ali', email: 'ali@a.com', password: 'gizli-sifre', business: 'A Kafe', demo: true })).status === 200);
  ok('kayıt B', (await b('POST', '/auth/register', { name: 'Bora', email: 'bora@b.com', password: 'gizli-sifre', business: 'B Klinik' })).status === 200);
  ok('aynı e-posta 409', (await anon('POST', '/auth/register', { name: 'x', email: 'ali@a.com', password: 'gizli-sifre', business: 'x' })).status === 409);
  let me = (await a('GET', '/auth/me')).body;
  ok('deneme aboneliği', me.subscription.status === 'trial' && me.subscription.daysLeft === 14 && !me.subscription.locked);
  const ovA = (await a('GET', '/overview?range=30')).body, ovB = (await b('GET', '/overview')).body;
  ok('demo veri A', ovA.campaigns.length === 5 && ovA.daily.length > 50 && ovA.rulesOn === 3);
  ok('B boş', ovB.campaigns.length === 0);
  const camp = ovA.campaigns[0];
  ok('kiracı izolasyonu', (await b('PATCH', '/campaigns/' + camp.id, { status: 'paused' })).status === 404);
  ok('duraklat', (await a('PATCH', '/campaigns/' + camp.id, { status: 'paused' })).status === 200);
  ok('kampanya oluştur', (await a('POST', '/campaigns', { name: 'Yeni', platforms: ['Meta', 'Google'], daily_budget: 300 })).body.created === 2);
  ok('geçersiz bütçe', (await a('POST', '/campaigns', { platforms: ['Meta'], daily_budget: -5 })).status === 400);
  const run = (await a('POST', '/rules-run')).body.done;
  ok('kurallar çalıştı', run.length > 0);
  ok('bekleme süresi', (await a('POST', '/rules-run')).body.done.length === 0);
  for (const id of ['a2', 'a3']) await a('PUT', '/rules/' + id, { enabled: true });
  ok('kural limiti (deneme=6)', (await a('PUT', '/rules/d2', { enabled: true })).status === 200 && (await a('PUT', '/rules/k1', { enabled: true })).status === 402);
  ok('rapor', (await a('GET', '/reports?platform=Meta')).body.campaigns.every((c) => c.platform === 'Meta'));
  ok('asistan', /En iyi kampanyan/.test((await a('POST', '/assistant', { key: 'best' })).body.answer));
  ok('katalog', (await a('POST', '/catalog/products', { title: 'Ürün', price: 10 })).status === 200 && (await a('GET', '/catalog')).body.products.length === 6);
  const seo = await a('POST', '/seo', { url: 'http://127.0.0.1:' + site.address().port });
  const rep = (await a('GET', '/seo')).body.reports[0];
  ok('seo taraması', seo.status === 200 && rep.score > 0 && rep.checks.find((c) => c.name === 'robots.txt').level === 'ok' && rep.checks.find((c) => c.name === 'Meta açıklaması').level === 'bad');
  ok('ekip ekle', (await a('POST', '/team', { name: 'Ece', email: 'ece@a.com', password: 'gecici-sifre' })).status === 200);
  const ece = client(); await ece('POST', '/auth/login', { email: 'ece@a.com', password: 'gecici-sifre' });
  ok('üye aynı işletmeyi görür', (await ece('GET', '/overview')).body.campaigns.length === 7);
  ok('üye ödeme başlatamaz', (await ece('POST', '/billing/checkout', { planId: 'pro' })).status === 403);
  // abonelik
  const co = (await a('POST', '/billing/checkout', { planId: 'pro' })).body; const tok = co.url.split('/').pop();
  ok('başkası ödeyemez', (await b('POST', '/billing/mock-pay', { token: tok, outcome: 'success' })).status === 404);
  ok('ödeme', (await a('POST', '/billing/mock-pay', { token: tok, outcome: 'success' })).status === 200);
  const bill = (await a('GET', '/billing')).body;
  ok('aktif + fatura + kredi', bill.subscription.status === 'active' && bill.subscription.planId === 'pro' && bill.invoices[0].status === 'paid' && bill.credits === 420);
  ok('çift ödeme yok', (await a('POST', '/billing/mock-pay', { token: tok, outcome: 'success' })).status === 404);
  ok('iptal', (await a('POST', '/billing/cancel', {})).status === 200 && (await a('GET', '/billing')).body.subscription.cancelAtPeriodEnd);
  // deneme bitince kilit
  db.prepare("UPDATE subscriptions SET period_end = '2020-01-01T00:00:00.000Z' WHERE business_id = (SELECT id FROM businesses WHERE name = 'B Klinik')").run(); billing.tick();
  ok('süresi biten kilitli', (await b('GET', '/auth/me')).body.subscription.locked && (await b('POST', '/campaigns', { platforms: ['Meta'], daily_budget: 10 })).status === 402 && (await b('GET', '/overview')).status === 200);
  // admin
  ok('admin değil 403', (await a('GET', '/admin/summary')).status === 403);
  ok('admin giriş', (await adm('POST', '/auth/login', { email: 'admin@test.local', password: 'admin-sifre-1' })).status === 200);
  const sum = (await adm('GET', '/admin/summary')).body;
  ok('özet', sum.businesses === 2 && sum.active === 1 && sum.revenue30 === 3990 && sum.mrr === 0);
  const list = (await adm('GET', '/admin/businesses')).body.businesses; const bB = list.find((x) => x.name === 'B Klinik');
  ok('süre uzat + kredi', (await adm('PATCH', '/admin/businesses/' + bB.id, { extendDays: 7, addCredits: 50 })).status === 200 && !(await b('GET', '/auth/me')).body.subscription.locked);
  ok('askıya al', (await adm('PATCH', '/admin/businesses/' + bB.id, { status: 'suspended' })).status === 200 && (await b('POST', '/campaigns', { platforms: ['Meta'], daily_budget: 10 })).status === 403);
  ok('paket düzenle', (await adm('PUT', '/admin/plans/baslangic', { price: 1250 })).status === 200 && (await adm('GET', '/admin/plans')).body.plans[0].price === 1250);
  ok('işletme olarak gör', (await adm('POST', '/admin/impersonate/' + list.find((x) => x.name === 'A Kafe').id)).status === 200 && (await adm('GET', '/overview')).body.campaigns.length === 7 && (await adm('GET', '/auth/me')).body.impersonating);
  await adm('POST', '/admin/impersonate-stop');
  process.env.ALLOW_SIGNUP = '0';
  ok('kayıt kapalı', (await anon('POST', '/auth/register', { name: 'Z', email: 'z@z.com', password: 'gizli-sifre', business: 'Z' })).status === 403 && (await anon('GET', '/auth/config')).body.signup === false);
  ok('admin işletme açar', (await adm('POST', '/admin/businesses', { business: 'C Mobilya', name: 'Can', email: 'can@c.com', password: 'gecici-sifre', planId: 'pro', days: 365, demo: true })).status === 200);
  ok('admin olmayan açamaz', (await a('POST', '/admin/businesses', { business: 'X', name: 'X', email: 'x@x.com', password: 'gecici-sifre', planId: 'pro', days: 30 })).status === 403);
  const can = client(); await can('POST', '/auth/login', { email: 'can@c.com', password: 'gecici-sifre' }); const cm = (await can('GET', '/auth/me')).body;
  ok('açılan işletme aktif', cm.subscription.status === 'active' && cm.subscription.planId === 'pro' && cm.subscription.daysLeft === 365 && cm.business.credits === 420 && (await can('GET', '/overview')).body.campaigns.length === 5);
  ok('kayıt defteri', (await adm('GET', '/admin/audit')).body.audit.length > 5);
  ok('şifre değiştir', (await a('PUT', '/account/password', { current: 'gizli-sifre', next: 'yeni-sifre-1' })).status === 200);
  ok('demo sil', (await a('DELETE', '/demo')).status === 200 && (await a('GET', '/overview')).body.campaigns.length === 2);
  ok('çıkış', (await a('POST', '/auth/logout')).status === 200 && (await a('GET', '/auth/me')).status === 401);
  console.log(n + ' kontrol geçti');
} finally { server.close(); site.close(); }
