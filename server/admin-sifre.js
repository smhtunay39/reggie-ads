// Yönetici şifresini sıfırlar ya da yeni yönetici oluşturur. Şifre NEW_ADMIN_PASSWORD ortam değişkeninden okunur.
//   NEW_ADMIN_PASSWORD=yeni-sifre node server/admin-sifre.js sen@ornek.com
const bcrypt = require('bcryptjs');
const { db, now } = require('./db');

const email = String(process.argv[2] || '').trim().toLowerCase(), pass = process.env.NEW_ADMIN_PASSWORD || '';
if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { console.error('Geçerli bir e-posta ver.'); process.exit(1); }
if (pass.length < 8) { console.error('Şifre en az 8 karakter olmalı.'); process.exit(1); }
const hash = bcrypt.hashSync(pass, 10);
const u = db.prepare('SELECT id FROM users WHERE email = ?').get(email);
if (u) db.prepare('UPDATE users SET pass_hash = ?, is_admin = 1 WHERE id = ?').run(hash, u.id);
else db.prepare('INSERT INTO users (email, name, pass_hash, is_admin, created_at) VALUES (?,?,?,1,?)').run(email, 'Yönetici', hash, now());
if (u) db.prepare('DELETE FROM sessions WHERE user_id = ?').run(u.id);
console.log((u ? 'Şifre güncellendi: ' : 'Yönetici oluşturuldu: ') + email);
