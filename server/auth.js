// Kayıt, giriş, oturum ve yetki kontrolleri.
const express = require('express');
const bcrypt = require('bcryptjs');
const { db, tx, now, addDays, token, audit } = require('./db');
const billing = require('./billing');
const demo = require('./demo');

const COOKIE = 'rp_session';
const SESSION_DAYS = 30;
const TRIAL_DAYS = 14;

class HttpError extends Error { constructor(status, message) { super(message); this.status = status; } }
const fail = (status, message) => { throw new HttpError(status, message); };
const emailOk = (e) => typeof e === 'string' && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e) && e.length <= 200;
const str = (v, max = 200) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

// Basit deneme sınırlayıcı: aynı anahtar için 15 dakikada en fazla 10 başarısız giriş.
const attempts = new Map();
const limited = (key) => { const a = attempts.get(key); return a && a.n >= 10 && Date.now() - a.t < 15 * 60000; };
const noteFail = (key) => { const a = attempts.get(key); if (!a || Date.now() - a.t > 15 * 60000) attempts.set(key, { n: 1, t: Date.now() }); else a.n++; };

function setCookie(res, value, maxAgeSec) {
  const secure = process.env.NODE_ENV === 'production' ? '; Secure' : '';
  res.setHeader('Set-Cookie', `${COOKIE}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSec}${secure}`);
}
function readCookie(req) {
  const m = (req.headers.cookie || '').split(';').map((s) => s.trim()).find((s) => s.startsWith(COOKIE + '='));
  return m ? m.slice(COOKIE.length + 1) : null;
}
function startSession(res, userId, businessId) {
  const t = token();
  db.prepare('INSERT INTO sessions (token, user_id, business_id, expires_at) VALUES (?,?,?,?)').run(t, userId, businessId || null, addDays(now(), SESSION_DAYS));
  setCookie(res, t, SESSION_DAYS * 86400);
}

// Her istekte oturumu çözer; req.user / req.business / req.role doldurulur.
function load(req, res, next) {
  const t = readCookie(req);
  if (t) {
    const s = db.prepare('SELECT * FROM sessions WHERE token = ? AND expires_at > ?').get(t, now());
    if (s) {
      req.session = s;
      req.user = db.prepare('SELECT id, email, name, is_admin FROM users WHERE id = ?').get(s.user_id);
      if (req.user && s.business_id) {
        const m = db.prepare('SELECT role FROM members WHERE user_id = ? AND business_id = ?').get(req.user.id, s.business_id);
        if (m || (req.user.is_admin && s.impersonating)) {
          req.business = db.prepare('SELECT * FROM businesses WHERE id = ?').get(s.business_id);
          req.role = m ? m.role : 'owner';
        }
      }
    }
  }
  next();
}
const requireUser = (req, res, next) => (req.user ? next() : next(new HttpError(401, 'Giriş yapman gerekiyor.')));
const requireBusiness = (req, res, next) => (req.user && req.business ? next() : next(new HttpError(req.user ? 403 : 401, req.user ? 'Bu hesapta bir işletme yok.' : 'Giriş yapman gerekiyor.')));
const requireAdmin = (req, res, next) => (req.user && req.user.is_admin ? next() : next(new HttpError(403, 'Bu alan yalnızca yöneticilere açık.')));
const requireOwner = (req, res, next) => (req.role === 'owner' ? next() : next(new HttpError(403, 'Bu işlem için işletme sahibi olman gerekiyor.')));
// Yazma işlemleri: askıdaki ya da aboneliği bitmiş işletme yalnızca okuyabilir.
const requireWritable = (req, res, next) => {
  if (req.business.status !== 'active') return next(new HttpError(403, 'İşletme hesabı askıya alınmış. Destek ile iletişime geç.'));
  if (billing.state(req.business.id).locked) return next(new HttpError(402, 'Aboneliğin sona erdi. Devam etmek için bir paket seç.'));
  next();
};

// Meta bağlantısının durumu: süresi dolmak üzereyse ya da hata varsa panelde uyarı gösterilir.
function metaHealth(bid) {
  const c = db.prepare('SELECT expires_at, last_error, account_id FROM meta_connections WHERE business_id = ?').get(bid);
  if (!c) return null;
  const daysLeft = c.expires_at ? Math.ceil((new Date(c.expires_at) - Date.now()) / 86400000) : null;
  return { daysLeft, error: c.last_error || null, warn: !!c.last_error || (daysLeft !== null && daysLeft <= 7) };
}

const router = express.Router();

// Kayıt varsayılan olarak kapalıdır; işletmeleri yönetici açar. ALLOW_SIGNUP=1 herkese açık kaydı açar.
const signupOpen = () => process.env.ALLOW_SIGNUP === '1';

// Kullanıcı + işletme + sahiplik + 14 günlük deneme oluşturur. Kayıt ekranı ve yönetim paneli ortak kullanır.
function createAccount(body, actorId) {
  const name = str(body.name, 80), email = str(body.email).toLowerCase(), business = str(body.business, 80);
  const password = typeof body.password === 'string' ? body.password : '';
  if (!name || !business) fail(400, 'Ad ve işletme adı gerekli.');
  if (!emailOk(email)) fail(400, 'Geçerli bir e-posta gir.');
  if (password.length < 8) fail(400, 'Şifre en az 8 karakter olmalı.');
  if (db.prepare('SELECT 1 FROM users WHERE email = ?').get(email)) fail(409, 'Bu e-posta ile bir hesap zaten var.');
  return tx(() => {
    const u = db.prepare('INSERT INTO users (email, name, pass_hash, created_at) VALUES (?,?,?,?)').run(email, name, bcrypt.hashSync(password, 10), now());
    const b = db.prepare('INSERT INTO businesses (name, created_at) VALUES (?,?)').run(business, now());
    db.prepare("INSERT INTO members (user_id, business_id, role) VALUES (?,?,'owner')").run(u.lastInsertRowid, b.lastInsertRowid);
    billing.startTrial(b.lastInsertRowid, TRIAL_DAYS);
    if (body.demo) demo.seed(b.lastInsertRowid);
    audit(actorId || u.lastInsertRowid, b.lastInsertRowid, actorId ? 'admin_isletme_ac' : 'kayit', business);
    return { userId: u.lastInsertRowid, businessId: b.lastInsertRowid };
  });
}

router.get('/config', (req, res) => res.json({ signup: signupOpen() }));

router.post('/register', (req, res) => {
  if (!signupOpen()) fail(403, 'Kayıt kapalı. Hesap açtırmak için yöneticiyle iletişime geç.');
  const out = createAccount(req.body);
  db.prepare('UPDATE users SET last_login = ? WHERE id = ?').run(now(), out.userId);
  startSession(res, out.userId, out.businessId);
  res.json({ ok: true });
});

router.post('/login', (req, res) => {
  const email = str(req.body.email).toLowerCase(), key = email + '|' + req.ip;
  if (limited(key)) fail(429, 'Çok fazla deneme yapıldı. 15 dakika sonra tekrar dene.');
  const u = db.prepare('SELECT * FROM users WHERE email = ?').get(email);
  if (!u || !bcrypt.compareSync(typeof req.body.password === 'string' ? req.body.password : '', u.pass_hash)) { noteFail(key); fail(401, 'E-posta ya da şifre hatalı.'); }
  attempts.delete(key);
  const m = db.prepare('SELECT business_id FROM members WHERE user_id = ? ORDER BY business_id LIMIT 1').get(u.id);
  db.prepare('UPDATE users SET last_login = ? WHERE id = ?').run(now(), u.id);
  startSession(res, u.id, m ? m.business_id : null);
  res.json({ ok: true });
});

router.post('/logout', (req, res) => {
  if (req.session) db.prepare('DELETE FROM sessions WHERE token = ?').run(req.session.token);
  setCookie(res, '', 0);
  res.json({ ok: true });
});

router.get('/me', requireUser, (req, res) => {
  res.json({
    user: { id: req.user.id, name: req.user.name, email: req.user.email, isAdmin: !!req.user.is_admin },
    business: req.business ? { id: req.business.id, name: req.business.name, status: req.business.status, credits: req.business.credits } : null,
    role: req.role || null,
    impersonating: !!(req.session && req.session.impersonating),
    subscription: req.business ? billing.state(req.business.id) : null,
    meta: req.business ? metaHealth(req.business.id) : null,
  });
});

module.exports = { router, createAccount, metaHealth, load, requireUser, requireBusiness, requireAdmin, requireOwner, requireWritable, HttpError, fail, str, emailOk };
