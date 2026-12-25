// Ürün tasarımı: katalog ürünlerinin görseline çerçeve, fiyat etiketi ve logo basar; sonucu Meta'ya
// ayrı bir "tasarımlı katalog" olarak sunar. Meta bu kataloğu panelin verdiği besleme adresinden her gün yeniden okur,
// yani fiyat ya da ürün değiştiğinde görseller kendiliğinden güncellenir.
const path = require('path');
const fs = require('fs');
const os = require('os');
const crypto = require('crypto');
const express = require('express');

// Yazı tipleri depoyla birlikte gelir (sunucuda kurulu yazı tipine güvenilmez). sharp yüklenmeden önce tanıtılmalı.
const FONT_DIR = path.join(__dirname, '..', 'node_modules', '@expo-google-fonts');
const DATA_DIR = path.dirname(process.env.DB_FILE && process.env.DB_FILE !== ':memory:' ? process.env.DB_FILE : path.join(os.tmpdir(), 'reggie-ads', 'x'));
const CACHE_DIR = path.join(DATA_DIR, 'tasarim');
fs.mkdirSync(path.join(CACHE_DIR, 'fc'), { recursive: true });
const FC = path.join(CACHE_DIR, 'fonts.conf');
fs.writeFileSync(FC, `<?xml version="1.0"?><!DOCTYPE fontconfig SYSTEM "fonts.dtd"><fontconfig><dir>${FONT_DIR}</dir><cachedir>${path.join(CACHE_DIR, 'fc')}</cachedir></fontconfig>`);
process.env.FONTCONFIG_FILE = FC;
const sharp = require('sharp');

const { db, now, token, audit } = require('./db');
const { requireBusiness, requireOwner, requireWritable, fail, str } = require('./auth');
const { safeUrl } = require('./seo');
const meta = require('./meta');
const M = meta.internals;

db.exec(`
CREATE TABLE IF NOT EXISTS design_logos (business_id INTEGER PRIMARY KEY REFERENCES businesses(id) ON DELETE CASCADE, data BLOB NOT NULL, updated_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS design_images (id INTEGER PRIMARY KEY, business_id INTEGER NOT NULL REFERENCES businesses(id) ON DELETE CASCADE, name TEXT NOT NULL, data BLOB NOT NULL, updated_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS design_templates (
  id INTEGER PRIMARY KEY, business_id INTEGER NOT NULL REFERENCES businesses(id) ON DELETE CASCADE, name TEXT NOT NULL, spec TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS designs (
  id INTEGER PRIMARY KEY, business_id INTEGER NOT NULL REFERENCES businesses(id) ON DELETE CASCADE, name TEXT NOT NULL, token TEXT NOT NULL UNIQUE,
  catalog_id TEXT NOT NULL, set_id INTEGER, template TEXT NOT NULL, ext_catalog TEXT, ext_feed TEXT, note TEXT, created_at TEXT NOT NULL);
`);
if (!db.prepare('PRAGMA table_info(designs)').all().some((c) => c.name === 'ext_set')) db.exec('ALTER TABLE designs ADD COLUMN ext_set TEXT');

// ---- Hazır şablonlar. Tuval 1080 × 1080. Katmanlar sırayla çizilir. ----
// Metinlerde kullanılabilen alanlar: {{name}} {{price}} {{sale_price}} {{old_price}} {{discount}} {{brand}}
// when: 'sale' yalnızca indirimli üründe, 'nosale' yalnızca indirimsiz üründe çizilir.
const INK = '#1B1340', VIOLET = '#5B3DF5', LEMON = '#FFE45C', PEACH = '#FFB088', RED = '#E5383B';
const BUILTIN = [
  { id: 'b1', name: 'Sade fiyat etiketi', spec: { bg: '#FFFFFF', layers: [
    { t: 'product', x: 0, y: 0, w: 1080, h: 1080, fit: 'cover' },
    { t: 'rect', x: 40, y: 880, w: 1000, h: 160, fill: '#FFFFFF', r: 44, o: 0.96 },
    { t: 'text', x: 80, y: 912, w: 560, text: '{{name}}', size: 38, weight: 600, color: INK, lines: 2 },
    { t: 'text', x: 660, y: 918, w: 340, text: '{{sale_price}}', size: 62, weight: 800, color: VIOLET, align: 'right' },
    { t: 'text', x: 660, y: 986, w: 340, text: '{{old_price}}', size: 30, weight: 500, color: '#8A84A6', align: 'right', strike: true, when: 'sale' },
    { t: 'logo', x: 40, y: 40, w: 220, h: 110 } ] } },
  { id: 'b2', name: 'İndirim rozeti', spec: { bg: '#FFFFFF', layers: [
    { t: 'product', x: 0, y: 0, w: 1080, h: 1080, fit: 'cover' },
    { t: 'rect', x: 780, y: 40, w: 260, h: 260, fill: RED, r: 130, when: 'sale' },
    { t: 'text', x: 780, y: 96, w: 260, text: '{{discount}}', size: 92, weight: 800, color: '#FFFFFF', align: 'center', when: 'sale' },
    { t: 'text', x: 780, y: 206, w: 260, text: 'İNDİRİM', size: 34, weight: 700, color: '#FFFFFF', align: 'center', when: 'sale' },
    { t: 'rect', x: 0, y: 900, w: 1080, h: 180, fill: INK },
    { t: 'text', x: 50, y: 934, w: 620, text: '{{name}}', size: 40, weight: 600, color: '#FFFFFF', lines: 2 },
    { t: 'text', x: 690, y: 928, w: 340, text: '{{sale_price}}', size: 66, weight: 800, color: LEMON, align: 'right' },
    { t: 'text', x: 690, y: 1004, w: 340, text: '{{old_price}}', size: 30, weight: 500, color: '#C9C4E0', align: 'right', strike: true, when: 'sale' },
    { t: 'logo', x: 40, y: 40, w: 220, h: 110 } ] } },
  { id: 'b3', name: 'Renkli çerçeve', spec: { bg: VIOLET, layers: [
    { t: 'product', x: 60, y: 60, w: 960, h: 780, fit: 'cover', r: 56 },
    { t: 'text', x: 70, y: 872, w: 600, text: '{{name}}', size: 44, weight: 700, color: '#FFFFFF', lines: 2 },
    { t: 'rect', x: 700, y: 868, w: 320, h: 150, fill: LEMON, r: 40 },
    { t: 'text', x: 700, y: 886, w: 320, text: '{{sale_price}}', size: 64, weight: 800, color: INK, align: 'center' },
    { t: 'text', x: 700, y: 962, w: 320, text: '{{old_price}}', size: 30, weight: 600, color: '#5A5380', align: 'center', strike: true, when: 'sale' },
    { t: 'logo', x: 90, y: 90, w: 200, h: 100 } ] } },
  { id: 'b4', name: 'Yan şerit', spec: { bg: '#FFFFFF', layers: [
    { t: 'product', x: 300, y: 0, w: 780, h: 1080, fit: 'cover' },
    { t: 'rect', x: 0, y: 0, w: 300, h: 1080, fill: PEACH },
    { t: 'logo', x: 40, y: 50, w: 220, h: 130 },
    { t: 'text', x: 30, y: 400, w: 240, text: '{{name}}', size: 36, weight: 700, color: INK, align: 'center', lines: 4 },
    { t: 'text', x: 20, y: 760, w: 260, text: '{{sale_price}}', size: 60, weight: 800, color: INK, align: 'center' },
    { t: 'text', x: 20, y: 836, w: 260, text: '{{old_price}}', size: 30, weight: 600, color: '#7A4A2E', align: 'center', strike: true, when: 'sale' },
    { t: 'rect', x: 40, y: 900, w: 220, h: 80, fill: INK, r: 40, when: 'sale' },
    { t: 'text', x: 40, y: 918, w: 220, text: '{{discount}} indirim', size: 30, weight: 700, color: '#FFFFFF', align: 'center', when: 'sale' } ] } },
  { id: 'b5', name: 'Yeni sezon', spec: { bg: '#FFFFFF', layers: [
    { t: 'product', x: 0, y: 150, w: 1080, h: 930, fit: 'cover' },
    { t: 'rect', x: 0, y: 0, w: 1080, h: 150, fill: INK },
    { t: 'text', x: 50, y: 42, w: 700, text: 'YENİ SEZON', size: 60, weight: 800, color: LEMON },
    { t: 'logo', x: 820, y: 25, w: 220, h: 100 },
    { t: 'rect', x: 40, y: 900, w: 420, h: 140, fill: LEMON, r: 40 },
    { t: 'text', x: 40, y: 920, w: 420, text: '{{sale_price}}', size: 68, weight: 800, color: INK, align: 'center' },
    { t: 'text', x: 40, y: 998, w: 420, text: '{{old_price}}', size: 28, weight: 600, color: '#5A5380', align: 'center', strike: true, when: 'sale' } ] } },
];

// ---- Çizim ----
const xml = (t) => String(t).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[c]));
const tl = (n) => (Math.round(n * 100) % 100 === 0 ? Math.round(n).toLocaleString('tr-TR') : n.toLocaleString('tr-TR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })) + ' ₺';
const num = (v, lo, hi, d) => { const n = Number(v); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d; };
const color = (v, d) => (/^#[0-9a-fA-F]{6}$/.test(String(v)) ? String(v) : d);
function fields(p) {
  const sale = p.sale_price && p.sale_price < p.price;
  return { name: p.name || '', brand: p.brand || '', price: tl(p.price || 0), sale_price: tl(sale ? p.sale_price : p.price || 0), old_price: sale ? tl(p.price) : '', discount: sale ? '%' + Math.round((1 - p.sale_price / p.price) * 100) : '', sale };
}
// SVG'de kendiliğinden satır kaydırma yok: genişlik, yazı boyutundan yaklaşık hesaplanıp sözcükler satırlara bölünür.
function wrap(text, width, size, weight, maxLines) {
  const per = size * (weight >= 700 ? 0.6 : 0.55), cap = Math.max(4, Math.floor(width / per)), words = String(text).split(/\s+/).filter(Boolean), lines = [];
  let cur = '';
  for (const w of words) {
    if (!cur) cur = w; else if ((cur + ' ' + w).length <= cap) cur += ' ' + w; else { lines.push(cur); cur = w; }
  }
  if (cur) lines.push(cur);
  const out = lines.slice(0, maxLines).map((l) => (l.length > cap ? l.slice(0, cap - 1) + '…' : l));
  if (lines.length > maxLines && out.length) out[out.length - 1] = out[out.length - 1].replace(/.{0,2}$/, '…');
  return out;
}
// Şablonu doğrular ve yalnızca bilinen alanları bırakır (kullanıcı şablonları da buradan geçer).
function clean(spec) {
  const layers = (Array.isArray(spec && spec.layers) ? spec.layers : []).slice(0, 40).map((l) => {
    const b = { t: l.t, x: num(l.x, -1080, 2160, 0), y: num(l.y, -1080, 2160, 0), w: num(l.w, 1, 2160, 100), h: num(l.h, 1, 2160, 100), when: ['sale', 'nosale'].includes(l.when) ? l.when : undefined };
    if (l.t === 'product') return { ...b, fit: l.fit === 'contain' ? 'contain' : 'cover', r: num(l.r, 0, 540, 0) };
    if (l.t === 'rect') return { ...b, fill: color(l.fill, '#FFFFFF'), r: num(l.r, 0, 540, 0), o: num(l.o, 0, 1, 1) };
    if (l.t === 'logo') return b;
    if (l.t === 'image') return Number.isInteger(Number(l.img)) && Number(l.img) > 0 ? { ...b, img: Number(l.img), o: num(l.o, 0, 1, 1) } : null;
    if (l.t === 'text') return { ...b, h: undefined, text: String(l.text || '').slice(0, 200), size: num(l.size, 10, 300, 40), weight: [400, 500, 600, 700, 800].includes(Number(l.weight)) ? Number(l.weight) : 600,
      font: l.font === 'DM Sans' ? 'DM Sans' : 'Outfit', color: color(l.color, INK), align: ['center', 'right'].includes(l.align) ? l.align : 'left', lines: num(l.lines, 1, 8, 1), strike: !!l.strike };
    return null;
  }).filter(Boolean);
  return { bg: color(spec && spec.bg, '#FFFFFF'), layers };
}
async function fetchImage(url) {
  const u = await safeUrl(url);
  const res = await fetch(u.href, { redirect: 'follow', signal: AbortSignal.timeout(12000), headers: { 'user-agent': 'ReggieADS-Tasarim/1.0' } });
  if (!res.ok) throw new Error('Ürün görseli indirilemedi (' + res.status + ').');
  await safeUrl(res.url);                                     // yönlendirme iç ağa düşmüş olmasın
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length > 12 * 1024 * 1024) throw new Error('Ürün görseli çok büyük.');
  return buf;
}
// bid verilirse şablondaki ek görseller (ikinci logo, rozet, çerçeve) o işletmenin kitaplığından okunur.
async function render(specIn, product, logo, size = 1080, bid = 0) {
  const spec = clean(specIn), f = fields(product), parts = [], defs = [];
  let src = null;
  if (product.image && spec.layers.some((l) => l.t === 'product')) { try { src = await fetchImage(product.image); } catch { src = null; } }
  let n = 0;
  for (const l of spec.layers) {
    if ((l.when === 'sale' && !f.sale) || (l.when === 'nosale' && f.sale)) continue;
    if (l.t === 'rect') parts.push(`<rect x="${l.x}" y="${l.y}" width="${l.w}" height="${l.h}" rx="${l.r}" fill="${l.fill}" fill-opacity="${l.o}"/>`);
    else if (l.t === 'product') {
      const id = 'c' + (++n);
      defs.push(`<clipPath id="${id}"><rect x="${l.x}" y="${l.y}" width="${l.w}" height="${l.h}" rx="${l.r}"/></clipPath>`);
      if (src) {
        const img = await sharp(src).rotate().resize(Math.round(l.w), Math.round(l.h), { fit: l.fit, background: '#FFFFFF' }).flatten({ background: '#FFFFFF' }).jpeg({ quality: 90 }).toBuffer();
        parts.push(`<image x="${l.x}" y="${l.y}" width="${l.w}" height="${l.h}" clip-path="url(#${id})" href="data:image/jpeg;base64,${img.toString('base64')}"/>`);
      } else parts.push(`<rect x="${l.x}" y="${l.y}" width="${l.w}" height="${l.h}" rx="${l.r}" fill="#ECE8FB"/>`);
    } else if (l.t === 'logo' || l.t === 'image') {
      const raw = l.t === 'logo' ? logo : (bid && imageOf(bid, l.img) || {}).data;
      if (!raw) continue;
      const img = await sharp(raw).resize(Math.round(l.w), Math.round(l.h), { fit: 'inside' }).png().toBuffer({ resolveWithObject: true });
      parts.push(`<image x="${l.x + (l.w - img.info.width) / 2}" y="${l.y + (l.h - img.info.height) / 2}" width="${img.info.width}" height="${img.info.height}"${l.t === 'image' && l.o < 1 ? ` opacity="${l.o}"` : ''} href="data:image/png;base64,${img.data.toString('base64')}"/>`);
    } else {
      const text = l.text.replace(/\{\{(\w+)\}\}/g, (m, k) => (typeof f[k] === 'string' ? f[k] : '')).trim();
      if (!text) continue;
      const per = l.weight >= 700 ? 0.6 : 0.55, size = l.lines === 1 && text.length * l.size * per > l.w ? Math.max(12, Math.floor(l.w / (text.length * per))) : l.size;
      const lines = l.lines === 1 ? [text] : wrap(text, l.w, size, l.weight, l.lines), anchor = { left: 'start', center: 'middle', right: 'end' }[l.align], ax = l.align === 'left' ? l.x : l.align === 'center' ? l.x + l.w / 2 : l.x + l.w;
      lines.forEach((line, i) => parts.push(`<text x="${ax}" y="${l.y + l.size * 0.82 + i * size * 1.18}" font-family="${l.font}" font-weight="${l.weight}" font-size="${size}" fill="${l.color}" text-anchor="${anchor}"${l.strike ? ' text-decoration="line-through"' : ''}>${xml(line)}</text>`));
    }
  }
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1080" height="1080" viewBox="0 0 1080 1080"><defs>${defs.join('')}</defs><rect width="1080" height="1080" fill="${spec.bg}"/>${parts.join('')}</svg>`;
  let out = sharp(Buffer.from(svg));
  if (size !== 1080) out = out.resize(size, size);
  return out.jpeg({ quality: 88 }).toBuffer();
}

// ---- Veri yardımcıları ----
const imageOf = (bid, id) => { const r = db.prepare('SELECT data, updated_at FROM design_images WHERE id = ? AND business_id = ?').get(Number(id), bid); return r ? { data: Buffer.from(r.data), at: r.updated_at } : null; };
// Şablonun kullandığı ek görsellerin sürüm damgası; ek görsel yoksa boştur (eski adresler değişmesin diye).
const stampOf = (bid, spec) => ((spec && spec.layers) || []).filter((l) => l.t === 'image').map((l) => l.img + ':' + ((db.prepare('SELECT updated_at FROM design_images WHERE id = ? AND business_id = ?').get(Number(l.img), bid) || {}).updated_at || '')).join(',');
const logoOf = (bid) => { const r = db.prepare('SELECT data, updated_at FROM design_logos WHERE business_id = ?').get(bid); return r ? { data: Buffer.from(r.data), at: r.updated_at } : null; };
function templateOf(bid, id) {
  const b = BUILTIN.find((t) => t.id === String(id));
  if (b) return { id: b.id, name: b.name, spec: b.spec, at: '1' };
  const m = /^u(\d+)$/.exec(String(id)), r = m && db.prepare('SELECT * FROM design_templates WHERE id = ? AND business_id = ?').get(Number(m[1]), bid);
  return r ? { id: 'u' + r.id, name: r.name, spec: JSON.parse(r.spec), at: r.updated_at } : null;
}
const PCOLS = 'id, retailer_id, name, price, sale_price, image, url, availability, brand, currency';
function productsOf(d) {
  if (!d.set_id) return db.prepare(`SELECT ${PCOLS} FROM cat_products WHERE business_id = ? AND catalog_id = ? ORDER BY id`).all(d.business_id, d.catalog_id);
  const s = db.prepare('SELECT retailer_ids FROM cat_sets WHERE id = ? AND business_id = ?').get(d.set_id, d.business_id), ids = s ? JSON.parse(s.retailer_ids) : [];
  if (!ids.length) return [];
  return db.prepare(`SELECT ${PCOLS} FROM cat_products WHERE business_id = ? AND catalog_id = ? AND retailer_id IN (${ids.map(() => '?').join(',')}) ORDER BY id`).all(d.business_id, d.catalog_id, ...ids);
}
// Görselin sürümü: şablon, logo ya da ürünün görünen bilgisi değişince adres değişir, Meta görseli yeniden indirir.
const version = (tpl, logo, p, stamp) => crypto.createHash('sha1').update([tpl.id, tpl.at, JSON.stringify(tpl.spec), logo ? logo.at : '', p.name, p.price, p.sale_price, p.image, p.brand].concat(stamp ? [stamp] : []).join('|')).digest('hex').slice(0, 12);
const base = () => (process.env.APP_URL || '').replace(/\/$/, '');
async function imageFor(d, p) {
  const tpl = templateOf(d.business_id, d.template) || templateOf(d.business_id, 'b1'), logo = logoOf(d.business_id), v = version(tpl, logo, p, stampOf(d.business_id, tpl.spec));
  const dir = path.join(CACHE_DIR, String(d.id)), file = path.join(dir, p.id + '-' + v + '.jpg');
  if (fs.existsSync(file)) return fs.promises.readFile(file);
  const buf = await render(tpl.spec, p, logo && logo.data, 1080, d.business_id);
  await fs.promises.mkdir(dir, { recursive: true });
  for (const old of (await fs.promises.readdir(dir)).filter((x) => x.startsWith(p.id + '-'))) await fs.promises.unlink(path.join(dir, old)).catch(() => {});
  await fs.promises.writeFile(file, buf);
  return buf;
}

// ---- Herkese açık uçlar: Meta'nın beslemeyi ve görselleri okuduğu adresler. Tahmin edilemez anahtar adresin içindedir. ----
const pub = express.Router();
const wrap2 = (fn) => (req, res, next) => fn(req, res, next).catch(next);
const csv = (v) => '"' + String(v == null ? '' : v).replace(/"/g, '""').replace(/[\r\n]+/g, ' ') + '"';
pub.get('/:token/feed.csv', (req, res) => {
  const d = db.prepare('SELECT * FROM designs WHERE token = ?').get(String(req.params.token));
  if (!d) return res.status(404).type('text/plain').send('Bulunamadı');
  const tpl = templateOf(d.business_id, d.template) || templateOf(d.business_id, 'b1'), logo = logoOf(d.business_id), stamp = stampOf(d.business_id, tpl.spec);
  const rows = [['id', 'title', 'description', 'availability', 'condition', 'price', 'sale_price', 'link', 'image_link', 'brand'].join(',')];
  for (const p of productsOf(d)) {
    if (!p.url) continue;                                     // Meta bağlantısız ürünü kabul etmez
    const cur = p.currency || 'TRY', sale = p.sale_price && p.sale_price < p.price;
    rows.push([p.retailer_id, p.name, p.name, /in stock|available/i.test(p.availability || 'in stock') ? 'in stock' : 'out of stock', 'new', p.price.toFixed(2) + ' ' + cur, sale ? p.sale_price.toFixed(2) + ' ' + cur : '',
      p.url, `${base()}/d/${d.token}/${p.id}.jpg?v=${version(tpl, logo, p, stamp)}`, p.brand || d.name].map(csv).join(','));
  }
  res.setHeader('Cache-Control', 'no-store');
  res.type('text/csv; charset=utf-8').send(rows.join('\n') + '\n');
});
pub.get('/:token/:pid.jpg', wrap2(async (req, res) => {
  const d = db.prepare('SELECT * FROM designs WHERE token = ?').get(String(req.params.token));
  const p = d && db.prepare(`SELECT ${PCOLS} FROM cat_products WHERE id = ? AND business_id = ? AND catalog_id = ?`).get(Number(req.params.pid), d.business_id, d.catalog_id);
  if (!p) return res.status(404).type('text/plain').send('Bulunamadı');
  const buf = await imageFor(d, p);
  res.setHeader('Cache-Control', 'public, max-age=86400');
  res.type('image/jpeg').send(buf);
}));

// Tasarımlı kataloğun içindeki bütün ürünleri kapsayan ürün seti: katalog reklamı bir sete bağlanmak zorundadır.
// Ürün listesi değiştikçe (örneğin Çok satanlar her gün yenilenir) set de güncellenir.
async function pushAllSet(bid, d) {
  if (!d.ext_catalog) return;
  const ids = productsOf(d).filter((p) => p.url).map((p) => p.retailer_id).slice(0, 5000);
  if (!ids.length) return;
  const filter = JSON.stringify({ retailer_id: { is_any: ids } });
  if (d.ext_set) { try { await M.post(bid, '/' + d.ext_set, { filter }); return; } catch { /* set silinmişse yeniden oluşturulur */ } }
  const made = await M.post(bid, '/' + d.ext_catalog + '/product_sets', { name: 'Tüm ürünler', filter });
  if (made.id) db.prepare('UPDATE designs SET ext_set = ?, note = NULL WHERE id = ?').run(String(made.id), d.id);
}
const WAITING = 'Meta ürünleri işliyor. Ürün seti hazır olunca "Reklam oluştur" düğmesi kendiliğinden çıkar; genelde birkaç dakika sürer.';
// Seti henüz oluşmamış tasarımlar için, ekran her açıldığında (en çok iki dakikada bir) yeniden denenir.
const lastTry = new Map();
async function retrySets(bid, catalogId) {
  for (const d of db.prepare('SELECT * FROM designs WHERE business_id = ? AND catalog_id = ? AND ext_catalog IS NOT NULL AND ext_set IS NULL').all(bid, catalogId)) {
    if (Date.now() - (lastTry.get(d.id) || 0) < 120000) continue;
    lastTry.set(d.id, Date.now());
    try { await pushAllSet(bid, d); } catch (e) { db.prepare('UPDATE designs SET note = ? WHERE id = ?').run(/boş|empty/i.test(e.message) ? WAITING : 'Ürün seti oluşturulamadı: ' + String(e.message).slice(0, 200), d.id); }
  }
}
// Katalog eşitlemesinden sonra çağrılır: o kataloğa bağlı tasarımların setlerini yeniler.
async function refreshSets(bid, catalogId) {
  for (const d of db.prepare('SELECT * FROM designs WHERE business_id = ? AND catalog_id = ?').all(bid, catalogId)) { try { await pushAllSet(bid, d); } catch (e) { console.error('[tasarim] set ' + d.id + ': ' + e.message); } }
}

// ---- Panel uçları ----
const r = express.Router();
r.use(requireBusiness);
const active = (bid) => { const c = M.conn(bid); if (!c || !c.catalog_id) fail(409, 'Önce bir katalog bağla.'); return c; };
const designRow = (d) => ({ id: d.id, name: d.name, template: d.template, set_id: d.set_id, catalog_id: d.catalog_id, ext_catalog: d.ext_catalog, ext_set: d.ext_set, note: d.note, created: d.created_at,
  products: productsOf(d).filter((p) => p.url).length, feed: base() + '/d/' + d.token + '/feed.csv' });

r.get('/', wrap2(async (req, res) => {
  const bid = req.business.id, c = M.conn(bid);
  if (c && c.catalog_id) await retrySets(bid, c.catalog_id).catch(() => {});
  res.json({ templates: BUILTIN.map((t) => ({ id: t.id, name: t.name, builtin: true })).concat(db.prepare('SELECT id, name FROM design_templates WHERE business_id = ? ORDER BY id DESC').all(bid).map((t) => ({ id: 'u' + t.id, name: t.name, builtin: false }))),
    logo: !!logoOf(bid), logoAt: (logoOf(bid) || {}).at || '', images: db.prepare('SELECT id, name, updated_at AS at FROM design_images WHERE business_id = ? ORDER BY id').all(bid), publicUrl: /^https:\/\//.test(base()),
    designs: db.prepare('SELECT * FROM designs WHERE business_id = ? AND catalog_id = ? ORDER BY id DESC').all(bid, (c && c.catalog_id) || '').map(designRow) });
}));

// Önizleme: seçilen şablonun gerçek bir ürünle çizilmiş hali.
r.get('/preview.jpg', wrap2(async (req, res) => {
  const bid = req.business.id, c = active(bid), tpl = templateOf(bid, req.query.template) || fail(404, 'Şablon bulunamadı.');
  const p = (req.query.product && db.prepare(`SELECT ${PCOLS} FROM cat_products WHERE id = ? AND business_id = ? AND catalog_id = ?`).get(Number(req.query.product), bid, c.catalog_id))
    || db.prepare(`SELECT ${PCOLS} FROM cat_products WHERE business_id = ? AND catalog_id = ? ORDER BY (sale_price IS NOT NULL) DESC, sold7 DESC, id LIMIT 1`).get(bid, c.catalog_id) || fail(409, 'Katalogda ürün yok.');
  const logo = logoOf(bid), buf = await render(tpl.spec, p, logo && logo.data, 540, bid);
  res.setHeader('Cache-Control', 'private, max-age=300');
  res.type('image/jpeg').send(buf);
}));
// Editörün canlı önizlemesi: kaydedilmemiş şablonu gerçek bir ürünle çizer.
r.post('/preview', wrap2(async (req, res) => {
  const bid = req.business.id, c = active(bid);
  const p = db.prepare(`SELECT ${PCOLS} FROM cat_products WHERE business_id = ? AND catalog_id = ? ORDER BY (sale_price IS NOT NULL) DESC, sold7 DESC, id LIMIT 1`).get(bid, c.catalog_id) || fail(409, 'Katalogda ürün yok.');
  const logo = logoOf(bid), buf = await render(req.body && req.body.spec, p, logo && logo.data, 720, bid);
  res.type('image/jpeg').send(buf);
}));
// Şablonun içeriği: düzenlemek ya da hazır şablonu kopyalayıp başlamak için.
r.get('/templates/:id', (req, res) => {
  const t = templateOf(req.business.id, req.params.id) || fail(404, 'Şablon bulunamadı.');
  res.json({ id: t.id, name: t.name, builtin: !/^u/.test(t.id), spec: clean(t.spec) });
});
// Kendi şablonların: yalnızca oluşturan işletmede görünür.
const specOf = (b) => { const s = clean(b && b.spec); if (!s.layers.length) fail(400, 'Şablona en az bir öğe ekle.'); return s; };
r.post('/templates', requireWritable, (req, res) => {
  const bid = req.business.id, name = str(req.body.name, 80) || fail(400, 'Şablona bir isim ver.'), spec = specOf(req.body);
  if (db.prepare('SELECT COUNT(*) n FROM design_templates WHERE business_id = ?').get(bid).n >= 50) fail(409, 'En fazla 50 şablon saklanabilir.');
  const id = Number(db.prepare('INSERT INTO design_templates (business_id, name, spec, created_at, updated_at) VALUES (?,?,?,?,?)').run(bid, name, JSON.stringify(spec), now(), now()).lastInsertRowid);
  res.json({ ok: true, id: 'u' + id });
});
r.put('/templates/:id', requireWritable, (req, res) => {
  const bid = req.business.id, m = /^u(\d+)$/.exec(String(req.params.id)), t = m && db.prepare('SELECT id FROM design_templates WHERE id = ? AND business_id = ?').get(Number(m[1]), bid);
  if (!t) fail(404, 'Şablon bulunamadı.');
  const name = str(req.body.name, 80) || fail(400, 'Şablona bir isim ver.'), spec = specOf(req.body);
  // updated_at değişince bu şablonu kullanan tasarımlı katalogların görsel adresleri de değişir; Meta yeni görselleri indirir.
  db.prepare('UPDATE design_templates SET name = ?, spec = ?, updated_at = ? WHERE id = ?').run(name, JSON.stringify(spec), now(), t.id);
  res.json({ ok: true });
});
r.delete('/templates/:id', requireWritable, (req, res) => {
  const bid = req.business.id, m = /^u(\d+)$/.exec(String(req.params.id));
  if (db.prepare('SELECT 1 FROM designs WHERE business_id = ? AND template = ?').get(bid, String(req.params.id))) fail(409, 'Bu şablonu kullanan bir tasarımlı katalog var. Önce onu sil.');
  const out = m ? db.prepare('DELETE FROM design_templates WHERE id = ? AND business_id = ?').run(Number(m[1]), bid) : { changes: 0 };
  if (!out.changes) fail(404, 'Şablon bulunamadı.');
  res.json({ ok: true });
});

r.get('/logo.png', (req, res) => { const l = logoOf(req.business.id); if (!l) return res.status(404).end(); res.setHeader('Cache-Control', 'private, max-age=60'); res.type('image/png').send(l.data); });
r.post('/logo', requireOwner, requireWritable, wrap2(async (req, res) => {
  const m = /^data:image\/(png|jpeg);base64,([A-Za-z0-9+/=]+)$/.exec(String(req.body.image || '')) || fail(400, 'PNG ya da JPG bir logo seç.');
  if (m[2].length > 700000) fail(400, 'Logo dosyası çok büyük.');
  let png; try { png = await sharp(Buffer.from(m[2], 'base64')).resize(600, 600, { fit: 'inside', withoutEnlargement: true }).png().toBuffer(); } catch { fail(400, 'Logo dosyası okunamadı.'); }
  db.prepare('INSERT INTO design_logos (business_id, data, updated_at) VALUES (?,?,?) ON CONFLICT(business_id) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at').run(req.business.id, png, now());
  res.json({ ok: true });
}));
// Ek görseller: ikinci logo, rozet, çerçeve gibi şablona yerleştirilebilen dosyalar.
const IMAGE_MAX = 12;
r.get('/image/:id.png', (req, res) => { const l = imageOf(req.business.id, req.params.id); if (!l) return res.status(404).end(); res.setHeader('Cache-Control', 'private, max-age=60'); res.type('image/png').send(l.data); });
r.post('/images', requireOwner, requireWritable, wrap2(async (req, res) => {
  const bid = req.business.id, m = /^data:image\/(png|jpeg);base64,([A-Za-z0-9+/=]+)$/.exec(String(req.body.image || '')) || fail(400, 'PNG ya da JPG bir görsel seç.');
  if (m[2].length > 1300000) fail(400, 'Görsel dosyası çok büyük.');
  if (db.prepare('SELECT COUNT(*) AS n FROM design_images WHERE business_id = ?').get(bid).n >= IMAGE_MAX) fail(409, 'En çok ' + IMAGE_MAX + ' ek görsel yüklenebilir. Önce kullanmadığını sil.');
  let png; try { png = await sharp(Buffer.from(m[2], 'base64')).resize(1080, 1080, { fit: 'inside', withoutEnlargement: true }).png().toBuffer(); } catch { fail(400, 'Görsel dosyası okunamadı.'); }
  const name = String(req.body.name || '').replace(/\.[a-z0-9]{2,5}$/i, '').trim().slice(0, 40) || 'Görsel';
  res.json({ id: Number(db.prepare('INSERT INTO design_images (business_id, name, data, updated_at) VALUES (?,?,?,?)').run(bid, name, png, now()).lastInsertRowid) });
}));
r.delete('/images/:id', requireOwner, requireWritable, (req, res) => {
  const bid = req.business.id, id = Number(req.params.id);
  const used = db.prepare('SELECT name, spec FROM design_templates WHERE business_id = ?').all(bid).find((t) => { try { return (JSON.parse(t.spec).layers || []).some((l) => l.t === 'image' && Number(l.img) === id); } catch { return false; } });
  if (used) fail(409, '"' + used.name + '" şablonu bu görseli kullanıyor. Önce şablondan çıkar.');
  if (!db.prepare('DELETE FROM design_images WHERE id = ? AND business_id = ?').run(id, bid).changes) fail(404, 'Görsel bulunamadı.');
  res.json({ ok: true });
});
r.delete('/logo', requireOwner, requireWritable, (req, res) => { db.prepare('DELETE FROM design_logos WHERE business_id = ?').run(req.business.id); res.json({ ok: true }); });

// Tasarımlı katalog: Meta'da yeni bir katalog açar, pikseli bağlar ve panelin besleme adresini günlük okunacak şekilde tanımlar.
r.post('/designs', requireOwner, requireWritable, wrap2(async (req, res) => {
  const bid = req.business.id, c = active(bid);
  if (!M.hasScope(bid, 'catalog_management')) fail(409, 'Katalog izni gerekiyor. Entegrasyon ekranından yeniden bağlan.');
  if (!/^https:\/\//.test(base())) fail(409, 'Tasarımlı katalog için panelin internetten erişilen https adresi (APP_URL) tanımlı olmalı.');
  const tpl = templateOf(bid, req.body.template) || fail(400, 'Şablon seç.');
  const set = req.body.set_id ? db.prepare('SELECT * FROM cat_sets WHERE id = ? AND business_id = ? AND catalog_id = ?').get(Number(req.body.set_id), bid, c.catalog_id) || fail(400, 'Ürün seti bulunamadı.') : null;
  if (db.prepare('SELECT COUNT(*) n FROM designs WHERE business_id = ?').get(bid).n >= 10) fail(409, 'En fazla 10 tasarımlı katalog oluşturulabilir.');
  const setName = set ? (set.kind === 'best' ? 'Çok satanlar' : set.kind === 'fresh' ? 'Yeni ürünler' : set.name) : 'Tüm ürünler';
  const name = str(req.body.name, 80) || 'Reggie · ' + setName + ' · ' + tpl.name, tok = token();
  const id = Number(db.prepare('INSERT INTO designs (business_id, name, token, catalog_id, set_id, template, created_at) VALUES (?,?,?,?,?,?,?)').run(bid, name, tok, c.catalog_id, set ? set.id : null, tpl.id, now()).lastInsertRowid);
  const d = db.prepare('SELECT * FROM designs WHERE id = ?').get(id);
  if (!productsOf(d).some((p) => p.url)) { db.prepare('DELETE FROM designs WHERE id = ?').run(id); fail(400, 'Bu sette site bağlantısı olan ürün yok.'); }
  let ext = null; const notes = [], feedUrl = base() + '/d/' + tok + '/feed.csv';
  try {
    const biz = (await M.get(bid, M.account(bid), { fields: 'business' })).business;
    if (!biz || !biz.id) throw new Error('Reklam hesabı bir işletme portföyüne bağlı değil.');
    const madeCat = await M.post(bid, '/' + biz.id + '/owned_product_catalogs', { name, vertical: 'commerce' });
    if (!madeCat.id) throw new Error('Meta yeni kataloğun numarasını döndürmedi.');
    ext = String(madeCat.id);
    // Piksel bağlanmazsa katalog reklamı kişiye özel ürün gösteremez; hata verirse not düşülür, kurulum sürer.
    try { const px = (await M.assets(bid)).pixels[0]; if (px) await M.post(bid, '/' + ext + '/external_event_sources', { external_event_sources: JSON.stringify([px.id]) }); else notes.push('Piksel bulunamadı; kataloğa piksel bağlanmadı.'); }
    catch (e) { notes.push('Piksel kataloğa bağlanamadı: ' + e.message); }
    const madeFeed = await M.post(bid, '/' + ext + '/product_feeds', { name: 'Reggie ADS beslemesi', schedule: JSON.stringify({ interval: 'DAILY', url: feedUrl, hour: '4' }) });
    if (!madeFeed.id) throw new Error('Meta beslemenin numarasını döndürmedi.');
    const feed = String(madeFeed.id);
    try { await M.post(bid, '/' + feed + '/uploads', { url: feedUrl }); } catch (e) { notes.push('İlk yükleme başlatılamadı, Meta gece kendisi çekecek: ' + e.message); }
    db.prepare('UPDATE designs SET ext_catalog = ?, ext_feed = ? WHERE id = ?').run(ext, feed, id);
    // Yeni katalog ilk dakikalarda boştur (Meta beslemeyi henüz işlememiştir) ve boş kataloğa set açılamaz; set sonradan kendiliğinden denenir.
    try { await pushAllSet(bid, db.prepare('SELECT * FROM designs WHERE id = ?').get(id)); } catch (e) { notes.push(WAITING); }
    db.prepare('UPDATE designs SET note = ? WHERE id = ?').run(notes.join(' ') || null, id);
  } catch (e) {
    if (ext) await M.del(bid, '/' + ext).catch(() => {});
    db.prepare('DELETE FROM designs WHERE id = ?').run(id);
    throw e;
  }
  audit(req.user.id, bid, 'tasarimli_katalog', name);
  res.json({ ok: true, design: designRow(db.prepare('SELECT * FROM designs WHERE id = ?').get(id)) });
}));
// Meta'ya beslemeyi şimdi yeniden okut.
r.post('/designs/:id/refresh', requireOwner, requireWritable, wrap2(async (req, res) => {
  const d = db.prepare('SELECT * FROM designs WHERE id = ? AND business_id = ?').get(Number(req.params.id), req.business.id) || fail(404, 'Tasarım bulunamadı.');
  if (!d.ext_feed) fail(409, 'Bu tasarımın Meta beslemesi yok.');
  await M.post(req.business.id, '/' + d.ext_feed + '/uploads', { url: base() + '/d/' + d.token + '/feed.csv' });
  lastTry.delete(d.id);
  res.json({ ok: true });
}));
r.delete('/designs/:id', requireOwner, requireWritable, wrap2(async (req, res) => {
  const d = db.prepare('SELECT * FROM designs WHERE id = ? AND business_id = ?').get(Number(req.params.id), req.business.id) || fail(404, 'Tasarım bulunamadı.');
  if (d.ext_catalog) await M.del(req.business.id, '/' + d.ext_catalog);
  db.prepare('DELETE FROM designs WHERE id = ?').run(d.id);
  await fs.promises.rm(path.join(CACHE_DIR, String(d.id)), { recursive: true, force: true }).catch(() => {});
  res.json({ ok: true });
}));

module.exports = { router: r, pub, render, clean, BUILTIN, fields, wrap, refreshSets };
