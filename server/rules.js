// Otomatik kurallar: tanımlar ve motor. Kurallar son 30 günün verisine bakar.
// Panel kampanyaları doğrudan değiştirilir. Meta kampanyaları işletmenin seçtiği moda göre işlenir:
//   off  : dokunulmaz        dry : yalnızca "öneri" olarak geçmişe yazılır        live : Meta'da gerçekten uygulanır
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
// Güvenlik sınırları: aynı kampanyaya 24 saatte en fazla bir işlem, bütçesine 72 saatte en fazla bir değişiklik.
const COOLDOWN_HOURS = 24;
const BUDGET_COOLDOWN_HOURS = 72;

const tl = (n) => Math.round(n).toLocaleString('tr-TR') + ' ₺';
const hoursAgo = (h) => new Date(Date.now() - h * 3600000).toISOString();

// Hangi kampanyaya hangi kuralın uygulanacağını hesaplar; hiçbir şeyi değiştirmez.
function plan(businessId, metaOpts) {
  const enabled = new Set(db.prepare('SELECT rule_id FROM rules WHERE business_id = ? AND enabled = 1').all(businessId).map((r) => r.rule_id));
  if (!enabled.size) return [];
  const since = new Date(Date.now() - 30 * 86400000).toISOString().slice(0, 10);
  const rows = db.prepare(`SELECT c.*, COALESCE(SUM(m.spend),0) spend, COALESCE(SUM(m.revenue),0) revenue, COALESCE(SUM(m.conv),0) conv
    FROM campaigns c LEFT JOIN metrics m ON m.campaign_id = c.id AND m.day >= ?
    WHERE c.business_id = ? AND c.status IN ('active','paused') GROUP BY c.id HAVING spend > 0`).all(since, businessId);
  const recent = db.prepare('SELECT campaign_id, kind, at FROM actions WHERE business_id = ? AND node_id IS NULL AND at > ?').all(businessId, hoursAgo(BUDGET_COOLDOWN_HOURS));
  const lastReal = db.prepare("SELECT kind FROM actions WHERE campaign_id = ? AND node_id IS NULL AND kind IN ('up','down','off','on') ORDER BY id DESC LIMIT 1");
  const out = [];
  for (const platform of ['Meta', 'Google']) {
    const list = rows.filter((c) => c.platform === platform);
    if (!list.length) continue;
    const spend = list.reduce((a, c) => a + c.spend, 0), revenue = list.reduce((a, c) => a + c.revenue, 0), conv = list.reduce((a, c) => a + c.conv, 0);
    const accRoas = spend ? revenue / spend : 0, accCpa = conv ? spend / conv : Infinity;
    const best = list.slice().sort((x, y) => y.revenue / y.spend - x.revenue / x.spend)[0];
    for (const c of list) {
      const isMeta = c.source === 'meta';
      if (isMeta && (!metaOpts || metaOpts.mode === 'off')) continue;
      const mine = recent.filter((a) => a.campaign_id === c.id);
      if (mine.some((a) => a.at > hoursAgo(COOLDOWN_HOURS))) continue;
      const budgetLocked = mine.some((a) => a.kind === 'up' || a.kind === 'down');
      const q = { paused: c.status === 'paused', roas: c.revenue / c.spend, cpa: c.conv ? c.spend / c.conv : Infinity, conv: c.conv, accRoas, accCpa, isBest: best.id === c.id };
      const cap = isMeta && metaOpts.cap > 0 ? metaOpts.cap : Infinity;
      const hit = ORDER.map((id) => RULES.find((r) => r.id === id)).find((r) => {
        if (!enabled.has(r.id) || !r.test(q)) return false;
        if (r.kind === 'up' || r.kind === 'down') {
          if (budgetLocked) return false;
          if (isMeta && !(c.daily_budget > 0)) return false;       // bütçe reklam seti düzeyinde: kampanyadan değiştirilemez
          if (r.kind === 'up' && c.daily_budget >= cap) return false; // tavana ulaşmış
        }
        // Yeniden açma yalnızca panelin kendi kuralıyla kapattığı kampanyalar içindir; elle kapatılana dokunulmaz.
        if (r.kind === 'on') { const l = lastReal.get(c.id); if (!l || l.kind !== 'off') return false; }
        return true;
      });
      if (!hit) continue;
      const h = { c, rule: hit, kind: hit.kind, isMeta };
      if (hit.kind === 'up' || hit.kind === 'down') {
        h.next = Math.max(1, Math.min(cap, Math.round(c.daily_budget * hit.factor)));
        h.change = { daily_budget: h.next }; h.text = `Günlük bütçe ${tl(c.daily_budget)} → ${tl(h.next)}`;
      } else if (hit.kind === 'off') { h.change = { status: 'paused' }; h.text = 'Kampanya durduruldu'; }
      else { h.change = { status: 'active' }; h.text = 'Kampanya tekrar açıldı'; }
      out.push(h);
    }
  }
  return out;
}

// Reklam seti düzeyi (yalnızca Meta): bütçesi reklam setinde olan kampanyalarda kurallar seti hedefler.
// Aynı güvenlik sınırları geçerlidir; kampanyası kapalı olan ya da bu turda kampanyasına işlem yapılan setlere dokunulmaz.
function planNodes(businessId, metaOpts, skipCampaigns) {
  if (!metaOpts || metaOpts.mode === 'off' || !metaOpts.adsets) return [];
  const enabled = new Set(db.prepare('SELECT rule_id FROM rules WHERE business_id = ? AND enabled = 1').all(businessId).map((r) => r.rule_id));
  if (!enabled.size) return [];
  const since = new Date(Date.now() - 30 * 86400000).toISOString().slice(0, 10);
  const list = db.prepare(`SELECT n.*, c.name campaign_name, COALESCE(SUM(m.spend),0) spend, COALESCE(SUM(m.revenue),0) revenue, COALESCE(SUM(m.conv),0) conv
    FROM meta_nodes n JOIN campaigns c ON c.id = n.campaign_id LEFT JOIN node_metrics m ON m.node_id = n.id AND m.day >= ?
    WHERE n.business_id = ? AND n.level = 'adset' AND n.status IN ('active','paused') AND c.status = 'active' GROUP BY n.id HAVING spend > 0`).all(since, businessId)
    .filter((n) => !skipCampaigns.has(n.campaign_id));
  if (!list.length) return [];
  const recent = db.prepare('SELECT node_id, kind, at FROM actions WHERE business_id = ? AND node_id IS NOT NULL AND at > ?').all(businessId, hoursAgo(BUDGET_COOLDOWN_HOURS));
  const lastReal = db.prepare("SELECT kind FROM actions WHERE node_id = ? AND kind IN ('up','down','off','on') ORDER BY id DESC LIMIT 1");
  const spend = list.reduce((a, n) => a + n.spend, 0), revenue = list.reduce((a, n) => a + n.revenue, 0), conv = list.reduce((a, n) => a + n.conv, 0);
  const accRoas = spend ? revenue / spend : 0, accCpa = conv ? spend / conv : Infinity, cap = metaOpts.cap > 0 ? metaOpts.cap : Infinity;
  const best = list.slice().sort((x, y) => y.revenue / y.spend - x.revenue / x.spend)[0];
  const out = [];
  for (const n of list) {
    const mine = recent.filter((a) => a.node_id === n.id);
    if (mine.some((a) => a.at > hoursAgo(COOLDOWN_HOURS))) continue;
    const budgetLocked = mine.some((a) => a.kind === 'up' || a.kind === 'down');
    const q = { paused: n.status === 'paused', roas: n.revenue / n.spend, cpa: n.conv ? n.spend / n.conv : Infinity, conv: n.conv, accRoas, accCpa, isBest: best.id === n.id };
    const hit = ORDER.map((id) => RULES.find((r) => r.id === id)).find((r) => {
      if (!enabled.has(r.id) || !r.test(q)) return false;
      if (r.kind === 'up' || r.kind === 'down') { if (budgetLocked || !(n.daily_budget > 0)) return false; if (r.kind === 'up' && n.daily_budget >= cap) return false; }
      if (r.kind === 'on') { const l = lastReal.get(n.id); if (!l || l.kind !== 'off') return false; }
      return true;
    });
    if (!hit) continue;
    const h = { c: { id: n.campaign_id, name: n.campaign_name + ' › ' + n.name, platform: 'Meta' }, node: n, rule: hit, kind: hit.kind, isMeta: true };
    if (hit.kind === 'up' || hit.kind === 'down') { h.next = Math.max(1, Math.min(cap, Math.round(n.daily_budget * hit.factor))); h.change = { daily_budget: h.next }; h.text = `Reklam seti günlük bütçesi ${tl(n.daily_budget)} → ${tl(h.next)}`; }
    else if (hit.kind === 'off') { h.change = { status: 'paused' }; h.text = 'Reklam seti durduruldu'; }
    else { h.change = { status: 'active' }; h.text = 'Reklam seti tekrar açıldı'; }
    out.push(h);
  }
  return out;
}

const applyLocal = (h) => (h.change.status
  ? db.prepare('UPDATE campaigns SET status = ? WHERE id = ?').run(h.change.status, h.c.id)
  : db.prepare('UPDATE campaigns SET daily_budget = ? WHERE id = ?').run(h.change.daily_budget, h.c.id));
const log = (businessId, h, kind, action) => db.prepare('INSERT INTO actions (business_id, at, campaign_id, campaign_name, platform, rule_id, rule, action, kind, node_id) VALUES (?,?,?,?,?,?,?,?,?,?)')
  .run(businessId, now(), h.c.id, h.c.name, h.c.platform, h.rule.id, h.rule.title, action, kind, h.node ? h.node.id : null);

// Kuralları çalıştırır. meta: server/meta.js modülü (verilmezse Meta kampanyalarına dokunulmaz).
async function run(businessId, meta) {
  const opts = meta ? meta.ruleOptions(businessId) : null;
  const done = [];
  const camps = plan(businessId, opts), nodes = planNodes(businessId, opts, new Set(camps.map((h) => h.c.id)));
  for (const h of camps.concat(nodes)) {
    if (!h.isMeta) { applyLocal(h); log(businessId, h, h.kind, h.text); done.push({ campaign: h.c.name, rule: h.rule.title, action: h.text, kind: h.kind }); continue; }
    if (opts.mode === 'dry') { const t = 'Öneri (uygulanmadı): ' + h.text; log(businessId, h, 'dry', t); done.push({ campaign: h.c.name, rule: h.rule.title, action: t, kind: 'dry' }); continue; }
    try {
      // önce Meta'da; başarılıysa panel kaydı güncellenir
      if (h.node) await meta.applyNode(businessId, h.node, h.change); else { await meta.apply(businessId, h.c, h.change); applyLocal(h); }
      log(businessId, h, h.kind, h.text + ' (Meta\'da uygulandı)');
      done.push({ campaign: h.c.name, rule: h.rule.title, action: h.text, kind: h.kind });
    } catch (e) {
      const t = 'Uygulanamadı: ' + h.text + '. ' + String(e.message).slice(0, 200); log(businessId, h, 'error', t);
      done.push({ campaign: h.c.name, rule: h.rule.title, action: t, kind: 'error' });
    }
  }
  return done;
}

// Saatlik iş: aboneliği açık olan bütün işletmelerde kuralları çalıştırır.
async function runAll(isLocked, meta) {
  let n = 0;
  for (const b of db.prepare("SELECT id FROM businesses WHERE status = 'active'").all()) {
    if (isLocked(b.id)) continue;
    try { n += (await run(b.id, meta)).length; } catch (e) { console.error('[kurallar] işletme ' + b.id + ': ' + e.message); }
  }
  return n;
}

module.exports = { RULES, plan, planNodes, run, runAll };
