// Meta (Facebook/Instagram) reklam hesabı bağlantısı. Bu aşama yalnızca OKUR: kampanyaları ve günlük
// rakamları panele çeker, Meta tarafında hiçbir şeyi değiştirmez.
const crypto = require('crypto');
const express = require('express');
const { db, tx, now, addDays, token: randomToken, audit } = require('./db');
const { requireBusiness, requireOwner, requireWritable, fail, str } = require('./auth');

const VERSION = () => process.env.META_API_VERSION || 'v27.0';
const GRAPH = () => (process.env.META_GRAPH_URL || 'https://graph.facebook.com').replace(/\/$/, '') + '/' + VERSION();
const DIALOG = () => (process.env.META_DIALOG_URL || 'https://www.facebook.com').replace(/\/$/, '') + '/' + VERSION() + '/dialog/oauth';
const cfg = () => ({ id: process.env.META_APP_ID || '', secret: process.env.META_APP_SECRET || '', base: (process.env.APP_URL || '').replace(/\/$/, '') });
const configured = () => { const c = cfg(); return !!(c.id && c.secret && c.base); };
const redirectUri = () => cfg().base + '/api/meta/callback';
const SCOPE = 'ads_read';
const DAYS = 30;

// Erişim anahtarı veritabanında şifreli saklanır (AES-256-GCM). Anahtar TOKEN_KEY'den, yoksa uygulama sırrından türetilir.
const key = () => crypto.createHash('sha256').update(process.env.TOKEN_KEY || cfg().secret).digest();
function seal(text) {
  const iv = crypto.randomBytes(12), c = crypto.createCipheriv('aes-256-gcm', key(), iv);
  const body = Buffer.concat([c.update(text, 'utf8'), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), body]).toString('base64');
}
function open(sealed) {
  try {
    const b = Buffer.from(sealed, 'base64'), d = crypto.createDecipheriv('aes-256-gcm', key(), b.subarray(0, 12));
    d.setAuthTag(b.subarray(12, 28));
    return Buffer.concat([d.update(b.subarray(28)), d.final()]).toString('utf8');
  } catch {
    throw Object.assign(new Error('Kayıtlı Meta anahtarı okunamadı (uygulama sırrı değişmiş olabilir). Hesabı yeniden bağla.'), { status: 409 });
  }
}

class MetaError extends Error { constructor(message, code) { super(message); this.status = 502; this.code = code; } }
async function call(url) {
  let res;
  try { res = await fetch(url, { signal: AbortSignal.timeout(25000) }); } catch { throw new MetaError('Meta sunucusuna ulaşılamadı.'); }
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.error) throw new MetaError('Meta hatası: ' + ((data.error && data.error.message) || res.status), data.error && data.error.code);
  return data;
}
// Kullanıcı adına yapılan her çağrı appsecret_proof taşır; anahtar çalınsa bile uygulama sırrı olmadan kullanılamaz.
function graph(path, params, accessToken) {
  const q = new URLSearchParams(params || {});
  if (accessToken) { q.set('access_token', accessToken); q.set('appsecret_proof', crypto.createHmac('sha256', cfg().secret).update(accessToken).digest('hex')); }
  return call(GRAPH() + path + '?' + q);
}
// Sayfalı listeleri sonuna kadar okur (en fazla 50 sayfa).
async function graphAll(path, params, accessToken) {
  const out = []; let page = await graph(path, params, accessToken);
  for (let i = 0; i < 50; i++) {
    out.push(...(page.data || []));
    if (!page.paging || !page.paging.next) break;
    page = await call(page.paging.next);
  }
  return out;
}

const conn = (bid) => db.prepare('SELECT * FROM meta_connections WHERE business_id = ?').get(bid);
const listAccounts = async (accessToken) => (await graphAll('/me/adaccounts', { fields: 'account_id,name,currency,account_status', limit: '100' }, accessToken))
  .map((a) => ({ id: String(a.account_id), name: a.name || a.account_id, currency: a.currency || '', active: a.account_status === 1 }));

const GOAL = { OUTCOME_SALES: 'Satış', OUTCOME_LEADS: 'Potansiyel müşteri', OUTCOME_TRAFFIC: 'Site trafiği', OUTCOME_ENGAGEMENT: 'Etkileşim', OUTCOME_AWARENESS: 'Bilinirlik', OUTCOME_APP_PROMOTION: 'Uygulama' };
const PURCHASE = ['omni_purchase', 'purchase', 'offsite_conversion.fb_pixel_purchase'];
const LEAD = ['lead', 'onsite_conversion.lead_grouped', 'offsite_conversion.fb_pixel_lead'];
const pick = (list, types) => { for (const t of types) { const a = (list || []).find((x) => x.action_type === t); if (a) return Number(a.value) || 0; } return 0; };

// Seçili reklam hesabının kampanyalarını ve son 30 günün günlük rakamlarını panele yazar.
async function sync(bid) {
  const c = conn(bid);
  if (!c || !c.account_id) throw Object.assign(new Error('Önce bir reklam hesabı seç.'), { status: 409 });
  try {
    const accessToken = open(c.token_enc), acct = '/act_' + c.account_id;
    const since = new Date(Date.now() - (DAYS - 1) * 86400000).toISOString().slice(0, 10), until = new Date().toISOString().slice(0, 10);
    const [camps, rows] = await Promise.all([
      graphAll(acct + '/campaigns', { fields: 'id,name,objective,effective_status,daily_budget', limit: '200' }, accessToken),
      graphAll(acct + '/insights', { level: 'campaign', time_increment: '1', time_range: JSON.stringify({ since, until }), fields: 'campaign_id,spend,impressions,clicks,actions,action_values', limit: '500' }, accessToken),
    ]);
    const live = camps.filter((k) => !['DELETED', 'ARCHIVED'].includes(k.effective_status));
    tx(() => {
      const byExt = new Map(db.prepare("SELECT id, external_id FROM campaigns WHERE business_id = ? AND source = 'meta'").all(bid).map((r) => [r.external_id, r.id]));
      const seen = new Set();
      for (const k of live) {
        const status = k.effective_status === 'ACTIVE' ? 'active' : 'paused';
        // Meta bütçeyi para biriminin küçük birimiyle (kuruş) verir. Bütçe reklam seti düzeyindeyse kampanyada boş gelir.
        const budget = k.daily_budget ? Number(k.daily_budget) / 100 : 0;
        const id = byExt.get(String(k.id));
        if (id) db.prepare('UPDATE campaigns SET name = ?, goal = ?, status = ?, daily_budget = ? WHERE id = ?').run(String(k.name).slice(0, 120), GOAL[k.objective] || '', status, budget, id);
        else byExt.set(String(k.id), db.prepare("INSERT INTO campaigns (business_id, platform, name, goal, status, daily_budget, source, external_id, created_at) VALUES (?,'Meta',?,?,?,?,'meta',?,?)").run(bid, String(k.name).slice(0, 120), GOAL[k.objective] || '', status, budget, String(k.id), now()).lastInsertRowid);
        seen.add(String(k.id));
      }
      // Meta'da silinmiş ya da arşivlenmiş kampanyalar panelde duraklatılmış görünür; geçmiş rakamları kalır.
      for (const [ext, id] of byExt) if (!seen.has(ext)) db.prepare("UPDATE campaigns SET status = 'paused' WHERE id = ?").run(id);
      const put = db.prepare('INSERT OR REPLACE INTO metrics (campaign_id, day, spend, revenue, conv, clicks, impr) VALUES (?,?,?,?,?,?,?)');
      for (const r of rows) {
        const id = byExt.get(String(r.campaign_id)); if (!id || !r.date_start) continue;
        put.run(id, r.date_start, Number(r.spend) || 0, pick(r.action_values, PURCHASE), Math.round(pick(r.actions, PURCHASE) || pick(r.actions, LEAD)), Math.round(Number(r.clicks) || 0), Math.round(Number(r.impressions) || 0));
      }
      db.prepare('UPDATE meta_connections SET last_sync = ?, last_error = NULL WHERE business_id = ?').run(now(), bid);
    });
    return { campaigns: live.length, rows: rows.length };
  } catch (e) {
    db.prepare('UPDATE meta_connections SET last_error = ? WHERE business_id = ?').run(e.code === 190 ? 'Meta bağlantısının süresi dolmuş ya da izin kaldırılmış. Hesabı yeniden bağla.' : String(e.message).slice(0, 300), bid);
    throw e;
  }
}

// Saatlik iş: hesabı seçilmiş bütün bağlantıları sırayla eşitler; biri hata verirse diğerleri devam eder.
async function syncAll() {
  let ok = 0;
  for (const c of db.prepare('SELECT business_id FROM meta_connections WHERE account_id IS NOT NULL').all()) {
    try { await sync(c.business_id); ok++; } catch (e) { console.error('[meta] işletme ' + c.business_id + ': ' + e.message); }
  }
  return ok;
}

const r = express.Router();
const wrap = (fn) => (req, res, next) => fn(req, res, next).catch(next);

// Meta'dan dönüş: tarayıcı doğrudan bu adrese gelir, bu yüzden yanıt bir yönlendirmedir.
r.get('/callback', wrap(async (req, res) => {
  const back = (code) => res.redirect('/#/panel/integ?meta=' + code);
  if (!req.user || !req.business) return res.redirect('/#/giris');
  if (!configured()) return back('ayar');
  const st = db.prepare('SELECT * FROM oauth_states WHERE state = ?').get(String(req.query.state || ''));
  if (st) db.prepare('DELETE FROM oauth_states WHERE state = ?').run(st.state);
  // Dönüş, bağlantıyı başlatan kullanıcı ve işletmeyle eşleşmeli ve 15 dakikadan eski olmamalı.
  if (!st || st.business_id !== req.business.id || st.user_id !== req.user.id || st.created_at < addDays(now(), -15 / 1440)) return back('gecersiz');
  if (req.query.error || !req.query.code) return back('iptal');
  try {
    const c = cfg();
    const short = await graph('/oauth/access_token', { client_id: c.id, client_secret: c.secret, redirect_uri: redirectUri(), code: String(req.query.code) });
    const long = await graph('/oauth/access_token', { grant_type: 'fb_exchange_token', client_id: c.id, client_secret: c.secret, fb_exchange_token: short.access_token });
    const accessToken = long.access_token || short.access_token;
    const me = await graph('/me', { fields: 'name' }, accessToken);
    const accounts = await listAccounts(accessToken);
    const only = accounts.length === 1 ? accounts[0] : null;
    db.prepare(`INSERT INTO meta_connections (business_id, token_enc, user_name, account_id, account_name, currency, expires_at, connected_at) VALUES (?,?,?,?,?,?,?,?)
      ON CONFLICT(business_id) DO UPDATE SET token_enc = excluded.token_enc, user_name = excluded.user_name, account_id = excluded.account_id, account_name = excluded.account_name, currency = excluded.currency, expires_at = excluded.expires_at, connected_at = excluded.connected_at, last_error = NULL`)
      .run(req.business.id, seal(accessToken), me.name || '', only ? only.id : null, only ? only.name : null, only ? only.currency : null, long.expires_in ? addDays(now(), Number(long.expires_in) / 86400) : null, now());
    audit(req.user.id, req.business.id, 'meta_bagla', me.name || '');
    if (only) await sync(req.business.id).catch(() => {});
    back(only ? 'ok' : 'hesap');
  } catch (e) { console.error('[meta] bağlantı: ' + e.message); back('hata'); }
}));

r.use(requireBusiness);

r.get('/status', (req, res) => {
  const c = conn(req.business.id);
  res.json({
    configured: configured(), redirectUri: configured() ? redirectUri() : null, connected: !!c,
    userName: c ? c.user_name : null, account: c && c.account_id ? { id: c.account_id, name: c.account_name, currency: c.currency } : null,
    expiresAt: c ? c.expires_at : null, lastSync: c ? c.last_sync : null, lastError: c ? c.last_error : null,
    campaigns: db.prepare("SELECT COUNT(*) n FROM campaigns WHERE business_id = ? AND source = 'meta'").get(req.business.id).n,
    hasDemo: !!db.prepare("SELECT 1 FROM campaigns WHERE business_id = ? AND source = 'demo' LIMIT 1").get(req.business.id),
  });
});

r.post('/connect', requireOwner, requireWritable, (req, res) => {
  if (!configured()) fail(503, 'Meta uygulama bilgileri sunucuda tanımlı değil.');
  db.prepare('DELETE FROM oauth_states WHERE created_at < ?').run(addDays(now(), -1));
  const state = randomToken();
  db.prepare('INSERT INTO oauth_states (state, business_id, user_id, created_at) VALUES (?,?,?,?)').run(state, req.business.id, req.user.id, now());
  res.json({ url: DIALOG() + '?' + new URLSearchParams({ client_id: cfg().id, redirect_uri: redirectUri(), state, scope: SCOPE, response_type: 'code' }) });
});

r.get('/accounts', wrap(async (req, res) => {
  const c = conn(req.business.id) || fail(409, 'Önce Meta hesabını bağla.');
  res.json({ accounts: await listAccounts(open(c.token_enc)) });
}));

r.post('/account', requireOwner, requireWritable, wrap(async (req, res) => {
  const c = conn(req.business.id) || fail(409, 'Önce Meta hesabını bağla.');
  const a = (await listAccounts(open(c.token_enc))).find((x) => x.id === str(req.body.id, 40)) || fail(404, 'Bu reklam hesabına erişimin yok.');
  // Hesap değişirse önceki hesabın kampanyaları silinir ki rakamlar karışmasın.
  if (c.account_id && c.account_id !== a.id) db.prepare("DELETE FROM campaigns WHERE business_id = ? AND source = 'meta'").run(req.business.id);
  db.prepare('UPDATE meta_connections SET account_id = ?, account_name = ?, currency = ?, last_sync = NULL WHERE business_id = ?').run(a.id, a.name, a.currency, req.business.id);
  res.json(await sync(req.business.id));
}));

r.post('/sync', requireWritable, wrap(async (req, res) => res.json(await sync(req.business.id))));

r.delete('/', requireOwner, (req, res) => {
  db.prepare('DELETE FROM meta_connections WHERE business_id = ?').run(req.business.id);
  if (req.body && req.body.removeData) db.prepare("DELETE FROM campaigns WHERE business_id = ? AND source = 'meta'").run(req.business.id);
  audit(req.user.id, req.business.id, 'meta_kes', '');
  res.json({ ok: true });
});

module.exports = { router: r, sync, syncAll, configured };
