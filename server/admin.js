// Yönetici paneli uçları: yalnızca is_admin = 1 kullanıcılar erişir.
const express = require('express');
const bcrypt = require('bcryptjs');
const { db, tx, now, addDays, audit, addCredits } = require('./db');
const { requireAdmin, createAccount, metaHealth, fail, str } = require('./auth');
const billing = require('./billing');

const r = express.Router();
r.use(requireAdmin);

r.get('/summary', (req, res) => {
  const n = (sql, ...a) => db.prepare(sql).get(...a).n;
  const monthAgo = addDays(now(), -30);
  res.json({
    businesses: n('SELECT COUNT(*) n FROM businesses'),
    users: n('SELECT COUNT(*) n FROM users'),
    trial: n("SELECT COUNT(*) n FROM subscriptions WHERE status = 'trial' AND period_end > ?", now()),
    active: n("SELECT COUNT(*) n FROM subscriptions WHERE status = 'active'"),
    ended: n("SELECT COUNT(*) n FROM subscriptions WHERE status IN ('expired','canceled','past_due') OR (status = 'trial' AND period_end <= ?)", now()),
    mrr: n("SELECT COALESCE(SUM(p.price),0) n FROM subscriptions s JOIN plans p ON p.id = s.plan_id WHERE s.status = 'active' AND s.cancel_at_period_end = 0"),
    revenue30: n("SELECT COALESCE(SUM(amount),0) n FROM invoices WHERE status = 'paid' AND created_at > ?", monthAgo),
    signups30: n('SELECT COUNT(*) n FROM businesses WHERE created_at > ?', monthAgo),
    provider: billing.PROVIDER,
    // Meta bağlantısı kopmuş ya da 7 gün içinde sona erecek işletmeler
    metaAlerts: db.prepare('SELECT b.id, b.name FROM meta_connections m JOIN businesses b ON b.id = m.business_id').all().map((b) => ({ ...b, ...metaHealth(b.id) })).filter((b) => b.warn),
  });
});

r.get('/businesses', (req, res) => {
  const rows = db.prepare(`SELECT b.id, b.name, b.status, b.credits, b.created_at,
      (SELECT COUNT(*) FROM members m WHERE m.business_id = b.id) members,
      (SELECT COUNT(*) FROM campaigns c WHERE c.business_id = b.id) campaigns,
      (SELECT u.email FROM members m JOIN users u ON u.id = m.user_id WHERE m.business_id = b.id AND m.role = 'owner' LIMIT 1) owner
    FROM businesses b ORDER BY b.id DESC`).all();
  res.json({ businesses: rows.map((b) => ({ ...b, subscription: billing.state(b.id) })), plans: billing.plans() });
});

// Yeni işletme: sahibinin hesabıyla birlikte açılır, seçilen paket verilen gün kadar aktif olur (faturasız).
r.post('/businesses', (req, res) => {
  const p = billing.plan(req.body.planId) || fail(404, 'Paket bulunamadı.');
  const days = Math.trunc(Number(req.body.days)); if (!(days > 0 && days <= 3650)) fail(400, 'Süre 1–3650 gün arası olmalı.');
  const out = createAccount(req.body, req.user.id);
  db.prepare("UPDATE subscriptions SET plan_id = ?, status = 'active', period_end = ?, provider = 'admin' WHERE business_id = ?").run(p.id, addDays(now(), days), out.businessId);
  addCredits(out.businessId, p.monthly_credits, p.name + ' paketi başlangıç kredisi');
  res.json({ ok: true, id: out.businessId });
});

r.patch('/businesses/:id', (req, res) => {
  const id = Number(req.params.id);
  const b = db.prepare('SELECT * FROM businesses WHERE id = ?').get(id) || fail(404, 'İşletme bulunamadı.');
  const done = [];
  if (req.body.status !== undefined) {
    if (!['active', 'suspended'].includes(req.body.status)) fail(400, 'Geçersiz durum.');
    db.prepare('UPDATE businesses SET status = ? WHERE id = ?').run(req.body.status, id); done.push('durum=' + req.body.status);
  }
  if (req.body.planId !== undefined) {
    if (!billing.plan(req.body.planId)) fail(404, 'Paket bulunamadı.');
    // Yönetici eliyle paket tanımlama: fatura kesilmez, 30 günlük aktif dönem başlar.
    db.prepare(`INSERT INTO subscriptions (business_id, plan_id, status, period_end, provider) VALUES (?,?,'active',?,'admin')
      ON CONFLICT(business_id) DO UPDATE SET plan_id = excluded.plan_id, status = 'active', period_end = excluded.period_end, cancel_at_period_end = 0, provider = 'admin'`).run(id, req.body.planId, addDays(now(), 30));
    done.push('paket=' + req.body.planId);
  }
  if (req.body.extendDays !== undefined) {
    const d = Number(req.body.extendDays); if (!(d > 0 && d <= 365)) fail(400, 'Gün sayısı 1–365 arası olmalı.');
    const s = billing.sub(id) || fail(409, 'İşletmenin aboneliği yok.');
    const base = s.period_end > now() ? s.period_end : now();
    db.prepare("UPDATE subscriptions SET period_end = ?, status = CASE WHEN status IN ('expired','canceled','past_due') THEN 'trial' ELSE status END WHERE business_id = ?").run(addDays(base, d), id);
    done.push('uzatma=' + d);
  }
  if (req.body.addCredits !== undefined) {
    const c = Math.trunc(Number(req.body.addCredits)); if (!c || Math.abs(c) > 100000) fail(400, 'Geçersiz kredi miktarı.');
    addCredits(id, c, 'Yönetici düzeltmesi'); done.push('kredi=' + c);
  }
  audit(req.user.id, id, 'admin_isletme', b.name + ': ' + done.join(', '));
  res.json({ ok: true });
});

// İşletmeyi tüm verisiyle kalıcı olarak siler. Yanlışlıkla silmeyi önlemek için işletme adının yazılması istenir.
r.delete('/businesses/:id', (req, res) => {
  const id = Number(req.params.id);
  const b = db.prepare('SELECT * FROM businesses WHERE id = ?').get(id) || fail(404, 'İşletme bulunamadı.');
  if (str(req.body.confirm, 80) !== b.name) fail(400, 'Onay için işletme adını aynen yaz.');
  tx(() => {
    // Yalnızca bu işletmeye bağlı, yönetici olmayan kullanıcılar da silinir.
    const users = db.prepare('SELECT user_id FROM members WHERE business_id = ?').all(id).map((m) => m.user_id);
    for (const t of ['actions', 'invoices', 'payments', 'credit_ledger', 'oauth_states']) db.prepare(`DELETE FROM ${t} WHERE business_id = ?`).run(id);
    db.prepare('UPDATE sessions SET business_id = NULL, impersonating = 0 WHERE business_id = ?').run(id);
    db.prepare('DELETE FROM businesses WHERE id = ?').run(id);
    for (const u of users) if (!db.prepare('SELECT 1 FROM members WHERE user_id = ?').get(u)) db.prepare('DELETE FROM users WHERE id = ? AND is_admin = 0').run(u);
    audit(req.user.id, null, 'admin_isletme_sil', b.name);
  });
  res.json({ ok: true });
});

// E-posta gönderimi olmadığı için şifreyi yönetici sıfırlar ve kullanıcıya iletir.
r.post('/users/:id/password', (req, res) => {
  const u = db.prepare('SELECT id, email FROM users WHERE id = ?').get(Number(req.params.id)) || fail(404, 'Kullanıcı bulunamadı.');
  const pass = typeof req.body.password === 'string' ? req.body.password : '';
  if (pass.length < 8) fail(400, 'Şifre en az 8 karakter olmalı.');
  db.prepare('UPDATE users SET pass_hash = ? WHERE id = ?').run(bcrypt.hashSync(pass, 10), u.id);
  if (u.id !== req.user.id) db.prepare('DELETE FROM sessions WHERE user_id = ?').run(u.id);
  audit(req.user.id, null, 'admin_sifre_sifirla', u.email);
  res.json({ ok: true });
});

r.get('/users', (req, res) => res.json({
  users: db.prepare(`SELECT u.id, u.name, u.email, u.is_admin, u.created_at, u.last_login,
    (SELECT b.name FROM members m JOIN businesses b ON b.id = m.business_id WHERE m.user_id = u.id LIMIT 1) business FROM users u ORDER BY u.id DESC`).all(),
}));

r.get('/plans', (req, res) => res.json({ plans: db.prepare('SELECT * FROM plans ORDER BY sort').all() }));
r.put('/plans/:id', (req, res) => {
  const p = billing.plan(req.params.id) || fail(404, 'Paket bulunamadı.');
  const num = (k, max) => { const v = req.body[k] === undefined ? p[k] : Math.trunc(Number(req.body[k])); if (!(v >= 0 && v <= max)) fail(400, 'Geçersiz değer: ' + k); return v; };
  db.prepare('UPDATE plans SET name = ?, price = ?, max_rules = ?, max_members = ?, max_campaigns = ?, monthly_credits = ?, active = ? WHERE id = ?')
    .run(str(req.body.name, 40) || p.name, num('price', 1000000), num('max_rules', 999), num('max_members', 999), num('max_campaigns', 9999), num('monthly_credits', 100000), req.body.active === undefined ? p.active : req.body.active ? 1 : 0, p.id);
  audit(req.user.id, null, 'admin_paket', p.id);
  res.json({ ok: true });
});

r.get('/invoices', (req, res) => res.json({
  invoices: db.prepare('SELECT i.*, b.name business FROM invoices i LEFT JOIN businesses b ON b.id = i.business_id ORDER BY i.id DESC LIMIT 200').all(),
}));
r.get('/audit', (req, res) => res.json({
  audit: db.prepare('SELECT a.*, u.email user, b.name business FROM audit a LEFT JOIN users u ON u.id = a.user_id LEFT JOIN businesses b ON b.id = a.business_id ORDER BY a.id DESC LIMIT 200').all(),
}));

// İşletme olarak gör: yöneticinin oturumu geçici olarak o işletmeye bağlanır, her geçiş kayda yazılır.
r.post('/impersonate/:id', (req, res) => {
  const b = db.prepare('SELECT id, name FROM businesses WHERE id = ?').get(Number(req.params.id)) || fail(404, 'İşletme bulunamadı.');
  db.prepare('UPDATE sessions SET business_id = ?, impersonating = 1 WHERE token = ?').run(b.id, req.session.token);
  audit(req.user.id, b.id, 'admin_isletme_olarak_gor', b.name);
  res.json({ ok: true });
});
r.post('/impersonate-stop', (req, res) => {
  db.prepare('UPDATE sessions SET business_id = NULL, impersonating = 0 WHERE token = ?').run(req.session.token);
  res.json({ ok: true });
});

module.exports = r;
