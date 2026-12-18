// Veritabanı: şema, yardımcılar ve ilk kurulum verisi.
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
// Node.js'in yerleşik SQLite modülü: ayrıca derlenen bir paket gerekmez (Node 22.13+).
const { DatabaseSync } = require('node:sqlite');
const bcrypt = require('bcryptjs');

const file = process.env.DB_FILE || path.join(__dirname, '..', 'data', 'panel.db');
if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
const db = new DatabaseSync(file);
db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
// Birden fazla yazmayı tek işlem olarak yapar; hata olursa hepsini geri alır.
const tx = (fn) => { db.exec('BEGIN'); try { const out = fn(); db.exec('COMMIT'); return out; } catch (e) { db.exec('ROLLBACK'); throw e; } };

db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY, email TEXT UNIQUE NOT NULL, name TEXT NOT NULL, pass_hash TEXT NOT NULL,
  is_admin INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, last_login TEXT);
CREATE TABLE IF NOT EXISTS businesses (
  id INTEGER PRIMARY KEY, name TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'active',
  credits INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS members (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  business_id INTEGER NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  role TEXT NOT NULL DEFAULT 'member', PRIMARY KEY (user_id, business_id));
CREATE TABLE IF NOT EXISTS sessions (
  token TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  business_id INTEGER, impersonating INTEGER NOT NULL DEFAULT 0, expires_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS plans (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, price INTEGER NOT NULL, max_rules INTEGER NOT NULL,
  max_members INTEGER NOT NULL, max_campaigns INTEGER NOT NULL, monthly_credits INTEGER NOT NULL,
  sort INTEGER NOT NULL DEFAULT 0, active INTEGER NOT NULL DEFAULT 1);
CREATE TABLE IF NOT EXISTS subscriptions (
  business_id INTEGER PRIMARY KEY REFERENCES businesses(id) ON DELETE CASCADE, plan_id TEXT NOT NULL,
  status TEXT NOT NULL, period_end TEXT NOT NULL, cancel_at_period_end INTEGER NOT NULL DEFAULT 0,
  provider TEXT, provider_ref TEXT);
CREATE TABLE IF NOT EXISTS payments (
  token TEXT PRIMARY KEY, business_id INTEGER NOT NULL, plan_id TEXT NOT NULL, amount INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending', created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS invoices (
  id INTEGER PRIMARY KEY, business_id INTEGER NOT NULL, plan_id TEXT NOT NULL, amount INTEGER NOT NULL,
  status TEXT NOT NULL, provider TEXT, provider_ref TEXT, period_start TEXT, period_end TEXT, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS campaigns (
  id INTEGER PRIMARY KEY, business_id INTEGER NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  platform TEXT NOT NULL, name TEXT NOT NULL, goal TEXT, status TEXT NOT NULL DEFAULT 'active',
  daily_budget REAL NOT NULL DEFAULT 0, source TEXT NOT NULL DEFAULT 'panel', audience TEXT, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS metrics (
  campaign_id INTEGER NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE, day TEXT NOT NULL,
  spend REAL NOT NULL, revenue REAL NOT NULL, conv INTEGER NOT NULL, clicks INTEGER NOT NULL, impr INTEGER NOT NULL,
  PRIMARY KEY (campaign_id, day));
CREATE TABLE IF NOT EXISTS rules (
  business_id INTEGER NOT NULL REFERENCES businesses(id) ON DELETE CASCADE, rule_id TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (business_id, rule_id));
CREATE TABLE IF NOT EXISTS actions (
  id INTEGER PRIMARY KEY, business_id INTEGER NOT NULL, at TEXT NOT NULL, campaign_id INTEGER, campaign_name TEXT,
  platform TEXT, rule_id TEXT, rule TEXT, action TEXT, kind TEXT);
CREATE TABLE IF NOT EXISTS products (
  id INTEGER PRIMARY KEY, business_id INTEGER NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  title TEXT NOT NULL, price REAL NOT NULL DEFAULT 0, in_stock INTEGER NOT NULL DEFAULT 1, source TEXT NOT NULL DEFAULT 'panel');
CREATE TABLE IF NOT EXISTS product_sets (
  id INTEGER PRIMARY KEY, business_id INTEGER NOT NULL REFERENCES businesses(id) ON DELETE CASCADE, name TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS seo_reports (
  id INTEGER PRIMARY KEY, business_id INTEGER NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  url TEXT NOT NULL, score INTEGER NOT NULL, result TEXT NOT NULL, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS design_requests (
  id INTEGER PRIMARY KEY, business_id INTEGER NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  type TEXT NOT NULL, prompt TEXT NOT NULL, ratio TEXT, duration TEXT, cost INTEGER NOT NULL, status TEXT NOT NULL, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS credit_ledger (
  id INTEGER PRIMARY KEY, business_id INTEGER NOT NULL, delta INTEGER NOT NULL, reason TEXT NOT NULL, at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS audit (
  id INTEGER PRIMARY KEY, at TEXT NOT NULL, user_id INTEGER, business_id INTEGER, action TEXT NOT NULL, detail TEXT);
CREATE TABLE IF NOT EXISTS meta_connections (
  business_id INTEGER PRIMARY KEY REFERENCES businesses(id) ON DELETE CASCADE, token_enc TEXT NOT NULL, user_name TEXT,
  account_id TEXT, account_name TEXT, currency TEXT, expires_at TEXT, connected_at TEXT NOT NULL, last_sync TEXT, last_error TEXT);
CREATE TABLE IF NOT EXISTS oauth_states (
  state TEXT PRIMARY KEY, business_id INTEGER NOT NULL, user_id INTEGER NOT NULL, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS meta_nodes (
  id INTEGER PRIMARY KEY, business_id INTEGER NOT NULL REFERENCES businesses(id) ON DELETE CASCADE, level TEXT NOT NULL,
  external_id TEXT NOT NULL, parent_ext TEXT, campaign_id INTEGER REFERENCES campaigns(id) ON DELETE CASCADE,
  name TEXT NOT NULL, status TEXT NOT NULL, daily_budget REAL NOT NULL DEFAULT 0, UNIQUE (business_id, level, external_id));
CREATE TABLE IF NOT EXISTS node_metrics (
  node_id INTEGER NOT NULL REFERENCES meta_nodes(id) ON DELETE CASCADE, day TEXT NOT NULL,
  spend REAL NOT NULL, revenue REAL NOT NULL, conv INTEGER NOT NULL, clicks INTEGER NOT NULL, impr INTEGER NOT NULL, PRIMARY KEY (node_id, day));
CREATE TABLE IF NOT EXISTS meta_breakdowns (
  business_id INTEGER NOT NULL REFERENCES businesses(id) ON DELETE CASCADE, kind TEXT NOT NULL, label TEXT NOT NULL,
  spend REAL NOT NULL, revenue REAL NOT NULL, conv INTEGER NOT NULL, clicks INTEGER NOT NULL, impr INTEGER NOT NULL, PRIMARY KEY (business_id, kind, label));
CREATE INDEX IF NOT EXISTS idx_campaigns_biz ON campaigns(business_id);
CREATE INDEX IF NOT EXISTS idx_actions_biz ON actions(business_id, at);
`);

// Sonradan eklenen sütunlar: var olan veritabanları açılışta güncellenir.
if (!db.prepare('PRAGMA table_info(campaigns)').all().some((c) => c.name === 'external_id')) db.exec('ALTER TABLE campaigns ADD COLUMN external_id TEXT');
const addColumn = (table, name, def) => { if (!db.prepare(`PRAGMA table_info(${table})`).all().some((c) => c.name === name)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${def}`); };
addColumn('meta_connections', 'scopes', 'TEXT');
addColumn('meta_connections', 'rules_mode', "TEXT NOT NULL DEFAULT 'off'");
addColumn('meta_connections', 'budget_cap', 'REAL');
addColumn('meta_connections', 'breakdown_sync', 'TEXT');
addColumn('meta_connections', 'full_sync', 'TEXT');
addColumn('meta_connections', 'catalog_id', 'TEXT');
addColumn('meta_connections', 'catalog_name', 'TEXT');
addColumn('meta_connections', 'catalog_sync', 'TEXT');
addColumn('meta_connections', 'catalog_sets', 'TEXT');
addColumn('meta_connections', 'catalog_note', 'TEXT');
addColumn('meta_connections', 'rules_adsets', 'INTEGER NOT NULL DEFAULT 0');
addColumn('actions', 'node_id', 'INTEGER');
db.exec(`CREATE TABLE IF NOT EXISTS audience_presets (
  id INTEGER PRIMARY KEY, business_id INTEGER NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  name TEXT NOT NULL, spec TEXT NOT NULL, created_at TEXT NOT NULL)`);
addColumn('metrics', 'link_clicks', 'INTEGER NOT NULL DEFAULT 0');
addColumn('node_metrics', 'link_clicks', 'INTEGER NOT NULL DEFAULT 0');
addColumn('campaigns', 'created_ext', 'TEXT');
addColumn('meta_nodes', 'created_ext', 'TEXT');
db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_campaigns_ext ON campaigns(business_id, source, external_id) WHERE external_id IS NOT NULL');

const now = () => new Date().toISOString();
const addDays = (d, n) => new Date(new Date(d).getTime() + n * 86400000).toISOString();
const token = () => crypto.randomBytes(32).toString('hex');
const audit = (userId, businessId, action, detail) =>
  db.prepare('INSERT INTO audit (at, user_id, business_id, action, detail) VALUES (?,?,?,?,?)').run(now(), userId || null, businessId || null, action, detail || '');
const addCredits = (businessId, delta, reason) => {
  db.prepare('UPDATE businesses SET credits = MAX(0, credits + ?) WHERE id = ?').run(delta, businessId);
  db.prepare('INSERT INTO credit_ledger (business_id, delta, reason, at) VALUES (?,?,?,?)').run(businessId, delta, reason, now());
};

// Paketler: fiyat ve limitler admin panelinden değiştirilebilir. Fiyatlar TL, KDV dahil varsayılır.
if (!db.prepare('SELECT COUNT(*) n FROM plans').get().n) {
  const ins = db.prepare('INSERT INTO plans (id, name, price, max_rules, max_members, max_campaigns, monthly_credits, sort) VALUES (?,?,?,?,?,?,?,?)');
  ins.run('baslangic', 'Başlangıç', 990, 3, 2, 10, 50, 1);
  ins.run('buyume', 'Büyüme', 1990, 6, 5, 40, 150, 2);
  ins.run('pro', 'Pro', 3990, 99, 20, 200, 400, 3);
}

// İlk yönetici: ADMIN_EMAIL / ADMIN_PASSWORD ile; verilmezse rastgele şifre üretilip bir kez konsola yazılır.
if (!db.prepare('SELECT COUNT(*) n FROM users WHERE is_admin = 1').get().n) {
  const email = (process.env.ADMIN_EMAIL || 'admin@panel.local').toLowerCase();
  const pass = process.env.ADMIN_PASSWORD || crypto.randomBytes(9).toString('base64url');
  db.prepare('INSERT INTO users (email, name, pass_hash, is_admin, created_at) VALUES (?,?,?,1,?)').run(email, 'Yönetici', bcrypt.hashSync(pass, 10), now());
  if (!process.env.ADMIN_PASSWORD) console.log(`\n[kurulum] Yönetici hesabı oluşturuldu: ${email} / ${pass}\n          Bu şifre bir daha gösterilmez; giriş yapıp değiştir.\n`);
}

module.exports = { db, tx, now, addDays, token, audit, addCredits };
