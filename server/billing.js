// Abonelik çekirdeği: paketler, deneme süresi, limitler, fatura ve ödeme sağlayıcı arayüzü.
const { db, now, addDays, token, addCredits, audit } = require('./db');

const PERIOD_DAYS = 30;
const TRIAL_PLAN = 'buyume';
const TRIAL_CREDITS = 20;
const PROVIDER = process.env.PAYMENT_PROVIDER || 'mock';

const plan = (id) => db.prepare('SELECT * FROM plans WHERE id = ?').get(id);
const plans = () => db.prepare('SELECT * FROM plans WHERE active = 1 ORDER BY sort').all();
const sub = (bid) => db.prepare('SELECT * FROM subscriptions WHERE business_id = ?').get(bid);

function startTrial(bid, days) {
  db.prepare("INSERT INTO subscriptions (business_id, plan_id, status, period_end) VALUES (?,?,'trial',?)").run(bid, TRIAL_PLAN, addDays(now(), days));
  addCredits(bid, TRIAL_CREDITS, 'Deneme kredisi');
}

// İşletmenin o anki abonelik durumu; "locked" ise panel salt okunur olur.
function state(bid) {
  const s = sub(bid);
  if (!s) return { status: 'none', locked: true, planId: null, planName: '-', daysLeft: 0, limits: { max_rules: 0, max_members: 1, max_campaigns: 0 } };
  const p = plan(s.plan_id) || {};
  const over = s.period_end < now();
  const locked = ['expired', 'canceled', 'past_due'].includes(s.status) || over;
  return {
    status: over && s.status === 'trial' ? 'expired' : s.status, locked,
    planId: s.plan_id, planName: p.name || s.plan_id, price: p.price || 0, periodEnd: s.period_end,
    daysLeft: Math.max(0, Math.ceil((new Date(s.period_end) - Date.now()) / 86400000)),
    cancelAtPeriodEnd: !!s.cancel_at_period_end,
    limits: { max_rules: p.max_rules || 0, max_members: p.max_members || 1, max_campaigns: p.max_campaigns || 0, monthly_credits: p.monthly_credits || 0 },
  };
}

function activate(bid, planId, providerRef, userId) {
  const p = plan(planId);
  const start = now(), end = addDays(start, PERIOD_DAYS);
  db.prepare(`INSERT INTO subscriptions (business_id, plan_id, status, period_end, cancel_at_period_end, provider, provider_ref) VALUES (?,?,'active',?,0,?,?)
    ON CONFLICT(business_id) DO UPDATE SET plan_id = excluded.plan_id, status = 'active', period_end = excluded.period_end, cancel_at_period_end = 0, provider = excluded.provider, provider_ref = excluded.provider_ref`)
    .run(bid, planId, end, PROVIDER, providerRef);
  db.prepare("INSERT INTO invoices (business_id, plan_id, amount, status, provider, provider_ref, period_start, period_end, created_at) VALUES (?,?,?,'paid',?,?,?,?,?)")
    .run(bid, planId, p.price, PROVIDER, providerRef, start, end, start);
  addCredits(bid, p.monthly_credits, p.name + ' paketi aylık kredisi');
  audit(userId, bid, 'abonelik_aktif', planId);
}

// --- Ödeme sağlayıcıları -------------------------------------------------
// Gerçek sağlayıcı (iyzico, PayTR vb.) eklenirken aynı iki fonksiyon yazılır:
//   createCheckout(payment) -> { url }   kullanıcıyı ödeme sayfasına yollar
//   sağlayıcının bildirimi geldiğinde    billing.confirm(token, basarili) çağrılır
const providers = {
  mock: { createCheckout: (payment) => ({ url: '#/odeme/' + payment.token, test: true }) },
};

function checkout(bid, planId) {
  const p = plan(planId);
  if (!p || !p.active) throw Object.assign(new Error('Paket bulunamadı.'), { status: 404 });
  const prov = providers[PROVIDER];
  if (!prov) throw Object.assign(new Error('Ödeme sağlayıcısı yapılandırılmamış.'), { status: 503 });
  const payment = { token: token(), business_id: bid, plan_id: planId, amount: p.price };
  db.prepare('INSERT INTO payments (token, business_id, plan_id, amount, created_at) VALUES (?,?,?,?,?)').run(payment.token, bid, planId, p.price, now());
  return prov.createCheckout(payment);
}

function confirm(payToken, success, userId) {
  const pay = db.prepare("SELECT * FROM payments WHERE token = ? AND status = 'pending'").get(payToken);
  if (!pay) throw Object.assign(new Error('Ödeme bulunamadı ya da zaten işlendi.'), { status: 404 });
  db.prepare('UPDATE payments SET status = ? WHERE token = ?').run(success ? 'paid' : 'failed', payToken);
  if (success) activate(pay.business_id, pay.plan_id, payToken, userId);
  else {
    db.prepare("INSERT INTO invoices (business_id, plan_id, amount, status, provider, provider_ref, created_at) VALUES (?,?,?,'failed',?,?,?)").run(pay.business_id, pay.plan_id, pay.amount, PROVIDER, payToken, now());
    audit(userId, pay.business_id, 'odeme_basarisiz', pay.plan_id);
  }
  return pay;
}

// Günlük kontrol: biten denemeler kapanır, iptal edilenler sonlanır, aktifler yenilenir.
function tick() {
  const due = db.prepare('SELECT * FROM subscriptions WHERE period_end < ?').all(now());
  for (const s of due) {
    if (s.status === 'trial') db.prepare("UPDATE subscriptions SET status = 'expired' WHERE business_id = ?").run(s.business_id);
    else if (s.status === 'active' && s.cancel_at_period_end) db.prepare("UPDATE subscriptions SET status = 'canceled' WHERE business_id = ?").run(s.business_id);
    else if (s.status === 'active' && PROVIDER === 'mock') activate(s.business_id, s.plan_id, 'yenileme-' + token().slice(0, 12), null);
    else if (s.status === 'active') db.prepare("UPDATE subscriptions SET status = 'past_due' WHERE business_id = ?").run(s.business_id);
  }
  return due.length;
}

module.exports = { PROVIDER, plan, plans, sub, state, startTrial, activate, checkout, confirm, tick };
