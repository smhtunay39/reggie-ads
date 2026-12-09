// Otomatik kurallar: tanımlar ve motor. Kurallar son 30 günün verisine bakar.
// Meta'dan okunan kampanyalar (source = 'meta') şimdilik kapsam dışıdır: panel henüz Meta'ya yazmadığı için
// kural yalnızca paneldeki kaydı değiştirir, gerçek kampanyayı değil. Yazma aşamasında bu sınır kalkacak.
const { db, now } = require('./db');

const RULES = [
  { id: 'a1', group: 'Artırma', basis: 'ROAS', title: 'Ortalamanın üstündekiler', desc: 'Kampanya ROAS değeri hesap ROAS değerinden yüksekse günlük bütçe %20 artırılır.', kind: 'up', factor: 1.2, test: (q) => !q.paused && q.roas > q.accRoas },
  { id: 'a2', group: 'Artırma', basis: 'EBM', title: 'Ucuz dönüşüm getirenler', desc: 'Kampanya EBM değeri hesap EBM değerinden düşükse günlük bütçe %20 artırılır.', kind: 'up', factor: 1.2, test: (q) => !q.paused && q.conv > 0 && q.cpa < q.accCpa },
  { id: 'a3', group: 'Artırma', basis: 'ROAS', title: 'En iyi performans', desc: 'ROAS değeri en yüksek kampanyanın günlük bütçesi %25 artırılır.', kind: 'up', factor: 1.25, test: (q) => !q.paused && q.isBest },
  { id: 'd1', group: 'Azaltma', basis: 'ROAS', title: 'Ortalamanın altındakiler', desc: 'Kampanya ROAS değeri hesap ROAS değerinden düşükse günlük bütçe %20 azaltılır.', kind: 'down', factor: 0.8, test: (q) => !q.paused && q.roas < q.accRoas },
  { id: 'd2', group: 'Azaltma', basis: 'EBM', title: 'Pahalı dönüşümler', desc: 'Kampanya EBM değeri hesap EBM değerinin 1,5 katını geçerse günlük bütçe %30 azaltılır.', kind: 'down', factor: 0.7, test: (q) => !q.paused && q.conv > 0 && q.cpa > q.accCpa * 1.5 },
  { id: 'k1', group: 'Kapatma', basis: 'ROAS', title: 'Zarar edenler', desc: 'ROAS değeri 1,5x altında kalan kampanya durdurulur.', kind: 'off', test: (q) => !q.paused && q.roas < 1.5 },
  { id: 'k2', group: 'Kapatma', basis: 'EBM', title: 'Dönüşümsüz harcama', desc: 'Harcama yapıp hiç dönüşüm getirmeyen kampanya durdurulur.', kind: 'off', test: (q) => !q.paused && q.conv === 0 },
  { id: 'o1', group: 'Açma', basis: 'ROAS', title: 'Toparlananlar', desc: 'Durdurulmuş kampanyanın ROAS değeri 3x üstündeyse kampanya tekrar açılır.', kind: 'on', test: (q) => q.paused && q.roas > 3 },
];
// Aynı kampanyaya birden fazla kural uyarsa öncelik: kapat, aç, azalt, artır.
const ORDER = ['k1', 'k2', 'o1', 'd2', 'd1', 'a3', 'a1', 'a2'];
const COOLDOWN_HOURS = 24;

const tl = (n) => Math.round(n).toLocaleString('tr-TR') + ' ₺';

function run(businessId) {
  const enabled = new Set(db.prepare('SELECT rule_id FROM rules WHERE business_id = ? AND enabled = 1').all(businessId).map((r) => r.rule_id));
  if (!enabled.size) return [];
  const since = new Date(Date.now() - 30 * 86400000).toISOString().slice(0, 10);
  const rows = db.prepare(`SELECT c.*, COALESCE(SUM(m.spend),0) spend, COALESCE(SUM(m.revenue),0) revenue, COALESCE(SUM(m.conv),0) conv
    FROM campaigns c LEFT JOIN metrics m ON m.campaign_id = c.id AND m.day >= ?
    WHERE c.business_id = ? AND c.status IN ('active','paused') AND c.source != 'meta' GROUP BY c.id HAVING spend > 0`).all(since, businessId);
  const cutoff = new Date(Date.now() - COOLDOWN_HOURS * 3600000).toISOString();
  const recent = new Set(db.prepare('SELECT campaign_id FROM actions WHERE business_id = ? AND at > ?').all(businessId, cutoff).map((r) => r.campaign_id));
  const done = [];
  for (const platform of ['Meta', 'Google']) {
    const list = rows.filter((c) => c.platform === platform);
    if (!list.length) continue;
    const spend = list.reduce((a, c) => a + c.spend, 0), revenue = list.reduce((a, c) => a + c.revenue, 0), conv = list.reduce((a, c) => a + c.conv, 0);
    const accRoas = spend ? revenue / spend : 0, accCpa = conv ? spend / conv : Infinity;
    const best = list.slice().sort((x, y) => y.revenue / y.spend - x.revenue / x.spend)[0];
    for (const c of list) {
      if (recent.has(c.id)) continue; // aynı kampanyaya 24 saatte bir işlem
      const q = { paused: c.status === 'paused', roas: c.revenue / c.spend, cpa: c.conv ? c.spend / c.conv : Infinity, conv: c.conv, accRoas, accCpa, isBest: best.id === c.id };
      const hit = ORDER.map((id) => RULES.find((r) => r.id === id)).find((r) => enabled.has(r.id) && r.test(q));
      if (!hit) continue;
      let action;
      if (hit.kind === 'up' || hit.kind === 'down') {
        const next = Math.max(1, Math.round(c.daily_budget * hit.factor));
        db.prepare('UPDATE campaigns SET daily_budget = ? WHERE id = ?').run(next, c.id);
        action = `Günlük bütçe ${tl(c.daily_budget)} → ${tl(next)}`;
      } else if (hit.kind === 'off') { db.prepare("UPDATE campaigns SET status = 'paused' WHERE id = ?").run(c.id); action = 'Kampanya durduruldu'; }
      else { db.prepare("UPDATE campaigns SET status = 'active' WHERE id = ?").run(c.id); action = 'Kampanya tekrar açıldı'; }
      db.prepare('INSERT INTO actions (business_id, at, campaign_id, campaign_name, platform, rule_id, rule, action, kind) VALUES (?,?,?,?,?,?,?,?,?)')
        .run(businessId, now(), c.id, c.name, platform, hit.id, hit.title, action, hit.kind);
      done.push({ campaign: c.name, rule: hit.title, action });
    }
  }
  return done;
}

// Saatlik iş: aboneliği açık olan bütün işletmelerde kuralları çalıştırır.
function runAll(isLocked) {
  let n = 0;
  for (const b of db.prepare("SELECT id FROM businesses WHERE status = 'active'").all()) if (!isLocked(b.id)) n += run(b.id).length;
  return n;
}

module.exports = { RULES, run, runAll };
