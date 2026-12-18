// AI strateji: verilen günlük bütçeyle Meta'da test kampanyaları kurar, hedef ROAS'a göre
// verimsizleri kapatır, serbest kalan bütçeyi verimlilere aktarır.
//   Aşama 1 (Test)      : her test en az `min_days` gün ve bir günlük bütçesi kadar harcama yapana dek değerlendirilmez.
//   Aşama 2 (Ölçekleme) : hedefin üstündeki testin bütçesi 72 saatte bir %20 artar; toplam, strateji bütçesini aşmaz.
// Mod: dry (öneri, yalnızca geçmişe yazılır) ya da live (Meta'da uygulanır). Varsayılan dry.
const express = require('express');
const { db, tx, now, audit } = require('./db');
const { requireBusiness, requireOwner, requireWritable, fail, str } = require('./auth');
const meta = require('./meta');
const { dayOf } = require('./period');

const MIN_PER_TEST = 100;         // ₺/gün: daha azıyla Meta bir reklam setini öğrenemez
const BUDGET_STEP = 0.2;          // kazanan bütçesi her adımda %20 artar
const BUDGET_EVERY_HOURS = 72;
const NOTE_EVERY_HOURS = 24;      // öneri modunda aynı öneri günde bir kez yazılır
const TESTS = [
  { key: 'broad_all', title: 'Geniş kitle · tüm ürünler', desc: 'Meta\'ya en çok serbestlik veren kurulum: geniş kitle, kataloğun tamamı.', set: 'set_all' },
  { key: 'broad_best', title: 'Geniş kitle · çok satanlar', desc: 'Aynı geniş kitle, yalnızca çok satan ürünler.', set: 'set_best' },
  { key: 'retarget', title: 'Yeniden hedefleme', desc: 'Son 30 günde siteyi gezip alışveriş yapmayanlar.', set: 'set_all', audience: 'retarget' },
  { key: 'lookalike', title: 'Benzer kitle', desc: 'Son 60 günde alışveriş yapanlara benzeyen kişiler (%3).', set: 'set_all', audience: 'lookalike' },
];
const AUD = { visitors: 'Reggie · Site ziyaretçileri 30 gün', buyers: 'Reggie · Alışveriş yapanlar 60 gün', alike: 'Reggie · Alışveriş yapanlar %3 benzer' };

db.exec(`
CREATE TABLE IF NOT EXISTS strategies (
  id INTEGER PRIMARY KEY, business_id INTEGER NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'draft', mode TEXT NOT NULL DEFAULT 'dry', daily_budget REAL NOT NULL, target_roas REAL NOT NULL,
  min_days INTEGER NOT NULL DEFAULT 3, config TEXT NOT NULL, created_at TEXT NOT NULL, started_at TEXT);
CREATE TABLE IF NOT EXISTS strategy_tests (
  id INTEGER PRIMARY KEY, strategy_id INTEGER NOT NULL REFERENCES strategies(id) ON DELETE CASCADE,
  key TEXT NOT NULL, title TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending', budget REAL NOT NULL,
  campaign_ext TEXT, adset_ext TEXT, ad_ext TEXT, note TEXT, started_at TEXT, budget_at TEXT, noted_at TEXT);
CREATE TABLE IF NOT EXISTS strategy_log (
  id INTEGER PRIMARY KEY, strategy_id INTEGER NOT NULL REFERENCES strategies(id) ON DELETE CASCADE,
  at TEXT NOT NULL, test TEXT, kind TEXT NOT NULL, text TEXT NOT NULL);
`);

const wrap = (fn) => (req, res, next) => fn(req, res, next).catch(next);
const current = (bid) => db.prepare("SELECT * FROM strategies WHERE business_id = ? AND status != 'ended' ORDER BY id DESC LIMIT 1").get(bid);
const testsOf = (id) => db.prepare('SELECT * FROM strategy_tests WHERE strategy_id = ? ORDER BY id').all(id);
const log = (sid, test, kind, text) => db.prepare('INSERT INTO strategy_log (strategy_id, at, test, kind, text) VALUES (?,?,?,?,?)').run(sid, now(), test || '', kind, String(text).slice(0, 400));
const hoursSince = (iso) => (iso ? (Date.now() - Date.parse(iso)) / 3600000 : Infinity);
const tl = (n) => Math.round(n).toLocaleString('tr-TR') + ' ₺';

// Testin başladığı günden bugüne rakamları (panele eşitlenen günlük veriden).
function numbers(bid, t) {
  if (!t.campaign_ext || !t.started_at) return { spend: 0, revenue: 0, conv: 0, roas: 0, days: 0 };
  const from = new Intl.DateTimeFormat('en-CA', { timeZone: process.env.PANEL_TZ || 'Europe/Istanbul' }).format(new Date(t.started_at));
  const m = db.prepare(`SELECT COALESCE(SUM(m.spend),0) spend, COALESCE(SUM(m.revenue),0) revenue, COALESCE(SUM(m.conv),0) conv
    FROM campaigns c LEFT JOIN metrics m ON m.campaign_id = c.id AND m.day >= ? WHERE c.business_id = ? AND c.external_id = ?`).get(from, bid, t.campaign_ext) || { spend: 0, revenue: 0, conv: 0 };
  return { ...m, roas: m.spend ? m.revenue / m.spend : 0, days: Math.floor(hoursSince(t.started_at) / 24) };
}
function view(bid) {
  const s = current(bid);
  if (!s) return null;
  const cfg = JSON.parse(s.config), tests = testsOf(s.id).map((t) => ({ id: t.id, key: t.key, title: t.title, status: t.status, budget: t.budget, note: t.note, started: t.started_at, ...numbers(bid, t) }));
  const live = tests.filter((t) => ['active', 'won'].includes(t.status));
  return { id: s.id, status: s.status, mode: s.mode, daily_budget: s.daily_budget, target_roas: s.target_roas, min_days: s.min_days, created: s.created_at, started: s.started_at,
    text: cfg.text, link: cfg.link, tests, allocated: live.reduce((a, t) => a + t.budget, 0),
    spend: tests.reduce((a, t) => a + t.spend, 0), revenue: tests.reduce((a, t) => a + t.revenue, 0),
    log: db.prepare('SELECT at, test, kind, text FROM strategy_log WHERE strategy_id = ? ORDER BY id DESC LIMIT 100').all(s.id) };
}

const r = express.Router();
r.use(requireBusiness);

r.get('/', wrap(async (req, res) => {
  const bid = req.business.id, c = meta.internals.conn(bid), linked = !!(c && c.account_id);
  const out = { linked, canPublish: linked && meta.internals.canPublish(c), strategy: view(bid), tests: TESTS.map(({ key, title, desc }) => ({ key, title, desc })), minPerTest: MIN_PER_TEST };
  // Kurulum seçenekleri (sayfa, piksel, katalog) yalnızca strateji yokken ve istenirse çekilir: Meta istek sınırını yormamak için.
  if (out.canPublish && !out.strategy && req.query.options === '1') { try { out.options = await meta.internals.assets(bid); } catch (e) { out.optionsError = e.message; } }
  res.json(out);
}));

r.post('/', requireOwner, requireWritable, wrap(async (req, res) => {
  const bid = req.business.id, b = req.body || {}, c = meta.internals.conn(bid);
  if (!c || !c.account_id || !meta.internals.canPublish(c)) fail(409, 'Strateji için Meta bağlantısı ve yayınlama izni gerekiyor.');
  if (current(bid)) fail(409, 'Zaten bir strateji var. Yenisini kurmak için önce mevcut olanı sonlandır.');
  const budget = Number(b.daily_budget), target = Number(b.target_roas), minDays = Math.round(Number(b.min_days) || 3);
  if (!(target >= 0.5 && target <= 20)) fail(400, 'Hedef ROAS 0,5 ile 20 arasında olmalı.');
  if (!(minDays >= 2 && minDays <= 14)) fail(400, 'Test süresi 2 ile 14 gün arasında olmalı.');
  const keys = [...new Set(Array.isArray(b.tests) ? b.tests : [])].filter((k) => TESTS.some((t) => t.key === k));
  if (!keys.length) fail(400, 'En az bir test seç.');
  if (!(budget >= MIN_PER_TEST) || budget > 100000) fail(400, 'Günlük bütçe en az ' + MIN_PER_TEST + ' ₺ olmalı.');
  const per = Math.floor(budget / keys.length);
  if (per < MIN_PER_TEST) fail(400, `Bu bütçeyle en fazla ${Math.floor(budget / MIN_PER_TEST)} test kurulabilir (test başına en az ${MIN_PER_TEST} ₺). Test sayısını azalt ya da bütçeyi artır.`);
  const text = str(b.text, 2000) || fail(400, 'Reklam metnini yaz.');
  let link; try { link = new URL(str(b.link, 500)); } catch { fail(400, 'Geçerli bir site adresi yaz (https:// ile).'); }
  if (!['http:', 'https:'].includes(link.protocol)) fail(400, 'Site adresi http ya da https ile başlamalı.');
  // Sayfa, piksel, katalog ve setler bu bağlantının gerçekten erişebildikleri arasından olmalı.
  const have = await meta.internals.assets(bid);
  const page = have.pages.find((p) => p.id === String(b.page_id)) || fail(400, 'Facebook sayfasını seç.');
  const pixel = have.pixels.find((p) => p.id === String(b.pixel_id)) || fail(400, 'Pikseli seç.');
  const catalog = have.catalogs.find((k) => k.id === String(b.catalog_id)) || fail(400, 'Kataloğu seç.');
  const setAll = catalog.sets.find((x) => x.id === String(b.set_all)) || fail(400, 'Tüm ürünler setini seç.');
  const setBest = keys.includes('broad_best') ? catalog.sets.find((x) => x.id === String(b.set_best)) || fail(400, 'Çok satanlar setini seç.') : null;
  const cfg = { page_id: page.id, pixel_id: pixel.id, catalog_id: catalog.id, set_all: setAll.id, set_best: setBest ? setBest.id : null, text, link: link.href };
  const id = tx(() => {
    const sid = Number(db.prepare('INSERT INTO strategies (business_id, daily_budget, target_roas, min_days, config, created_at) VALUES (?,?,?,?,?,?)').run(bid, budget, target, minDays, JSON.stringify(cfg), now()).lastInsertRowid);
    for (const k of keys) db.prepare('INSERT INTO strategy_tests (strategy_id, key, title, budget) VALUES (?,?,?,?)').run(sid, k, TESTS.find((t) => t.key === k).title, per);
    return sid;
  });
  log(id, '', 'info', `Strateji oluşturuldu: günlük ${tl(budget)}, hedef ROAS ${target}, ${keys.length} test, test başına ${tl(per)}.`);
  audit(req.user.id, bid, 'strateji_olustur', keys.join(','));
  res.json({ ok: true, strategy: view(bid) });
}));

// Yeniden hedefleme ve benzer kitle testleri için gereken Meta kitlelerini bulur, yoksa oluşturur.
async function ensureAudiences(bid, cfg, need) {
  const list = await meta.internals.listAudiences(bid), acct = meta.internals.account(bid), out = {};
  const rule = (filter, days) => JSON.stringify({ inclusions: { operator: 'or', rules: [{ event_sources: [{ id: cfg.pixel_id, type: 'pixel' }], retention_seconds: days * 86400, filter: { operator: 'and', filters: [filter] } }] } });
  const get = async (name, params) => { const f = list.find((a) => a.name === name); return f ? f.id : String((await meta.internals.post(bid, acct + '/customaudiences', { name, ...params })).id); };
  out.buyers = await get(AUD.buyers, { prefill: '1', rule: rule({ field: 'event', operator: 'eq', value: 'Purchase' }, 60) });
  if (need.has('retarget')) out.visitors = await get(AUD.visitors, { prefill: '1', rule: rule({ field: 'url', operator: 'i_contains', value: '' }, 30) });
  if (need.has('lookalike')) out.alike = await get(AUD.alike, { subtype: 'LOOKALIKE', origin_audience_id: out.buyers, lookalike_spec: JSON.stringify({ ratio: 0.03 }) });
  return out;
}

// Test kampanyalarını Meta'da kapalı olarak kurar. Hata veren test "error" olarak kalır, diğerleri etkilenmez.
r.post('/build', requireOwner, requireWritable, wrap(async (req, res) => {
  const bid = req.business.id, s = current(bid) || fail(404, 'Önce strateji oluştur.');
  if (!['draft', 'ready'].includes(s.status)) fail(409, 'Kampanyalar zaten kurulmuş.');
  const cfg = JSON.parse(s.config), todo = testsOf(s.id).filter((t) => ['pending', 'error'].includes(t.status)), stamp = dayOf(0);
  const need = new Set(todo.map((t) => TESTS.find((d) => d.key === t.key).audience).filter(Boolean));
  let aud = {}, audError = null;
  if (need.size) { try { aud = await ensureAudiences(bid, cfg, need); } catch (e) { audError = e.message; } }
  for (const t of todo) {
    const def = TESTS.find((d) => d.key === t.key), extra = {};
    try {
      if (def.audience) {
        if (audError) throw new Error('Kitle hazırlanamadı: ' + audError);
        if (def.audience === 'retarget') Object.assign(extra, { include_audiences: [aud.visitors], exclude_audiences: [aud.buyers] });
        else Object.assign(extra, { include_audiences: [aud.alike], exclude_audiences: [aud.buyers] });
      }
      const out = await meta.publish(bid, req.user.id, { name: 'RGS // ' + def.title + ' // ' + stamp, objective: 'sales', budget_level: 'adset', daily_budget: t.budget,
        advantage: !def.audience, age_min: 18, age_max: 65, page_id: cfg.page_id, pixel_id: cfg.pixel_id, source: 'catalog', catalog_id: cfg.catalog_id, product_set_id: cfg[def.set],
        text: cfg.text, link: cfg.link, cta: 'SHOP_NOW', ...extra });
      db.prepare("UPDATE strategy_tests SET status = 'ready', campaign_ext = ?, adset_ext = ?, ad_ext = ?, note = NULL WHERE id = ?").run(out.campaignId, out.adsetId, out.adId, t.id);
      log(s.id, t.title, 'info', 'Kampanya Meta\'da kapalı olarak kuruldu.');
    } catch (e) {
      db.prepare("UPDATE strategy_tests SET status = 'error', note = ? WHERE id = ?").run(String(e.message).slice(0, 300), t.id);
      log(s.id, t.title, 'error', 'Kurulamadı: ' + e.message);
    }
  }
  if (testsOf(s.id).some((t) => t.status === 'ready')) db.prepare("UPDATE strategies SET status = 'ready' WHERE id = ?").run(s.id);
  await meta.sync(bid, { light: true }).catch(() => {});
  res.json({ ok: true, strategy: view(bid) });
}));

const setStatus = async (bid, t, status, withChildren) => {
  await meta.internals.post(bid, '/' + t.campaign_ext, { status });
  if (withChildren) { await meta.internals.post(bid, '/' + t.adset_ext, { status }); await meta.internals.post(bid, '/' + t.ad_ext, { status }); }
};

// Başlat: kurulan kampanyaları yayına alır. Bu andan itibaren Meta harcama yapar.
r.post('/start', requireOwner, requireWritable, wrap(async (req, res) => {
  const bid = req.business.id, s = current(bid) || fail(404, 'Strateji yok.');
  if (!['ready', 'paused'].includes(s.status)) fail(409, s.status === 'running' ? 'Strateji zaten çalışıyor.' : 'Önce kampanyaları kur.');
  const first = s.status === 'ready';
  for (const t of testsOf(s.id).filter((x) => (first ? x.status === 'ready' : ['active', 'won'].includes(x.status)))) {
    try {
      await setStatus(bid, t, 'ACTIVE', first);
      if (first) db.prepare("UPDATE strategy_tests SET status = 'active', started_at = ? WHERE id = ?").run(now(), t.id);
      log(s.id, t.title, 'info', first ? 'Yayına alındı.' : 'Yeniden yayına alındı.');
    } catch (e) { db.prepare('UPDATE strategy_tests SET note = ? WHERE id = ?').run(String(e.message).slice(0, 300), t.id); log(s.id, t.title, 'error', 'Yayına alınamadı: ' + e.message); }
  }
  if (!testsOf(s.id).some((t) => ['active', 'won'].includes(t.status))) fail(502, 'Hiçbir kampanya yayına alınamadı. İşlem geçmişine bak.');
  db.prepare("UPDATE strategies SET status = 'running', started_at = COALESCE(started_at, ?) WHERE id = ?").run(now(), s.id);
  audit(req.user.id, bid, 'strateji_baslat', String(s.id));
  await meta.sync(bid, { light: true }).catch(() => {});
  res.json({ ok: true, strategy: view(bid) });
}));

async function pauseAll(bid, s) {
  for (const t of testsOf(s.id).filter((x) => ['active', 'won'].includes(x.status))) {
    try { await setStatus(bid, t, 'PAUSED', false); log(s.id, t.title, 'info', 'Durduruldu.'); } catch (e) { log(s.id, t.title, 'error', 'Durdurulamadı: ' + e.message); }
  }
}
r.post('/pause', requireOwner, requireWritable, wrap(async (req, res) => {
  const bid = req.business.id, s = current(bid) || fail(404, 'Strateji yok.');
  if (s.status !== 'running') fail(409, 'Strateji çalışmıyor.');
  await pauseAll(bid, s);
  db.prepare("UPDATE strategies SET status = 'paused' WHERE id = ?").run(s.id);
  await meta.sync(bid, { light: true }).catch(() => {});
  res.json({ ok: true, strategy: view(bid) });
}));

r.put('/', requireOwner, requireWritable, (req, res) => {
  const bid = req.business.id, s = current(bid) || fail(404, 'Strateji yok.'), b = req.body || {};
  const mode = b.mode === undefined ? s.mode : (['dry', 'live'].includes(b.mode) ? b.mode : fail(400, 'Geçersiz mod.'));
  const target = b.target_roas === undefined ? s.target_roas : Number(b.target_roas), minDays = b.min_days === undefined ? s.min_days : Math.round(Number(b.min_days));
  if (!(target >= 0.5 && target <= 20)) fail(400, 'Hedef ROAS 0,5 ile 20 arasında olmalı.');
  if (!(minDays >= 2 && minDays <= 14)) fail(400, 'Test süresi 2 ile 14 gün arasında olmalı.');
  db.prepare('UPDATE strategies SET mode = ?, target_roas = ?, min_days = ? WHERE id = ?').run(mode, target, minDays, s.id);
  if (mode !== s.mode) log(s.id, '', 'info', mode === 'live' ? 'Canlı moda geçildi: kararlar Meta\'da uygulanacak.' : 'Öneri moduna geçildi: kararlar yalnızca burada gösterilecek.');
  res.json({ ok: true, strategy: view(bid) });
});

// Sonlandır: çalışan kampanyaları durdurur, stratejiyi kapatır. Kampanyalar Meta'da (kapalı olarak) kalır.
r.delete('/', requireOwner, requireWritable, wrap(async (req, res) => {
  const bid = req.business.id, s = current(bid) || fail(404, 'Strateji yok.');
  if (s.status === 'running') await pauseAll(bid, s);
  db.prepare("UPDATE strategies SET status = 'ended' WHERE id = ?").run(s.id);
  audit(req.user.id, bid, 'strateji_sonlandir', String(s.id));
  await meta.sync(bid, { light: true }).catch(() => {});
  res.json({ ok: true });
}));

// Karar motoru: çalışan stratejide testleri değerlendirir.
async function evaluate(bid) {
  const s = current(bid);
  if (!s || s.status !== 'running') return [];
  const live = s.mode === 'live', done = [], tests = testsOf(s.id).filter((t) => ['active', 'won'].includes(t.status)).map((t) => ({ ...t, n: numbers(bid, t) }));
  const say = (t, kind, text) => { log(s.id, t.title, kind, text); done.push({ test: t.title, kind, text }); };
  const noteOnce = (t) => hoursSince(t.noted_at) >= NOTE_EVERY_HOURS && (db.prepare('UPDATE strategy_tests SET noted_at = ? WHERE id = ?').run(now(), t.id), true);
  const ripe = (t) => t.n.days >= s.min_days && t.n.spend >= t.budget;
  // 1) Verimsizleri kapat.
  for (const t of tests.filter((x) => ripe(x) && x.n.roas < s.target_roas)) {
    const why = `ROAS ${t.n.roas.toFixed(2).replace('.', ',')} (hedef ${s.target_roas}), ${t.n.days} günde ${tl(t.n.spend)} harcama`;
    if (!live) { if (noteOnce(t)) say(t, 'dry', 'Öneri (uygulanmadı): kampanya kapatılsın. ' + why + '.'); continue; }
    try { await setStatus(bid, t, 'PAUSED', false); db.prepare("UPDATE strategy_tests SET status = 'lost', note = ? WHERE id = ?").run(why, t.id); t.status = 'lost'; say(t, 'off', 'Kampanya kapatıldı. ' + why + '.'); }
    catch (e) { say(t, 'error', 'Kapatılamadı: ' + e.message); }
  }
  // 2) Verimlileri büyüt: en yüksek ROAS'tan başlayarak, serbest bütçe yettiği kadar.
  const alive = tests.filter((x) => x.status !== 'lost');
  let pool = s.daily_budget - alive.reduce((a, t) => a + t.budget, 0);
  for (const t of alive.filter((x) => ripe(x) && x.n.roas >= s.target_roas).sort((a, b) => b.n.roas - a.n.roas)) {
    if (t.status !== 'won' && live) db.prepare("UPDATE strategy_tests SET status = 'won' WHERE id = ?").run(t.id);
    const inc = Math.min(Math.round(t.budget * BUDGET_STEP), Math.floor(pool));
    if (inc < 1 || hoursSince(t.budget_at) < BUDGET_EVERY_HOURS) continue;
    const next = t.budget + inc, why = `ROAS ${t.n.roas.toFixed(2).replace('.', ',')} (hedef ${s.target_roas})`;
    if (!live) { if (noteOnce(t)) say(t, 'dry', `Öneri (uygulanmadı): günlük bütçe ${tl(t.budget)} → ${tl(next)}. ${why}.`); continue; }
    try {
      await meta.internals.post(bid, '/' + t.adset_ext, { daily_budget: String(Math.round(next * 100)) });
      db.prepare('UPDATE strategy_tests SET budget = ?, budget_at = ? WHERE id = ?').run(next, now(), t.id); pool -= inc;
      say(t, 'up', `Günlük bütçe ${tl(t.budget)} → ${tl(next)}. ${why}.`);
    } catch (e) { say(t, 'error', 'Bütçe artırılamadı: ' + e.message); }
  }
  if (live && !testsOf(s.id).some((t) => ['active', 'won'].includes(t.status))) {
    db.prepare("UPDATE strategies SET status = 'paused' WHERE id = ?").run(s.id);
    log(s.id, '', 'info', 'Bütün testler hedefin altında kaldı ve kapatıldı. Strateji durdu; metni, ürün setini ya da hedefi değiştirip yeni bir strateji kurabilirsin.');
  }
  return done;
}
r.post('/evaluate', requireOwner, requireWritable, wrap(async (req, res) => {
  const done = await evaluate(req.business.id);
  res.json({ done, strategy: view(req.business.id) });
}));

// Saatlik iş: aboneliği açık işletmelerde çalışan stratejileri değerlendirir.
async function tickAll(isLocked) {
  let n = 0;
  for (const s of db.prepare("SELECT business_id FROM strategies WHERE status = 'running'").all()) {
    if (isLocked(s.business_id)) continue;
    try { n += (await evaluate(s.business_id)).length; } catch (e) { console.error('[strateji] işletme ' + s.business_id + ': ' + e.message); }
  }
  return n;
}

module.exports = { router: r, evaluate, tickAll, TESTS };
