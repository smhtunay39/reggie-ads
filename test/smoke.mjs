// Uçtan uca API testi: bellekte veritabanı ile sunucuyu açar ve ana akışları dener.
process.env.DB_FILE = ':memory:'; process.env.ADMIN_EMAIL = 'admin@test.local'; process.env.ADMIN_PASSWORD = 'admin-sifre-1'; process.env.SEO_ALLOW_PRIVATE = '1'; process.env.ALLOW_SIGNUP = '1'; process.env.META_SYNC_DAYS = '30'; process.env.META_FULL_EVERY_HOURS = '0';
import http from 'node:http';
import assert from 'node:assert/strict';
import { startMock } from './mock-meta.mjs';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const app = require('../server/index.js');
const { db } = require('../server/db.js');
const billing = require('../server/billing.js');
const server = app.listen(0); const base = 'http://127.0.0.1:' + server.address().port;
// SEO testi için küçük bir yerel site
const site = http.createServer((q, s) => { if (q.url === '/robots.txt') return s.end('User-agent: *'); if (q.url !== '/') { s.statusCode = 404; return s.end(); } s.setHeader('content-type', 'text/html'); s.end('<html><head><title>Deneme sitesi ana sayfa başlığı</title><meta name="viewport" content="width=device-width"></head><body><h1>Merhaba</h1><img src="a.png"><a href="/x">x</a></body></html>'); }).listen(0);
const client = () => { let cookie = ''; const f = async (method, path, body) => {
  const r = await fetch(base + '/api' + path, { method, headers: { 'content-type': 'application/json', 'x-requested-with': 'panel', cookie }, body: body ? JSON.stringify(body) : undefined });
  const sc = r.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0];
  return { status: r.status, body: await r.json() }; }; f.cookie = () => cookie; return f; };
const mock = startMock();
const cb = async (cl, qs) => (await fetch(base + '/api/meta/callback?' + qs, { redirect: 'manual', headers: { cookie: cl.cookie() } })).headers.get('location');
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
  const seo = await a('POST', '/seo', { url: 'http://127.0.0.1:' + site.address().port });
  const rep = (await a('GET', '/seo')).body.reports[0];
  ok('seo taraması', seo.status === 200 && rep.score > 0 && rep.checks.find((c) => c.name === 'robots.txt').level === 'ok' && rep.checks.find((c) => c.name === 'Meta açıklaması').level === 'bad');
  ok('ekip ekle', (await a('POST', '/team', { name: 'Ece', email: 'ece@a.com', password: 'gecici-sifre' })).status === 200);
  const ece = client(); await ece('POST', '/auth/login', { email: 'ece@a.com', password: 'gecici-sifre' });
  ok('üye aynı işletmeyi görür', (await ece('GET', '/overview')).body.campaigns.length === 7);
  ok('üye ödeme başlatamaz', (await ece('POST', '/billing/checkout', { planId: 'pro' })).status === 403);
  // Meta bağlantısı (sahte Meta sunucusuna karşı)
  ok('meta ayarsız', (await a('GET', '/meta/status')).body.configured === false && (await a('POST', '/meta/connect')).status === 503);
  Object.assign(process.env, { META_APP_ID: 'app1', META_APP_SECRET: 'sir', APP_URL: 'https://ads.test', META_GRAPH_URL: mock.base(), META_DIALOG_URL: mock.base() });
  ok('üye bağlayamaz', (await ece('POST', '/meta/connect')).status === 403);
  const dlg = new URL((await a('POST', '/meta/connect')).body.url);
  ok('giriş adresi', dlg.pathname === '/v27.0/dialog/oauth' && dlg.searchParams.get('client_id') === 'app1' && dlg.searchParams.get('scope') === 'ads_read,ads_management,pages_show_list,pages_read_engagement,business_management,catalog_management' && dlg.searchParams.get('redirect_uri') === 'https://ads.test/api/meta/callback');
  ok('uydurma state reddi', (await cb(a, 'code=iyi-kod&state=uydurma')).endsWith('meta=gecersiz'));
  const stB = new URL((await a('POST', '/meta/connect')).body.url).searchParams.get('state');
  ok('başka işletme state kullanamaz', (await cb(b, 'code=iyi-kod&state=' + stB)).endsWith('meta=gecersiz') && (await b('GET', '/meta/status')).body.connected === false);
  const stC = new URL((await a('POST', '/meta/connect')).body.url).searchParams.get('state');
  ok('kullanıcı iptali', (await cb(a, 'error=access_denied&error_reason=user_denied&state=' + stC)).endsWith('meta=iptal'));
  ok('bağlan', (await cb(a, 'code=iyi-kod&state=' + dlg.searchParams.get('state'))).endsWith('meta=hesap'));
  ok('state tek kullanımlık', (await cb(a, 'code=iyi-kod&state=' + dlg.searchParams.get('state'))).endsWith('meta=gecersiz'));
  let ms = (await a('GET', '/meta/status')).body;
  ok('bağlı, hesap seçilmedi', ms.connected && !ms.account && ms.userName === 'Ali Reklamcı' && ms.expiresAt > new Date(Date.now() + 50 * 86400000).toISOString());
  ok('anahtar şifreli saklanıyor', !db.prepare('SELECT token_enc FROM meta_connections').get().token_enc.includes('uzun-anahtar'));
  ok('hesap listesi', (await a('GET', '/meta/accounts')).body.accounts.length === 2 && (await a('POST', '/meta/account', { id: '999' })).status === 404);
  ok('hesap seç + eşitle', (await a('POST', '/meta/account', { id: '111' })).body.campaigns === 2);
  const mc = (await a('GET', '/overview')).body.campaigns.filter((c) => c.source === 'meta'), c1 = mc.find((c) => c.name === 'Satış kampanyası'), c2 = mc.find((c) => c.name === 'Form kampanyası');
  ok('kampanya ve rakamlar', mc.length === 2 && c1.daily_budget === 250 && c1.status === 'active' && c1.spend === 220.5 && c1.revenue === 1340 && c1.conv === 10 && c1.clicks === 160 && c1.goal === 'Satış' && c2.status === 'paused' && c2.conv === 5);
  ok('tekrar eşitleme çoğaltmaz', (await a('POST', '/meta/sync')).status === 200 && (await a('GET', '/overview')).body.campaigns.filter((c) => c.source === 'meta').length === 2 && (await a('GET', '/meta/status')).body.lastSync);
  ok('meta kampanyası salt okunur', (await a('PATCH', '/campaigns/' + c1.id, { status: 'paused' })).status === 409 && (await a('DELETE', '/campaigns/' + c1.id)).status === 409);
  db.prepare('DELETE FROM actions').run(); await a('POST', '/rules-run');
  ok('kurallar meta kampanyasına dokunmaz', !db.prepare("SELECT 1 FROM actions WHERE campaign_name IN ('Satış kampanyası','Form kampanyası')").get() && (await a('GET', '/overview')).body.campaigns.find((c) => c.id === c1.id).daily_budget === 250);
  ok('diğer işletme görmez', (await b('GET', '/overview')).body.campaigns.length === 0);
  // --- reklam setleri, reklamlar, kırılımlar ---
  const sets = (await a('GET', '/meta/nodes?level=adset')).body.nodes, adsL = (await a('GET', '/meta/nodes?level=ad')).body.nodes;
  const s1 = sets.find((x) => x.name === 'Geniş kitle'), s2 = sets.find((x) => x.name === 'İstanbul 25-45'), a1n = adsL.find((x) => x.name === 'Görsel A');
  ok('reklam setleri', sets.length === 2 && s1.spend === 220.5 && s1.revenue === 1340 && s1.campaign === 'Satış kampanyası' && s2.daily_budget === 50 && s2.status === 'paused');
  ok('reklamlar', adsL.length === 3 && a1n.spend === 180 && a1n.revenue === 1100 && a1n.adset === 'Geniş kitle' && !adsL.some((x) => x.name === 'Silinmiş'));
  const iso = (off) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Istanbul' }).format(new Date(Date.now() - off * 86400000));
  const spendOf = async (q) => (await a('GET', '/overview?' + q)).body.campaigns.find((x) => x.name === 'Satış kampanyası').spend;
  ok('bugün / dün süzgeci', (await spendOf('range=today')) === 0 && (await spendOf('range=yesterday')) === 120.5 && (await spendOf('range=30')) === 220.5);
  ok('özel tarih aralığı', (await spendOf('from=' + iso(29) + '&to=' + iso(2))) === 100 && (await spendOf('from=' + iso(1) + '&to=' + iso(1))) === 120.5);
  // Meta'daki gibi "son N gün" dün biter, bugünü içermez; işlem geçmişi ise bugünü de gösterir.
  db.prepare('INSERT INTO metrics (campaign_id, day, spend, revenue, conv, clicks, impr) SELECT campaign_id, ?, 7, 0, 0, 1, 10 FROM metrics WHERE day = ? AND spend = 120.5').run(iso(0), iso(1));
  ok('son N gün bugünü içermez', (await spendOf('range=30')) === 220.5 && (await spendOf('range=7')) === 120.5 && (await spendOf('range=3')) === 120.5 && (await spendOf('range=today')) === 7 && (await spendOf('from=' + iso(29) + '&to=' + iso(0))) === 227.5);
  db.prepare('DELETE FROM metrics WHERE day = ? AND spend = 7').run(iso(0));
  ok('bozuk tarih son 30 güne düşer', (await spendOf("from=2026-13-99&to=x' OR 1=1")) === 220.5 && (await spendOf('from=' + iso(0) + '&to=' + iso(5))) === 220.5);
  ok('rapor ve reklam seti aralığı', (await a('GET', '/reports?range=yesterday')).body.daily.every((d) => d.day === iso(1)) && (await a('GET', '/meta/nodes?level=adset&range=today')).body.nodes.find((x) => x.name === 'Geniş kitle').spend === 0);
  const rc = (await a('GET', '/meta/reach?range=7')).body.reach, c1id = (await a('GET', '/overview')).body.campaigns.find((q) => q.source === 'meta' && q.spend > 200).id, rs = (await a('GET', '/meta/reach?level=adset&range=7')).body.reach;
  ok('erişim dönem toplamı olarak gelir', rc[c1id].reach === 3100 && Math.abs(rc[c1id].frequency - 2.258) < 1e-9 && Object.keys(rc).length === 1 && rs[sets.find((q) => q.name === 'Geniş kitle').id].reach === 3100);
  const rcN = mock.state.reachCalls; await a('GET', '/meta/reach?range=7');
  ok('erişim önbellekten gelir, başka işletmeye sızmaz', mock.state.reachCalls === rcN && Object.keys((await b('GET', '/meta/reach?range=7')).body.reach).length === 0);
  ok('aralık süzgeci', (await a('GET', '/meta/nodes?level=adset&range=7')).body.nodes.find((x) => x.name === 'Geniş kitle').spend === 120.5);
  ok('kampanyada reklam seti bütçesi', (await a('GET', '/overview')).body.campaigns.find((c) => c.name === 'Form kampanyası').adset_budget === 50 && (await a('GET', '/overview')).body.campaigns.find((c) => c.name === 'Satış kampanyası').daily_budget === 250);
  const bd = (await a('GET', '/meta/breakdowns')).body.breakdowns;
  ok('kırılımlar', Object.keys(bd).sort().join() === 'age,device,gender,placement,region' && bd.age[0].label === '25-34' && bd.age[0].spend === 150 && bd.age[0].revenue === 900 && bd.placement[0].label === 'instagram / instagram_reels' && bd.device.length === 2);
  ok('diğer işletme görmez (düzeyler)', (await b('GET', '/meta/nodes?level=ad')).body.nodes.length === 0 && Object.keys((await b('GET', '/meta/breakdowns')).body.breakdowns).length === 0);
  ok('izin yokken reklam seti değişmez', (await a('PATCH', '/meta/nodes/' + s2.id, { daily_budget: 80 })).status === 409);
  mock.state.noNodes = true; const partial = (await a('POST', '/meta/sync')).body; mock.state.noNodes = false;
  ok('reklam seti hatası kampanyaları bozmaz', partial.campaigns === 2 && /Reklam setleri çekilemedi/.test(partial.warning) && (await a('GET', '/auth/me')).body.meta.warn === true);
  ok('sonraki eşitleme uyarıyı temizler', (await a('POST', '/meta/sync')).body.warning === null && (await a('GET', '/auth/me')).body.meta.warn === false);
  // --- Meta'ya yazma ---
  const metaCamp = async (name) => (await a('GET', '/overview')).body.campaigns.find((c) => c.name === name);
  const clearMetaActions = () => db.prepare("DELETE FROM actions WHERE campaign_name IN ('Satış kampanyası','Form kampanyası')").run();
  const reconnect = async () => cb(a, 'code=iyi-kod&state=' + new URL((await a('POST', '/meta/connect')).body.url).searchParams.get('state'));
  ok('yönetme izni yok', (await a('GET', '/meta/status')).body.canWrite === false && (await a('PUT', '/meta/rules', { mode: 'live' })).status === 409 && (await a('GET', '/overview')).body.metaWrite === false);
  ok('öneri modu açılır', (await a('PUT', '/meta/rules', { mode: 'dry' })).status === 200 && (await a('GET', '/meta/status')).body.rulesMode === 'dry');
  clearMetaActions(); const dry = (await a('POST', '/rules-run')).body.done.filter((d) => d.campaign === 'Satış kampanyası');
  ok('öneri: yazmaz, sadece kaydeder', dry.length === 1 && dry[0].kind === 'dry' && /Öneri/.test(dry[0].action) && mock.writes.length === 0 && (await metaCamp('Satış kampanyası')).daily_budget === 250);
  mock.state.perms = ['ads_read', 'ads_management'];
  ok('yönetme izniyle yeniden bağlan', (await reconnect()).endsWith('meta=ok'));
  ms = (await a('GET', '/meta/status')).body;
  ok('izin kaydedildi, hesap korundu', ms.canWrite === true && ms.account.id === '111' && (await a('GET', '/overview')).body.metaWrite === true);
  ok('elle duraklat', (await a('PATCH', '/campaigns/' + c1.id, { status: 'paused' })).status === 200 && mock.state.campaigns.c1.effective_status === 'PAUSED' && (await metaCamp('Satış kampanyası')).status === 'paused');
  ok('elle aç', (await a('PATCH', '/campaigns/' + c1.id, { status: 'active' })).status === 200 && mock.state.campaigns.c1.effective_status === 'ACTIVE');
  ok('elle bütçe (kuruş olarak gider)', (await a('PATCH', '/campaigns/' + c1.id, { daily_budget: 300 })).status === 200 && mock.state.campaigns.c1.daily_budget === '30000' && (await metaCamp('Satış kampanyası')).daily_budget === 300);
  ok('reklam seti bütçeli kampanya', (await a('PATCH', '/campaigns/' + c2.id, { daily_budget: 100 })).status === 409);
  ok('başka işletme yazamaz', (await b('PATCH', '/campaigns/' + c1.id, { status: 'paused' })).status === 404);
  mock.state.fail = true; const refused = await a('PATCH', '/campaigns/' + c1.id, { daily_budget: 1 }); mock.state.fail = false;
  ok('Meta reddederse panel değişmez', refused.status === 502 && /en düşük/.test(refused.body.error) && (await metaCamp('Satış kampanyası')).daily_budget === 300);
  await a('PATCH', '/campaigns/' + c1.id, { daily_budget: 250 });
  ok('reklam seti bütçesi', (await a('PATCH', '/meta/nodes/' + s2.id, { daily_budget: 80 })).status === 200 && mock.state.adsets.s2.daily_budget === '8000' && (await a('GET', '/meta/nodes?level=adset')).body.nodes.find((x) => x.id === s2.id).daily_budget === 80);
  ok('bütçesiz reklam setinde bütçe yok', (await a('PATCH', '/meta/nodes/' + s1.id, { daily_budget: 80 })).status === 409 && (await a('PATCH', '/meta/nodes/' + a1n.id, { daily_budget: 80 })).status === 409);
  ok('reklam durdur', (await a('PATCH', '/meta/nodes/' + a1n.id, { status: 'paused' })).status === 200 && mock.state.ads.a1.effective_status === 'PAUSED' && (await b('PATCH', '/meta/nodes/' + a1n.id, { status: 'active' })).status === 404);
  await a('PATCH', '/meta/nodes/' + a1n.id, { status: 'active' });
  // canlı kurallar
  ok('canlı mod + tavan', (await a('PUT', '/meta/rules', { mode: 'live', budgetCap: 280 })).status === 200);
  clearMetaActions(); let w0 = mock.writes.length; let live = (await a('POST', '/rules-run')).body.done.filter((d) => d.campaign === 'Satış kampanyası');
  ok('canlı: tavana kadar artırır ve Meta\'ya yazar', live.length === 1 && live[0].kind === 'up' && mock.writes.length === w0 + 1 && mock.state.campaigns.c1.daily_budget === '28000' && (await metaCamp('Satış kampanyası')).daily_budget === 280);
  w0 = mock.writes.length; await a('POST', '/rules-run');
  ok('bekleme süresi Meta için de geçerli', mock.writes.length === w0);
  db.prepare("UPDATE actions SET at = ? WHERE campaign_name = 'Satış kampanyası'").run(new Date(Date.now() - 30 * 3600000).toISOString()); await a('POST', '/rules-run');
  ok('bütçeye 72 saatte bir dokunulur', mock.writes.length === w0);
  clearMetaActions(); await a('POST', '/rules-run');
  ok('tavandaki bütçe artırılmaz', mock.writes.length === w0 && (await metaCamp('Satış kampanyası')).daily_budget === 280);
  // yeniden açma yalnızca kuralın kapattığı kampanya için
  await a('PUT', '/rules/a2', { enabled: false }); ok('o1 açılır', (await a('PUT', '/rules/o1', { enabled: true })).status === 200);
  await a('PATCH', '/campaigns/' + c1.id, { status: 'paused' }); clearMetaActions(); w0 = mock.writes.length; await a('POST', '/rules-run');
  ok('elle kapatılan kampanya kuralla açılmaz', mock.writes.length === w0 && mock.state.campaigns.c1.effective_status === 'PAUSED');
  db.prepare("INSERT INTO actions (business_id, at, campaign_id, campaign_name, platform, rule_id, rule, action, kind) VALUES ((SELECT business_id FROM campaigns WHERE id = ?), ?, ?, 'Satış kampanyası', 'Meta', 'k1', 'Zarar edenler', 'Kampanya durduruldu', 'off')").run(c1.id, new Date(Date.now() - 48 * 3600000).toISOString(), c1.id);
  await a('POST', '/rules-run');
  ok('kuralın kapattığı kampanya kuralla açılır', mock.state.campaigns.c1.effective_status === 'ACTIVE' && (await metaCamp('Satış kampanyası')).status === 'active');
  // canlı modda Meta hatası
  await a('PUT', '/meta/rules', { mode: 'live' }); clearMetaActions(); mock.state.fail = true; live = (await a('POST', '/rules-run')).body.done.filter((d) => d.campaign === 'Satış kampanyası'); mock.state.fail = false;
  ok('canlı hata: kayda geçer, panel değişmez', live.length === 1 && live[0].kind === 'error' && (await metaCamp('Satış kampanyası')).daily_budget === 280);
  // --- Panelden Meta'ya kampanya yayınlama ---
  const img = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
  const pub = { name: 'Panelden satış', objective: 'sales', budget_level: 'adset', daily_budget: 150, advantage: false, age_min: 25, age_max: 45, gender: 'female', page_id: 'p1', pixel_id: 'px1', text: 'Yeni sezon', headline: 'Çoraplar', link: 'https://ornek.com/urun', cta: 'SHOP_NOW', image: img };
  ok('sayfa izni olmadan yayın yok', (await a('GET', '/meta/status')).body.canPublish === false && (await a('POST', '/meta/publish', pub)).status === 409 && mock.created.length === 0);
  mock.state.perms = ['ads_read', 'ads_management', 'pages_show_list', 'pages_read_engagement']; await reconnect();
  const as = (await a('GET', '/meta/assets')).body;
  ok('sayfa ve piksel listesi', as.pages.length === 3 && as.pages[0].id === 'p3' && as.pages.find((x) => x.id === 'p3').name === 'Portföy Sayfası' && as.pages.find((x) => x.id === 'p2').instagram === null && as.pages.find((x) => x.id === 'p1').instagram.username === 'kafe' && as.pixels[0].id === 'px1');
  ok('yayın doğrulaması', (await a('POST', '/meta/publish', { ...pub, page_id: 'baskasi' })).status === 400 && (await a('POST', '/meta/publish', { ...pub, pixel_id: '' })).status === 400 && (await a('POST', '/meta/publish', { ...pub, link: 'javascript:alert(1)' })).status === 400
    && (await a('POST', '/meta/publish', { ...pub, image: 'data:text/html;base64,AAAA' })).status === 400 && (await a('POST', '/meta/publish', { ...pub, advantage: true, age_min: 30 })).status === 400 && mock.created.length === 0);
  const done = await a('POST', '/meta/publish', pub), kinds = mock.created.map((x) => x.kind).join(',');
  const cSet = mock.created.find((x) => x.kind === 'adsets').body, cCamp = mock.created.find((x) => x.kind === 'campaigns').body, tg = JSON.parse(cSet.targeting), story = JSON.parse(mock.created.find((x) => x.kind === 'adcreatives').body.object_story_spec);
  ok('yayın sırası', done.status === 200 && kinds === 'campaigns,adsets,adimages,adcreatives,ads');
  ok('her şey kapalı oluşturulur', mock.created.filter((x) => ['campaigns', 'adsets', 'ads'].includes(x.kind)).every((x) => x.body.status === 'PAUSED'));
  ok('reklam seti bütçesi ve hedefleme', cCamp.is_adset_budget_sharing_enabled === 'false' && !cCamp.daily_budget && cSet.daily_budget === '15000' && tg.age_min === 25 && tg.age_max === 45 && tg.genders[0] === 2 && tg.targeting_automation.advantage_audience === 0 && tg.geo_locations.countries[0] === 'TR' && JSON.parse(cSet.promoted_object).pixel_id === 'px1');
  ok('reklam içeriği', story.page_id === 'p1' && story.instagram_user_id === 'ig1' && story.link_data.link === 'https://ornek.com/urun' && story.link_data.call_to_action.type === 'SHOP_NOW' && story.link_data.image_hash.startsWith('h'));
  const fresh = await metaCamp('Panelden satış');
  ok('yayınlanan kampanya panele gelir', fresh && fresh.status === 'paused' && fresh.source === 'meta' && done.body.id === fresh.id);
  mock.created.length = 0;
  await a('POST', '/meta/publish', { ...pub, name: 'Bütçe kampanyada', budget_level: 'campaign', advantage: true, age_min: 18, objective: 'traffic', pixel_id: '' });
  const pc2 = mock.created.find((x) => x.kind === 'campaigns').body, ps2 = mock.created.find((x) => x.kind === 'adsets').body, pt2 = JSON.parse(ps2.targeting);
  ok('kampanya bütçesi ve Advantage+ kitle', pc2.daily_budget === '15000' && pc2.objective === 'OUTCOME_TRAFFIC' && !ps2.daily_budget && ps2.optimization_goal === 'LINK_CLICKS' && !ps2.promoted_object && pt2.targeting_automation.advantage_audience === 1 && pt2.age_max === undefined);
  mock.created.length = 0; mock.state.failAt = 'adcreatives';
  const broke = await a('POST', '/meta/publish', { ...pub, name: 'Yarım kalan' }); mock.state.failAt = null;
  ok('yarıda kalan kampanya geri alınır', broke.status === 502 && /Reklam içeriği adımında/.test(broke.body.error) && /silindi/.test(broke.body.error) && mock.deleted.length === 1 && !(await metaCamp('Yarım kalan')));
  ok('Instagram izni yalnızca istenirse', new URL((await a('POST', '/meta/connect', { instagram: true })).body.url).searchParams.get('scope').endsWith(',instagram_basic'));
  ok('temel izinlerle bağlanma', new URL((await a('POST', '/meta/connect', { basic: true })).body.url).searchParams.get('scope') === 'ads_read,ads_management,pages_show_list,pages_read_engagement,business_management');
  // --- Kurallar reklam seti düzeyinde ---
  const scRow = db.prepare("SELECT id, business_id FROM campaigns WHERE source = 'meta' AND name = 'Satış kampanyası'").get();
  db.prepare("DELETE FROM actions WHERE business_id = ?").run(scRow.business_id);
  db.prepare("INSERT INTO actions (business_id, at, campaign_id, campaign_name, platform, rule_id, rule, action, kind) VALUES (?,?,?,?,?,?,?,?,?)").run(scRow.business_id, new Date().toISOString(), scRow.id, 'Satış kampanyası', 'Meta', 'a1', 'x', 'bekleme', 'dry');
  mock.state.adsets.s1.daily_budget = '10000'; await a('POST', '/meta/sync'); await a('PUT', '/meta/rules', { mode: 'live', budgetCap: 120 });
  const setRuns = async () => (await a('POST', '/rules-run')).body.done.filter((d) => d.campaign.includes('Geniş kitle'));
  ok('reklam seti kuralları varsayılan kapalı', (await setRuns()).length === 0 && (await a('GET', '/meta/status')).body.rulesAdsets === false);
  await a('PUT', '/meta/rules', { mode: 'dry', budgetCap: 120, adsets: true });
  let sr = await setRuns();
  ok('reklam setinde öneri modu', sr.length === 1 && sr[0].kind === 'dry' && /Reklam seti günlük bütçesi 100 ₺ → 120 ₺/.test(sr[0].action) && mock.state.adsets.s1.daily_budget === '10000');
  db.prepare("DELETE FROM actions WHERE node_id IS NOT NULL").run(); await a('PUT', '/meta/rules', { mode: 'live', budgetCap: 120, adsets: true });
  sr = await setRuns();
  ok('reklam seti bütçesi Meta\'da değişir (tavanla)', sr.length === 1 && sr[0].kind === 'up' && mock.state.adsets.s1.daily_budget === '12000' && (await a('GET', '/meta/nodes?level=adset')).body.nodes.find((q) => q.name === 'Geniş kitle').daily_budget === 120);
  ok('reklam setinde bekleme süresi', (await setRuns()).length === 0);
  const rl = (await a('GET', '/rules?range=today')).body;
  ok('işlem özeti tarih aralığına göre', rl.counts.up >= 1 && rl.log.some((l) => l.node_id && /Geniş kitle/.test(l.campaign_name)) && (await a('GET', '/rules?range=yesterday')).body.log.length === 0);
  delete mock.state.adsets.s1.daily_budget; await a('PUT', '/meta/rules', { mode: 'live', adsets: false }); db.prepare("DELETE FROM actions WHERE business_id = ?").run(scRow.business_id); await a('POST', '/meta/sync');
  // --- Katalog: ürünler ve ürün setleri ---
  const cat = async (q = '') => (await a('GET', '/catalog' + q)).body;
  ok('katalog izni yoksa katalog kapalı', (await cat()).canCatalog === false && (await a('POST', '/catalog/select', { catalog_id: 'k1' })).status === 409);
  mock.state.perms = ['ads_read', 'ads_management', 'pages_show_list', 'pages_read_engagement', 'catalog_management']; await reconnect();
  ok('katalog seçimi', (await cat()).catalog === null && (await cat('?options=1')).catalogs[0].id === 'k1' && (await a('POST', '/catalog/select', { catalog_id: 'yok' })).status === 400);
  mock.created.length = 0;
  const sel = await a('POST', '/catalog/select', { catalog_id: 'k1' }), prods = async (q = '') => (await a('GET', '/catalog/products' + q)).body.products;
  ok('ürünler çekilir, fiyatlar çözülür', sel.status === 200 && sel.body.products === 3 && (await prods()).find((q) => q.retailer_id === 'sku1').price === 89.9 && (await prods()).find((q) => q.retailer_id === 'sku1').sale_price === 64.9 && (await prods()).find((q) => q.retailer_id === 'sku2').price === 1234.5 && (await prods()).find((q) => q.retailer_id === 'sku3').in_stock === false);
  ok('satış sayıları ürünlere eşlenir', (await prods())[0].retailer_id === 'sku2' && (await prods())[0].sold7 === 9 && (await prods()).find((q) => q.retailer_id === 'sku3').sold7 === 4 && (await prods()).find((q) => q.retailer_id === 'sku1').sold7 === 0);
  const bestSet = () => (Object.values(mock.state.psets).find((q) => q.name === 'Reggie · Çok satanlar (7 gün)') || {}).filter;
  ok('çok satanlar seti Meta\'da oluşur', JSON.parse(bestSet()).retailer_id.is_any.join() === 'sku2,sku3' && (await cat()).sets.find((q) => q.kind === 'best').count === 2 && (await cat()).sets.find((q) => q.kind === 'fresh').count === 0 && !Object.values(mock.state.psets).some((q) => q.name === 'Reggie · Yeni ürünler'));
  ok('ilk eşitlemede ürünler yeni sayılmaz', (await prods('?only=new')).length === 0 && (await prods('?only=best')).length === 2 && (await prods('?q=havlu')).length === 1);
  mock.state.products.push({ id: '504', retailer_id: 'sku4', name: 'Yeni gelen çorap', price: '49,90 TL', availability: 'in stock' }); mock.state.products.shift();
  mock.state.sold = [{ product_id: 'sku3', actions: [{ action_type: 'omni_purchase', value: '7' }] }]; await a('POST', '/catalog/sync');
  ok('yeni ürün ve silinen ürün', (await prods('?only=new')).length === 1 && (await prods('?only=new'))[0].retailer_id === 'sku4' && !(await prods()).some((q) => q.retailer_id === 'sku1') && Object.values(mock.state.psets).find((q) => q.name === 'Reggie · Yeni ürünler').filter.includes('sku4'));
  ok('çok satanlar seti güncellenir', JSON.parse(bestSet()).retailer_id.is_any.join() === 'sku3' && mock.writes.some((q) => q.pset));
  const cs = await a('POST', '/catalog/sets', { name: 'Kış seti', retailer_ids: ['sku2', 'sku4', 'uydurma'] }), csMeta = () => mock.state.psets[cs.body.set.ext_id];
  ok('özel set Meta\'da oluşur', cs.status === 200 && cs.body.set.count === 2 && JSON.parse(csMeta().filter).retailer_id.is_any.join() === 'sku2,sku4' && (await prods('?set=' + cs.body.set.id)).length === 2);
  ok('özel set doğrulaması', (await a('POST', '/catalog/sets', { name: 'Boş', retailer_ids: [] })).status === 400 && (await a('POST', '/catalog/sets', { name: '', retailer_ids: ['sku2'] })).status === 400 && (await a('POST', '/catalog/sets', { name: 'x', retailer_ids: ['uydurma'] })).status === 400);
  ok('özel set düzenlenir', (await a('PUT', '/catalog/sets/' + cs.body.set.id, { name: 'Kış seti 2', retailer_ids: ['sku3'] })).status === 200 && csMeta().name === 'Kış seti 2' && JSON.parse(csMeta().filter).retailer_id.is_any.join() === 'sku3');
  ok('Meta\'daki diğer setler listelenir', (await cat()).metaSets.some((q) => q.id === 'ps1') && !(await cat()).metaSets.some((q) => q.id === cs.body.set.ext_id));
  // --- Ürün tasarımı: şablonlar, önizleme, tasarımlı katalog ---
  ok('Tasarım (istek) ekranı katalog tasarımından etkilenmez', (await a('GET', '/design')).body.cost['Görsel'] > 0 && Array.isArray((await a('GET', '/design')).body.items) && (await a('GET', '/studio')).body.templates.length === 5);
  process.env.APP_URL = 'https://panel.ornek.com';
  const cookieA = a.cookie(), dz = async () => (await a('GET', '/studio')).body, raw = (path, cookieOf) => fetch(base + path, cookieOf ? { headers: { cookie: cookieOf } } : {});
  ok('hazır şablonlar', (await dz()).templates.length === 5 && (await dz()).templates.every((q) => q.builtin) && (await dz()).logo === false);
  const prev = await raw('/api/studio/preview.jpg?template=b2', cookieA), prevBuf = Buffer.from(await prev.arrayBuffer());
  ok('önizleme görseli üretilir', prev.status === 200 && prev.headers.get('content-type') === 'image/jpeg' && prevBuf[0] === 0xff && prevBuf[1] === 0xd8 && prevBuf.length > 3000 && (await raw('/api/studio/preview.jpg?template=yok', cookieA)).status === 404 && (await raw('/api/studio/preview.jpg?template=b1')).status === 401);
  ok('logo yüklenir', (await a('POST', '/studio/logo', { image: img })).status === 200 && (await dz()).logo === true && (await a('POST', '/studio/logo', { image: 'data:text/html;base64,AAAA' })).status === 400 && (await raw('/api/studio/logo.png', cookieA)).status === 200);
  const custSet = (await cat()).sets.find((q) => q.kind === 'custom'), dNew = await a('POST', '/studio/designs', { template: 'b2', set_id: custSet.id });
  const dCat = () => mock.state.dcats[dNew.body.design.ext_catalog];
  ok('tasarımlı katalog Meta\'da kurulur', dNew.status === 200 && dCat().vertical === 'commerce' && dCat().pixels[0] === 'px1' && dCat().schedule.interval === 'DAILY' && dCat().schedule.url === dNew.body.design.feed && mock.state.uploads.some((q) => q.url === dNew.body.design.feed));
  ok('tasarımlı katalogda ürün seti', dNew.body.design.ext_set === dCat().set && JSON.parse(mock.state.psets[dCat().set].filter).retailer_id.is_any.length === dNew.body.design.products);
  const feedPath = new URL(dNew.body.design.feed).pathname, feedRes = await raw(feedPath), feedTxt = await feedRes.text(), feedLines = feedTxt.trim().split('\n');
  ok('besleme herkese açık ve doğru', feedRes.status === 200 && feedLines[0].startsWith('id,title,') && feedLines.length === dNew.body.design.products + 1 && /"\d+\.\d\d TRY"/.test(feedLines[1]) && feedLines[1].includes('https://panel.ornek.com/d/') && (await raw('/d/yanlis-anahtar/feed.csv')).status === 404);
  const imgUrl = new URL(/"(https:\/\/panel\.ornek\.com\/d\/[^"]+\.jpg\?v=[0-9a-f]+)"/.exec(feedLines[1])[1]), pic = await raw(imgUrl.pathname + imgUrl.search), picBuf = Buffer.from(await pic.arrayBuffer());
  ok('tasarımlı ürün görseli', pic.status === 200 && picBuf[0] === 0xff && picBuf.length > 5000 && (await raw(imgUrl.pathname.replace(/\d+\.jpg$/, '999999.jpg'))).status === 404);
  // Yeni katalog Meta'da henüz boşken set açılamaz; ekran yeniden açıldığında kendiliğinden tamamlanır.
  mock.state.emptyCat = true; const dWait = await a('POST', '/studio/designs', { template: 'b1' }); mock.state.emptyCat = false;
  ok('boş katalogda set beklemeye alınır', dWait.status === 200 && !dWait.body.design.ext_set && /Meta ürünleri işliyor/.test(dWait.body.design.note));
  const dLater = (await dz()).designs.find((q) => q.id === dWait.body.design.id);
  ok('set sonradan kendiliğinden oluşur', !!dLater.ext_set && !dLater.note && (await a('DELETE', '/studio/designs/' + dWait.body.design.id)).status === 200);
  const fitSvg = await (await import('../server/design.js')).default.render({ bg: '#FFFFFF', layers: [{ t: 'text', x: 0, y: 0, w: 260, text: '{{sale_price}}', size: 60, weight: 800, lines: 1 }] }, { name: 'x', price: 849.9, sale_price: 749.9 }, null);
  ok('uzun fiyat kesilmeden çizilir', fitSvg[0] === 0xff && fitSvg.length > 2000);
  // --- Ek görseller: ikinci logo, rozet gibi dosyalar şablona yerleştirilir ---
  const sharpT = (await import('sharp')).default, badge = 'data:image/png;base64,' + (await sharpT({ create: { width: 200, height: 200, channels: 4, background: { r: 255, g: 0, b: 0, alpha: 1 } } }).png().toBuffer()).toString('base64');
  const im1 = await a('POST', '/studio/images', { image: badge, name: 'rozet kırmızı.png' }), imList = (await dz()).images;
  ok('ek görsel yüklenir', im1.status === 200 && imList.length === 1 && imList[0].name === 'rozet kırmızı' && (await fetch(base + '/api/studio/image/' + im1.body.id + '.png', { headers: { cookie: a.cookie() } })).headers.get('content-type') === 'image/png'
    && (await fetch(base + '/api/studio/image/' + im1.body.id + '.png', { headers: { cookie: b.cookie() } })).status === 404 && (await a('POST', '/studio/images', { image: 'data:image/gif;base64,AAAA' })).status === 400);
  const designMod = (await import('../server/design.js')).default, bizA = db.prepare('SELECT business_id FROM design_images WHERE id = ?').get(im1.body.id).business_id, prodX = { name: 'x', price: 10 };
  const withImg = { bg: '#FFFFFF', layers: [{ t: 'image', img: im1.body.id, x: 0, y: 0, w: 1080, h: 1080 }] };
  const px = async (buf) => { const { data } = await sharpT(buf).resize(1, 1).raw().toBuffer({ resolveWithObject: true }); return [data[0], data[1], data[2]]; };
  const pMine = await px(await designMod.render(withImg, prodX, null, 1080, bizA)), pOther = await px(await designMod.render(withImg, prodX, null, 1080, bizA + 999));
  ok('ek görsel şablona basılır, başka işletmeye sızmaz', pMine[0] > 200 && pMine[1] < 60 && pOther[0] > 240 && pOther[1] > 240);
  const tImg = await a('POST', '/studio/templates', { name: 'Rozetli', spec: withImg });
  ok('kullanılan görsel silinemez', tImg.status === 200 && (await a('DELETE', '/studio/images/' + im1.body.id)).status === 409 && (await a('DELETE', '/studio/templates/' + tImg.body.id)).status === 200 && (await b('DELETE', '/studio/images/' + im1.body.id)).status !== 200
    && (await a('DELETE', '/studio/images/' + im1.body.id)).status === 200 && (await dz()).images.length === 0);
  ok('tasarım doğrulaması', (await a('POST', '/studio/designs', { template: 'yok' })).status === 400 && (await a('POST', '/studio/designs', { template: 'b1', set_id: 999999 })).status === 400 && (await b('POST', '/studio/designs', { template: 'b1' })).status === 409);
  const upBefore = mock.state.uploads.length;
  ok('besleme yeniden okutulur', (await a('POST', '/studio/designs/' + dNew.body.design.id + '/refresh')).status === 200 && mock.state.uploads.length === upBefore + 1 && (await b('POST', '/studio/designs/' + dNew.body.design.id + '/refresh')).status === 404);
  // --- Şablon editörü: kendi şablonların ---
  const mySpec = { bg: '#112233', layers: [{ t: 'product', x: 0, y: 0, w: 1080, h: 800, fit: 'cover', r: 20 }, { t: 'text', x: 40, y: 840, w: 600, text: '{{name}} · {{sale_price}}', size: 48, weight: 700, color: '#ffffff', lines: 2 }, { t: 'rect', x: 700, y: 840, w: 300, h: 150, fill: 'javascript:alert(1)', r: 9999, o: 5, when: 'sale' }, { t: 'script', x: 0 }, { t: 'logo', x: 20, y: 20, w: 200, h: 100 }] };
  const tNew = await a('POST', '/studio/templates', { name: 'Benim şablonum', spec: mySpec }), tGet = (await a('GET', '/studio/templates/' + tNew.body.id)).body;
  ok('şablon kaydedilir ve temizlenir', tNew.status === 200 && tGet.spec.layers.length === 4 && tGet.spec.layers[2].fill === '#FFFFFF' && tGet.spec.layers[2].r === 540 && tGet.spec.layers[2].o === 1 && tGet.spec.layers[2].when === 'sale' && tGet.builtin === false && (await dz()).templates.some((q) => q.id === tNew.body.id && !q.builtin));
  ok('şablon doğrulaması', (await a('POST', '/studio/templates', { name: '', spec: mySpec })).status === 400 && (await a('POST', '/studio/templates', { name: 'x', spec: { layers: [{ t: 'bilinmeyen' }] } })).status === 400 && (await a('GET', '/studio/templates/b1')).body.builtin === true);
  const livePrev = await fetch(base + '/api/studio/preview', { method: 'POST', headers: { 'content-type': 'application/json', 'x-requested-with': 'panel', cookie: cookieA }, body: JSON.stringify({ spec: mySpec }) }), liveBuf = Buffer.from(await livePrev.arrayBuffer());
  ok('editör önizlemesi', livePrev.status === 200 && liveBuf[0] === 0xff && liveBuf.length > 3000 && (await raw('/api/studio/preview.jpg?template=' + tNew.body.id, cookieA)).status === 200);
  ok('şablon başka işletmeye görünmez', !(await b('GET', '/studio')).body.templates.some((q) => !q.builtin) && (await b('GET', '/studio/templates/' + tNew.body.id)).status === 404 && (await b('PUT', '/studio/templates/' + tNew.body.id, { name: 'x', spec: mySpec })).status === 404 && (await b('DELETE', '/studio/templates/' + tNew.body.id)).status === 404);
  const dMine = await a('POST', '/studio/designs', { template: tNew.body.id }), mineFeed = async () => (await (await raw(new URL(dMine.body.design.feed).pathname)).text()).split('\n')[1];
  const before = await mineFeed();
  ok('şablon güncellenince görsel adresleri değişir', dMine.status === 200 && (await a('PUT', '/studio/templates/' + tNew.body.id, { name: 'Benim şablonum 2', spec: { ...mySpec, bg: '#445566' } })).status === 200 && (await mineFeed()) !== before && (await a('GET', '/studio/templates/' + tNew.body.id)).body.name === 'Benim şablonum 2');
  ok('kullanılan şablon silinemez', (await a('DELETE', '/studio/templates/' + tNew.body.id)).status === 409 && (await a('DELETE', '/studio/designs/' + dMine.body.design.id)).status === 200 && (await a('DELETE', '/studio/templates/' + tNew.body.id)).status === 200 && (await a('DELETE', '/studio/templates/b1')).status === 404);
  ok('tasarım silinince Meta kataloğu da silinir', (await a('DELETE', '/studio/designs/' + dNew.body.design.id)).status === 200 && !dCat() && (await raw(feedPath)).status === 404 && (await dz()).designs.length === 0);
  // --- Birden fazla katalog ---
  const k1Count = (await prods()).length, k1Sets = (await cat()).sets.length;
  ok('ikinci katalog eklenir, ürünler ayrı tutulur', (await a('POST', '/catalog/select', { catalog_id: 'k2' })).status === 200 && (await cat()).catalog.id === 'k2' && (await cat()).connected.length === 2 && (await prods()).length === 1 && (await prods())[0].retailer_id === 'x1' && !(await cat()).sets.some((q) => q.kind === 'custom'));
  ok('kataloglar arasında geçiş', (await a('POST', '/catalog/switch', { catalog_id: 'k1' })).status === 200 && (await cat()).catalog.id === 'k1' && (await prods()).length === k1Count && (await cat()).sets.length === k1Sets && (await prods()).find((q) => q.retailer_id === 'sku3').sold7 === 7 && (await a('POST', '/catalog/switch', { catalog_id: 'yok' })).status === 404);
  ok('katalog kaldırılır', (await a('DELETE', '/catalog/catalogs/k2')).status === 200 && (await cat()).connected.length === 1 && (await cat()).catalog.id === 'k1' && (await prods()).length === k1Count && db.prepare("SELECT COUNT(*) n FROM cat_products WHERE catalog_id = 'k2'").get().n === 0);
  ok('başka işletme kataloğu göremez', (await b('GET', '/catalog/products')).body.products.length === 0 && (await b('PUT', '/catalog/sets/' + cs.body.set.id, { name: 'x' })).status === 409);
  ok('otomatik set silinemez, özel set silinir', (await a('DELETE', '/catalog/sets/' + (await cat()).sets.find((q) => q.kind === 'best').id)).status === 404 && (await a('DELETE', '/catalog/sets/' + cs.body.set.id)).status === 200 && !csMeta());
  // --- AI strateji ---
  const st = async () => (await a('GET', '/strategy')).body;
  ok('strateji seçenekleri', (await st()).strategy === null && (await a('GET', '/strategy?options=1')).body.options.catalogs[0].id === 'k1' && (await st()).tests.length === 4);
  const sBody = { daily_budget: 400, target_roas: 3, min_days: 3, tests: ['broad_all', 'broad_best', 'retarget', 'lookalike'], text: 'Kış fırsatı', link: 'https://ornek.com', page_id: 'p1', pixel_id: 'px1', catalog_id: 'k1', set_all: 'ps1', set_best: 'ps2' };
  ok('strateji doğrulaması', (await a('POST', '/strategy', { ...sBody, daily_budget: 300 })).status === 400 && (await a('POST', '/strategy', { ...sBody, tests: [] })).status === 400 && (await a('POST', '/strategy', { ...sBody, set_all: 'yok' })).status === 400 && (await a('POST', '/strategy', { ...sBody, target_roas: 50 })).status === 400);
  const sNew = await a('POST', '/strategy', sBody);
  ok('strateji taslağı: bütçe testlere bölünür', sNew.status === 200 && sNew.body.strategy.status === 'draft' && sNew.body.strategy.mode === 'dry' && sNew.body.strategy.tests.every((q) => q.budget === 100) && (await a('POST', '/strategy', sBody)).status === 409);
  ok('kurulmadan başlatılamaz', (await a('POST', '/strategy/start')).status === 409);
  mock.created.length = 0; mock.state.failAt = null;
  const built = (await a('POST', '/strategy/build')).body.strategy, sCamps = mock.created.filter((q) => q.kind === 'campaigns'), sSets = mock.created.filter((q) => q.kind === 'adsets');
  ok('test kampanyaları kapalı kurulur', built.status === 'ready' && built.tests.every((q) => q.status === 'ready') && sCamps.length === 4 && sCamps.every((q) => q.body.status === 'PAUSED' && q.body.name.startsWith('RGS // ')) && sSets.every((q) => q.body.daily_budget === '10000'));
  const tgOf = (i) => JSON.parse(sSets[i].body.targeting), audNames = Object.values(mock.state.audiences).map((q) => q.name);
  ok('test kitleleri', audNames.includes('Reggie · Site ziyaretçileri 30 gün') && audNames.includes('Reggie · Alışveriş yapanlar 60 gün') && audNames.includes('Reggie · Alışveriş yapanlar %3 benzer')
    && !tgOf(0).custom_audiences && tgOf(0).targeting_automation.advantage_audience === 1 && tgOf(2).custom_audiences.length === 1 && tgOf(2).excluded_custom_audiences.length === 1 && tgOf(3).targeting_automation.advantage_audience === 0
    && JSON.parse(sSets[1].body.promoted_object).product_set_id === 'ps2');
  const started = (await a('POST', '/strategy/start')).body.strategy, extOf = (title) => db.prepare('SELECT * FROM strategy_tests WHERE title = ?').get(title);
  ok('başlatınca kampanyalar yayına girer', started.status === 'running' && started.tests.every((q) => q.status === 'active') && mock.state.campaigns[extOf('Yeniden hedefleme').campaign_ext].effective_status === 'ACTIVE' && mock.state.ads[extOf('Yeniden hedefleme').ad_ext].effective_status === 'ACTIVE');
  ok('süre dolmadan karar verilmez', (await a('POST', '/strategy/evaluate')).body.done.length === 0);
  // Rakamlar: dört gün önce başlamış gibi; biri hedefin üstünde, biri altında, biri yeterince harcamamış.
  db.prepare('UPDATE strategy_tests SET started_at = ?').run(new Date(Date.now() - 4 * 86400000).toISOString());
  const feed = (title, spend, revenue) => { const cid = db.prepare('SELECT id FROM campaigns WHERE external_id = ?').get(extOf(title).campaign_ext).id; db.prepare('INSERT OR REPLACE INTO metrics (campaign_id, day, spend, revenue, conv, clicks, impr) VALUES (?,?,?,?,?,?,?)').run(cid, iso(1), spend, revenue, 3, 10, 100); };
  feed('Geniş kitle · tüm ürünler', 300, 1500); feed('Geniş kitle · çok satanlar', 300, 300); feed('Yeniden hedefleme', 40, 0); feed('Benzer kitle', 300, 600);
  let ev = (await a('POST', '/strategy/evaluate')).body;
  ok('öneri modunda yalnızca öneri yazılır', ev.done.length === 2 && ev.done.every((q) => q.kind === 'dry') && ev.strategy.tests.every((q) => q.status === 'active') && mock.state.campaigns[extOf('Benzer kitle').campaign_ext].effective_status === 'ACTIVE' && (await a('POST', '/strategy/evaluate')).body.done.length === 0);
  await a('PUT', '/strategy', { mode: 'live' }); ev = (await a('POST', '/strategy/evaluate')).body;
  const tOf = (title) => ev.strategy.tests.find((q) => q.title === title);
  ok('canlı modda verimsizler kapanır', tOf('Geniş kitle · çok satanlar').status === 'lost' && tOf('Benzer kitle').status === 'lost' && mock.state.campaigns[extOf('Benzer kitle').campaign_ext].effective_status === 'PAUSED' && tOf('Yeniden hedefleme').status === 'active');
  ok('kazananın bütçesi %20 artar', tOf('Geniş kitle · tüm ürünler').status === 'won' && tOf('Geniş kitle · tüm ürünler').budget === 120 && mock.state.adsets[extOf('Geniş kitle · tüm ürünler').adset_ext].daily_budget === '12000' && ev.strategy.allocated === 220);
  ok('bütçe artışı 72 saat bekler', (await a('POST', '/strategy/evaluate')).body.done.length === 0);
  db.prepare("UPDATE strategy_tests SET budget_at = ? WHERE status = 'won'").run(new Date(Date.now() - 73 * 3600000).toISOString());
  ok('sonraki adımda yeniden artar, toplam bütçeyi aşmaz', (await a('POST', '/strategy/evaluate')).body.strategy.tests.find((q) => q.status === 'won').budget === 144 && (await st()).strategy.allocated <= 400);
  ok('durdur ve sürdür', (await a('POST', '/strategy/pause')).body.strategy.status === 'paused' && mock.state.campaigns[extOf('Geniş kitle · tüm ürünler').campaign_ext].effective_status === 'PAUSED' && (await a('POST', '/strategy/start')).body.strategy.status === 'running' && mock.state.campaigns[extOf('Benzer kitle').campaign_ext].effective_status === 'PAUSED');
  ok('başka işletme stratejiyi göremez', (await b('GET', '/strategy')).body.strategy === null && (await b('POST', '/strategy/evaluate')).body.done.length === 0);
  ok('sonlandırınca kampanyalar durur', (await a('DELETE', '/strategy')).status === 200 && (await st()).strategy === null && mock.state.campaigns[extOf('Geniş kitle · tüm ürünler').campaign_ext].effective_status === 'PAUSED');
  for (const k of Object.keys(mock.state.audiences)) if (k !== '90001') delete mock.state.audiences[k];
  // --- Hedef kitleler ---
  const auds = async () => (await a('GET', '/meta/audiences')).body;
  ok('kitle listesi', (await auds()).audiences.length === 1 && (await auds()).audiences[0].type === 'Müşteri listesi' && (await auds()).audiences[0].low === 2000);
  mock.created.length = 0;
  const wa = await a('POST', '/meta/audiences', { kind: 'website', event: 'Purchase', days: 60 }), waRule = JSON.parse(mock.created[0].body.rule).inclusions.rules[0];
  ok('site kitlesi: son 60 gün alışveriş yapanlar', wa.status === 200 && wa.body.name === 'Alışveriş yapanlar · son 60 gün' && waRule.event_sources[0].id === 'px1' && waRule.retention_seconds === 60 * 86400 && waRule.filter.filters[0].value === 'Purchase' && mock.created[0].body.prefill === '1');
  await a('POST', '/meta/audiences', { kind: 'website', event: 'all', days: 30 });
  ok('tüm ziyaretçiler url kuralı kullanır', JSON.parse(mock.created[1].body.rule).inclusions.rules[0].filter.filters[0].field === 'url');
  await a('POST', '/meta/audiences', { kind: 'instagram', page_id: 'p1', days: 365 });
  ok('Instagram etkileşim kitlesi', JSON.parse(mock.created[2].body.rule).inclusions.rules[0].event_sources[0].type === 'ig_business' && JSON.parse(mock.created[2].body.rule).inclusions.rules[0].filter.filters[0].value === 'ig_business_profile_all');
  ok('kitle doğrulaması', (await a('POST', '/meta/audiences', { kind: 'website', event: 'Purchase', days: 400 })).status === 400 && (await a('POST', '/meta/audiences', { kind: 'website', event: 'Hack', days: 30 })).status === 400 && (await a('POST', '/meta/audiences', { kind: 'instagram', page_id: 'p2', days: 30 })).status === 400);
  const la = await a('POST', '/meta/audiences', { kind: 'lookalike', origin_id: wa.body.id, ratio: 3 }), laBody = mock.created[mock.created.length - 1].body;
  ok('benzer kitle', la.status === 200 && laBody.subtype === 'LOOKALIKE' && laBody.origin_audience_id === wa.body.id && JSON.parse(laBody.lookalike_spec).ratio === 0.03 && !('country' in JSON.parse(laBody.lookalike_spec)));
  ok('benzer kitle doğrulaması', (await a('POST', '/meta/audiences', { kind: 'lookalike', origin_id: '123', ratio: 3 })).status === 400 && (await a('POST', '/meta/audiences', { kind: 'lookalike', origin_id: wa.body.id, ratio: 30 })).status === 400 && (await a('POST', '/meta/audiences', { kind: 'lookalike', origin_id: la.body.id, ratio: 1 })).status === 400);
  mock.state.noTos = true; const tos = await a('POST', '/meta/audiences', { kind: 'website', event: 'AddToCart', days: 14 }); mock.state.noTos = false;
  ok('kitle koşulları kabul edilmemişse yol gösterir', tos.status === 502 && /koşullarını bir kez kabul/.test(tos.body.error));
  ok('ilgi alanı araması', (await a('GET', '/meta/interests?q=çorap')).body.interests[0].name === 'Çorap' && (await a('GET', '/meta/interests?q=a')).body.interests.length === 0);
  const pr = await a('POST', '/meta/presets', { name: 'Kadın 25-45 çorap', age_min: 25, age_max: 45, gender: 'female', interests: [{ id: '6003107902433', name: 'Çorap' }, { id: 'x', name: 'bozuk' }], include: [{ id: wa.body.id, name: 'Alışveriş' }], exclude: [] });
  ok('kayıtlı kitle', pr.status === 200 && (await auds()).presets[0].interests.length === 1 && (await auds()).presets[0].include[0].id === wa.body.id && (await a('POST', '/meta/presets', { name: 'x', age_min: 10 })).status === 400);
  ok('kayıtlı kitle başka işletmeye görünmez', (await b('GET', '/meta/audiences')).body.presets.length === 0 && (await b('DELETE', '/meta/presets/' + pr.body.id)).status === 404);
  mock.created.length = 0;
  await a('POST', '/meta/publish', { ...pub, name: 'Kitleli', include_audiences: [wa.body.id, 'bozuk'], exclude_audiences: [la.body.id], interests: [{ id: '6003107902433', name: 'Çorap' }] });
  const tg2 = JSON.parse(mock.created.find((x) => x.kind === 'adsets').body.targeting);
  ok('kitle ve ilgi alanı reklam setine yazılır', tg2.custom_audiences.length === 1 && tg2.custom_audiences[0].id === wa.body.id && tg2.excluded_custom_audiences[0].id === la.body.id && tg2.flexible_spec[0].interests[0].id === '6003107902433');
  ok('kitle silinir', (await a('DELETE', '/meta/audiences/' + la.body.id)).status === 200 && !(await auds()).audiences.some((q) => q.id === la.body.id) && (await a('DELETE', '/meta/audiences/999')).status === 404 && (await a('DELETE', '/meta/presets/' + pr.body.id)).status === 200);
  // --- İstek sınırı: tam geçmiş günde bir, aradakiler kısa aralık ---
  const rangeOfLast = () => { const h = mock.ranges[mock.ranges.length - 1]; return Math.round((Date.parse(h.until) - Date.parse(h.since)) / 86400000) + 1; };
  process.env.META_FULL_EVERY_HOURS = '24';
  await a('POST', '/meta/sync'); ok('ara eşitleme yalnızca son 7 günü çeker', rangeOfLast() === 7);
  db.prepare('UPDATE meta_connections SET full_sync = ?').run('2020-01-01T00:00:00.000Z'); await a('POST', '/meta/sync');
  ok('günde bir tam geçmiş çekilir', mock.ranges.some((r, i) => i >= mock.ranges.length - 4 && Math.round((Date.parse(r.until) - Date.parse(r.since)) / 86400000) + 1 === 30));
  mock.state.limit = true; const lim = await a('POST', '/meta/sync'); mock.state.limit = false;
  ok('istek sınırı anlaşılır mesaj verir', lim.status === 429 && /istek sınırına ulaşıldı/.test(lim.body.error));
  process.env.META_FULL_EVERY_HOURS = '0'; db.prepare("DELETE FROM metrics WHERE campaign_id IN (SELECT id FROM campaigns WHERE source = 'meta')").run(); db.prepare('DELETE FROM node_metrics').run(); await a('POST', '/meta/sync');
  // --- Kreatif kaynağı: mevcut gönderi, katalog; takip ---
  ok('katalog ve ürün setleri', as.catalogs.length === 2 && as.catalogs[0].sets.length >= 2 && as.catalogs[0].sets[1].count === 25);
  const fbPosts = (await a('GET', '/meta/posts?page_id=p1&source=fb')).body.posts, igPosts = (await a('GET', '/meta/posts?page_id=p1&source=ig')).body.posts;
  ok('gönderi listesi', fbPosts[0].id === 'p1_900' && igPosts[0].id === '777' && igPosts[0].video === true && (await a('GET', '/meta/posts?page_id=p2&source=ig')).status === 409 && (await a('GET', '/meta/posts?page_id=yok&source=fb')).status === 400);
  const lastAd = () => mock.created.filter((x) => x.kind === 'ads').pop().body, lastCr = () => mock.created.filter((x) => x.kind === 'adcreatives').pop().body;
  mock.created.length = 0;
  ok('takip pikseli reklama yazılır', (await a('POST', '/meta/publish', { ...pub, name: 'Takipli', ad_name: 'Özel reklam adı' })).status === 200 && JSON.parse(lastAd().tracking_specs)[0].fb_pixel[0] === 'px1' && lastAd().name === 'Özel reklam adı' && mock.created.some((x) => x.kind === 'adimages'));
  ok('takip kapatılabilir', (await a('POST', '/meta/publish', { ...pub, name: 'Takipsiz', track: false })).status === 200 && !lastAd().tracking_specs);
  mock.created.length = 0;
  ok('Facebook gönderisi reklam olur', (await a('POST', '/meta/publish', { ...pub, name: 'Gönderiden', source: 'post_fb', post_id: 'p1_900', image: '', text: '', headline: '', link: '' })).status === 200 && lastCr().object_story_id === 'p1_900' && !mock.created.some((x) => x.kind === 'adimages'));
  ok('başka sayfanın gönderisi reddedilir', (await a('POST', '/meta/publish', { ...pub, source: 'post_fb', post_id: 'p9_900' })).status === 400 && (await a('POST', '/meta/publish', { ...pub, source: 'post_ig', post_id: '777', page_id: 'p2' })).status === 400);
  ok('Instagram gönderisi reklam olur', (await a('POST', '/meta/publish', { ...pub, name: 'IG gönderisi', source: 'post_ig', post_id: '777', image: '' })).status === 200 && lastCr().source_instagram_media_id === '777' && lastCr().instagram_user_id === 'ig1' && lastCr().object_id === 'p1' && JSON.parse(lastCr().call_to_action).value.link === 'https://ornek.com/urun');
  mock.created.length = 0;
  const kat = await a('POST', '/meta/publish', { ...pub, name: 'Katalog satışı', source: 'catalog', catalog_id: 'k1', product_set_id: 'ps2', image: '', headline: '' });
  const kc = mock.created.find((x) => x.kind === 'campaigns').body, ks = mock.created.find((x) => x.kind === 'adsets').body, ktpl = JSON.parse(lastCr().object_story_spec).template_data;
  ok('katalog reklamı', kat.status === 200 && JSON.parse(kc.promoted_object).product_catalog_id === 'k1' && JSON.parse(ks.promoted_object).product_set_id === 'ps2' && lastCr().product_set_id === 'ps2' && ktpl.name === '{{product.name}}' && ktpl.description === '{{product.current_price}}');
  // --- Yeni amaçlar: mesaj ve etkileşim; satışta ilişkilendirme ayarı ---
  const setOf = () => mock.created.find((q) => q.kind === 'adsets').body, crOf = () => JSON.parse(mock.created.find((q) => q.kind === 'adcreatives').body.object_story_spec);
  mock.created.length = 0;
  ok('satışta 7 gün tıklama + 1 gün görüntüleme', (await a('POST', '/meta/publish', { ...pub, name: 'İlişkilendirme' })).status === 200 && JSON.stringify(JSON.parse(setOf().attribution_spec)) === JSON.stringify([{ event_type: 'CLICK_THROUGH', window_days: 7 }, { event_type: 'VIEW_THROUGH', window_days: 1 }]) && !setOf().destination_type);
  mock.created.length = 0; mock.state.noAttribution = true;
  const noAttr = await a('POST', '/meta/publish', { ...pub, name: 'İlişkilendirmesiz' }); mock.state.noAttribution = false;
  ok('ilişkilendirme reddedilirse varsayılanla kurulur', noAttr.status === 200 && mock.state.attributionRejected === 1 && !setOf().attribution_spec && mock.created.filter((q) => q.kind === 'adsets').length === 1);
  const msgPub = { ...pub, objective: 'messages', pixel_id: '', link: '', cta: '' };
  mock.created.length = 0;
  const waPub = await a('POST', '/meta/publish', { ...msgPub, name: 'WhatsApp', channel: 'whatsapp' }), waCr = crOf().link_data;
  ok('WhatsApp mesaj reklamı', waPub.status === 200 && mock.created.find((q) => q.kind === 'campaigns').body.objective === 'OUTCOME_ENGAGEMENT' && setOf().destination_type === 'WHATSAPP' && setOf().optimization_goal === 'CONVERSATIONS' && JSON.parse(setOf().promoted_object).page_id === 'p1' && !setOf().attribution_spec
    && waCr.link === 'https://api.whatsapp.com/send' && waCr.call_to_action.type === 'WHATSAPP_MESSAGE' && waCr.call_to_action.value.app_destination === 'WHATSAPP' && !waCr.call_to_action.value.link);
  mock.created.length = 0;
  const igm = await a('POST', '/meta/publish', { ...msgPub, name: 'Direct', channel: 'instagram' }), igCr = crOf().link_data;
  ok('Instagram ve Messenger mesaj reklamı', igm.status === 200 && setOf().destination_type === 'INSTAGRAM_DIRECT' && igCr.link === 'https://www.instagram.com/kafe' && igCr.call_to_action.type === 'INSTAGRAM_MESSAGE'
    && (mock.created.length = 0, (await a('POST', '/meta/publish', { ...msgPub, name: 'Messenger', channel: 'messenger' })).status === 200) && setOf().destination_type === 'MESSENGER' && crOf().link_data.call_to_action.type === 'MESSAGE_PAGE');
  ok('mesaj reklamı doğrulaması', (await a('POST', '/meta/publish', { ...msgPub, channel: 'telgraf' })).status === 400 && (await a('POST', '/meta/publish', { ...msgPub, channel: 'instagram', page_id: 'p3' })).status === 400
    && (await a('POST', '/meta/publish', { ...msgPub, channel: 'whatsapp', source: 'post_fb', post_id: 'p1_100' })).status === 400 && (await a('POST', '/meta/publish', { ...msgPub, channel: 'whatsapp', media: 'carousel', cards: [] })).status === 400);
  mock.created.length = 0;
  ok('etkileşim reklamı', (await a('POST', '/meta/publish', { ...pub, objective: 'engagement', name: 'Etkileşim', pixel_id: '' })).status === 200 && setOf().optimization_goal === 'POST_ENGAGEMENT' && mock.created.find((q) => q.kind === 'campaigns').body.objective === 'OUTCOME_ENGAGEMENT' && !setOf().attribution_spec && crOf().link_data.call_to_action.value.link === 'https://ornek.com/urun');
  // --- Reklam seti ve reklam içeriğini panelden düzenleme ---
  mock.created.length = 0;
  await a('POST', '/meta/publish', { ...pub, name: 'Düzenlenecek', end_date: iso(-10), include_audiences: [], advantage: false });
  await a('POST', '/meta/sync');
  const eSet = (await a('GET', '/meta/nodes?level=adset')).body.nodes.find((q) => q.name === 'Düzenlenecek · reklam seti'), eAd = (await a('GET', '/meta/nodes?level=ad')).body.nodes.find((q) => q.name === 'Düzenlenecek · reklam');
  const d0 = (await a('GET', '/meta/nodes/' + eSet.id + '/detail')).body.detail;
  ok('reklam seti içeriği okunur', d0.level === 'adset' && d0.age_min === 25 && d0.age_max === 45 && d0.gender === 'female' && d0.advantage === false && d0.end_date === iso(-10) && d0.daily_budget === 150 && d0.countries[0] === 'TR' && d0.goal === 'Sitede dönüşüm' && d0.attribution === '7 gün tıklama + 1 gün görüntüleme' && Array.isArray(d0.audiences) && d0.can_write === true);
  const audId = Object.keys(mock.state.audiences)[0];
  mock.writes.length = 0;
  const e1 = await a('PATCH', '/meta/nodes/' + eSet.id, { end_date: '', targeting: { age_min: 30, age_max: 50, gender: 'all', advantage: false, include: [audId], exclude: [], interests: [{ id: '6003107902433', name: 'Çorap' }] } });
  const w1 = mock.writes.find((q) => q.targeting), d1 = (await a('GET', '/meta/nodes/' + eSet.id + '/detail')).body.detail;
  ok('reklam seti hedeflemesi Meta\'ya yazılır', e1.status === 200 && w1.targeting.age_min === 30 && w1.targeting.age_max === 50 && !w1.targeting.genders && w1.targeting.custom_audiences[0].id === audId && w1.targeting.flexible_spec[0].interests[0].name === 'Çorap' && w1.end_time === '0'
    && w1.targeting.geo_locations.countries[0] === 'TR' && d1.end_date === '' && d1.include[0].id === audId && d1.interests.length === 1 && d1.gender === 'all');
  ok('Advantage+ açılınca üst yaş kalkar', (await a('PATCH', '/meta/nodes/' + eSet.id, { targeting: { advantage: true, age_min: 30 } })).status === 400 && (await a('PATCH', '/meta/nodes/' + eSet.id, { targeting: { advantage: true, age_min: 22 } })).status === 200 && mock.state.adsets[eSet.external_id || Object.keys(mock.state.adsets).find((k) => mock.state.adsets[k].name === eSet.name)].targeting.age_max === undefined);
  ok('hedefleme doğrulaması', (await a('PATCH', '/meta/nodes/' + eSet.id, { targeting: { include: ['99999999999'] } })).status === 400 && (await a('PATCH', '/meta/nodes/' + eSet.id, { end_date: iso(1) })).status === 400 && (await a('PATCH', '/meta/nodes/' + eSet.id, { targeting: { age_min: 12 } })).status === 400
    && (await b('GET', '/meta/nodes/' + eSet.id + '/detail')).status === 404 && (await b('PATCH', '/meta/nodes/' + eSet.id, { targeting: { age_min: 20 } })).status === 404);
  const a0 = (await a('GET', '/meta/nodes/' + eAd.id + '/detail')).body.detail;
  ok('reklam içeriği okunur', a0.level === 'ad' && a0.editable && a0.kind === 'image' && a0.text === 'Yeni sezon' && a0.headline === 'Çoraplar' && a0.link === 'https://ornek.com/urun' && a0.cta === 'SHOP_NOW' && /kucuk\.jpg$/.test(a0.thumb));
  const crBefore = mock.created.filter((q) => q.kind === 'adcreatives').length; mock.writes.length = 0;
  const e2 = await a('PATCH', '/meta/nodes/' + eAd.id, { creative: { text: 'Kış indirimi', headline: 'Yeni başlık', description: 'Kargo bedava', link: 'https://ornek.com/kis', cta: 'ORDER_NOW' } });
  const newCr = mock.created.filter((q) => q.kind === 'adcreatives').pop(), nld = JSON.parse(newCr.body.object_story_spec).link_data, a1 = (await a('GET', '/meta/nodes/' + eAd.id + '/detail')).body.detail;
  ok('reklam metni yeni kreatifle değişir', e2.status === 200 && mock.created.filter((q) => q.kind === 'adcreatives').length === crBefore + 1 && nld.message === 'Kış indirimi' && nld.name === 'Yeni başlık' && nld.description === 'Kargo bedava' && nld.link === 'https://ornek.com/kis' && nld.call_to_action.type === 'ORDER_NOW' && nld.call_to_action.value.link === 'https://ornek.com/kis'
    && /^h/.test(nld.image_hash) && mock.writes.some((q) => q.creative === newCr.id) && a1.text === 'Kış indirimi' && a1.cta === 'ORDER_NOW');
  ok('reklam düzenleme doğrulaması', (await a('PATCH', '/meta/nodes/' + eAd.id, { creative: { text: '' } })).status === 400 && (await a('PATCH', '/meta/nodes/' + eAd.id, { creative: { link: 'javascript:alert(1)' } })).status === 400 && (await a('PATCH', '/meta/nodes/' + eAd.id, { creative: { cta: 'HACK' } })).status === 400);
  mock.created.length = 0; await a('POST', '/meta/publish', { ...pub, name: 'Gönderili', image: '', source: 'post_fb', post_id: 'p1_100' }); await a('POST', '/meta/sync');
  const pAd = (await a('GET', '/meta/nodes?level=ad')).body.nodes.find((q) => q.name === 'Gönderili · reklam'), pd = (await a('GET', '/meta/nodes/' + pAd.id + '/detail')).body.detail;
  ok('gönderi reklamının metni değiştirilemez', pd.editable === false && pd.kind === 'post' && /gönderi/.test(pd.reason) && (await a('PATCH', '/meta/nodes/' + pAd.id, { creative: { text: 'x' } })).status === 409);
  // --- Strateji önerileri: hazır kurgular kitleleri kurar, kayıtlı hedefleme yapar ---
  const lib = (await a('GET', '/playbooks')).body, pbOf = (id) => lib.playbooks.find((q) => q.id === id);
  ok('öneri kütüphanesi', lib.playbooks.length >= 24 && lib.signals.linked && lib.signals.pixel && lib.signals.instagram && pbOf('lal-buyers-60').steps.length === 3 && pbOf('lal-buyers-60').steps[1].text.includes('%1') && pbOf('lal-video').pick === 'video'
    && new Set(lib.playbooks.map((q) => q.id)).size === lib.playbooks.length && lib.playbooks.every((q) => lib.cats.includes(q.cat) && q.biz.every((k) => lib.biz[k]) && q.what && q.why));
  ok('eksik veri öneride görünür', (await b('GET', '/playbooks')).body.playbooks.every((q) => q.missing[0] === 'Meta hesabı bağlı değil') && (await b('POST', '/playbooks/rt-cart-7/apply')).status === 409);
  db.prepare("INSERT OR REPLACE INTO metrics (campaign_id, day, spend, revenue, conv, clicks, impr) SELECT id, ?, 1, 1, 3, 1, 1 FROM campaigns WHERE source = 'meta' LIMIT 1").run(iso(3));
  mock.created.length = 0;
  const ap1 = await a('POST', '/playbooks/lal-buyers-60/apply'), mk = () => mock.created.filter((q) => q.kind === 'audiences').map((q) => q.body);
  const pre1 = (await a('GET', '/meta/audiences')).body.presets.find((q) => q.id === ap1.body.preset_id);
  ok('alıcı benzeri kurulur', ap1.status === 200 && ap1.body.objective === 'sales' && ap1.body.created.length === 3 && mk()[0].name === 'RG · Alışveriş yapanlar · 60 gün' && mk()[1].subtype === 'LOOKALIKE' && JSON.parse(mk()[1].lookalike_spec).ratio === 0.01 && mk()[1].name === 'RG · Alışveriş yapanlar · 60 gün · %1 benzer'
    && pre1.name === 'Strateji: Son 60 günün alıcılarına benzeyenler' && pre1.include.length === 1 && pre1.include[0].name.endsWith('%1 benzer') && pre1.exclude.length === 1 && pre1.exclude[0].name === 'RG · Alışveriş yapanlar · 30 gün');
  mock.created.length = 0;
  const ap2 = await a('POST', '/playbooks/lal-buyers-60/apply');
  ok('ikinci kurulumda kitleler yeniden kullanılır', ap2.status === 200 && mk().length === 0 && ap2.body.reused.length === 3 && (await a('GET', '/meta/audiences')).body.presets.filter((q) => q.name === pre1.name).length === 1);
  mock.created.length = 0;
  const ap3 = await a('POST', '/playbooks/lal-video/apply', { page_id: 'p1', video_ids: ['700002'] }), vr = JSON.parse(mk()[0].rule);
  ok('video izleyen benzeri kurulur', ap3.status === 200 && ap3.body.objective === 'engagement' && mk()[0].subtype === 'ENGAGEMENT' && vr[0].object_id === '700002' && vr[0].event_name === 'video_view_10s' && mk()[0].retention_days === '365' && mk()[1].subtype === 'LOOKALIKE'
    && (await a('POST', '/playbooks/lal-video/apply', { page_id: 'p1', video_ids: [] })).status === 400 && (await a('POST', '/playbooks/lal-video/apply', { page_id: 'p1', video_ids: ['999'] })).status === 400);
  const vids = (await a('GET', '/meta/videos?page_id=p1')).body.videos;
  ok('videolar izlenmeye göre sıralanır', vids.length === 2 && vids[0].id === '700002' && vids[0].views === 54000 && vids[0].title === 'Çok izlenen tanıtım' && vids[1].seconds === 14);
  mock.created.length = 0; mock.state.noLookalike = true;
  const ap4 = await a('POST', '/playbooks/lal-cart/apply'); mock.state.noLookalike = false;
  ok('benzer kitle reddedilirse kaynak kalır, hedefleme kurulmaz', ap4.status === 200 && ap4.body.preset_id === null && ap4.body.pending.length === 1 && /çok küçük/.test(ap4.body.pending[0].error) && ap4.body.created.includes('RG · Sepete ekleyenler · 30 gün'));
  mock.created.length = 0;
  const ap5 = await a('POST', '/playbooks/rt-cart-7/apply'), pre5 = (await a('GET', '/meta/audiences')).body.presets.find((q) => q.id === ap5.body.preset_id);
  ok('yeniden hedefleme kurulur', ap5.status === 200 && ap5.body.advantage === false && pre5.include[0].name === 'RG · Sepete ekleyenler · 7 gün' && pre5.exclude[0].name === 'RG · Alışveriş yapanlar · 7 gün' && JSON.parse(mk()[0].rule).inclusions.rules[0].retention_seconds === 7 * 86400);
  ok('Instagram önerisi doğru sayfayı ister', (await a('POST', '/playbooks/msg-instagram/apply', { page_id: 'p3' })).status === 400 && (await a('POST', '/playbooks/msg-instagram/apply', { page_id: 'p1' })).body.objective === 'messages' && (await a('POST', '/playbooks/yok/apply')).status === 404);
  // --- Manuel yükleme: çoklu görsel (dönen kart) ve video ---
  const ih1 = await a('POST', '/meta/image', { image: img }), ih2 = await a('POST', '/meta/image', { image: img });
  ok('görsel ayrı yüklenir', ih1.status === 200 && /^h/.test(ih1.body.hash) && ih2.body.hash !== ih1.body.hash && (await a('POST', '/meta/image', { image: 'data:text/html;base64,AAAA' })).status === 400 && (await b('POST', '/meta/image', { image: img })).status === 409);
  mock.created.length = 0;
  const crs = await a('POST', '/meta/publish', { ...pub, name: 'Dönen kart', image: '', media: 'carousel', cards: [{ hash: ih1.body.hash, headline: 'Birinci' }, { hash: ih2.body.hash, link: 'https://ornek.com/iki' }] });
  const carLd = JSON.parse(lastCr().object_story_spec).link_data;
  ok('çoklu görsel reklamı', crs.status === 200 && carLd.child_attachments.length === 2 && carLd.child_attachments[0].name === 'Birinci' && carLd.child_attachments[1].name === 'Çoraplar' && carLd.child_attachments[1].link === 'https://ornek.com/iki' && carLd.child_attachments[0].link === 'https://ornek.com/urun' && !mock.created.some((q) => q.kind === 'adimages'));
  ok('çoklu görsel doğrulaması', (await a('POST', '/meta/publish', { ...pub, media: 'carousel', cards: [{ hash: ih1.body.hash }] })).status === 400 && (await a('POST', '/meta/publish', { ...pub, media: 'carousel', cards: [{ hash: ih1.body.hash }, { hash: '../x' }] })).status === 400
    && (await a('POST', '/meta/publish', { ...pub, media: 'carousel', cards: [{ hash: ih1.body.hash }, { hash: ih2.body.hash, link: 'javascript:alert(1)' }] })).status === 400);
  const rawChunk = (cl, vtok, off, buf) => fetch(base + '/api/meta/video/' + vtok + '/chunk?offset=' + off, { method: 'POST', headers: { 'content-type': 'application/octet-stream', 'x-requested-with': 'panel', cookie: cl.cookie() }, body: buf }).then(async (r) => ({ status: r.status, body: await r.json() }));
  const vclip = Buffer.alloc(700000, 7);
  ok('video doğrulaması', (await a('POST', '/meta/video', { name: 'film.exe', size: 10 })).status === 400 && (await a('POST', '/meta/video', { name: 'film.mp4', size: 999999999999 })).status === 400 && (await b('POST', '/meta/video', { name: 'film.mp4', size: 10 })).status === 409);
  const vst0 = await a('POST', '/meta/video', { name: 'tanıtım.mp4', size: vclip.length }), vtok = vst0.body.token;
  ok('video yüklemesi başlar', vst0.status === 200 && vtok.length > 20 && vst0.body.chunk === 524288);
  const ch1 = await rawChunk(a, vtok, 0, vclip.subarray(0, 524288));
  ok('parça sırası korunur', ch1.status === 200 && ch1.body.got === 524288 && (await rawChunk(a, vtok, 0, vclip.subarray(0, 100))).status === 409 && (await rawChunk(b, vtok, 524288, vclip.subarray(524288))).status !== 200 && (await a('POST', '/meta/video/' + vtok + '/finish')).status === 400);
  ok('fazla bayt reddedilir', (await rawChunk(a, vtok, 524288, Buffer.alloc(300000))).status === 400);
  ok('video tamamlanır', (await rawChunk(a, vtok, 524288, vclip.subarray(524288))).body.got === vclip.length && (await a('POST', '/meta/video/' + vtok + '/finish')).status === 200);
  let vst; for (let i = 0; i < 50; i++) { vst = (await a('GET', '/meta/video/' + vtok)).body; if (vst.state !== 'sending') break; await new Promise((r) => setTimeout(r, 40)); }
  const vsent = Object.values(mock.state.videos)[0];
  ok('video Meta\'ya gönderilir', vst.state === 'processing' && vsent.multipart && vsent.named && vsent.bytes > vclip.length && (await b('GET', '/meta/video/' + vtok)).status === 404);
  ok('işlenmeden reklam olmaz', (await a('POST', '/meta/publish', { ...pub, name: 'Erken', image: '', media: 'video', video: vtok })).status === 409);
  const vReady = (await a('GET', '/meta/video/' + vtok)).body;
  ok('video hazır olur', vReady.state === 'ready' && /t2\.jpg$/.test(vReady.thumb));
  mock.created.length = 0;
  const vpub = await a('POST', '/meta/publish', { ...pub, name: 'Videolu', image: '', media: 'video', video: vtok, description: 'Açıklama' }), vdat = JSON.parse(lastCr().object_story_spec).video_data;
  ok('video reklamı', vpub.status === 200 && vdat.video_id === 'v1' && /t2\.jpg$/.test(vdat.image_url) && vdat.title === 'Çoraplar' && vdat.message === 'Yeni sezon' && vdat.call_to_action.value.link === 'https://ornek.com/urun' && vdat.link_description === 'Açıklama' && !mock.created.some((q) => q.kind === 'adimages'));
  ok('video seçilmeden reklam olmaz', (await a('POST', '/meta/publish', { ...pub, image: '', media: 'video', video: 'yok' })).status === 400 && (await a('POST', '/meta/publish', { ...pub, image: '', media: 'video' })).status === 400);
  mock.state.failAt = 'advideos';
  const vf = (await a('POST', '/meta/video', { name: 'bozuk.mov', size: 5 })).body.token; await rawChunk(a, vf, 0, Buffer.alloc(5, 1)); await a('POST', '/meta/video/' + vf + '/finish');
  let vfs; for (let i = 0; i < 50; i++) { vfs = (await a('GET', '/meta/video/' + vf)).body; if (vfs.state !== 'sending') break; await new Promise((r) => setTimeout(r, 40)); }
  mock.state.failAt = null;
  ok('Meta videoyu reddederse hata görünür', vfs.state === 'error' && /Video kabul edilmedi/.test(vfs.error) && (await a('POST', '/meta/publish', { ...pub, image: '', media: 'video', video: vf })).status === 400);
  ok('katalog doğrulaması', (await a('POST', '/meta/publish', { ...pub, source: 'catalog', catalog_id: 'k1', product_set_id: 'yok' })).status === 400 && (await a('POST', '/meta/publish', { ...pub, objective: 'traffic', source: 'catalog', catalog_id: 'k1', product_set_id: 'ps1' })).status === 400);
  ok('üye yayınlayamaz', (await b('POST', '/meta/publish', pub)).status === 409);
  // --- Yeniden adlandırma, silme, ek sütunlar, kampanyaya göre süzme ---
  const rsc = await metaCamp('Satış kampanyası');
  ok('oluşturulma tarihi ve bağlantı tıklaması', rsc.created === '2026-06-23' && rsc.link_clicks === 61);
  const setsOf = async (q) => (await a('GET', '/meta/nodes?level=' + q)).body.nodes;
  ok('kampanyaya göre reklam setleri', (await setsOf('adset&campaign=' + rsc.id)).every((x) => x.campaign_id === rsc.id) && (await setsOf('adset&campaign=' + rsc.id)).length < (await setsOf('adset')).length);
  const rs1 = (await setsOf('adset')).find((x) => x.name === 'Geniş kitle');
  ok('reklam setine göre reklamlar', (await setsOf('ad&adset=' + rs1.id)).length === 2);
  ok('kampanya adı Meta\'da değişir', (await a('PATCH', '/campaigns/' + rsc.id, { name: 'Satış kampanyası v2' })).status === 200 && mock.state.campaigns.c1.name === 'Satış kampanyası v2' && (await a('PATCH', '/campaigns/' + rsc.id, { name: '  ' })).status === 400);
  await a('PATCH', '/campaigns/' + rsc.id, { name: 'Satış kampanyası' });
  ok('reklam seti adı Meta\'da değişir', (await a('PATCH', '/meta/nodes/' + rs1.id, { name: 'Geniş kitle 2' })).status === 200 && mock.state.adsets.s1.name === 'Geniş kitle 2');
  await a('PATCH', '/meta/nodes/' + rs1.id, { name: 'Geniş kitle' });
  const pubC = await metaCamp('Panelden satış'), pubSet = (await setsOf('adset&campaign=' + pubC.id))[0], delBefore = mock.deleted.length;
  ok('başka işletme Meta kaydını silemez', (await b('DELETE', '/campaigns/' + pubC.id)).status === 404 && (await b('DELETE', '/meta/nodes/' + pubSet.id)).status === 404);
  ok('reklam seti silinir, reklamları da gider', (await a('DELETE', '/meta/nodes/' + pubSet.id)).status === 200 && mock.deleted.length === delBefore + 1 && (await setsOf('ad&campaign=' + pubC.id)).length === 0);
  ok('kampanya Meta\'dan silinir', (await a('DELETE', '/campaigns/' + pubC.id)).status === 200 && !(await metaCamp('Panelden satış')) && !Object.values(mock.state.campaigns).some((x) => x.name === 'Panelden satış'));
  mock.state.perms = ['ads_read']; await reconnect();
  ok('izin geri alınınca canlı mod kapanır', (await a('GET', '/meta/status')).body.canWrite === false && (await a('GET', '/meta/status')).body.rulesMode === 'dry');
  await a('PUT', '/rules/o1', { enabled: false }); await a('PUT', '/rules/a2', { enabled: true });
  process.env.META_APP_SECRET = 'degisti'; const bad = await a('POST', '/meta/sync'); process.env.META_APP_SECRET = 'sir';
  ok('hata kaydedilir', bad.status >= 400 && (await a('GET', '/meta/status')).body.lastError);
  ok('bağlantıyı kes', (await a('DELETE', '/meta', { removeData: true })).status === 200 && !(await a('GET', '/meta/status')).body.connected && (await a('GET', '/overview')).body.campaigns.every((c) => c.source !== 'meta'));
  db.prepare('DELETE FROM actions').run();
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
  // bağlantı sağlığı ve admin araçları
  const stCan = new URL((await can('POST', '/meta/connect')).body.url).searchParams.get('state'); await cb(can, 'code=iyi-kod&state=' + stCan);
  db.prepare('UPDATE meta_connections SET expires_at = ?').run(new Date(Date.now() + 3 * 86400000).toISOString());
  const health = (await can('GET', '/auth/me')).body.meta;
  ok('bağlantı bitiş uyarısı', health.warn === true && health.daysLeft === 3 && (await adm('GET', '/admin/summary')).body.metaAlerts.some((x) => x.name === 'C Mobilya'));
  const users = (await adm('GET', '/admin/users')).body.users, canU = users.find((u) => u.email === 'can@c.com');
  ok('admin şifre sıfırlar', (await a('POST', '/admin/users/' + canU.id + '/password', { password: 'yeni-sifre-99' })).status === 403 && (await adm('POST', '/admin/users/' + canU.id + '/password', { password: 'kisa' })).status === 400 && (await adm('POST', '/admin/users/' + canU.id + '/password', { password: 'yeni-sifre-99' })).status === 200);
  const can2 = client();
  ok('eski oturum ve şifre geçersiz', (await can('GET', '/auth/me')).status === 401 && (await can2('POST', '/auth/login', { email: 'can@c.com', password: 'gecici-sifre' })).status === 401 && (await can2('POST', '/auth/login', { email: 'can@c.com', password: 'yeni-sifre-99' })).status === 200);
  const cBiz = (await adm('GET', '/admin/businesses')).body.businesses.find((x) => x.name === 'C Mobilya');
  ok('silme onay ister', (await adm('DELETE', '/admin/businesses/' + cBiz.id, { confirm: 'yanlış' })).status === 400 && (await a('DELETE', '/admin/businesses/' + cBiz.id, { confirm: 'C Mobilya' })).status === 403);
  ok('işletme silinir', (await adm('DELETE', '/admin/businesses/' + cBiz.id, { confirm: 'C Mobilya' })).status === 200 && !(await adm('GET', '/admin/businesses')).body.businesses.some((x) => x.name === 'C Mobilya')
    && !(await adm('GET', '/admin/users')).body.users.some((u) => u.email === 'can@c.com') && (await can2('GET', '/auth/me')).status === 401
    && db.prepare('SELECT COUNT(*) n FROM campaigns WHERE business_id = ?').get(cBiz.id).n === 0 && db.prepare('SELECT COUNT(*) n FROM meta_connections WHERE business_id = ?').get(cBiz.id).n === 0);
  ok('diğer işletmeler duruyor', (await adm('GET', '/admin/businesses')).body.businesses.length === 2 && (await a('GET', '/overview')).status === 200);
  ok('kayıt defteri', (await adm('GET', '/admin/audit')).body.audit.length > 5);
  ok('şifre değiştir', (await a('PUT', '/account/password', { current: 'gizli-sifre', next: 'yeni-sifre-1' })).status === 200);
  ok('demo sil', (await a('DELETE', '/demo')).status === 200 && (await a('GET', '/overview')).body.campaigns.length === 2);
  ok('çıkış', (await a('POST', '/auth/logout')).status === 200 && (await a('GET', '/auth/me')).status === 401);
  console.log(n + ' kontrol geçti');
} finally { server.close(); site.close(); mock.srv.close(); }
