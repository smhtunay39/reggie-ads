// İşletme paneli uçları. Buradaki her sorgu oturumdaki işletmeyle (req.business.id) sınırlıdır.
const express = require('express');
const bcrypt = require('bcryptjs');
const { db, now, audit } = require('./db');
const { requireBusiness, requireOwner, requireWritable, fail, str, emailOk } = require('./auth');
const billing = require('./billing');
const rules = require('./rules');
const seo = require('./seo');
const demo = require('./demo');
const meta = require('./meta');
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

const r = express.Router();
r.use(requireBusiness);
const write = requireWritable;
const bid = (req) => req.business.id;
const { period, dayOf } = require('./period');
const tl = (n) => Math.round(n).toLocaleString('tr-TR') + ' ₺';
const x = (n) => n.toFixed(2).replace('.', ',') + 'x';

function campaigns(businessId, p, platform) {
  return db.prepare(`SELECT c.id, c.platform, c.name, c.goal, c.status, c.daily_budget, c.source, c.audience, COALESCE(c.created_ext, substr(c.created_at, 1, 10)) created, COALESCE(SUM(m.link_clicks),0) link_clicks,
      COALESCE(NULLIF((SELECT SUM(n.daily_budget) FROM meta_nodes n WHERE n.campaign_id = c.id AND n.level = 'adset' AND n.status = 'active'), 0),
        (SELECT SUM(n.daily_budget) FROM meta_nodes n WHERE n.campaign_id = c.id AND n.level = 'adset'), 0) adset_budget,
      COALESCE(SUM(m.spend),0) spend, COALESCE(SUM(m.revenue),0) revenue, COALESCE(SUM(m.conv),0) conv, COALESCE(SUM(m.clicks),0) clicks, COALESCE(SUM(m.impr),0) impr
    FROM campaigns c LEFT JOIN metrics m ON m.campaign_id = c.id AND m.day >= ? AND m.day <= ?
    WHERE c.business_id = ? ${platform ? 'AND c.platform = ?' : ''} GROUP BY c.id ORDER BY spend DESC, c.id DESC`).all(...[p.from, p.to, businessId].concat(platform ? [platform] : []));
}
const own = (req) => db.prepare('SELECT * FROM campaigns WHERE id = ? AND business_id = ?').get(Number(req.params.id), bid(req)) || fail(404, 'Kampanya bulunamadı.');

// ---- Genel bakış ve kampanyalar ----
r.get('/overview', (req, res) => {
  const p = period(req.query);
  res.json({
    period: p,
    campaigns: campaigns(bid(req), p),
    daily: db.prepare(`SELECT m.day, c.platform, SUM(m.spend) spend, SUM(m.revenue) revenue, SUM(m.clicks) clicks, SUM(m.conv) conv
      FROM metrics m JOIN campaigns c ON c.id = m.campaign_id WHERE c.business_id = ? AND m.day >= ? AND m.day <= ? GROUP BY m.day, c.platform ORDER BY m.day`).all(bid(req), p.from, p.to),
    feed: db.prepare('SELECT at, campaign_name, rule, action FROM actions WHERE business_id = ? ORDER BY id DESC LIMIT 4').all(bid(req)),
    rulesOn: db.prepare('SELECT COUNT(*) n FROM rules WHERE business_id = ? AND enabled = 1').get(bid(req)).n,
    products: db.prepare('SELECT COUNT(*) n FROM products WHERE business_id = ?').get(bid(req)).n,
    hasDemo: !!db.prepare("SELECT 1 FROM campaigns WHERE business_id = ? AND source = 'demo' LIMIT 1").get(bid(req)),
    metaWrite: meta.canWrite(bid(req)),
  });
});

r.post('/campaigns', write, (req, res) => {
  const name = str(req.body.name, 80) || 'Yeni kampanya', goal = str(req.body.goal, 40) || 'Satış';
  const platforms = (Array.isArray(req.body.platforms) ? req.body.platforms : []).filter((p) => p === 'Meta' || p === 'Google');
  const budget = Number(req.body.daily_budget);
  if (!platforms.length) fail(400, 'En az bir platform seç.');
  if (!(budget > 0) || budget > 1000000) fail(400, 'Günlük bütçe 0\'dan büyük olmalı.');
  const lim = billing.state(bid(req)).limits.max_campaigns;
  const have = db.prepare("SELECT COUNT(*) n FROM campaigns WHERE business_id = ? AND source = 'panel'").get(bid(req)).n;
  if (have + platforms.length > lim) fail(402, `Paketin en fazla ${lim} kampanyaya izin veriyor. Daha fazlası için paketini yükselt.`);
  const ins = db.prepare("INSERT INTO campaigns (business_id, platform, name, goal, status, daily_budget, source, audience, created_at) VALUES (?,?,?,?,'draft',?,'panel',?,?)");
  for (const p of platforms) ins.run(bid(req), p, name, goal, Math.round(budget / platforms.length), str(req.body.audience, 120), now());
  audit(req.user.id, bid(req), 'kampanya_olustur', name);
  res.json({ ok: true, created: platforms.length });
});

// Durum ve bütçe değişikliği. Meta kampanyasında değişiklik önce Meta'ya yazılır; Meta reddederse panel de değişmez.
r.patch('/campaigns/:id', write, wrap(async (req, res) => {
  const c = own(req), change = {};
  if (req.body.status !== undefined) {
    if (!['active', 'paused'].includes(req.body.status)) fail(400, 'Geçersiz durum.');
    if (c.status === 'draft') fail(409, 'Taslak kampanya yayınlanamaz; panelden kampanya yayınlama henüz yok.');
    change.status = req.body.status;
  }
  if (req.body.daily_budget !== undefined) {
    const b = Number(req.body.daily_budget);
    if (!(b > 0) || b > 1000000) fail(400, 'Geçersiz bütçe.');
    change.daily_budget = b;
  }
  if (req.body.name !== undefined) change.name = str(req.body.name, 120) || fail(400, 'İsim boş olamaz.');
  if (c.source === 'meta') for (const k of Object.keys(change)) await meta.apply(bid(req), c, { [k]: change[k] });
  if (change.status) db.prepare('UPDATE campaigns SET status = ? WHERE id = ?').run(change.status, c.id);
  if (change.daily_budget !== undefined) db.prepare('UPDATE campaigns SET daily_budget = ? WHERE id = ?').run(change.daily_budget, c.id);
  if (change.name) db.prepare('UPDATE campaigns SET name = ? WHERE id = ?').run(change.name, c.id);
  if (Object.keys(change).length) audit(req.user.id, bid(req), c.source === 'meta' ? 'meta_kampanya_degistir' : 'kampanya_degistir',
    c.name + ': ' + [change.status && 'durum ' + c.status + ' → ' + change.status, change.daily_budget !== undefined && 'bütçe ' + c.daily_budget + ' → ' + change.daily_budget, change.name && 'yeni ad ' + change.name].filter(Boolean).join(', '));
  res.json({ ok: true });
}));

r.post('/campaigns/:id/duplicate', write, (req, res) => {
  const c = own(req);
  db.prepare("INSERT INTO campaigns (business_id, platform, name, goal, status, daily_budget, source, audience, created_at) VALUES (?,?,?,?,'draft',?,'panel',?,?)")
    .run(bid(req), c.platform, (c.name + ' (kopya)').slice(0, 80), c.goal, c.daily_budget, c.audience, now());
  res.json({ ok: true });
});

// Meta kampanyası önce Meta'dan silinir (yalnızca işletme sahibi); başarılıysa panelden de kalkar.
r.delete('/campaigns/:id', write, wrap(async (req, res) => {
  const c = own(req);
  if (c.source === 'meta') {
    if (req.role !== 'owner') fail(403, 'Meta kampanyasını yalnızca işletme sahibi silebilir.');
    await meta.remove(bid(req), c);
    audit(req.user.id, bid(req), 'meta_kampanya_sil', c.name);
  }
  db.prepare('DELETE FROM campaigns WHERE id = ?').run(c.id);
  res.json({ ok: true });
}));

// ---- Otomatik kurallar ----
r.get('/rules', (req, res) => {
  const on = new Set(db.prepare('SELECT rule_id FROM rules WHERE business_id = ? AND enabled = 1').all(bid(req)).map((q) => q.rule_id)), p = period(req.query);
  res.json({
    rules: rules.RULES.map(({ test, factor, ...rest }) => ({ ...rest, enabled: on.has(rest.id) })),
    period: p,
    counts: Object.fromEntries(db.prepare("SELECT kind, COUNT(*) n FROM actions WHERE business_id = ? AND date(at, '+3 hours') BETWEEN ? AND ? GROUP BY kind").all(bid(req), p.from, p.to).map((x) => [x.kind, x.n])),
    log: db.prepare("SELECT at, campaign_name, platform, rule, action, kind, node_id FROM actions WHERE business_id = ? AND date(at, '+3 hours') BETWEEN ? AND ? ORDER BY id DESC LIMIT 300").all(bid(req), p.from, p.to),
    limit: billing.state(bid(req)).limits.max_rules,
  });
});
function setRule(req, id, enabled) {
  if (!rules.RULES.some((q) => q.id === id)) fail(404, 'Kural bulunamadı.');
  if (enabled) {
    const lim = billing.state(bid(req)).limits.max_rules;
    const n = db.prepare('SELECT COUNT(*) n FROM rules WHERE business_id = ? AND enabled = 1 AND rule_id != ?').get(bid(req), id).n;
    if (n + 1 > lim) fail(402, `Paketin aynı anda en fazla ${lim} kurala izin veriyor.`);
  }
  db.prepare('INSERT INTO rules (business_id, rule_id, enabled) VALUES (?,?,?) ON CONFLICT(business_id, rule_id) DO UPDATE SET enabled = excluded.enabled').run(bid(req), id, enabled ? 1 : 0);
}
r.put('/rules/:id', write, (req, res) => { setRule(req, req.params.id, !!req.body.enabled); res.json({ ok: true }); });
r.post('/rules-run', write, wrap(async (req, res) => res.json({ done: await rules.run(bid(req), meta) })));

// ---- Raporlar ----
r.get('/reports', (req, res) => {
  const p = period(req.query), platform = ['Meta', 'Google'].includes(req.query.platform) ? req.query.platform : null;
  res.json({
    period: p,
    campaigns: campaigns(bid(req), p, platform),
    daily: db.prepare(`SELECT m.day, c.platform, SUM(m.spend) spend, SUM(m.revenue) revenue FROM metrics m JOIN campaigns c ON c.id = m.campaign_id
      WHERE c.business_id = ? AND m.day >= ? AND m.day <= ? ${platform ? 'AND c.platform = ?' : ''} GROUP BY m.day, c.platform ORDER BY m.day`).all(...[bid(req), p.from, p.to].concat(platform ? [platform] : [])),
  });
});

// ---- AI asistan: hazır sorular veriden hesaplanır; serbest soru için model anahtarı gerekir ----
const QUESTIONS = { best: 'En iyi kampanyam hangisi?', shift: 'Bütçemi nereye kaydırmalıyım?', summary: 'Son 30 gün nasıl geçti?' };
r.get('/assistant', (req, res) => res.json({ questions: QUESTIONS, freeText: false }));
r.post('/assistant', (req, res) => {
  const list = campaigns(bid(req), { from: dayOf(29), to: dayOf(0) }).filter((c) => c.spend > 0);
  const byRoas = list.slice().sort((a, b) => b.revenue / b.spend - a.revenue / a.spend), best = byRoas[0], worst = byRoas[byRoas.length - 1];
  const sum = (k) => list.reduce((a, c) => a + c[k], 0);
  let answer;
  if (!list.length) answer = 'Henüz harcama yapan bir kampanya yok; veri geldikçe burada yorum yapabilirim.';
  else if (req.body.key === 'best') answer = `En iyi kampanyan "${best.name}" (${best.platform}): ROAS ${x(best.revenue / best.spend)}, son 30 günde ${tl(best.spend)} harcamayla ${tl(best.revenue)} gelir.`;
  else if (req.body.key === 'shift') answer = best === worst ? 'Karşılaştırma için en az iki kampanya gerekiyor.' : `"${worst.name}" kampanyasının ROAS değeri ${x(worst.revenue / worst.spend)}. Bütçesinin bir kısmını ROAS değeri ${x(best.revenue / best.spend)} olan "${best.name}" kampanyasına kaydırmak mantıklı görünüyor.`;
  else if (req.body.key === 'summary') answer = `Son 30 günde toplam ${tl(sum('spend'))} harcandı, ${tl(sum('revenue'))} gelir geldi. ROAS ${x(sum('revenue') / sum('spend'))}, ${sum('conv').toLocaleString('tr-TR')} dönüşüm.`;
  else answer = 'Serbest sorular için yapay zeka modeli henüz bağlı değil. Şimdilik hazır soruları kullanabilirsin.';
  res.json({ answer });
});

// ---- Tasarım istekleri: üretim modeli bağlanana kadar istek kaydedilir, kredi düşülmez ----
const COST = { 'Görsel': 5, 'Video': 20, 'UGC': 40 };
r.get('/design', (req, res) => res.json({ credits: req.business.credits, cost: COST, items: db.prepare('SELECT * FROM design_requests WHERE business_id = ? ORDER BY id DESC LIMIT 30').all(bid(req)) }));
r.post('/design', write, (req, res) => {
  const type = str(req.body.type, 10), prompt = str(req.body.prompt, 1000);
  if (!COST[type]) fail(400, 'Geçersiz tasarım türü.');
  if (!prompt) fail(400, 'Önce ne üretileceğini yaz.');
  if (req.business.credits < COST[type]) fail(402, 'Kredi yetersiz.');
  db.prepare("INSERT INTO design_requests (business_id, type, prompt, ratio, duration, cost, status, created_at) VALUES (?,?,?,?,?,?,'bekliyor',?)").run(bid(req), type, prompt, str(req.body.ratio, 8), str(req.body.duration, 8), COST[type], now());
  res.json({ ok: true, message: 'İstek kaydedildi. Üretim modeli bağlandığında işlenecek; şimdilik kredi düşülmedi.' });
});

// ---- Katalog ----
r.get('/catalog', (req, res) => res.json({ products: db.prepare('SELECT * FROM products WHERE business_id = ? ORDER BY id DESC').all(bid(req)), sets: db.prepare('SELECT * FROM product_sets WHERE business_id = ? ORDER BY id').all(bid(req)) }));
r.post('/catalog/products', write, (req, res) => {
  const title = str(req.body.title, 120), price = Number(req.body.price);
  if (!title) fail(400, 'Ürün adı gerekli.');
  if (!(price >= 0)) fail(400, 'Geçerli bir fiyat gir.');
  db.prepare('INSERT INTO products (business_id, title, price) VALUES (?,?,?)').run(bid(req), title, price);
  res.json({ ok: true });
});
r.delete('/catalog/products/:id', write, (req, res) => { db.prepare('DELETE FROM products WHERE id = ? AND business_id = ?').run(Number(req.params.id), bid(req)); res.json({ ok: true }); });
r.post('/catalog/sets', write, (req, res) => {
  const name = str(req.body.name, 80); if (!name) fail(400, 'Set adı gerekli.');
  db.prepare('INSERT INTO product_sets (business_id, name) VALUES (?,?)').run(bid(req), name);
  res.json({ ok: true });
});
r.delete('/catalog/sets/:id', write, (req, res) => { db.prepare('DELETE FROM product_sets WHERE id = ? AND business_id = ?').run(Number(req.params.id), bid(req)); res.json({ ok: true }); });

// ---- SEO ----
const seoRow = (q) => ({ id: q.id, url: q.url, score: q.score, created_at: q.created_at, ...JSON.parse(q.result) });
r.get('/seo', (req, res) => res.json({ reports: db.prepare('SELECT * FROM seo_reports WHERE business_id = ? ORDER BY id DESC LIMIT 20').all(bid(req)).map(seoRow) }));
r.post('/seo', write, async (req, res, next) => {
  try {
    const out = await seo.analyze(str(req.body.url, 300));
    const id = db.prepare('INSERT INTO seo_reports (business_id, url, score, result, created_at) VALUES (?,?,?,?,?)').run(bid(req), out.url, out.score, JSON.stringify({ title: out.title, checks: out.checks }), now()).lastInsertRowid;
    res.json({ id });
  } catch (e) { next(e); }
});

// ---- Ekip ----
r.get('/team', (req, res) => res.json({
  members: db.prepare('SELECT u.id, u.name, u.email, m.role, u.last_login FROM members m JOIN users u ON u.id = m.user_id WHERE m.business_id = ? ORDER BY m.role DESC, u.id').all(bid(req)),
  limit: billing.state(bid(req)).limits.max_members,
}));
r.post('/team', requireOwner, write, (req, res) => {
  const name = str(req.body.name, 80), email = str(req.body.email).toLowerCase(), password = typeof req.body.password === 'string' ? req.body.password : '';
  if (!name || !emailOk(email)) fail(400, 'Ad ve geçerli bir e-posta gerekli.');
  if (password.length < 8) fail(400, 'Geçici şifre en az 8 karakter olmalı.');
  const lim = billing.state(bid(req)).limits.max_members;
  if (db.prepare('SELECT COUNT(*) n FROM members WHERE business_id = ?').get(bid(req)).n >= lim) fail(402, `Paketin en fazla ${lim} kullanıcıya izin veriyor.`);
  if (db.prepare('SELECT 1 FROM users WHERE email = ?').get(email)) fail(409, 'Bu e-posta ile bir hesap zaten var.');
  const id = db.prepare('INSERT INTO users (email, name, pass_hash, created_at) VALUES (?,?,?,?)').run(email, name, bcrypt.hashSync(password, 10), now()).lastInsertRowid;
  db.prepare("INSERT INTO members (user_id, business_id, role) VALUES (?,?,'member')").run(id, bid(req));
  audit(req.user.id, bid(req), 'ekip_ekle', email);
  res.json({ ok: true });
});
r.delete('/team/:id', requireOwner, write, (req, res) => {
  const m = db.prepare('SELECT role FROM members WHERE user_id = ? AND business_id = ?').get(Number(req.params.id), bid(req));
  if (!m) fail(404, 'Kullanıcı bulunamadı.');
  if (m.role === 'owner') fail(409, 'İşletme sahibi çıkarılamaz.');
  db.prepare('DELETE FROM users WHERE id = ?').run(Number(req.params.id));
  res.json({ ok: true });
});

// ---- Hesap ----
r.put('/account', (req, res) => {
  const name = str(req.body.name, 80); if (!name) fail(400, 'Ad gerekli.');
  db.prepare('UPDATE users SET name = ? WHERE id = ?').run(name, req.user.id);
  const business = str(req.body.business, 80);
  if (business && req.role === 'owner') db.prepare('UPDATE businesses SET name = ? WHERE id = ?').run(business, bid(req));
  res.json({ ok: true });
});
r.put('/account/password', (req, res) => {
  const u = db.prepare('SELECT pass_hash FROM users WHERE id = ?').get(req.user.id);
  if (!bcrypt.compareSync(String(req.body.current || ''), u.pass_hash)) fail(400, 'Mevcut şifre hatalı.');
  if (String(req.body.next || '').length < 8) fail(400, 'Yeni şifre en az 8 karakter olmalı.');
  db.prepare('UPDATE users SET pass_hash = ? WHERE id = ?').run(bcrypt.hashSync(String(req.body.next), 10), req.user.id);
  db.prepare('DELETE FROM sessions WHERE user_id = ? AND token != ?').run(req.user.id, req.session.token);
  res.json({ ok: true });
});
r.delete('/demo', requireOwner, (req, res) => { demo.clear(bid(req)); res.json({ ok: true }); });

// ---- Abonelik ----
r.get('/billing', (req, res) => res.json({
  provider: billing.PROVIDER, plans: billing.plans(), subscription: billing.state(bid(req)), credits: req.business.credits,
  invoices: db.prepare('SELECT id, plan_id, amount, status, period_start, period_end, created_at FROM invoices WHERE business_id = ? ORDER BY id DESC LIMIT 24').all(bid(req)),
  usage: {
    rules: db.prepare('SELECT COUNT(*) n FROM rules WHERE business_id = ? AND enabled = 1').get(bid(req)).n,
    members: db.prepare('SELECT COUNT(*) n FROM members WHERE business_id = ?').get(bid(req)).n,
    campaigns: db.prepare("SELECT COUNT(*) n FROM campaigns WHERE business_id = ? AND source = 'panel'").get(bid(req)).n,
  },
}));
r.post('/billing/checkout', requireOwner, (req, res) => res.json(billing.checkout(bid(req), str(req.body.planId, 30))));
// Test ödeme ekranının uçları: yalnızca PAYMENT_PROVIDER=mock iken çalışır.
r.get('/billing/payment/:token', (req, res) => {
  const p = db.prepare('SELECT token, plan_id, amount, status FROM payments WHERE token = ? AND business_id = ?').get(req.params.token, bid(req)) || fail(404, 'Ödeme bulunamadı.');
  res.json({ ...p, planName: (billing.plan(p.plan_id) || {}).name, provider: billing.PROVIDER });
});
r.post('/billing/mock-pay', requireOwner, (req, res) => {
  if (billing.PROVIDER !== 'mock') fail(404, 'Bulunamadı.');
  const p = db.prepare('SELECT 1 FROM payments WHERE token = ? AND business_id = ?').get(String(req.body.token || ''), bid(req)) || fail(404, 'Ödeme bulunamadı.');
  billing.confirm(String(req.body.token), req.body.outcome === 'success', req.user.id);
  res.json({ ok: !!p });
});
r.post('/billing/cancel', requireOwner, (req, res) => {
  const s = billing.sub(bid(req));
  if (!s || s.status !== 'active') fail(409, 'İptal edilecek aktif bir abonelik yok.');
  db.prepare('UPDATE subscriptions SET cancel_at_period_end = ? WHERE business_id = ?').run(req.body.resume ? 0 : 1, bid(req));
  audit(req.user.id, bid(req), req.body.resume ? 'abonelik_devam' : 'abonelik_iptal', s.plan_id);
  res.json({ ok: true });
});

module.exports = r;
