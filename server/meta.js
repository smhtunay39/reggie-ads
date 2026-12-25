// Meta (Facebook/Instagram) reklam hesabı bağlantısı: kampanyaları ve günlük rakamları panele çeker;
// yönetme izni (ads_management) verilmişse kampanya açma/kapama ve günlük bütçe değişikliğini Meta'ya yazar.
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
// Instagram ve katalog izinleri Meta uygulamasına eklenmemişse izin ekranı hata verir; o durumda temel izinlerle bağlanılır.
const BASIC_SCOPE = 'ads_read,ads_management,pages_show_list,pages_read_engagement,business_management';
const SCOPE = BASIC_SCOPE + ',catalog_management';
// Instagram gönderilerini okuma izni Meta uygulamasında ayrı bir kullanım durumu ister; yalnızca istenirse talep edilir.
const INSTAGRAM_SCOPE = SCOPE + ',instagram_basic';
const DAYS = Math.min(365, Math.max(30, Number(process.env.META_SYNC_DAYS) || 90)); // panelde tutulan günlük geçmiş
const { period, dayOf } = require('./period');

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

// Meta'nın istek sınırı (kod 4, 17, 32, 613) kendiliğinden açılır; kullanıcıya bunu söyleyen bir mesaj verilir.
const LIMIT_MSG = 'Meta istek sınırına ulaşıldı. Meta kısa süreliğine yeni istek kabul etmiyor; genelde bir saat içinde kendiliğinden düzelir.';
class MetaError extends Error { constructor(message, code) { const lim = [4, 17, 32, 613].includes(code) || /request limit|too many calls/i.test(message); super(lim ? LIMIT_MSG : message); this.status = lim ? 429 : 502; this.code = code; } }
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
// Yazma çağrısı: parametreler gövdede gider. Meta başarıda {"success": true} döner.
async function graphPost(path, params, accessToken) {
  const body = new URLSearchParams(params);
  body.set('access_token', accessToken); body.set('appsecret_proof', crypto.createHmac('sha256', cfg().secret).update(accessToken).digest('hex'));
  let res;
  try { res = await fetch(GRAPH() + path, { method: 'POST', body, signal: AbortSignal.timeout(25000) }); } catch { throw new MetaError('Meta sunucusuna ulaşılamadı.'); }
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.error || data.success === false) throw new MetaError('Meta hatası: ' + ((data.error && (data.error.error_user_msg || data.error.message)) || res.status), data.error && data.error.code);
  return data;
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
const canWrite = (c) => !!c && String(c.scopes || '').split(',').includes('ads_management');
const canPublish = (c) => canWrite(c) && String(c.scopes || '').split(',').includes('pages_show_list');
const NO_WRITE = 'Meta bağlantısında yönetme izni yok. Entegrasyon ekranından "Yönetme izni ver" ile yeniden bağlan.';

// Kural motorunun Meta kampanyaları için kullanacağı ayarlar. İzin yoksa canlı mod öneri moduna düşer.
function ruleOptions(bid) {
  const c = conn(bid);
  if (!c || !c.account_id) return { mode: 'off', cap: 0, adsets: false };
  return { mode: c.rules_mode === 'live' && !canWrite(c) ? 'dry' : c.rules_mode || 'off', cap: c.budget_cap || 0, adsets: !!c.rules_adsets };
}

// Tek bir kampanyadaki değişikliği Meta'ya yazar: { status: 'active' | 'paused' } ya da { daily_budget: 250 }.
async function apply(bid, campaign, change) {
  const c = conn(bid);
  if (!c || !campaign.external_id) throw Object.assign(new Error('Bu kampanya Meta\'ya bağlı değil.'), { status: 409 });
  if (!canWrite(c)) throw Object.assign(new Error(NO_WRITE), { status: 409 });
  const params = {};
  if (change.status) params.status = change.status === 'active' ? 'ACTIVE' : 'PAUSED';
  if (change.name) params.name = change.name;
  if (change.daily_budget !== undefined) {
    if (!(campaign.daily_budget > 0)) throw Object.assign(new Error('Bu kampanyanın bütçesi reklam seti düzeyinde tanımlı; kampanyadan değiştirilemez.'), { status: 409 });
    params.daily_budget = String(Math.round(change.daily_budget * 100)); // Meta bütçeyi kuruş cinsinden ister
  }
  await graphPost('/' + campaign.external_id, params, open(c.token_enc));
}
// Tek bir reklam setindeki değişikliği Meta'ya yazar ve başarılıysa panel kaydını günceller.
async function applyNode(bid, node, change) {
  const c = conn(bid);
  if (!c || !node.external_id) throw Object.assign(new Error('Bu reklam seti Meta\'ya bağlı değil.'), { status: 409 });
  if (!canWrite(c)) throw Object.assign(new Error(NO_WRITE), { status: 409 });
  const params = {};
  if (change.status) params.status = change.status === 'active' ? 'ACTIVE' : 'PAUSED';
  if (change.daily_budget !== undefined) params.daily_budget = String(Math.round(change.daily_budget * 100));
  await graphPost('/' + node.external_id, params, open(c.token_enc));
  if (change.status) db.prepare('UPDATE meta_nodes SET status = ? WHERE id = ?').run(change.status, node.id);
  if (change.daily_budget !== undefined) db.prepare('UPDATE meta_nodes SET daily_budget = ? WHERE id = ?').run(change.daily_budget, node.id);
}
// Kampanyayı Meta'dan siler (içindeki reklam setleri ve reklamlarla birlikte).
async function remove(bid, campaign) {
  const c = conn(bid);
  if (!canWrite(c)) throw Object.assign(new Error(NO_WRITE), { status: 409 });
  await graphDelete('/' + campaign.external_id, open(c.token_enc));
}
const listAccounts = async (accessToken) => (await graphAll('/me/adaccounts', { fields: 'account_id,name,currency,account_status', limit: '100' }, accessToken))
  .map((a) => ({ id: String(a.account_id), name: a.name || a.account_id, currency: a.currency || '', active: a.account_status === 1 }));

const GOAL = { OUTCOME_SALES: 'Satış', OUTCOME_LEADS: 'Potansiyel müşteri', OUTCOME_TRAFFIC: 'Site trafiği', OUTCOME_ENGAGEMENT: 'Etkileşim', OUTCOME_AWARENESS: 'Bilinirlik', OUTCOME_APP_PROMOTION: 'Uygulama' };
const PURCHASE = ['omni_purchase', 'purchase', 'offsite_conversion.fb_pixel_purchase'];
const LEAD = ['lead', 'onsite_conversion.lead_grouped', 'offsite_conversion.fb_pixel_lead'];
const liveOnly = (list) => list.filter((k) => !['DELETED', 'ARCHIVED'].includes(k.effective_status));
const METRIC_FIELDS = 'spend,impressions,clicks,inline_link_clicks,actions,action_values';
const linkClicks = (r) => Math.round(Number(r.inline_link_clicks) || 0);
const created = (k) => (k.created_time ? String(k.created_time).slice(0, 10) : null);
const numbers = (r) => [Number(r.spend) || 0, pick(r.action_values, PURCHASE), Math.round(pick(r.actions, PURCHASE) || pick(r.actions, LEAD)), Math.round(Number(r.clicks) || 0), Math.round(Number(r.impressions) || 0)];
// Kırılımlar: Meta'nın alan adı -> paneldeki tür. Hesap düzeyinde, son 30 günün toplamı olarak çekilir.
const BREAKDOWNS = { age: ['age'], gender: ['gender'], region: ['region'], placement: ['publisher_platform', 'platform_position'], device: ['device_platform'] };
const BREAKDOWN_EVERY_HOURS = 6;
const pick = (list, types) => { for (const t of types) { const a = (list || []).find((x) => x.action_type === t); if (a) return Number(a.value) || 0; } return 0; };

// Seçili reklam hesabının kampanyalarını ve son 30 günün günlük rakamlarını panele yazar.
// Meta'nın istek sınırını zorlamamak için tam geçmiş (DAYS gün) günde bir kez çekilir; aradaki eşitlemeler
// yalnızca son 7 günü, kampanya yayınlamadan sonraki hafif eşitleme son 3 günü yeniler.
async function sync(bid, opts = {}) {
  const c = conn(bid);
  if (!c || !c.account_id) throw Object.assign(new Error('Önce bir reklam hesabı seç.'), { status: 409 });
  try {
    const accessToken = open(c.token_enc), acct = '/act_' + c.account_id;
    const full = !opts.light && (opts.full || !c.full_sync || c.full_sync <= new Date(Date.now() - (process.env.META_FULL_EVERY_HOURS === undefined ? 24 : Number(process.env.META_FULL_EVERY_HOURS)) * 3600000).toISOString());
    const since = dayOf((opts.light ? 3 : full ? DAYS : 7) - 1), until = dayOf(0);
    const [camps, rows] = await Promise.all([
      graphAll(acct + '/campaigns', { fields: 'id,name,objective,effective_status,daily_budget,created_time', limit: '200' }, accessToken),
      graphAll(acct + '/insights', { level: 'campaign', time_increment: '1', time_range: JSON.stringify({ since, until }), fields: 'campaign_id,' + METRIC_FIELDS, limit: '500' }, accessToken),
    ]);
    const live = liveOnly(camps);
    let campaignIds;
    tx(() => {
      const byExt = new Map(db.prepare("SELECT id, external_id FROM campaigns WHERE business_id = ? AND source = 'meta'").all(bid).map((r) => [r.external_id, r.id]));
      const seen = new Set();
      for (const k of live) {
        const status = k.effective_status === 'ACTIVE' ? 'active' : 'paused';
        // Meta bütçeyi para biriminin küçük birimiyle (kuruş) verir. Bütçe reklam seti düzeyindeyse kampanyada boş gelir.
        const budget = k.daily_budget ? Number(k.daily_budget) / 100 : 0;
        const id = byExt.get(String(k.id));
        if (id) db.prepare('UPDATE campaigns SET name = ?, goal = ?, status = ?, daily_budget = ?, created_ext = ? WHERE id = ?').run(String(k.name).slice(0, 120), GOAL[k.objective] || '', status, budget, created(k), id);
        else byExt.set(String(k.id), db.prepare("INSERT INTO campaigns (business_id, platform, name, goal, status, daily_budget, source, external_id, created_at, created_ext) VALUES (?,'Meta',?,?,?,?,'meta',?,?,?)").run(bid, String(k.name).slice(0, 120), GOAL[k.objective] || '', status, budget, String(k.id), now(), created(k)).lastInsertRowid);
        seen.add(String(k.id));
      }
      // Meta'da silinmiş ya da arşivlenmiş kampanyalar panelde duraklatılmış görünür; geçmiş rakamları kalır.
      for (const [ext, id] of byExt) if (!seen.has(ext)) db.prepare("UPDATE campaigns SET status = 'paused' WHERE id = ?").run(id);
      const put = db.prepare('INSERT OR REPLACE INTO metrics (campaign_id, day, spend, revenue, conv, clicks, impr, link_clicks) VALUES (?,?,?,?,?,?,?,?)');
      for (const r of rows) {
        const id = byExt.get(String(r.campaign_id)); if (!id || !r.date_start) continue;
        put.run(id, r.date_start, ...numbers(r), linkClicks(r));
      }
      campaignIds = byExt;
      db.prepare('UPDATE meta_connections SET last_sync = ?, last_error = NULL WHERE business_id = ?').run(now(), bid);
      if (full) db.prepare('UPDATE meta_connections SET full_sync = ? WHERE business_id = ?').run(now(), bid);
    });
    // Reklam setleri, reklamlar ve kırılımlar ek bilgidir: biri çekilemezse kampanya eşitlemesi yine başarılı sayılır.
    const extra = { adsets: 0, ads: 0, warning: null };
    try { Object.assign(extra, await syncNodes(bid, accessToken, acct, { since, until }, campaignIds)); } catch (e) { extra.warning = 'Reklam setleri çekilemedi: ' + e.message; }
    if (!opts.light && (!c.breakdown_sync || c.breakdown_sync < new Date(Date.now() - BREAKDOWN_EVERY_HOURS * 3600000).toISOString())) {
      try { await syncBreakdowns(bid, accessToken, acct, { since: dayOf(29), until }); } catch (e) { extra.warning = extra.warning || 'Kırılımlar çekilemedi: ' + e.message; }
    }
    if (extra.warning) db.prepare('UPDATE meta_connections SET last_error = ? WHERE business_id = ?').run(extra.warning.slice(0, 300), bid);
    return { campaigns: live.length, rows: rows.length, adsets: extra.adsets, ads: extra.ads, warning: extra.warning };
  } catch (e) {
    db.prepare('UPDATE meta_connections SET last_error = ? WHERE business_id = ?').run(e.code === 190 ? 'Meta bağlantısının süresi dolmuş ya da izin kaldırılmış. Hesabı yeniden bağla.' : String(e.message).slice(0, 300), bid);
    throw e;
  }
}

// Reklam setleri ve reklamlar: kendileri ve günlük rakamları.
async function syncNodes(bid, accessToken, acct, range, campaignIds) {
  const ins = (level, idField) => graphAll(acct + '/insights', { level, time_increment: '1', time_range: JSON.stringify(range), fields: idField + ',' + METRIC_FIELDS, limit: '500' }, accessToken);
  const [adsets, ads, ra, rd] = await Promise.all([
    graphAll(acct + '/adsets', { fields: 'id,name,campaign_id,effective_status,daily_budget,created_time', limit: '200' }, accessToken),
    graphAll(acct + '/ads', { fields: 'id,name,adset_id,campaign_id,effective_status,created_time', limit: '200' }, accessToken),
    ins('adset', 'adset_id'), ins('ad', 'ad_id'),
  ]);
  tx(() => {
    const known = new Map(db.prepare('SELECT id, level, external_id FROM meta_nodes WHERE business_id = ?').all(bid).map((n) => [n.level + ':' + n.external_id, n.id]));
    const seen = new Set();
    const upsert = (level, k, parent, budget) => {
      const cid = campaignIds.get(String(k.campaign_id)); if (!cid) return;
      const key = level + ':' + k.id, status = k.effective_status === 'ACTIVE' ? 'active' : 'paused', name = String(k.name || k.id).slice(0, 160);
      if (known.has(key)) db.prepare('UPDATE meta_nodes SET name = ?, status = ?, daily_budget = ?, parent_ext = ?, campaign_id = ?, created_ext = ? WHERE id = ?').run(name, status, budget, parent, cid, created(k), known.get(key));
      else known.set(key, db.prepare('INSERT INTO meta_nodes (business_id, level, external_id, parent_ext, campaign_id, name, status, daily_budget, created_ext) VALUES (?,?,?,?,?,?,?,?,?)').run(bid, level, String(k.id), parent, cid, name, status, budget, created(k)).lastInsertRowid);
      seen.add(key);
    };
    for (const k of liveOnly(adsets)) upsert('adset', k, String(k.campaign_id), k.daily_budget ? Number(k.daily_budget) / 100 : 0);
    for (const k of liveOnly(ads)) upsert('ad', k, String(k.adset_id), 0);
    for (const [key, id] of known) if (!seen.has(key)) db.prepare("UPDATE meta_nodes SET status = 'paused' WHERE id = ?").run(id);
    const put = db.prepare('INSERT OR REPLACE INTO node_metrics (node_id, day, spend, revenue, conv, clicks, impr, link_clicks) VALUES (?,?,?,?,?,?,?,?)');
    for (const r of ra) { const id = known.get('adset:' + r.adset_id); if (id && r.date_start) put.run(id, r.date_start, ...numbers(r), linkClicks(r)); }
    for (const r of rd) { const id = known.get('ad:' + r.ad_id); if (id && r.date_start) put.run(id, r.date_start, ...numbers(r), linkClicks(r)); }
  });
  return { adsets: liveOnly(adsets).length, ads: liveOnly(ads).length };
}

// Yaş, cinsiyet, bölge, yerleşim ve cihaz kırılımları (son 30 günün toplamı).
async function syncBreakdowns(bid, accessToken, acct, range) {
  const sets = {};
  for (const [kind, fields] of Object.entries(BREAKDOWNS)) {
    const rows = await graphAll(acct + '/insights', { level: 'account', breakdowns: fields.join(','), time_range: JSON.stringify(range), fields: METRIC_FIELDS, limit: '500' }, accessToken);
    sets[kind] = rows.map((r) => [fields.map((f) => r[f]).filter(Boolean).join(' / ') || 'bilinmiyor', ...numbers(r)]);
  }
  tx(() => {
    db.prepare('DELETE FROM meta_breakdowns WHERE business_id = ?').run(bid);
    const put = db.prepare('INSERT OR REPLACE INTO meta_breakdowns (business_id, kind, label, spend, revenue, conv, clicks, impr) VALUES (?,?,?,?,?,?,?,?)');
    for (const [kind, rows] of Object.entries(sets)) for (const r of rows) put.run(bid, kind, String(r[0]).slice(0, 120), ...r.slice(1));
    db.prepare('UPDATE meta_connections SET breakdown_sync = ? WHERE business_id = ?').run(now(), bid);
  });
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
    // Kullanıcı izin ekranında bazı izinleri reddedebilir; gerçekten verilenler kaydedilir.
    const granted = (await graph('/me/permissions', {}, accessToken)).data.filter((x) => x.status === 'granted').map((x) => x.permission).join(',');
    const accounts = await listAccounts(accessToken);
    const only = accounts.length === 1 ? accounts[0] : null;
    // Yeniden bağlanırken daha önce seçilmiş reklam hesabı hâlâ erişilebiliyorsa korunur.
    const prev = conn(req.business.id), keep = prev && prev.account_id ? accounts.find((x) => x.id === prev.account_id) : null, sel = keep || only;
    db.prepare(`INSERT INTO meta_connections (business_id, token_enc, user_name, account_id, account_name, currency, expires_at, connected_at, scopes) VALUES (?,?,?,?,?,?,?,?,?)
      ON CONFLICT(business_id) DO UPDATE SET token_enc = excluded.token_enc, user_name = excluded.user_name, account_id = excluded.account_id, account_name = excluded.account_name, currency = excluded.currency, expires_at = excluded.expires_at, connected_at = excluded.connected_at, scopes = excluded.scopes, last_error = NULL`)
      .run(req.business.id, seal(accessToken), me.name || '', sel ? sel.id : null, sel ? sel.name : null, sel ? sel.currency : null, long.expires_in ? addDays(now(), Number(long.expires_in) / 86400) : null, now(), granted);
    // Yönetme izni geri alındıysa canlı kural modu da kapanır.
    if (!granted.split(',').includes('ads_management')) db.prepare("UPDATE meta_connections SET rules_mode = CASE WHEN rules_mode = 'live' THEN 'dry' ELSE rules_mode END WHERE business_id = ?").run(req.business.id);
    audit(req.user.id, req.business.id, 'meta_bagla', me.name || '');
    if (sel) await sync(req.business.id, { full: !keep }).catch(() => {});
    back(sel ? 'ok' : 'hesap');
  } catch (e) { console.error('[meta] bağlantı: ' + e.message); back('hata'); }
}));

r.use(requireBusiness);

r.get('/status', (req, res) => {
  const c = conn(req.business.id);
  res.json({
    configured: configured(), redirectUri: configured() ? redirectUri() : null, connected: !!c,
    userName: c ? c.user_name : null, account: c && c.account_id ? { id: c.account_id, name: c.account_name, currency: c.currency } : null,
    canWrite: canWrite(c), canPublish: canPublish(c), instagram: !!c && String(c.scopes || '').split(',').includes('instagram_basic'), missing: c ? SCOPE.split(',').filter((x) => !String(c.scopes || '').split(',').includes(x)) : [], rulesMode: ruleOptions(req.business.id).mode, rulesAdsets: ruleOptions(req.business.id).adsets, budgetCap: c ? c.budget_cap : null,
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
  res.json({ url: DIALOG() + '?' + new URLSearchParams({ client_id: cfg().id, redirect_uri: redirectUri(), state, scope: req.body && req.body.basic ? BASIC_SCOPE : req.body && req.body.instagram ? INSTAGRAM_SCOPE : SCOPE, response_type: 'code' }) });
});

r.get('/accounts', wrap(async (req, res) => {
  const c = conn(req.business.id) || fail(409, 'Önce Meta hesabını bağla.');
  res.json({ accounts: await listAccounts(open(c.token_enc)) });
}));

r.post('/account', requireOwner, requireWritable, wrap(async (req, res) => {
  const c = conn(req.business.id) || fail(409, 'Önce Meta hesabını bağla.');
  const a = (await listAccounts(open(c.token_enc))).find((x) => x.id === str(req.body.id, 40)) || fail(404, 'Bu reklam hesabına erişimin yok.');
  // Hesap değişirse önceki hesabın kampanyaları silinir ki rakamlar karışmasın.
  if (c.account_id && c.account_id !== a.id) { db.prepare("DELETE FROM campaigns WHERE business_id = ? AND source = 'meta'").run(req.business.id); db.prepare('DELETE FROM meta_breakdowns WHERE business_id = ?').run(req.business.id); }
  db.prepare('UPDATE meta_connections SET account_id = ?, account_name = ?, currency = ?, last_sync = NULL, breakdown_sync = NULL WHERE business_id = ?').run(a.id, a.name, a.currency, req.business.id);
  res.json(await sync(req.business.id, { full: true }));
}));

// Kuralların Meta kampanyalarına nasıl uygulanacağı: off | dry | live, ve isteğe bağlı günlük bütçe tavanı.
r.put('/rules', requireOwner, requireWritable, (req, res) => {
  const c = conn(req.business.id) || fail(409, 'Önce Meta hesabını bağla.');
  const mode = str(req.body.mode, 8);
  if (!['off', 'dry', 'live'].includes(mode)) fail(400, 'Geçersiz mod.');
  if (mode === 'live' && !canWrite(c)) fail(409, NO_WRITE);
  const cap = req.body.budgetCap === undefined || req.body.budgetCap === null || req.body.budgetCap === '' ? null : Number(req.body.budgetCap);
  if (cap !== null && !(cap > 0 && cap <= 1000000)) fail(400, 'Bütçe tavanı 0\'dan büyük olmalı.');
  db.prepare('UPDATE meta_connections SET rules_mode = ?, budget_cap = ? WHERE business_id = ?').run(mode, cap, req.business.id);
  if (req.body.adsets !== undefined) db.prepare('UPDATE meta_connections SET rules_adsets = ? WHERE business_id = ?').run(req.body.adsets ? 1 : 0, req.business.id);
  audit(req.user.id, req.business.id, 'meta_kural_modu', mode + (cap ? ' tavan=' + cap : ''));
  res.json({ ok: true });
});

// ---- Panelden Meta'ya kampanya yayınlama: kampanya -> reklam seti -> görsel -> kreatif -> reklam ----
// Her şey KAPALI (PAUSED) oluşturulur; harcama ancak kullanıcı reklam yöneticisinden açınca başlar.
const OBJECTIVES = {
  sales: { objective: 'OUTCOME_SALES', goal: 'OFFSITE_CONVERSIONS', pixel: true },
  traffic: { objective: 'OUTCOME_TRAFFIC', goal: 'LINK_CLICKS' },
  awareness: { objective: 'OUTCOME_AWARENESS', goal: 'REACH', page: true },
  engagement: { objective: 'OUTCOME_ENGAGEMENT', goal: 'POST_ENGAGEMENT' },
  // Mesaj reklamı: tıklayan kişi siteye değil, işletmeyle yazışmaya gider.
  messages: { objective: 'OUTCOME_ENGAGEMENT', goal: 'CONVERSATIONS', page: true, msg: true },
};
const CHANNELS = {
  messenger: { dest: 'MESSENGER', cta: 'MESSAGE_PAGE', link: 'https://fb.com/messenger_doc/' },
  whatsapp: { dest: 'WHATSAPP', cta: 'WHATSAPP_MESSAGE', link: 'https://api.whatsapp.com/send' },
  instagram: { dest: 'INSTAGRAM_DIRECT', cta: 'INSTAGRAM_MESSAGE', link: 'https://www.instagram.com/' },
};
// Satışta dönüşümler Meta Reklam Yöneticisi'nin varsayılanıyla sayılır: tıklamadan sonra 7 gün, görüntülemeden sonra 1 gün.
const ATTRIBUTION = JSON.stringify([{ event_type: 'CLICK_THROUGH', window_days: 7 }, { event_type: 'VIEW_THROUGH', window_days: 1 }]);
const CTAS = ['SHOP_NOW', 'LEARN_MORE', 'ORDER_NOW', 'GET_OFFER', 'SIGN_UP', 'CONTACT_US'];
const NO_PUBLISH = 'Kampanya yayınlamak için Meta bağlantısında sayfa izni gerekiyor. Entegrasyon ekranından yeniden bağlan.';
// Reklam hesabının bağlı olduğu işletme portföyündeki ürün katalogları ve ürün setleri.
async function catalogs(acct, accessToken) {
  const biz = (await graph(acct, { fields: 'business' }, accessToken)).business;
  if (!biz || !biz.id) return [];
  const F = 'id,name,product_count,product_sets.limit(100){id,name,product_count}', out = new Map();
  const lists = await Promise.allSettled(['owned_product_catalogs', 'client_product_catalogs'].map((e) => graphAll('/' + biz.id + '/' + e, { fields: F, limit: '50' }, accessToken)));
  for (const l of lists) for (const k of (l.status === 'fulfilled' ? l.value : [])) out.set(String(k.id), { id: String(k.id), name: k.name || String(k.id), count: Number(k.product_count) || 0,
    sets: ((k.product_sets && k.product_sets.data) || []).map((s) => ({ id: String(s.id), name: s.name || String(s.id), count: Number(s.product_count) || 0 })) });
  return [...out.values()];
}
// Sayfanın kendi erişim anahtarı: gönderileri okumak için gerekir.
const pageToken = async (pageId, accessToken) => (await graph('/' + pageId, { fields: 'access_token' }, accessToken)).access_token || accessToken;
async function assets(c) {
  const accessToken = open(c.token_enc), acct = '/act_' + c.account_id, PAGE = 'id,name,instagram_business_account{id,username}';
  // Sayfalar iki yerden gelir: kullanıcının doğrudan yönettikleri ve reklam hesabının tanıtabildikleri
  // (işletme portföyüne bağlı sayfalar yalnızca ikincisinde görünür). Biri hata verirse diğeri kullanılır.
  const [mine, promo, igs, pixels, cats] = await Promise.allSettled([
    graphAll('/me/accounts', { fields: PAGE, limit: '100' }, accessToken),
    graphAll(acct + '/promote_pages', { fields: PAGE, limit: '100' }, accessToken),
    graphAll(acct + '/instagram_accounts', { fields: 'id,username', limit: '100' }, accessToken),
    graphAll(acct + '/adspixels', { fields: 'id,name', limit: '100' }, accessToken),
    catalogs(acct, accessToken),
  ]);
  if (mine.status === 'rejected' && promo.status === 'rejected') throw mine.reason;
  const val = (x) => (x.status === 'fulfilled' ? x.value : []), byId = new Map();
  // Reklam hesabının tanıtabildiği sayfalar öne alınır; kullanıcının ilgisiz kişisel sayfaları sonda kalır.
  const promoIds = new Set(val(promo).map((p) => String(p.id)));
  for (const p of val(promo).concat(val(mine))) {
    const ig = p.instagram_business_account ? { id: String(p.instagram_business_account.id), username: p.instagram_business_account.username || '' } : null, old = byId.get(String(p.id));
    byId.set(String(p.id), { id: String(p.id), name: p.name || (old && old.name) || String(p.id), instagram: ig || (old && old.instagram) || null });
  }
  // Sayfada Instagram bilgisi gelmediyse ve reklam hesabına bağlı tek bir Instagram hesabı varsa o kullanılır.
  const only = val(igs).length === 1 ? { id: String(val(igs)[0].id), username: val(igs)[0].username || '' } : null;
  return {
    pages: [...byId.values()].map((p) => ({ ...p, instagram: p.instagram || (promoIds.has(p.id) ? only : null) })),
    pixels: val(pixels).map((p) => ({ id: String(p.id), name: p.name || p.id })),
    catalogs: val(cats), catalogError: cats.status === 'rejected' ? String(cats.reason && cats.reason.message || 'Kataloglar okunamadı.') : null,
  };
}
async function graphDelete(path, accessToken) {
  const q = new URLSearchParams({ access_token: accessToken, appsecret_proof: crypto.createHmac('sha256', cfg().secret).update(accessToken).digest('hex') });
  let res;
  try { res = await fetch(GRAPH() + path + '?' + q, { method: 'DELETE', signal: AbortSignal.timeout(25000) }); } catch { throw new MetaError('Meta sunucusuna ulaşılamadı.'); }
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.error || data.success === false) throw new MetaError('Meta hatası: ' + ((data.error && (data.error.error_user_msg || data.error.message)) || res.status), data.error && data.error.code);
}

r.get('/assets', wrap(async (req, res) => {
  const c = conn(req.business.id);
  if (!c || !c.account_id) fail(409, 'Önce Meta hesabını bağla.');
  if (!canPublish(c)) fail(409, NO_PUBLISH);
  res.json({ ...(await assets(c)), currency: c.currency || 'TRY', ctas: CTAS });
}));

// ---- Hedef kitleler: Meta özel kitleleri (site, etkileşim, benzer) ve panelde kayıtlı hedefleme şablonları ----
const AUD_EVENTS = { all: null, ViewContent: 'ViewContent', AddToCart: 'AddToCart', InitiateCheckout: 'InitiateCheckout', Purchase: 'Purchase' };
const SUBTYPE = { WEBSITE: 'Site', ENGAGEMENT: 'Etkileşim', LOOKALIKE: 'Benzer', CUSTOM: 'Müşteri listesi', IG_BUSINESS: 'Instagram', VIDEO: 'Video', APP: 'Uygulama' };
const audConn = (req) => { const c = conn(req.business.id); if (!c || !c.account_id) fail(409, 'Önce Meta hesabını bağla.'); if (!canWrite(c)) fail(409, NO_WRITE); return c; };
const listAudiences = async (c) => (await graphAll('/act_' + c.account_id + '/customaudiences', { fields: 'id,name,subtype,approximate_count_lower_bound,approximate_count_upper_bound,delivery_status,operation_status,time_created,lookalike_spec', limit: '100' }, open(c.token_enc)))
  .map((a) => ({ id: String(a.id), name: a.name || String(a.id), type: SUBTYPE[a.subtype] || a.subtype || '', subtype: a.subtype || '', low: Number(a.approximate_count_lower_bound) || 0, high: Number(a.approximate_count_upper_bound) || 0,
    ready: !a.delivery_status || a.delivery_status.code === 200, status: (a.delivery_status && a.delivery_status.description) || (a.operation_status && a.operation_status.description) || '', created: a.time_created ? new Date(Number(a.time_created) * 1000).toISOString().slice(0, 10) : '' }));
const presets = (bid) => db.prepare('SELECT id, name, spec, created_at FROM audience_presets WHERE business_id = ? ORDER BY id DESC').all(bid).map((p) => ({ id: p.id, name: p.name, created: p.created_at.slice(0, 10), ...JSON.parse(p.spec) }));
const ids = (list) => (Array.isArray(list) ? list : []).map(String).filter((x) => /^\d{5,25}$/.test(x)).slice(0, 20);

r.get('/audiences', wrap(async (req, res) => {
  const c = conn(req.business.id);
  if (!c || !c.account_id) return res.json({ connected: false, audiences: [], presets: presets(req.business.id) });
  let audiences = [], error = null;
  try { audiences = await listAudiences(c); } catch (e) { error = e.message; }
  res.json({ connected: true, canWrite: canWrite(c), audiences, error, presets: presets(req.business.id) });
}));

// Sayfanın videoları (video izleyen kitlesi için). Instagram'a özel Reels videoları bu yolla seçilemez.
const VIDEO_EVENTS = { video_watched: 'En az 3 saniye izleyenler', video_view_10s: 'En az 10 saniye izleyenler' };
async function pageVideos(c, pageId) {
  const token = open(c.token_enc), page = (await assets(c)).pages.find((p) => p.id === String(pageId)) || fail(400, 'Sayfa bulunamadı.');
  const pt = await pageToken(page.id, token).catch(() => token);
  const rows = (await graph('/' + page.id + '/videos', { fields: 'id,title,description,picture,views,length,created_time', limit: '50' }, pt)).data || [];
  return rows.map((v) => ({ id: String(v.id), title: String(v.title || v.description || 'Başlıksız video').slice(0, 90), image: v.picture || '', views: Number(v.views) || 0, seconds: Math.round(Number(v.length) || 0), at: v.created_time || '' })).sort((a, b) => b.views - a.views);
}
r.get('/videos', wrap(async (req, res) => {
  const c = conn(req.business.id);
  if (!c || !c.account_id) fail(409, 'Önce Meta hesabını bağla.');
  res.json({ videos: await pageVideos(c, req.query.page_id) });
}));
// Özel kitle ya da benzer kitle oluşturur; kitle ekranı ve strateji önerileri aynı yolu kullanır.
async function makeAudience(c, b) {
  const accessToken = open(c.token_enc), acct = '/act_' + c.account_id;
  const days = Math.round(Number(b.days)), secs = days * 86400;
  let params;
  if (b.kind === 'lookalike') {
    const origin = (await listAudiences(c)).find((a) => a.id === String(b.origin_id)) || fail(400, 'Kaynak kitleyi seç.');
    if (origin.subtype === 'LOOKALIKE') fail(400, 'Benzer kitleden benzer kitle oluşturulamaz.');
    const pct = Math.round(Number(b.ratio));
    if (!(pct >= 1 && pct <= 10)) fail(400, 'Benzerlik oranı %1 ile %10 arasında olmalı.');
    params = { name: str(b.name, 120) || origin.name + ' · %' + pct + ' benzer', subtype: 'LOOKALIKE', origin_audience_id: origin.id, lookalike_spec: JSON.stringify({ ratio: pct / 100 }) }; // ülke artık kitlede değil, reklam setinin konumunda belirlenir
  } else if (b.kind === 'video') {
    if (!(days >= 1) || days > 365) fail(400, 'Gün sayısı 1 ile 365 arasında olmalı.');
    if (!(b.event in VIDEO_EVENTS)) fail(400, 'İzleme süresini seç.');
    const mine = new Set((await pageVideos(c, b.page_id)).map((v) => v.id)), vids = [...new Set((Array.isArray(b.video_ids) ? b.video_ids : []).map(String))].slice(0, 20);
    if (!vids.length) fail(400, 'En az bir video seç.');
    if (vids.some((id) => !mine.has(id))) fail(400, 'Seçilen videolardan biri bu sayfada yok.');
    params = { name: str(b.name, 120) || 'Video izleyenler · son ' + days + ' gün', subtype: 'ENGAGEMENT', prefill: '1', retention_days: String(days), rule: JSON.stringify(vids.map((id) => ({ object_id: id, event_name: b.event }))) };
  } else {
    if (!(days >= 1)) fail(400, 'Gün sayısını yaz.');
    const have = await assets(c);
    let source, filter, label, max = 365;
    if (b.kind === 'website') {
      const pixel = have.pixels.find((p) => p.id === String(b.pixel_id)) || have.pixels[0] || fail(400, 'Bu reklam hesabında piksel yok.');
      if (!(b.event in AUD_EVENTS)) fail(400, 'Olay türünü seç.');
      source = { id: pixel.id, type: 'pixel' }; max = 180;
      filter = AUD_EVENTS[b.event] ? { field: 'event', operator: 'eq', value: AUD_EVENTS[b.event] } : { field: 'url', operator: 'i_contains', value: '' };
      label = { all: 'Site ziyaretçileri', ViewContent: 'Ürün görüntüleyenler', AddToCart: 'Sepete ekleyenler', InitiateCheckout: 'Ödemeye başlayanlar', Purchase: 'Alışveriş yapanlar' }[b.event];
    } else if (b.kind === 'instagram' || b.kind === 'page') {
      const page = have.pages.find((p) => p.id === String(b.page_id)) || have.pages[0] || fail(400, 'Sayfa bulunamadı.');
      if (b.kind === 'instagram') { if (!page.instagram) fail(400, 'Bu sayfaya bağlı Instagram hesabı yok.'); source = { id: page.instagram.id, type: 'ig_business' }; filter = { field: 'event', operator: 'eq', value: b.event === 'engaged' ? 'ig_business_profile_engaged' : 'ig_business_profile_all' }; label = b.event === 'engaged' ? 'Instagram içerikleriyle etkileşenler' : 'Instagram ile etkileşenler'; }
      else { source = { id: page.id, type: 'page' }; filter = { field: 'event', operator: 'eq', value: 'page_engaged' }; label = 'Facebook sayfasıyla etkileşenler'; }
    } else fail(400, 'Kitle türünü seç.');
    if (days > max) fail(400, 'Bu kitle türünde en fazla ' + max + ' gün seçilebilir.');
    params = { name: str(b.name, 120) || label + ' · son ' + days + ' gün', prefill: '1',
      rule: JSON.stringify({ inclusions: { operator: 'or', rules: [{ event_sources: [source], retention_seconds: secs, filter: { operator: 'and', filters: [filter] } }] } }) };
  }
  let made;
  try { made = await graphPost(acct + '/customaudiences', params, accessToken); }
  catch (e) { fail(e.status === 429 ? 429 : 502, e.message + (/terms|koşul|tos/i.test(e.message) ? ' Meta Reklam Yöneticisi → Kitleler bölümünde özel kitle koşullarını bir kez kabul etmen gerekiyor.' : '')); }
  return { id: String(made.id), name: params.name };
}
r.post('/audiences', requireOwner, requireWritable, wrap(async (req, res) => {
  const made = await makeAudience(audConn(req), req.body || {});
  audit(req.user.id, req.business.id, 'meta_kitle', made.name);
  res.json({ ok: true, id: made.id, name: made.name });
}));

r.delete('/audiences/:id', requireOwner, requireWritable, wrap(async (req, res) => {
  const c = audConn(req), a = (await listAudiences(c)).find((x) => x.id === String(req.params.id)) || fail(404, 'Kitle bulunamadı.');
  await graphDelete('/' + a.id, open(c.token_enc));
  audit(req.user.id, req.business.id, 'meta_kitle_sil', a.name);
  res.json({ ok: true });
}));

// İlgi alanı araması (detaylı hedefleme).
r.get('/interests', wrap(async (req, res) => {
  const c = conn(req.business.id), q = str(req.query.q, 60);
  if (!c || !c.account_id) fail(409, 'Önce Meta hesabını bağla.');
  if (q.length < 2) return res.json({ interests: [] });
  const rows = (await graph('/search', { type: 'adinterest', q, limit: '20', locale: 'tr_TR' }, open(c.token_enc))).data || [];
  res.json({ interests: rows.map((x) => ({ id: String(x.id), name: x.name, size: Number(x.audience_size_upper_bound || x.audience_size) || 0, topic: x.topic || '' })) });
}));

// Kayıtlı hedefleme şablonu: panelde tutulur, kampanya oluştururken reklam setine uygulanır.
function presetSpec(b) {
  const ageMin = Math.round(Number(b.age_min) || 18), ageMax = Math.round(Number(b.age_max) || 65);
  if (ageMin < 18 || ageMax > 65 || ageMin > ageMax) fail(400, 'Yaş aralığı 18 ile 65 arasında olmalı.');
  const interests = (Array.isArray(b.interests) ? b.interests : []).filter((x) => x && /^\d{5,25}$/.test(String(x.id))).slice(0, 25).map((x) => ({ id: String(x.id), name: str(x.name, 80) }));
  const named = (list) => (Array.isArray(list) ? list : []).filter((x) => x && /^\d{5,25}$/.test(String(x.id))).slice(0, 20).map((x) => ({ id: String(x.id), name: str(x.name, 120) }));
  return { age_min: ageMin, age_max: ageMax, gender: ['male', 'female'].includes(b.gender) ? b.gender : 'all', interests, include: named(b.include), exclude: named(b.exclude) };
}
r.post('/presets', requireWritable, (req, res) => {
  const name = str(req.body.name, 80) || fail(400, 'Kitleye bir isim ver.'), spec = presetSpec(req.body);
  if (db.prepare('SELECT COUNT(*) n FROM audience_presets WHERE business_id = ?').get(req.business.id).n >= 50) fail(409, 'En fazla 50 kayıtlı kitle tutulabilir.');
  const id = db.prepare('INSERT INTO audience_presets (business_id, name, spec, created_at) VALUES (?,?,?,?)').run(req.business.id, name, JSON.stringify(spec), now()).lastInsertRowid;
  res.json({ ok: true, id: Number(id) });
});
r.delete('/presets/:id', requireWritable, (req, res) => {
  const out = db.prepare('DELETE FROM audience_presets WHERE id = ? AND business_id = ?').run(Number(req.params.id), req.business.id);
  if (!out.changes) fail(404, 'Kayıtlı kitle bulunamadı.');
  res.json({ ok: true });
});

// Reklam yapılabilecek mevcut gönderiler: Facebook sayfası ya da bağlı Instagram hesabı.
r.get('/posts', wrap(async (req, res) => {
  const c = conn(req.business.id);
  if (!c || !c.account_id) fail(409, 'Önce Meta hesabını bağla.');
  if (!canPublish(c)) fail(409, NO_PUBLISH);
  const page = (await assets(c)).pages.find((p) => p.id === String(req.query.page_id)) || fail(400, 'Sayfa bulunamadı.');
  if (req.query.source === 'ig' && !page.instagram) fail(409, 'Bu sayfaya bağlı bir Instagram hesabı yok.');
  const pt = await pageToken(page.id, open(c.token_enc)).catch(() => open(c.token_enc)), cut = (t) => String(t || '').slice(0, 140);
  if (req.query.source === 'ig') {
    const rows = (await graph('/' + page.instagram.id + '/media', { fields: 'id,caption,media_type,media_url,thumbnail_url,permalink,timestamp', limit: '30' }, pt)).data || [];
    return res.json({ posts: rows.map((m) => ({ id: String(m.id), text: cut(m.caption), image: m.thumbnail_url || (m.media_type === 'VIDEO' ? '' : m.media_url) || '', video: m.media_type === 'VIDEO', at: m.timestamp || '', url: m.permalink || '' })) });
  }
  const rows = (await graph('/' + page.id + '/published_posts', { fields: 'id,message,full_picture,created_time,permalink_url', limit: '30' }, pt)).data || [];
  res.json({ posts: rows.map((m) => ({ id: String(m.id), text: cut(m.message), image: m.full_picture || '', video: false, at: m.created_time || '', url: m.permalink_url || '' })) });
}));

// Kampanya + reklam seti + reklamı Meta'da kapalı olarak oluşturur. Hem yayınlama ucu hem strateji motoru kullanır.
// ---------- Reklam medyası: çoklu görsel (dönen kart) ve video ----------
// Sunucunun önündeki nginx tek istekte en çok 1 MB kabul ettiği için video tarayıcıdan küçük parçalarla gelir,
// burada diske yazılır, tamamlanınca tek seferde Meta'ya gönderilir ve silinir.
const fs = require('fs'), path = require('path'), os = require('os');
const VIDEO = () => (process.env.META_VIDEO_URL || process.env.META_GRAPH_URL || 'https://graph-video.facebook.com').replace(/\/$/, '') + '/' + VERSION();
const UP_DIR = path.join(path.dirname(process.env.DB_FILE && process.env.DB_FILE !== ':memory:' ? process.env.DB_FILE : path.join(os.tmpdir(), 'reggie-ads', 'x')), 'yukleme');
const VIDEO_MAX = Math.max(1, Number(process.env.VIDEO_MAX_MB) || 200) * 1024 * 1024, CHUNK = 512 * 1024, CHUNK_MAX = 768 * 1024;
db.exec(`CREATE TABLE IF NOT EXISTS meta_videos (token TEXT PRIMARY KEY, business_id INTEGER NOT NULL, name TEXT, size INTEGER NOT NULL, got INTEGER NOT NULL DEFAULT 0,
  state TEXT NOT NULL DEFAULT 'receiving', video_id TEXT, thumb TEXT, error TEXT, created_at TEXT NOT NULL)`);
// Yeniden başlatmada yarım kalan yüklemeler geçersizdir.
fs.rmSync(UP_DIR, { recursive: true, force: true });
db.prepare("UPDATE meta_videos SET state = 'error', error = 'Yükleme yarıda kesildi, videoyu yeniden seç.' WHERE state IN ('receiving', 'sending')").run();
const videoRow = (bid, token) => db.prepare('SELECT * FROM meta_videos WHERE token = ? AND business_id = ?').get(String(token || ''), bid);
const setVideo = (token, f) => { const k = Object.keys(f); db.prepare(`UPDATE meta_videos SET ${k.map((x) => x + ' = ?').join(', ')} WHERE token = ?`).run(...k.map((x) => f[x]), token); };

async function sendVideo(bid, token) {
  const row = videoRow(bid, token), c = conn(bid), file = path.join(UP_DIR, token);
  try {
    const accessToken = open(c.token_enc), fd = new FormData();
    fd.set('access_token', accessToken); fd.set('appsecret_proof', crypto.createHmac('sha256', cfg().secret).update(accessToken).digest('hex'));
    fd.set('name', row.name); fd.set('source', await fs.openAsBlob(file, { type: /\.mov$/i.test(row.name) ? 'video/quicktime' : 'video/mp4' }), row.name);
    let res;
    try { res = await fetch(VIDEO() + '/act_' + c.account_id + '/advideos', { method: 'POST', body: fd, signal: AbortSignal.timeout(20 * 60 * 1000) }); } catch { throw new Error('Meta sunucusuna ulaşılamadı.'); }
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data.error || !data.id) throw new Error('Meta hatası: ' + ((data.error && (data.error.error_user_msg || data.error.message)) || res.status));
    setVideo(token, { state: 'processing', video_id: String(data.id) });
  } catch (e) { setVideo(token, { state: 'error', error: String(e.message).slice(0, 300) }); }
  finally { fs.promises.rm(file, { force: true }).catch(() => {}); }
}
// Meta videoyu işleyip kapak görseli üretene kadar reklamda kullanılamaz.
async function videoState(bid, token) {
  let row = videoRow(bid, token);
  if (row && (row.state === 'processing' || row.state === 'ready')) {
    const c = conn(bid);
    try {
      const v = await graph('/' + row.video_id, { fields: 'status,picture,thumbnails{uri,is_preferred}' }, open(c.token_enc));
      const st = (v.status && v.status.video_status) || '', th = (v.thumbnails && v.thumbnails.data) || [], thumb = (th.find((x) => x.is_preferred) || th[0] || {}).uri || v.picture || '';
      if (st === 'error') setVideo(token, { state: 'error', error: 'Meta videoyu işleyemedi. Dosya biçimini kontrol et (MP4 ya da MOV).' });
      else if (st === 'ready' && thumb) setVideo(token, { state: 'ready', thumb });
    } catch (e) { if (row.state !== 'ready') throw e; }
    row = videoRow(bid, token);
  }
  return row;
}
const videoOut = (v) => ({ token: v.token, name: v.name, size: v.size, got: v.got, state: v.state, thumb: v.thumb || '', error: v.error || '' });

function mediaGuard(req) {
  const c = conn(req.business.id);
  if (!c || !c.account_id) fail(409, 'Önce Meta hesabını bağla.');
  if (!canPublish(c)) fail(409, NO_PUBLISH);
  return c;
}
r.post('/image', requireOwner, requireWritable, wrap(async (req, res) => {
  const c = mediaGuard(req), m = /^data:image\/(jpeg|png);base64,([A-Za-z0-9+/=]+)$/.exec(String((req.body || {}).image || '')) || fail(400, 'JPG ya da PNG bir görsel seç.');
  if (m[2].length > 1300000) fail(400, 'Görsel çok büyük.');
  const img = await graphPost('/act_' + c.account_id + '/adimages', { bytes: m[2] }, open(c.token_enc));
  res.json({ hash: (Object.values(img.images || {})[0] || {}).hash || fail(502, 'Meta görseli kabul etmedi.') });
}));
r.post('/video', requireOwner, requireWritable, wrap(async (req, res) => {
  mediaGuard(req);
  const b = req.body || {}, size = Math.round(Number(b.size)), name = str(b.name, 120) || 'video.mp4', bid = req.business.id;
  if (!/\.(mp4|mov)$/i.test(name)) fail(400, 'MP4 ya da MOV bir video seç.');
  if (!(size > 0) || size > VIDEO_MAX) fail(400, 'Video en çok ' + Math.round(VIDEO_MAX / 1048576) + ' MB olabilir.');
  // Aynı anda tek yükleme: önceki yarım kalanlar bırakılır.
  for (const old of db.prepare("SELECT token FROM meta_videos WHERE business_id = ? AND state = 'receiving'").all(bid)) { fs.rmSync(path.join(UP_DIR, old.token), { force: true }); setVideo(old.token, { state: 'error', error: 'Yerine yeni video seçildi.' }); }
  const token = randomToken();
  fs.mkdirSync(UP_DIR, { recursive: true }); fs.writeFileSync(path.join(UP_DIR, token), '');
  db.prepare('INSERT INTO meta_videos (token, business_id, name, size, created_at) VALUES (?, ?, ?, ?, ?)').run(token, bid, name, size, now());
  res.json({ token, chunk: CHUNK });
}));
r.post('/video/:token/chunk', requireOwner, requireWritable, wrap(async (req, res) => {
  const v = videoRow(req.business.id, req.params.token) || fail(404, 'Yükleme bulunamadı.'), buf = req.body;
  if (v.state !== 'receiving') fail(409, 'Bu yükleme kapanmış, videoyu yeniden seç.');
  if (!Buffer.isBuffer(buf) || !buf.length || buf.length > CHUNK_MAX || v.got + buf.length > v.size) fail(400, 'Geçersiz parça.');
  // Parçalar sırayla gelmeli; tekrar gönderilen parça yok sayılır.
  if (Number(req.query.offset) !== v.got) return res.status(409).json({ error: 'Parça sırası bozuldu.', got: v.got });
  await fs.promises.appendFile(path.join(UP_DIR, v.token), buf);
  setVideo(v.token, { got: v.got + buf.length });
  res.json({ got: v.got + buf.length });
}));
r.post('/video/:token/finish', requireOwner, requireWritable, wrap(async (req, res) => {
  const v = videoRow(req.business.id, req.params.token) || fail(404, 'Yükleme bulunamadı.');
  if (v.state !== 'receiving' || v.got !== v.size) fail(400, 'Video tam yüklenmedi, yeniden dene.');
  mediaGuard(req);
  setVideo(v.token, { state: 'sending' });
  sendVideo(req.business.id, v.token); // Meta'ya gönderim arka planda sürer; durum aşağıdaki uçtan izlenir.
  res.json({ ok: true });
}));
r.get('/video/:token', wrap(async (req, res) => {
  res.json(videoOut(await videoState(req.business.id, req.params.token) || fail(404, 'Video bulunamadı.')));
}));

async function publish(bid, userId, b) {
  const c = conn(bid);
  if (!c || !c.account_id) fail(409, 'Önce Meta hesabını bağla.');
  if (!canPublish(c)) fail(409, NO_PUBLISH);
  // --- Doğrulama: Meta'ya tek bir çağrı gitmeden önce her alan kontrol edilir ---
  const o = OBJECTIVES[b.objective] || fail(400, 'Kampanya amacını seç.');
  const name = str(b.name, 120) || fail(400, 'Kampanya adını yaz.');
  const budget = Number(b.daily_budget), cbo = b.budget_level === 'campaign';
  if (!(budget >= 1) || budget > 100000) fail(400, 'Günlük bütçe 1 ile 100.000 arasında olmalı.');
  const adv = b.advantage !== false && b.advantage !== 'off';
  const ageMin = Math.round(Number(b.age_min) || 18), ageMax = Math.round(Number(b.age_max) || 65);
  if (ageMin < 18 || ageMax > 65 || ageMin > ageMax) fail(400, 'Yaş aralığı 18 ile 65 arasında olmalı.');
  if (adv && ageMin > 25) fail(400, 'Advantage+ kitle açıkken en düşük yaş 25\'ten büyük olamaz. Yaşı düşür ya da Advantage+ kitleyi kapat.');
  const gender = { male: [1], female: [2] }[b.gender] || null;
  let end = null;
  if (b.end_date) { if (!/^\d{4}-\d{2}-\d{2}$/.test(b.end_date) || b.end_date <= dayOf(0)) fail(400, 'Bitiş tarihi bugünden sonra olmalı.'); end = b.end_date + 'T23:59:00+0300'; }
  // Hedefleme ekleri: dahil / hariç özel kitleler ve ilgi alanları.
  const inc = ids(b.include_audiences), exc = ids(b.exclude_audiences);
  const interests = (Array.isArray(b.interests) ? b.interests : []).filter((x) => x && /^\d{5,25}$/.test(String(x.id))).slice(0, 25).map((x) => ({ id: String(x.id), name: str(x.name, 80) }));
  // Kreatif kaynağı: yüklenen görsel, mevcut Facebook / Instagram gönderisi ya da katalog.
  const source = ['upload', 'post_fb', 'post_ig', 'catalog'].includes(b.source) ? b.source : 'upload';
  const cta = CTAS.includes(b.cta) ? b.cta : 'LEARN_MORE', description = str(b.description, 100);
  const chan = o.msg ? (CHANNELS[b.channel] || fail(400, 'Mesajın hangi uygulamada açılacağını seç.')) : null;
  if (chan && source !== 'upload') fail(400, 'Mesaj reklamında görsel ya da video yüklenir.');
  if (chan && b.media === 'carousel') fail(400, 'Mesaj reklamında tek görsel ya da video kullanılır.');
  const needText = source === 'upload' || source === 'catalog', needLink = source !== 'post_fb' && !chan;
  const text = str(b.text, 2000) || (needText ? fail(400, 'Reklam metnini yaz.') : ''), headline = str(b.headline, 100) || (source === 'upload' ? fail(400, 'Başlığı yaz.') : '');
  let link = null;
  if (needLink) {
    try { link = new URL(str(b.link, 500)); } catch { fail(400, 'Geçerli bir site adresi yaz (https:// ile).'); }
    if (!['http:', 'https:'].includes(link.protocol)) fail(400, 'Site adresi http ya da https ile başlamalı.');
  }
  // Manuel yüklemede üç biçim: tek görsel, çoklu görsel (dönen kart) ya da video.
  const media = source === 'upload' ? (['carousel', 'video'].includes(b.media) ? b.media : 'image') : '';
  let m = null, cards = [], video = null;
  if (media === 'carousel') {
    cards = (Array.isArray(b.cards) ? b.cards : []).map((x) => {
      if (!x || !/^[A-Za-z0-9]{2,64}$/.test(String(x.hash))) fail(400, 'Görsellerden biri yüklenmemiş, yeniden seç.');
      let to = link;
      if (x.link) { try { to = new URL(str(x.link, 500)); } catch { fail(400, 'Kart adreslerinden biri geçersiz.'); } if (!['http:', 'https:'].includes(to.protocol)) fail(400, 'Kart adresi http ya da https ile başlamalı.'); }
      return { hash: String(x.hash), name: str(x.headline, 100) || headline, link: to.href };
    });
    if (cards.length < 2 || cards.length > 10) fail(400, 'Çoklu görsel reklamı için 2 ile 10 arasında görsel seç.');
  }
  if (media === 'video') {
    video = await videoState(bid, b.video) || fail(400, 'Reklam videosunu seç.');
    if (video.state === 'error') fail(400, video.error || 'Video yüklenemedi, yeniden seç.');
    if (video.state !== 'ready') fail(409, 'Meta videoyu hâlâ işliyor. Biraz bekleyip yeniden dene.');
  }
  if (media === 'image') {
    m = /^data:image\/(jpeg|png);base64,([A-Za-z0-9+/=]+)$/.exec(String(b.image || '')) || fail(400, 'Reklam görseli seç (JPG ya da PNG).');
    if (m[2].length > 1300000) fail(400, 'Görsel çok büyük.');
  }
  if (source === 'catalog' && b.objective !== 'sales') fail(400, 'Katalog reklamı yalnızca Satış amacıyla kullanılabilir.');
  // Sayfa, piksel, katalog ve gönderi bu bağlantının gerçekten erişebildikleri arasından olmalı.
  const have = await assets(c);
  const page = have.pages.find((p) => p.id === String(b.page_id)) || fail(400, 'Reklamın yayınlanacağı Facebook sayfasını seç.');
  const pixel = have.pixels.find((p) => p.id === String(b.pixel_id)) || null;
  if (o.pixel && !pixel && source !== 'catalog') fail(400, 'Satış kampanyası için piksel seç.');
  const useIg = b.instagram !== false && page.instagram;
  if (chan && chan.dest === 'INSTAGRAM_DIRECT') { if (!page.instagram) fail(400, 'Bu sayfaya bağlı bir Instagram hesabı yok; Instagram mesajı için başka sayfa ya da uygulama seç.'); link = new URL(chan.link + encodeURIComponent(page.instagram.username)); }
  else if (chan) link = new URL(chan.link);
  // Düğme: mesaj reklamında yazışmayı açar, diğerlerinde siteye götürür.
  const action = (to) => (chan ? { type: chan.cta, value: { app_destination: chan.dest } } : { type: cta, value: { link: to || link.href } });
  let catalog = null, pset = null;
  if (source === 'catalog') {
    catalog = have.catalogs.find((k) => k.id === String(b.catalog_id)) || fail(400, 'Katalog seç.');
    pset = catalog.sets.find((x) => x.id === String(b.product_set_id)) || fail(400, 'Ürün seti seç.');
  }
  const postId = String(b.post_id || '');
  if (source === 'post_fb' && !(new RegExp('^' + page.id + '_\\d+$').test(postId))) fail(400, 'Reklam yapılacak Facebook gönderisini seç.');
  if (source === 'post_ig' && (!/^\d+$/.test(postId) || !page.instagram)) fail(400, 'Reklam yapılacak Instagram gönderisini seç.');
  const track = b.track !== false && b.track !== 'off' && pixel;

  const accessToken = open(c.token_enc), acct = '/act_' + c.account_id, minor = String(Math.round(budget * 100));
  const post = (path, params) => graphPost(path, params, accessToken);
  let campaignId = null, adsetId = null, adId = null, step = 'Kampanya';
  try {
    const camp = { name, objective: o.objective, status: 'PAUSED', special_ad_categories: '[]' };
    if (cbo) Object.assign(camp, { daily_budget: minor, bid_strategy: 'LOWEST_COST_WITHOUT_CAP' }); else camp.is_adset_budget_sharing_enabled = 'false';
    if (catalog) camp.promoted_object = JSON.stringify({ product_catalog_id: catalog.id });
    campaignId = (await post(acct + '/campaigns', camp)).id;
    step = 'Reklam seti';
    const targeting = { geo_locations: { countries: ['TR'] }, age_min: ageMin, targeting_automation: { advantage_audience: adv ? 1 : 0 } };
    if (!adv) targeting.age_max = ageMax;
    if (gender) targeting.genders = gender;
    if (inc.length) targeting.custom_audiences = inc.map((id) => ({ id }));
    if (exc.length) targeting.excluded_custom_audiences = exc.map((id) => ({ id }));
    if (interests.length) targeting.flexible_spec = [{ interests }];
    const set = { name: str(b.adset_name, 120) || name + ' · reklam seti', campaign_id: campaignId, status: 'PAUSED', billing_event: 'IMPRESSIONS', optimization_goal: o.goal, targeting: JSON.stringify(targeting) };
    if (!cbo) Object.assign(set, { daily_budget: minor, bid_strategy: 'LOWEST_COST_WITHOUT_CAP' });
    if (pset) set.promoted_object = JSON.stringify({ product_set_id: pset.id, custom_event_type: 'PURCHASE' });
    else if (o.pixel) set.promoted_object = JSON.stringify({ pixel_id: pixel.id, custom_event_type: 'PURCHASE' });
    else if (o.page) set.promoted_object = JSON.stringify({ page_id: page.id });
    if (end) set.end_time = end;
    if (chan) set.destination_type = chan.dest;
    if (o.pixel) set.attribution_spec = ATTRIBUTION;
    try { adsetId = (await post(acct + '/adsets', set)).id; }
    catch (e) {
      // İlişkilendirme ayarını kabul etmeyen hesapta reklam seti Meta'nın varsayılanıyla kurulur.
      if (!set.attribution_spec || !/attribution|ilişkilendirme/i.test(e.message)) throw e;
      delete set.attribution_spec; adsetId = (await post(acct + '/adsets', set)).id;
    }
    let creative;
    if (media === 'carousel') {
      const story = { page_id: page.id, link_data: { link: link.href, message: text, multi_share_optimized: false, multi_share_end_card: false, call_to_action: action(),
        child_attachments: cards.map((x) => Object.assign({ link: x.link, image_hash: x.hash, name: x.name, call_to_action: { type: cta, value: { link: x.link } } }, description ? { description } : {})) } };
      if (useIg) story.instagram_user_id = page.instagram.id;
      creative = { object_story_spec: JSON.stringify(story) };
    } else if (media === 'video') {
      const story = { page_id: page.id, video_data: { video_id: video.video_id, image_url: video.thumb, message: text, title: headline, call_to_action: action() } };
      if (description) story.video_data.link_description = description;
      if (useIg) story.instagram_user_id = page.instagram.id;
      creative = { object_story_spec: JSON.stringify(story) };
    } else if (source === 'upload') {
      step = 'Görsel';
      const img = await post(acct + '/adimages', { bytes: m[2] });
      const hash = (Object.values(img.images || {})[0] || {}).hash || fail(502, 'Meta görseli kabul etmedi.');
      const story = { page_id: page.id, link_data: { image_hash: hash, link: link.href, message: text, name: headline, call_to_action: action() } };
      if (description) story.link_data.description = description;
      if (useIg) story.instagram_user_id = page.instagram.id;
      creative = { object_story_spec: JSON.stringify(story) };
    } else if (source === 'post_fb') creative = { object_story_id: postId };
    else if (source === 'post_ig') creative = { object_id: page.id, instagram_user_id: page.instagram.id, source_instagram_media_id: postId, call_to_action: JSON.stringify({ type: cta, value: { link: link.href } }) };
    else {
      // Katalog: metinlerdeki {{product.name}} gibi alanları Meta her ürün için kendisi doldurur.
      const story = { page_id: page.id, template_data: { message: text, link: link.href, name: headline || '{{product.name}}', description: description || '{{product.current_price}}', call_to_action: { type: cta } } };
      if (useIg) story.instagram_user_id = page.instagram.id;
      creative = { product_set_id: pset.id, object_story_spec: JSON.stringify(story) };
    }
    step = 'Reklam içeriği';
    const creativeId = (await post(acct + '/adcreatives', { name: name + ' · içerik', ...creative })).id;
    step = 'Reklam';
    const ad = { name: str(b.ad_name, 120) || name + ' · reklam', adset_id: adsetId, creative: JSON.stringify({ creative_id: creativeId }), status: 'PAUSED' };
    if (track) ad.tracking_specs = JSON.stringify([{ 'action.type': ['offsite_conversion'], fb_pixel: [pixel.id] }]);
    adId = (await post(acct + '/ads', ad)).id;
  } catch (e) {
    // Yarım kalan kampanya Meta'da bırakılmaz.
    let cleaned = false;
    if (campaignId) { try { await graphDelete('/' + campaignId, accessToken); cleaned = true; } catch { /* aşağıda bildirilir */ } }
    audit(userId, bid, 'meta_yayin_hata', step + ': ' + String(e.message).slice(0, 200));
    const twoFa = /two factor|2fac/i.test(String(e.message)) ? ' Çözüm: Meta\'yı panele bağlayan Facebook hesabında iki adımlı doğrulamayı aç, sonra Entegrasyon ekranından yeniden bağlan. İşletme portföyü bunu zorunlu tutuyor.' : '';
    const devMode = /development mode|geliştirme modunda/i.test(String(e.message)) ? ' Çözüm: Meta geliştirici panelinde Reggie ADS uygulamasını "Canlı" (Live) moda al; adımlar Entegrasyon ekranında yazıyor.' : '';
    const wa = chan && chan.dest === 'WHATSAPP' && /whatsapp/i.test(String(e.message)) ? ' Çözüm: Facebook sayfasına bir WhatsApp Business numarası bağlı olmalı (Sayfa ayarları > Bağlı hesaplar > WhatsApp).' : '';
    fail(e.status === 400 ? 400 : 502, step + ' adımında durdu. ' + e.message + devMode + twoFa + wa + (campaignId ? (cleaned ? ' Yarım kalan kampanya Meta\'dan silindi.' : ' Yarım kalan kampanya Meta\'da kapalı olarak kaldı; Reklam Yöneticisi\'nden silebilirsin.') : ''));
  }
  audit(userId, bid, 'meta_yayin', name);
  return { campaignId: String(campaignId), adsetId: String(adsetId), adId: String(adId), name };
}

r.post('/publish', requireOwner, requireWritable, wrap(async (req, res) => {
  const out = await publish(req.business.id, req.user.id, req.body || {});
  await sync(req.business.id, { light: true }).catch(() => {});
  const row = db.prepare("SELECT id FROM campaigns WHERE business_id = ? AND external_id = ?").get(req.business.id, out.campaignId);
  res.json({ ok: true, id: row ? row.id : null, name: out.name });
}));

// Reklam setleri ya da reklamlar, seçilen aralığın rakamlarıyla.
// Erişim (tekil kişi) günler arasında toplanamaz; seçilen dönem için Meta'dan toplam olarak istenir ve 10 dakika saklanır.
const reachCache = new Map();
r.get('/reach', wrap(async (req, res) => {
  const bid = req.business.id, c = conn(bid), level = ['adset', 'ad'].includes(req.query.level) ? req.query.level : 'campaign', p = period(req.query);
  if (!c || !c.account_id) return res.json({ reach: {} });
  const key = [bid, c.account_id, level, p.from, p.to].join(':'), hit = reachCache.get(key);
  if (hit && Date.now() - hit.at < 600000) return res.json({ reach: hit.data });
  const rows = await graphAll('/act_' + c.account_id + '/insights', { level, time_range: JSON.stringify({ since: p.from, until: p.to }), fields: level + '_id,reach,frequency', limit: '500' }, open(c.token_enc));
  const ids = new Map((level === 'campaign' ? db.prepare("SELECT id, external_id FROM campaigns WHERE business_id = ? AND source = 'meta'").all(bid) : db.prepare('SELECT id, external_id FROM meta_nodes WHERE business_id = ? AND level = ?').all(bid, level)).map((x) => [String(x.external_id), x.id]));
  const data = {};
  for (const x of rows) { const id = ids.get(String(x[level + '_id'])); if (id) data[id] = { reach: Number(x.reach) || 0, frequency: Number(x.frequency) || 0 }; }
  if (reachCache.size > 500) reachCache.clear();
  reachCache.set(key, { at: Date.now(), data });
  res.json({ reach: data });
}));
r.get('/nodes', (req, res) => {
  const level = req.query.level === 'ad' ? 'ad' : 'adset';
  const p = period(req.query), camp = Number(req.query.campaign) || 0, adset = level === 'ad' ? Number(req.query.adset) || 0 : 0;
  res.json({ nodes: db.prepare(`SELECT n.id, n.level, n.name, n.status, n.daily_budget, n.created_ext created, n.campaign_id, p.id adset_id, c.name campaign, p.name adset, COALESCE(SUM(m.link_clicks),0) link_clicks,
      COALESCE(SUM(m.spend),0) spend, COALESCE(SUM(m.revenue),0) revenue, COALESCE(SUM(m.conv),0) conv, COALESCE(SUM(m.clicks),0) clicks, COALESCE(SUM(m.impr),0) impr
    FROM meta_nodes n JOIN campaigns c ON c.id = n.campaign_id
    LEFT JOIN meta_nodes p ON p.business_id = n.business_id AND p.level = 'adset' AND p.external_id = n.parent_ext AND n.level = 'ad'
    LEFT JOIN node_metrics m ON m.node_id = n.id AND m.day >= ? AND m.day <= ?
    WHERE n.business_id = ? AND n.level = ? ${camp ? 'AND n.campaign_id = ?' : ''} ${adset ? 'AND p.id = ?' : ''} GROUP BY n.id ORDER BY spend DESC, n.id DESC`).all(...[p.from, p.to, req.business.id, level].concat(camp ? [camp] : [], adset ? [adset] : [])) });
});

// Reklam seti ya da reklamda aç/kapa; reklam setinde günlük bütçe. Önce Meta'ya yazılır.
// ---------- Reklam seti ve reklam içeriğini düzenleme ----------
// Değerler her açılışta Meta'dan okunur; panelde tutulan kopya yalnızca liste içindir.
const SET_FIELDS = 'name,effective_status,daily_budget,end_time,optimization_goal,destination_type,attribution_spec,targeting';
const AD_FIELDS = 'name,effective_status,creative{id,object_story_spec,object_story_id,effective_object_story_id,product_set_id,thumbnail_url,image_url,asset_feed_spec}';
const GOAL_TR = { OFFSITE_CONVERSIONS: 'Sitede dönüşüm', LINK_CLICKS: 'Bağlantı tıklaması', LANDING_PAGE_VIEWS: 'Açılış sayfası görüntüleme', REACH: 'Erişim', IMPRESSIONS: 'Gösterim', POST_ENGAGEMENT: 'Gönderi etkileşimi', CONVERSATIONS: 'Yazışma', THRUPLAY: 'Video izleme', VALUE: 'Dönüşüm değeri', LEAD_GENERATION: 'Potansiyel müşteri', PROFILE_VISIT: 'Profil ziyareti' };
function setView(x) {
  const t = x.targeting || {}, g = t.genders || [], flex = Array.isArray(t.flexible_spec) ? t.flexible_spec : [];
  // İlgi alanı dışında ayrıntılı hedefleme (davranış, demografi) ya da birden çok grup varsa panel onları değiştirmez, olduğu gibi korur.
  const complex = flex.length > 1 || flex.some((f) => Object.keys(f).some((k) => k !== 'interests')) || !!t.exclusions;
  const attr = (x.attribution_spec || []).map((a) => a.window_days + ' gün ' + ({ CLICK_THROUGH: 'tıklama', VIEW_THROUGH: 'görüntüleme', ENGAGED_VIDEO_VIEW: 'etkileşimli izleme' }[a.event_type] || a.event_type)).join(' + ');
  const geo = t.geo_locations || {};
  return { level: 'adset', name: x.name || '', daily_budget: x.daily_budget ? Number(x.daily_budget) / 100 : null, end_date: x.end_time ? new Date(Date.parse(String(x.end_time).replace(/([+-]\d{2})(\d{2})$/, '$1:$2'))).toLocaleDateString('en-CA', { timeZone: process.env.PANEL_TZ || 'Europe/Istanbul' }) : '',
    goal: GOAL_TR[x.optimization_goal] || x.optimization_goal || '', attribution: attr, advantage: !!(t.targeting_automation && Number(t.targeting_automation.advantage_audience)), age_min: t.age_min || 18, age_max: t.age_max || 65,
    gender: g.length === 1 ? (Number(g[0]) === 1 ? 'male' : 'female') : 'all', countries: geo.countries || [], other_geo: ['regions', 'cities', 'zips', 'custom_locations', 'geo_markets'].some((k) => (geo[k] || []).length > 0),
    include: (t.custom_audiences || []).map((a) => ({ id: String(a.id), name: a.name || '' })), exclude: (t.excluded_custom_audiences || []).map((a) => ({ id: String(a.id), name: a.name || '' })),
    interests: flex.flatMap((f) => f.interests || []).map((i) => ({ id: String(i.id), name: i.name || '' })), complex, manual_placements: !!(t.publisher_platforms || []).length };
}
function adView(x) {
  const cr = x.creative || {}, sp = cr.object_story_spec || {}, ld = sp.link_data, vd = sp.video_data, td = sp.template_data, d = td || ld || vd || {}, act = d.call_to_action || {};
  const kind = td ? 'catalog' : vd ? 'video' : ld ? (ld.child_attachments ? 'carousel' : 'image') : 'post';
  const editable = kind !== 'post' && !cr.asset_feed_spec;
  return { level: 'ad', name: x.name || '', kind, editable, thumb: cr.thumbnail_url || cr.image_url || '',
    reason: editable ? '' : cr.asset_feed_spec ? 'Bu reklam Meta\'nın dinamik kreatif özelliğiyle kurulmuş; metinleri Meta Reklam Yöneticisi\'nden değiştirilebilir.' : 'Bu reklam mevcut bir gönderiyi kullanıyor; metni ve bağlantısı gönderinin kendisinden gelir, reklamdan değiştirilemez.',
    text: d.message || '', headline: (vd ? vd.title : d.name) || '', description: (vd ? vd.link_description : d.description) || '', link: vd ? ((act.value || {}).link || '') : (d.link || ''), cta: act.type || '',
    messaging: !!(act.value && act.value.app_destination) };
}
const nodeOf = (req) => {
  const n = db.prepare('SELECT * FROM meta_nodes WHERE id = ? AND business_id = ?').get(Number(req.params.id), req.business.id) || fail(404, 'Kayıt bulunamadı.'), c = conn(req.business.id);
  if (!c || !c.account_id || !n.external_id) fail(409, 'Önce Meta hesabını bağla.');
  return { n, c, token: open(c.token_enc) };
};
r.get('/nodes/:id/detail', wrap(async (req, res) => {
  const { n, c, token } = nodeOf(req), x = await graph('/' + n.external_id, { fields: n.level === 'adset' ? SET_FIELDS : AD_FIELDS }, token);
  const out = n.level === 'adset' ? setView(x) : adView(x);
  if (n.level === 'adset') { try { out.audiences = (await listAudiences(c)).map((a) => ({ id: a.id, name: a.name })); } catch { out.audiences = []; } }
  res.json({ detail: Object.assign(out, { id: n.id, can_write: canWrite(c) }) });
}));
// Reklam seti: bitiş tarihi ve hedefleme. Meta'daki hedefleme okunur, yalnızca panelin yönettiği alanlar değiştirilir, gerisi (konum, yerleşim vb.) korunur.
async function editAdset(req, n, c, token, b) {
  const params = {}, done = [];
  if (b.end_date !== undefined) {
    if (b.end_date === '' || b.end_date === null) params.end_time = '0';
    else { if (!/^\d{4}-\d{2}-\d{2}$/.test(b.end_date) || b.end_date <= dayOf(0)) fail(400, 'Bitiş tarihi bugünden sonra olmalı.'); params.end_time = b.end_date + 'T23:59:00+0300'; }
    done.push('bitiş');
  }
  const T = b.targeting;
  if (T && typeof T === 'object') {
    const cur = await graph('/' + n.external_id, { fields: 'targeting' }, token), t = JSON.parse(JSON.stringify(cur.targeting || {})), was = setView(cur);
    const adv = T.advantage !== undefined ? !!T.advantage && T.advantage !== 'off' : was.advantage, lo = Math.round(Number(T.age_min !== undefined ? T.age_min : was.age_min)), hi = Math.round(Number(T.age_max !== undefined ? T.age_max : was.age_max));
    if (!(lo >= 18) || !(hi <= 65) || lo > hi) fail(400, 'Yaş aralığı 18 ile 65 arasında olmalı.');
    if (adv && lo > 25) fail(400, 'Advantage+ kitle açıkken en düşük yaş 25\'ten büyük olamaz. Yaşı düşür ya da Advantage+ kitleyi kapat.');
    t.age_min = lo; if (adv) delete t.age_max; else t.age_max = hi;
    t.targeting_automation = Object.assign({}, t.targeting_automation, { advantage_audience: adv ? 1 : 0 });
    if (T.gender !== undefined) { const g = { male: [1], female: [2] }[T.gender]; if (g) t.genders = g; else delete t.genders; }
    if (T.include !== undefined || T.exclude !== undefined) {
      const mine = new Set((await listAudiences(c)).map((a) => a.id)), pick = (list) => ids(list).map((id) => (mine.has(id) ? { id } : fail(400, 'Seçilen kitlelerden biri bu reklam hesabında yok.')));
      if (T.include !== undefined) { const v = pick(T.include); if (v.length) t.custom_audiences = v; else delete t.custom_audiences; }
      if (T.exclude !== undefined) { const v = pick(T.exclude); if (v.length) t.excluded_custom_audiences = v; else delete t.excluded_custom_audiences; }
    }
    if (T.interests !== undefined) {
      if (was.complex) fail(409, 'Bu reklam setinde panelin yönetmediği ayrıntılı hedefleme var; ilgi alanlarını Meta Reklam Yöneticisi\'nden değiştir.');
      const v = (Array.isArray(T.interests) ? T.interests : []).filter((x) => x && /^\d{5,25}$/.test(String(x.id))).slice(0, 25).map((x) => ({ id: String(x.id), name: str(x.name, 80) }));
      if (v.length) t.flexible_spec = [{ interests: v }]; else delete t.flexible_spec;
    }
    params.targeting = JSON.stringify(t); done.push('hedefleme');
  }
  return { params, done };
}
// Reklam: Meta'da kreatif değiştirilemez; aynı görselle yeni bir kreatif oluşturulur ve reklam ona bağlanır.
async function editAd(n, c, token, b) {
  const x = await graph('/' + n.external_id, { fields: AD_FIELDS }, token), v = adView(x);
  if (!v.editable) fail(409, v.reason);
  const cr = x.creative, sp = JSON.parse(JSON.stringify(cr.object_story_spec)), d = sp.template_data || sp.link_data || sp.video_data, isVideo = !!sp.video_data && !sp.template_data && !sp.link_data;
  const text = b.text !== undefined ? str(b.text, 2000) : v.text, headline = b.headline !== undefined ? str(b.headline, 100) : v.headline, description = b.description !== undefined ? str(b.description, 100) : v.description;
  if (!text) fail(400, 'Reklam metnini yaz.');
  d.message = text;
  const put = (k, val) => { if (val) d[k] = val; else delete d[k]; };
  put(isVideo ? 'title' : 'name', headline); put(isVideo ? 'link_description' : 'description', description);
  if (!v.messaging) {
    let link = v.link;
    if (b.link !== undefined) { let u; try { u = new URL(str(b.link, 500)); } catch { fail(400, 'Geçerli bir site adresi yaz (https:// ile).'); } if (!['http:', 'https:'].includes(u.protocol)) fail(400, 'Site adresi http ya da https ile başlamalı.'); link = u.href; }
    const cta = b.cta !== undefined ? (CTAS.includes(b.cta) ? b.cta : fail(400, 'Geçersiz düğme.')) : v.cta;
    if (!isVideo) d.link = link;
    if (cta) d.call_to_action = { type: cta, value: { link } };
  }
  // Meta okurken aynı görseli iki alanda birden döndürebilir; oluştururken yalnızca biri kabul edilir.
  if (d.image_hash) { delete d.image_url; delete d.picture; }
  const made = await graphPost('/act_' + c.account_id + '/adcreatives', Object.assign({ object_story_spec: JSON.stringify(sp) }, cr.product_set_id ? { product_set_id: String(cr.product_set_id) } : {}), token);
  await graphPost('/' + n.external_id, { creative: JSON.stringify({ creative_id: made.id }) }, token);
}

r.patch('/nodes/:id', requireWritable, wrap(async (req, res) => {
  const n = db.prepare('SELECT * FROM meta_nodes WHERE id = ? AND business_id = ?').get(Number(req.params.id), req.business.id) || fail(404, 'Kayıt bulunamadı.');
  const c = conn(req.business.id);
  if (!canWrite(c)) fail(409, NO_WRITE);
  const params = {}, local = {};
  if (req.body.status !== undefined) {
    if (!['active', 'paused'].includes(req.body.status)) fail(400, 'Geçersiz durum.');
    params.status = req.body.status === 'active' ? 'ACTIVE' : 'PAUSED'; local.status = req.body.status;
  }
  if (req.body.daily_budget !== undefined) {
    const b = Number(req.body.daily_budget);
    if (n.level !== 'adset' || !(n.daily_budget > 0)) fail(409, 'Bu kaydın kendi bütçesi yok; bütçe kampanya düzeyinde tanımlı.');
    if (!(b > 0) || b > 1000000) fail(400, 'Geçersiz bütçe.');
    params.daily_budget = String(Math.round(b * 100)); local.daily_budget = b;
  }
  if (req.body.name !== undefined) { const nm = str(req.body.name, 160) || fail(400, 'İsim boş olamaz.'); params.name = nm; local.name = nm; }
  const extra = [];
  if (n.level === 'adset' && (req.body.end_date !== undefined || req.body.targeting)) { const e = await editAdset(req, n, c, open(c.token_enc), req.body); Object.assign(params, e.params); extra.push(...e.done); }
  const creative = n.level === 'ad' && req.body.creative && typeof req.body.creative === 'object' ? req.body.creative : null;
  if (!Object.keys(params).length && !creative) fail(400, 'Değişiklik yok.');
  if (Object.keys(params).length) await graphPost('/' + n.external_id, params, open(c.token_enc));
  if (creative) { await editAd(n, c, open(c.token_enc), creative); extra.push('kreatif'); }
  if (extra.length) local.degisen = extra.join(', ');
  for (const [k, v] of Object.entries(local)) if (k !== 'degisen') db.prepare(`UPDATE meta_nodes SET ${{ status: 'status', daily_budget: 'daily_budget', name: 'name' }[k]} = ? WHERE id = ?`).run(v, n.id);
  audit(req.user.id, req.business.id, 'meta_' + n.level + '_degistir', n.name + ': ' + JSON.stringify(local));
  res.json({ ok: true });
}));

// Reklam setini ya da reklamı Meta'dan siler. Reklam seti silinince içindeki reklamlar da gider.
r.delete('/nodes/:id', requireOwner, requireWritable, wrap(async (req, res) => {
  const n = db.prepare('SELECT * FROM meta_nodes WHERE id = ? AND business_id = ?').get(Number(req.params.id), req.business.id) || fail(404, 'Kayıt bulunamadı.');
  const c = conn(req.business.id);
  if (!canWrite(c)) fail(409, NO_WRITE);
  await graphDelete('/' + n.external_id, open(c.token_enc));
  tx(() => {
    if (n.level === 'adset') db.prepare("DELETE FROM meta_nodes WHERE business_id = ? AND level = 'ad' AND parent_ext = ?").run(req.business.id, n.external_id);
    db.prepare('DELETE FROM meta_nodes WHERE id = ?').run(n.id);
  });
  audit(req.user.id, req.business.id, 'meta_' + n.level + '_sil', n.name);
  res.json({ ok: true });
}));

r.get('/breakdowns', (req, res) => {
  const out = {};
  for (const b of db.prepare('SELECT kind, label, spend, revenue, conv, clicks, impr FROM meta_breakdowns WHERE business_id = ? ORDER BY spend DESC').all(req.business.id)) (out[b.kind] = out[b.kind] || []).push(b);
  res.json({ breakdowns: out });
});

r.post('/sync', requireWritable, wrap(async (req, res) => res.json(await sync(req.business.id))));

r.delete('/', requireOwner, (req, res) => {
  db.prepare('DELETE FROM meta_connections WHERE business_id = ?').run(req.business.id);
  if (req.body && req.body.removeData) { db.prepare("DELETE FROM campaigns WHERE business_id = ? AND source = 'meta'").run(req.business.id); db.prepare('DELETE FROM meta_breakdowns WHERE business_id = ?').run(req.business.id); }
  audit(req.user.id, req.business.id, 'meta_kes', '');
  res.json({ ok: true });
});

// Strateji motorunun kullandığı iç işlemler.
const internals = {
  conn, canPublish, assets: (bid) => assets(conn(bid)), listAudiences: (bid) => listAudiences(conn(bid)),
  post: (bid, path, params) => graphPost(path, params, open(conn(bid).token_enc)),
  account: (bid) => '/act_' + conn(bid).account_id,
  get: (bid, path, params) => graph(path, params, open(conn(bid).token_enc)),
  all: (bid, path, params) => graphAll(path, params, open(conn(bid).token_enc)),
  del: (bid, path) => graphDelete(path, open(conn(bid).token_enc)),
  purchases: (row) => Math.round(pick(row.actions, PURCHASE)),
  makeAudience: (bid, b) => makeAudience(conn(bid), b), canWrite: (bid) => canWrite(conn(bid)), pageVideos: (bid, pageId) => pageVideos(conn(bid), pageId), VIDEO_EVENTS,
  hasScope: (bid, scope) => { const c = conn(bid); return !!c && String(c.scopes || '').split(',').includes(scope); },
};
module.exports = { router: r, sync, syncAll, configured, apply, applyNode, remove, publish, internals, ruleOptions, canWrite: (bid) => canWrite(conn(bid)) };
