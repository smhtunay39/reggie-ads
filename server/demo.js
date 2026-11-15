// Örnek veri: reklam hesabı bağlanana kadar panelin boş kalmaması için.
// Tüm kayıtlar source = 'demo' ile işaretlenir ve Hesabım ekranından tek tıkla silinebilir.
const { db, now } = require('./db');

const CAMPAIGNS = [
  ['Meta', 'Çok satanlar · geniş kitle', 'Satış', 280, 300, 4.7, 0.025],
  ['Google', 'Marka araması', 'Satış', 210, 205, 3.5, 0.024],
  ['Meta', 'Yeni ürünler · Reels', 'Site trafiği', 140, 135, 2.4, 0.012],
  ['Google', 'Genel arama · kategori', 'Satış', 100, 95, 1.3, 0.007],
  ['Meta', 'Yeniden hedefleme', 'Satış', 120, 110, 5.6, 0.03],
];
const PRODUCTS = [['Örnek ürün A', 890], ['Örnek ürün B', 420], ['Örnek ürün C', 210], ['Örnek ürün D', 135], ['Örnek ürün E', 95]];

const day = (offset) => new Date(Date.now() - offset * 86400000).toISOString().slice(0, 10);

function seed(businessId) {
  const insC = db.prepare("INSERT INTO campaigns (business_id, platform, name, goal, status, daily_budget, source, created_at) VALUES (?,?,?,?,'active',?,'demo',?)");
  const insM = db.prepare('INSERT OR REPLACE INTO metrics (campaign_id, day, spend, revenue, conv, clicks, impr) VALUES (?,?,?,?,?,?,?)');
  CAMPAIGNS.forEach(([platform, name, goal, budget, spendPerDay, roas, convRate], ci) => {
    const id = insC.run(businessId, platform, name, goal, budget, now()).lastInsertRowid;
    for (let i = 0; i < 30; i++) {
      const wave = 1 + 0.25 * Math.sin(i * 1.7 + ci) + 0.1 * Math.cos(i * 0.6 + ci * 2);
      const spend = Math.round(spendPerDay * wave);
      const clicks = Math.round(spend / (2.2 + ci * 0.3));
      insM.run(id, day(i), spend, Math.round(spend * roas * (1 + 0.15 * Math.sin(i + ci))), Math.max(0, Math.round(spend * convRate)), clicks, clicks * 36);
    }
  });
  const insP = db.prepare("INSERT INTO products (business_id, title, price, source) VALUES (?,?,?,'demo')");
  PRODUCTS.forEach(([t, p]) => insP.run(businessId, t, p));
  for (const r of ['a1', 'd1', 'k2']) db.prepare('INSERT OR REPLACE INTO rules (business_id, rule_id, enabled) VALUES (?,?,1)').run(businessId, r);
}

function clear(businessId) {
  db.prepare("DELETE FROM campaigns WHERE business_id = ? AND source = 'demo'").run(businessId);
  db.prepare("DELETE FROM products WHERE business_id = ? AND source = 'demo'").run(businessId);
}

module.exports = { seed, clear };
