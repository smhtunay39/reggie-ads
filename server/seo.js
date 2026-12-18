// SEO tarayıcı: verilen sitenin ana sayfasını indirir ve temel kontrolleri yapar.
const dns = require('dns').promises;
const net = require('net');

const TIMEOUT_MS = 10000;
const MAX_BYTES = 2 * 1024 * 1024;

// Sunucunun iç ağına istek atılmasını engeller (SSRF). Test için SEO_ALLOW_PRIVATE=1 ile kapatılabilir.
function isPrivate(ip) {
  if (net.isIPv6(ip)) return ip === '::1' || /^f[cd]/i.test(ip) || /^fe80/i.test(ip) || ip.startsWith('::ffff:');
  const p = ip.split('.').map(Number);
  return p[0] === 10 || p[0] === 127 || p[0] === 0 || (p[0] === 172 && p[1] >= 16 && p[1] <= 31) || (p[0] === 192 && p[1] === 168) || (p[0] === 169 && p[1] === 254) || p[0] >= 224;
}
async function safeUrl(input) {
  let u;
  try { u = new URL(/^https?:\/\//i.test(input) ? input : 'https://' + input); } catch { throw Object.assign(new Error('Geçerli bir site adresi gir.'), { status: 400 }); }
  if (!['http:', 'https:'].includes(u.protocol)) throw Object.assign(new Error('Yalnızca http ve https adresleri taranır.'), { status: 400 });
  if (process.env.SEO_ALLOW_PRIVATE !== '1') {
    const addrs = net.isIP(u.hostname) ? [{ address: u.hostname }] : await dns.lookup(u.hostname, { all: true }).catch(() => { throw Object.assign(new Error('Site adresi çözülemedi.'), { status: 400 }); });
    if (addrs.some((a) => isPrivate(a.address))) throw Object.assign(new Error('Bu adres taranamaz.'), { status: 400 });
  }
  return u;
}
// Yönlendirmeler elle izlenir ki her adımın adresi de iç ağ kontrolünden geçsin.
async function get(start) {
  let url = start;
  for (let hop = 0; hop < 5; hop++) {
    const res = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(TIMEOUT_MS), headers: { 'user-agent': 'ReggieADS-SEO/1.0' } });
    const loc = res.headers.get('location');
    if (res.status >= 300 && res.status < 400 && loc) { url = (await safeUrl(new URL(loc, url).href)).href; continue; }
    const buf = Buffer.from(await res.arrayBuffer());
    return { ok: res.ok, status: res.status, url, size: buf.length, text: buf.subarray(0, MAX_BYTES).toString('utf8') };
  }
  throw new Error('Çok fazla yönlendirme.');
}
const exists = (url) => fetch(url, { signal: AbortSignal.timeout(TIMEOUT_MS), headers: { 'user-agent': 'ReggieADS-SEO/1.0' } }).then((r) => r.ok).catch(() => false);

const pick = (html, re) => { const m = html.match(re); return m ? m[1].replace(/\s+/g, ' ').trim() : ''; };
const metaContent = (html, name) => {
  const tag = (html.match(new RegExp(`<meta[^>]+(?:name|property)=["']${name}["'][^>]*>`, 'i')) || [''])[0];
  return pick(tag, /content=["']([^"']*)["']/i);
};

async function analyze(input) {
  const u = await safeUrl(input);
  let page;
  try { page = await get(u.href); } catch { throw Object.assign(new Error('Siteye ulaşılamadı. Adresi kontrol edip tekrar dene.'), { status: 502 }); }
  if (!page.ok) throw Object.assign(new Error('Site ' + page.status + ' koduyla yanıt verdi.'), { status: 502 });
  const html = page.text, final = new URL(page.url);
  const title = pick(html, /<title[^>]*>([\s\S]*?)<\/title>/i), desc = metaContent(html, 'description');
  const imgs = html.match(/<img\b[^>]*>/gi) || [], noAlt = imgs.filter((t) => !/\balt=["'][^"']+["']/i.test(t)).length;
  const links = (html.match(/<a\b[^>]*href=["']([^"'#]+)["']/gi) || []).map((t) => pick(t, /href=["']([^"']+)["']/i));
  const internal = links.filter((h) => h.startsWith('/') || h.includes(final.hostname)).length;
  const [sitemap, robots] = await Promise.all([exists(final.origin + '/sitemap.xml'), exists(final.origin + '/robots.txt')]);
  const kb = Math.round(page.size / 1024);
  const c = (name, level, detail) => ({ name, level, detail }); // level: ok | warn | bad
  const checks = [
    c('Başlık etiketi', !title ? 'bad' : title.length < 15 || title.length > 65 ? 'warn' : 'ok', title ? `${title.length} karakter: "${title.slice(0, 80)}"` : 'Sayfada başlık etiketi yok.'),
    c('Meta açıklaması', !desc ? 'bad' : desc.length < 70 || desc.length > 165 ? 'warn' : 'ok', desc ? `${desc.length} karakter` : 'Meta açıklaması yok.'),
    c('H1 başlığı', /<h1\b/i.test(html) ? 'ok' : 'warn', /<h1\b/i.test(html) ? 'Sayfada H1 var.' : 'Sayfada H1 başlığı yok.'),
    c('Görsel alt metinleri', !imgs.length || !noAlt ? 'ok' : noAlt / imgs.length > 0.3 ? 'bad' : 'warn', `${imgs.length} görselden ${noAlt} tanesinde alt metin eksik.`),
    c('HTTPS', final.protocol === 'https:' ? 'ok' : 'bad', final.protocol === 'https:' ? 'Site güvenli bağlantı kullanıyor.' : 'Site HTTPS kullanmıyor.'),
    c('Mobil görünüm etiketi', /<meta[^>]+name=["']viewport["']/i.test(html) ? 'ok' : 'bad', /<meta[^>]+name=["']viewport["']/i.test(html) ? 'Viewport etiketi var.' : 'Viewport etiketi yok; mobilde sorun çıkar.'),
    c('Site haritası', sitemap ? 'ok' : 'warn', sitemap ? '/sitemap.xml bulundu.' : '/sitemap.xml bulunamadı.'),
    c('robots.txt', robots ? 'ok' : 'warn', robots ? '/robots.txt bulundu.' : '/robots.txt bulunamadı.'),
    c('Arama motoru engeli', /<meta[^>]+name=["']robots["'][^>]*noindex/i.test(html) ? 'bad' : 'ok', /<meta[^>]+name=["']robots["'][^>]*noindex/i.test(html) ? 'Sayfa noindex ile işaretli; Google dizine almaz.' : 'Sayfa dizine alınabilir.'),
    c('Yapılandırılmış veri', /application\/ld\+json/i.test(html) ? 'ok' : 'warn', /application\/ld\+json/i.test(html) ? 'JSON-LD işaretlemesi var.' : 'Yapılandırılmış veri bulunamadı.'),
    c('Sosyal paylaşım etiketleri', metaContent(html, 'og:title') ? 'ok' : 'warn', metaContent(html, 'og:title') ? 'Open Graph etiketleri var.' : 'Open Graph etiketleri yok.'),
    c('Sayfa boyutu', kb > 1500 ? 'bad' : kb > 500 ? 'warn' : 'ok', `HTML boyutu ${kb} KB.`),
    c('Bağlantılar', links.length > 300 ? 'warn' : 'ok', `${internal} iç, ${links.length - internal} dış bağlantı.`),
  ];
  const score = Math.round((checks.reduce((a, k) => a + (k.level === 'ok' ? 1 : k.level === 'warn' ? 0.5 : 0), 0) / checks.length) * 100);
  return { url: final.origin, title, score, checks };
}

module.exports = { analyze, safeUrl };
