// Katalog: Meta ürün kataloğunu panele bağlar; ürünleri ve ürün setlerini yönetir.
//   Otomatik setler : "Çok satanlar" (son 7 günde reklamlardan satın alınan ürünler) ve "Yeni ürünler"
//                     (kataloğa son 30 günde eklenenler). Her eşitlemede Meta'daki set güncellenir.
//   Özel setler     : kullanıcının katalogdan seçtiği ürünler; Meta'da gerçek bir ürün seti olarak oluşturulur.
const express = require('express');
const { db, tx, now, audit } = require('./db');
const { requireBusiness, requireOwner, requireWritable, fail, str } = require('./auth');
const meta = require('./meta');
const M = meta.internals;

const SYNC_EVERY_HOURS = 24, NEW_DAYS = 30, BEST_MAX = 25, NEW_MAX = 50, SET_MAX = 500;
const AUTO = { best: 'Reggie · Çok satanlar (7 gün)', fresh: 'Reggie · Yeni ürünler' };

db.exec(`
CREATE TABLE IF NOT EXISTS cat_products (
  id INTEGER PRIMARY KEY, business_id INTEGER NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  ext_id TEXT NOT NULL, retailer_id TEXT NOT NULL, name TEXT NOT NULL, price REAL NOT NULL DEFAULT 0, sale_price REAL,
  currency TEXT, image TEXT, url TEXT, availability TEXT, brand TEXT, first_seen TEXT, seen_at TEXT NOT NULL, sold7 INTEGER NOT NULL DEFAULT 0,
  UNIQUE (business_id, ext_id));
CREATE TABLE IF NOT EXISTS cat_sets (
  id INTEGER PRIMARY KEY, business_id INTEGER NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  kind TEXT NOT NULL, name TEXT NOT NULL, ext_id TEXT, retailer_ids TEXT NOT NULL DEFAULT '[]', updated_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS cat_catalogs (
  business_id INTEGER NOT NULL REFERENCES businesses(id) ON DELETE CASCADE, catalog_id TEXT NOT NULL, name TEXT NOT NULL,
  sync TEXT, sets TEXT, note TEXT, PRIMARY KEY (business_id, catalog_id));
`);
// Bir işletme birden fazla katalog bağlayabilir; ürünler ve setler kataloğa göre ayrılır. Etkin katalog meta_connections.catalog_id'dir.
for (const t of ['cat_products', 'cat_sets']) if (!db.prepare(`PRAGMA table_info(${t})`).all().some((c) => c.name === 'catalog_id')) db.exec(`ALTER TABLE ${t} ADD COLUMN catalog_id TEXT`);
db.exec(`UPDATE cat_products SET catalog_id = (SELECT catalog_id FROM meta_connections m WHERE m.business_id = cat_products.business_id) WHERE catalog_id IS NULL;
UPDATE cat_sets SET catalog_id = (SELECT catalog_id FROM meta_connections m WHERE m.business_id = cat_sets.business_id) WHERE catalog_id IS NULL;
INSERT OR IGNORE INTO cat_catalogs (business_id, catalog_id, name, sync, sets, note) SELECT business_id, catalog_id, COALESCE(catalog_name, catalog_id), catalog_sync, catalog_sets, catalog_note FROM meta_connections WHERE catalog_id IS NOT NULL;`);

const wrap = (fn) => (req, res, next) => fn(req, res, next).catch(next);
const hoursSince = (iso) => (iso ? (Date.now() - Date.parse(iso)) / 3600000 : Infinity);
// "89,90 TL", "₺1.234,50", "1,234.50 TRY" gibi biçimlerden sayıyı çıkarır.
function money(v) {
  let t = String(v == null ? '' : v).replace(/[^\d.,]/g, '').replace(/^[.,]+|[.,]+$/g, '');
  if (!t) return null;
  const c = t.lastIndexOf(','), d = t.lastIndexOf('.'), last = Math.max(c, d);
  if (last !== -1) {
    const tail = t.length - last - 1, both = c !== -1 && d !== -1;
    // Son ayraçtan sonra tam üç hane varsa ve tek tür ayraç kullanılmışsa binlik ayracıdır ("1.234", "12,500").
    const decimal = both || tail !== 3;
    t = decimal ? t.slice(0, last).replace(/[.,]/g, '') + '.' + t.slice(last + 1) : t.replace(/[.,]/g, '');
  }
  const n = Number(t);
  return Number.isFinite(n) ? n : null;
}
const need = (bid) => {
  const c = M.conn(bid);
  if (!c || !c.account_id) fail(409, 'Önce Meta hesabını bağla.');
  if (!M.hasScope(bid, 'catalog_management')) fail(409, 'Katalog için Meta bağlantısında katalog izni gerekiyor. Entegrasyon ekranından yeniden bağlan.');
  return c;
};
const setRow = (s) => ({ id: s.id, kind: s.kind, name: s.name, ext_id: s.ext_id, count: JSON.parse(s.retailer_ids).length, updated: s.updated_at });

// Bir setin Meta'daki karşılığını oluşturur ya da günceller. Boş set Meta'da tutulmaz.
async function pushSet(bid, c, s, ids) {
  const filter = JSON.stringify({ retailer_id: { is_any: ids } });
  let ext = s.ext_id;
  if (!ids.length) { if (ext) { await M.del(bid, '/' + ext).catch(() => {}); ext = null; } }
  else if (ext) { try { await M.post(bid, '/' + ext, { name: s.name, filter }); } catch (e) { ext = String((await M.post(bid, '/' + c.catalog_id + '/product_sets', { name: s.name, filter })).id); } }
  else ext = String((await M.post(bid, '/' + c.catalog_id + '/product_sets', { name: s.name, filter })).id);
  db.prepare('UPDATE cat_sets SET ext_id = ?, retailer_ids = ?, updated_at = ? WHERE id = ?').run(ext, JSON.stringify(ids), now(), s.id);
}
const autoSet = (bid, kind) => db.prepare('SELECT * FROM cat_sets WHERE business_id = ? AND catalog_id = (SELECT m.catalog_id FROM meta_connections m WHERE m.business_id = cat_sets.business_id) AND kind = ?').get(bid, kind)
  || db.prepare('SELECT * FROM cat_sets WHERE id = ?').get(Number(db.prepare('INSERT INTO cat_sets (business_id, kind, name, updated_at, catalog_id) VALUES (?,?,?,?,?)').run(bid, kind, AUTO[kind], now(), M.conn(bid).catalog_id).lastInsertRowid));

// Ürünleri Meta'dan çeker, satış sayılarını günceller, otomatik setleri yeniler.
async function sync(bid) {
  const c = need(bid);
  if (!c.catalog_id) fail(409, 'Önce bir katalog seç.');
  const notes = [], at = now();
  const rows = await M.all(bid, '/' + c.catalog_id + '/products', { fields: 'id,retailer_id,name,price,sale_price,currency,image_url,url,availability,brand', limit: '250' });
  const first = !db.prepare('SELECT 1 FROM cat_products WHERE business_id = ? AND catalog_id = (SELECT m.catalog_id FROM meta_connections m WHERE m.business_id = cat_products.business_id) LIMIT 1').get(bid);
  tx(() => {
    const known = new Set(db.prepare('SELECT ext_id FROM cat_products WHERE business_id = ? AND catalog_id = (SELECT m.catalog_id FROM meta_connections m WHERE m.business_id = cat_products.business_id)').all(bid).map((x) => x.ext_id));
    const up = db.prepare('UPDATE cat_products SET retailer_id = ?, name = ?, price = ?, sale_price = ?, currency = ?, image = ?, url = ?, availability = ?, brand = ?, seen_at = ? WHERE business_id = ? AND ext_id = ?');
    const ins = db.prepare('INSERT INTO cat_products (retailer_id, name, price, sale_price, currency, image, url, availability, brand, seen_at, business_id, ext_id, first_seen, catalog_id) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)');
    for (const p of rows) {
      const price = money(p.price) || 0, sale = money(p.sale_price), ext = String(p.id);
      const v = [String(p.retailer_id || p.id), String(p.name || '').slice(0, 200), price, sale && sale > 0 && sale < price ? sale : null, p.currency || null, p.image_url || null, p.url || null, p.availability || null, p.brand || null, at, bid, ext];
      // İlk eşitlemede mevcut ürünler "yeni" sayılmaz; sonradan kataloğa eklenenler eklenme anıyla işaretlenir.
      if (known.has(ext)) up.run(...v); else ins.run(...v, first ? null : at, c.catalog_id);
    }
    db.prepare('DELETE FROM cat_products WHERE business_id = ? AND catalog_id = (SELECT m.catalog_id FROM meta_connections m WHERE m.business_id = cat_products.business_id) AND seen_at != ?').run(bid, at);
  });
  // Çok satanlar: son 7 günde reklamlara bağlanan satın almalar, ürün kırılımıyla.
  try {
    const sold = await M.all(bid, M.account(bid) + '/insights', { level: 'account', breakdowns: 'product_id', fields: 'actions', date_preset: 'last_7d', limit: '500' });
    const all = db.prepare('SELECT id, ext_id, retailer_id, name FROM cat_products WHERE business_id = ? AND catalog_id = ?').all(bid, c.catalog_id), norm = (t) => String(t || '').trim().toLocaleLowerCase('tr');
    const byKey = new Map(); for (const p of all) for (const k of [p.retailer_id, p.ext_id, p.name]) if (k && !byKey.has(norm(k))) byKey.set(norm(k), p);
    const count = new Map(), missed = []; let withSales = 0;
    for (const r of sold) {
      const key = String(r.product_id || ''), n = M.purchases(r);
      if (!key || n < 1) continue;
      withSales++;
      // Meta bu alanı çoğunlukla "Ürün adı, ürün kimliği" biçiminde döndürür; tek başına kimlik ya da ad gelirse de eşleştirilir.
      const cut = key.lastIndexOf(','), parts = cut > 0 ? [key, key.slice(cut + 1), key.slice(0, cut)] : [key];
      const p = parts.map((k) => byKey.get(norm(k))).find(Boolean);
      if (p) count.set(p.id, (count.get(p.id) || 0) + n); else if (missed.length < 3) missed.push(key.slice(0, 80));
    }
    // Sonuç boş kalırsa nedeni görünür olsun: veri hiç gelmedi mi, satış yok mu, yoksa ürünlerle eşleşmedi mi?
    if (!count.size) notes.push(!sold.length ? 'Çok satanlar: Meta son 7 gün için ürün bazında veri döndürmedi (ürün kırılımı yalnızca katalog reklamlarında oluşur).'
      : !withSales ? `Çok satanlar: Meta ${sold.length} ürün satırı döndürdü ama hiçbirinde satın alma yok. Örnek satır: ${JSON.stringify(sold[0]).slice(0, 220)}`
        : `Çok satanlar: ${withSales} üründe satış var ama bu katalogdaki ürünlerle eşleşmedi. Örnek ürün kimlikleri: ${missed.join(' | ')}. Satışlar başka bir kataloğun ürünlerine ait olabilir.`);
    tx(() => { db.prepare('UPDATE cat_products SET sold7 = 0 WHERE business_id = ? AND catalog_id = ?').run(bid, c.catalog_id); for (const [id, n] of count) db.prepare('UPDATE cat_products SET sold7 = ? WHERE id = ?').run(n, id); });
  } catch (e) { notes.push('Satış verisi çekilemedi: ' + e.message); }
  // Otomatik setler.
  const best = db.prepare('SELECT retailer_id FROM cat_products WHERE business_id = ? AND catalog_id = (SELECT m.catalog_id FROM meta_connections m WHERE m.business_id = cat_products.business_id) AND sold7 > 0 ORDER BY sold7 DESC, id LIMIT ?').all(bid, BEST_MAX).map((x) => x.retailer_id);
  const fresh = db.prepare('SELECT retailer_id FROM cat_products WHERE business_id = ? AND catalog_id = (SELECT m.catalog_id FROM meta_connections m WHERE m.business_id = cat_products.business_id) AND first_seen > ? ORDER BY first_seen DESC, id DESC LIMIT ?').all(bid, new Date(Date.now() - NEW_DAYS * 86400000).toISOString(), NEW_MAX).map((x) => x.retailer_id);
  for (const [kind, ids] of [['best', best], ['fresh', fresh]]) {
    const s = autoSet(bid, kind), same = JSON.stringify(ids) === s.retailer_ids && (!!s.ext_id === ids.length > 0);
    if (same) continue;
    try { await pushSet(bid, c, s, ids); } catch (e) { notes.push(AUTO[kind] + ' güncellenemedi: ' + e.message); }
  }
  // Meta'daki diğer setler (salt okunur gösterim için).
  let others = [];
  try { others = (await M.all(bid, '/' + c.catalog_id + '/product_sets', { fields: 'id,name,product_count', limit: '100' })).map((x) => ({ id: String(x.id), name: x.name || String(x.id), count: Number(x.product_count) || 0 })); }
  catch (e) { notes.push('Meta setleri okunamadı: ' + e.message); }
  db.prepare('UPDATE meta_connections SET catalog_sync = ?, catalog_sets = ?, catalog_note = ? WHERE business_id = ?').run(now(), JSON.stringify(others), notes.join(' ') || null, bid);
  db.prepare('UPDATE cat_catalogs SET sync = ?, sets = ?, note = ? WHERE business_id = ? AND catalog_id = ?').run(now(), JSON.stringify(others), notes.join(' ') || null, bid, c.catalog_id);
  await require('./design').refreshSets(bid, c.catalog_id).catch(() => {});   // tasarımlı katalogların setleri de yenilenir
  return { products: rows.length, notes };
}

function overview(bid) {
  const c = M.conn(bid), linked = !!(c && c.account_id);
  if (!linked) return { linked: false };
  const ours = db.prepare('SELECT * FROM cat_sets WHERE business_id = ? AND catalog_id = (SELECT m.catalog_id FROM meta_connections m WHERE m.business_id = cat_sets.business_id) ORDER BY id').all(bid), mine = new Set(ours.map((s) => s.ext_id).filter(Boolean));
  return { linked, canCatalog: M.hasScope(bid, 'catalog_management'), catalog: c.catalog_id ? { id: c.catalog_id, name: c.catalog_name || c.catalog_id } : null, lastSync: c.catalog_sync, note: c.catalog_note,
    products: db.prepare('SELECT COUNT(*) n FROM cat_products WHERE business_id = ? AND catalog_id = (SELECT m.catalog_id FROM meta_connections m WHERE m.business_id = cat_products.business_id)').get(bid).n,
    connected: db.prepare('SELECT catalog_id id, name FROM cat_catalogs WHERE business_id = ? ORDER BY rowid').all(bid),
    sets: ours.map(setRow), metaSets: JSON.parse(c.catalog_sets || '[]').filter((s) => !mine.has(s.id)) };
}

// Etkin kataloğu değiştirir; katalog ilk kez bağlanıyorsa kaydını açar.
function activate(bid, id, name) {
  tx(() => {
    db.prepare('INSERT OR IGNORE INTO cat_catalogs (business_id, catalog_id, name) VALUES (?,?,?)').run(bid, id, name || id);
    const k = db.prepare('SELECT * FROM cat_catalogs WHERE business_id = ? AND catalog_id = ?').get(bid, id);
    db.prepare('UPDATE meta_connections SET catalog_id = ?, catalog_name = ?, catalog_sync = ?, catalog_sets = ?, catalog_note = ? WHERE business_id = ?').run(k.catalog_id, k.name, k.sync, k.sets, k.note, bid);
  });
}

const r = express.Router();
r.use(requireBusiness);

r.get('/', wrap(async (req, res) => {
  const out = overview(req.business.id);
  if (out.linked && out.canCatalog && req.query.options === '1') { try { out.catalogs = (await M.assets(req.business.id)).catalogs.map((k) => ({ id: k.id, name: k.name, count: k.count })); } catch (e) { out.catalogsError = e.message; } }
  res.json(out);
}));

r.post('/select', requireOwner, requireWritable, wrap(async (req, res) => {
  const bid = req.business.id; need(bid);
  const k = (await M.assets(bid)).catalogs.find((x) => x.id === String(req.body.catalog_id)) || fail(400, 'Katalog bulunamadı.');
  if (db.prepare('SELECT COUNT(*) n FROM cat_catalogs WHERE business_id = ?').get(bid).n >= 10 && !db.prepare('SELECT 1 FROM cat_catalogs WHERE business_id = ? AND catalog_id = ?').get(bid, k.id)) fail(409, 'En fazla 10 katalog bağlanabilir.');
  activate(bid, k.id, k.name);
  audit(req.user.id, bid, 'katalog_sec', k.name);
  const out = await sync(bid);
  res.json({ ok: true, ...out });
}));

r.post('/switch', requireWritable, (req, res) => {
  const bid = req.business.id, k = db.prepare('SELECT * FROM cat_catalogs WHERE business_id = ? AND catalog_id = ?').get(bid, String(req.body.catalog_id)) || fail(404, 'Bu katalog bağlı değil.');
  activate(bid, k.catalog_id, k.name);
  res.json({ ok: true });
});
// Kataloğu panelden kaldırır: ürün ve set kayıtları silinir, Meta'daki katalog ve setlere dokunulmaz.
r.delete('/catalogs/:id', requireOwner, requireWritable, (req, res) => {
  const bid = req.business.id, k = db.prepare('SELECT * FROM cat_catalogs WHERE business_id = ? AND catalog_id = ?').get(bid, String(req.params.id)) || fail(404, 'Bu katalog bağlı değil.');
  tx(() => {
    for (const t of ['cat_products', 'cat_sets']) db.prepare(`DELETE FROM ${t} WHERE business_id = ? AND catalog_id = ?`).run(bid, k.catalog_id);
    db.prepare('DELETE FROM cat_catalogs WHERE business_id = ? AND catalog_id = ?').run(bid, k.catalog_id);
    if (M.conn(bid).catalog_id === k.catalog_id) db.prepare('UPDATE meta_connections SET catalog_id = NULL, catalog_name = NULL, catalog_sync = NULL, catalog_sets = NULL, catalog_note = NULL WHERE business_id = ?').run(bid);
  });
  const next = db.prepare('SELECT * FROM cat_catalogs WHERE business_id = ? ORDER BY rowid LIMIT 1').get(bid);
  if (next && !M.conn(bid).catalog_id) activate(bid, next.catalog_id, next.name);
  audit(req.user.id, bid, 'katalog_kaldir', k.name);
  res.json({ ok: true });
});

r.post('/sync', requireWritable, wrap(async (req, res) => res.json({ ok: true, ...(await sync(req.business.id)) })));

r.get('/products', (req, res) => {
  const bid = req.business.id, q = str(req.query.q, 60), page = Math.max(0, Math.round(Number(req.query.page) || 0)), size = 60;
  const set = req.query.set ? db.prepare('SELECT retailer_ids FROM cat_sets WHERE id = ? AND business_id = ?').get(Number(req.query.set), bid) : null;
  const only = set ? JSON.parse(set.retailer_ids) : null, flag = req.query.only;
  const where = ['business_id = ?', 'catalog_id = (SELECT m.catalog_id FROM meta_connections m WHERE m.business_id = cat_products.business_id)'].concat(q ? ['(name LIKE ? OR retailer_id LIKE ?)'] : [], only ? ['retailer_id IN (' + only.map(() => '?').join(',') + ')'] : [], flag === 'new' ? ['first_seen > ?'] : [], flag === 'best' ? ['sold7 > 0'] : []);
  const args = [bid].concat(q ? ['%' + q + '%', '%' + q + '%'] : [], only || [], flag === 'new' ? [new Date(Date.now() - NEW_DAYS * 86400000).toISOString()] : []);
  if (only && !only.length) return res.json({ products: [], total: 0, page, size });
  const total = db.prepare('SELECT COUNT(*) n FROM cat_products WHERE ' + where.join(' AND ')).get(...args).n;
  const rows = db.prepare('SELECT id, retailer_id, name, price, sale_price, image, url, availability, sold7, first_seen FROM cat_products WHERE ' + where.join(' AND ') + ' ORDER BY sold7 DESC, name LIMIT ? OFFSET ?').all(...args, size, page * size);
  const cut = new Date(Date.now() - NEW_DAYS * 86400000).toISOString();
  res.json({ total, page, size, products: rows.map((p) => ({ ...p, in_stock: !p.availability || /in stock|available/i.test(p.availability), fresh: !!p.first_seen && p.first_seen > cut, first_seen: undefined })) });
});

// Özel set: seçilen ürünlerden Meta'da gerçek bir ürün seti.
const pickIds = (bid, list) => {
  const want = [...new Set((Array.isArray(list) ? list : []).map(String))].slice(0, SET_MAX);
  if (!want.length) fail(400, 'Sete en az bir ürün ekle.');
  const have = new Set(db.prepare('SELECT retailer_id FROM cat_products WHERE business_id = ? AND catalog_id = (SELECT m.catalog_id FROM meta_connections m WHERE m.business_id = cat_products.business_id)').all(bid).map((x) => x.retailer_id));
  const ids = want.filter((x) => have.has(x));
  if (!ids.length) fail(400, 'Seçilen ürünler katalogda bulunamadı.');
  return ids;
};
r.post('/sets', requireOwner, requireWritable, wrap(async (req, res) => {
  const bid = req.business.id, c = need(bid);
  if (!c.catalog_id) fail(409, 'Önce bir katalog seç.');
  const name = str(req.body.name, 80) || fail(400, 'Sete bir isim ver.'), ids = pickIds(bid, req.body.retailer_ids);
  if (db.prepare("SELECT COUNT(*) n FROM cat_sets WHERE business_id = ? AND catalog_id = (SELECT m.catalog_id FROM meta_connections m WHERE m.business_id = cat_sets.business_id) AND kind = 'custom'").get(bid).n >= 50) fail(409, 'En fazla 50 özel set oluşturulabilir.');
  const id = Number(db.prepare("INSERT INTO cat_sets (business_id, kind, name, updated_at, catalog_id) VALUES (?, 'custom', ?, ?, ?)").run(bid, name, now(), c.catalog_id).lastInsertRowid), s = db.prepare('SELECT * FROM cat_sets WHERE id = ?').get(id);
  try { await pushSet(bid, c, s, ids); } catch (e) { db.prepare('DELETE FROM cat_sets WHERE id = ?').run(id); throw e; }
  audit(req.user.id, bid, 'katalog_set', name);
  res.json({ ok: true, set: setRow(db.prepare('SELECT * FROM cat_sets WHERE id = ?').get(id)) });
}));
r.put('/sets/:id', requireOwner, requireWritable, wrap(async (req, res) => {
  const bid = req.business.id, c = need(bid), s = db.prepare("SELECT * FROM cat_sets WHERE id = ? AND business_id = ? AND kind = 'custom'").get(Number(req.params.id), bid) || fail(404, 'Set bulunamadı.');
  if (req.body.name !== undefined) s.name = str(req.body.name, 80) || fail(400, 'Set adı boş olamaz.');
  const ids = req.body.retailer_ids === undefined ? JSON.parse(s.retailer_ids) : pickIds(bid, req.body.retailer_ids);
  await pushSet(bid, c, s, ids);
  db.prepare('UPDATE cat_sets SET name = ? WHERE id = ?').run(s.name, s.id);
  res.json({ ok: true });
}));
r.delete('/sets/:id', requireOwner, requireWritable, wrap(async (req, res) => {
  const bid = req.business.id, s = db.prepare("SELECT * FROM cat_sets WHERE id = ? AND business_id = ? AND kind = 'custom'").get(Number(req.params.id), bid) || fail(404, 'Set bulunamadı.');
  need(bid);
  if (s.ext_id) await M.del(bid, '/' + s.ext_id);
  db.prepare('DELETE FROM cat_sets WHERE id = ?').run(s.id);
  res.json({ ok: true });
}));

// Günlük iş: kataloğu bağlı işletmelerde ürünleri ve otomatik setleri yeniler.
async function syncAll(isLocked) {
  let n = 0;
  for (const k of db.prepare('SELECT business_id, catalog_id, name, sync FROM cat_catalogs').all()) {
    if (hoursSince(k.sync) < SYNC_EVERY_HOURS || isLocked(k.business_id)) continue;
    const was = M.conn(k.business_id);
    if (!was || !was.catalog_id) continue;
    try { activate(k.business_id, k.catalog_id, k.name); await sync(k.business_id); n++; }
    catch (e) { console.error('[katalog] işletme ' + k.business_id + ': ' + e.message); db.prepare('UPDATE cat_catalogs SET sync = ?, note = ? WHERE business_id = ? AND catalog_id = ?').run(now(), 'Son güncelleme başarısız: ' + String(e.message).slice(0, 200), k.business_id, k.catalog_id); }
    finally { const back = db.prepare('SELECT name FROM cat_catalogs WHERE business_id = ? AND catalog_id = ?').get(k.business_id, was.catalog_id); if (back) activate(k.business_id, was.catalog_id, back.name); }
  }
  return n;
}

module.exports = { router: r, sync, syncAll, money };
