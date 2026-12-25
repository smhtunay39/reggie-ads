import { mountEditor } from '/editor.js';
// Tek sayfalık arayüz. Derleme adımı yok; tarayıcı bu dosyayı doğrudan çalıştırır.
// Kullanıcıdan gelen her metin ekrana basılmadan önce esc() ile kaçışlanır.
const app = document.getElementById('app'), toastEl = document.getElementById('toast'), modalEl = document.getElementById('modal');
const S = { signup: false, pickAccount: false, me: null, range: '30', from: '', to: '', plat: 'Meta', tabs: {}, chat: [], draft: {}, seoSel: null };
let H = [], secNo = 0;

const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const n = (v) => Math.round(v).toLocaleString('tr-TR');
const tl = (v) => n(v) + ' ₺';
const roas = (rev, spend) => (spend ? (rev / spend).toFixed(2).replace('.', ',') + 'x' : '–');
const day = (iso) => (iso ? new Date(iso).toLocaleDateString('tr-TR') : '–');
const stamp = (iso) => new Date(iso).toLocaleString('tr-TR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
const on = (fn) => `data-on="${H.push(fn) - 1}"`;
const go = (hash) => { if (location.hash === hash) render(); else location.hash = hash; };

async function api(method, path, body) {
  const res = await fetch('/api' + path, { method, headers: { 'content-type': 'application/json', 'x-requested-with': 'panel' }, body: body ? JSON.stringify(body) : undefined });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error || 'İstek başarısız oldu.'), { status: res.status });
  return data;
}
let toastTimer;
function toast(msg, bad) { toastEl.textContent = msg; toastEl.className = 'show' + (bad ? ' bad' : ''); clearTimeout(toastTimer); toastTimer = setTimeout(() => { toastEl.className = ''; }, 3800); }
// Bir işlemi çalıştırır, sonucu bildirir ve ekranı tazeler.
const act = (fn, okMsg) => async (...a) => { const r = await fn(...a); if (okMsg) toast(typeof okMsg === 'function' ? okMsg(r) : okMsg); await render(); };

// ---------- Yapı taşları ----------
const tag = (text, kind) => `<span class="tag ${kind || ''}">${esc(text)}</span>`;
const btn = (label, fn, cls) => `<button type="button" class="btn ${cls || ''}" ${on(fn)}>${esc(label)}</button>`;
const toggle = (isOn, label, fn) => `<button type="button" class="tg" aria-pressed="${isOn}" aria-label="${esc(label)}" ${on(fn)}></button>`;
const note = (text, kind, label, fn) => `<div class="note ${kind || ''}"><span>${esc(text)}</span>${label ? btn(label, fn, 'sm') : ''}</div>`;
const meter = (pct) => `<div class="meter" aria-hidden="true"><i style="width:${Math.max(0, Math.min(100, pct))}%"></i></div>`;
const kpis = (items) => `<div class="grid" style="--min:180px">${items.map((i) => `<div class="kpi"><b>${esc(i[0])}</b><div><strong>${esc(i[1])}</strong><span>${esc(i[2] || '')}</span></div></div>`).join('')}</div>`;
const seg = (label, opts, cur, pick, soon) => `<div class="seg" role="group" aria-label="${esc(label)}">${opts.map((o) => `<button type="button" aria-pressed="${o === cur}" ${on(() => pick(o))}>${esc(o)}</button>`).join('')}${(soon || []).map((o) => `<button type="button" disabled>${esc(o)} (yakında)</button>`).join('')}</div>`;
const tabs = (key, opts, soon) => { const cur = S.tabs[key] || opts[0]; return [cur, seg(key, opts, cur, (o) => { S.tabs[key] = o; render(); }, soon)]; };
function box(o) {
  const head = o.title ? `<div class="boxhead"><div><span class="no">${String(++secNo).padStart(2, '0')}</span><div><h2>${esc(o.title)}</h2>${o.desc ? `<p>${esc(o.desc)}</p>` : ''}</div></div>${o.act ? btn(o.act[0], o.act[1]) : ''}</div>` : '';
  return o.plain ? `<section class="plain" style="display:flex;flex-direction:column;gap:18px">${head}${o.body}</section>` : `<section class="box">${head}${o.body}</section>`;
}
// Hücreler HTML olarak verilir; kullanıcı verisi çağıran tarafta esc() ile kaçışlanır.
const table = (head, rows, empty, minw) => (rows.length
  ? `<div class="scroll"><table style="--minw:${minw || 640}px"><thead><tr>${head.map((h) => `<th${h[1] ? ' class="right"' : ''}>${esc(h[0])}</th>`).join('')}</tr></thead><tbody>${rows.map((r) => `<tr>${r.map((c, i) => `<td${head[i] && head[i][1] ? ' class="right num"' : ''}>${c}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`
  : `<div class="empty">${esc(empty || 'Kayıt yok.')}</div>`);
const cards = (items, min) => `<div class="grid" style="--min:${min || 260}px">${items.map((i, k) => `<article class="card"><header><span class="no">${String(k + 1).padStart(2, '0')}</span>${i.tag ? tag(i.tag, i.kind) : ''}</header><h3>${esc(i.title)}</h3><p>${esc(i.desc || '')}</p>${i.foot ? `<footer>${i.foot}</footer>` : ''}</article>`).join('')}</div>`;
function field(f) {
  const id = 'f-' + f.name + '-' + H.length;
  if (f.type === 'radio' || f.type === 'check') return `<fieldset class="field"><legend>${esc(f.label)}</legend><div class="choices">${f.opts.map((o) => { const [v, l] = Array.isArray(o) ? o : [o, o]; const sel = f.type === 'check' ? (f.value || []).includes(v) : f.value === v; return `<label><input type="${f.type === 'check' ? 'checkbox' : 'radio'}" name="${f.name}" value="${esc(v)}"${sel ? ' checked' : ''}><span>${esc(l)}</span></label>`; }).join('')}</div></fieldset>`;
  if (f.type === 'select') return `<div class="field"><label for="${id}">${esc(f.label)}</label><select id="${id}" name="${f.name}">${f.opts.map(([v, l]) => `<option value="${esc(v)}"${f.value === v ? ' selected' : ''}>${esc(l)}</option>`).join('')}</select></div>`;
  const attrs = `id="${id}" name="${f.name}" placeholder="${esc(f.ph || '')}"${f.required === false ? '' : ' required'}`;
  return `<div class="field"><label for="${id}">${esc(f.label)}</label>${f.type === 'area' ? `<textarea ${attrs} rows="3">${esc(f.value || '')}</textarea>` : `<input type="${f.type || 'text'}" ${attrs} value="${esc(f.value ?? '')}"${f.type === 'number' ? ' min="0" step="any"' : ''}${f.type === 'password' ? ' minlength="8" autocomplete="' + (f.auto || 'new-password') + '"' : ''}>`}</div>`;
}
const form = (fields, label, handler, extra) => `<form class="f" ${on(handler)}>${fields.map(field).join('')}${extra || ''}<div><button class="btn primary">${esc(label)}</button></div></form>`;
function modal(title, fields, label, handler, intro) {
  modalEl.innerHTML = `<h2>${esc(title)}</h2>${intro ? `<p class="muted" style="margin:0 0 18px">${esc(intro)}</p>` : ''}` + form(fields, label, async (v) => { await handler(v); modalEl.close(); await render(); }, `<div>${btn('Vazgeç', () => modalEl.close(), 'ghost sm')}</div>`);
  modalEl.showModal();
}
function chart(title, daily, key, fmt) {
  const days = [...new Set(daily.map((d) => d.day))].sort();
  const val = (d, p) => (daily.find((q) => q.day === d && q.platform === p) || {})[key] || 0;
  const rows = days.map((d) => [d, val(d, 'Meta'), val(d, 'Google')]), max = Math.max(1, ...rows.map((r) => r[1] + r[2]));
  const tm = rows.reduce((a, r) => a + r[1], 0), tg = rows.reduce((a, r) => a + r[2], 0);
  if (!rows.length) return box({ title, body: '<div class="empty">Bu aralıkta veri yok.</div>' });
  return box({ title, desc: 'Günlük dağılım', body: `<div class="charttop"><strong>${fmt(tm + tg)}</strong><div style="display:flex;gap:10px;flex-wrap:wrap">${tm ? `<span class="pill"><i class="dot"></i>Meta ${fmt(tm)}</span>` : ''}${tg ? `<span class="pill"><i class="dot g"></i>Google ${fmt(tg)}</span>` : ''}</div></div>
    <div class="chart" role="img" aria-label="${esc(title)}: Meta ${fmt(tm)}, Google ${fmt(tg)}">${rows.map((r) => `<div title="${day(r[0])}: Meta ${fmt(r[1])}, Google ${fmt(r[2])}"><i style="height:${Math.round((r[2] / max) * 200)}px"></i><i style="height:${Math.round((r[1] / max) * 200)}px"></i></div>`).join('')}</div>
    <div class="small muted" style="display:flex;justify-content:space-between;padding:0 12px;font-weight:600"><span>${day(days[0])}</span><span>${day(days[days.length - 1])}</span></div>` });
}
const STATUS = { active: ['Aktif', 'ok'], paused: ['Duraklatıldı', ''], draft: ['Taslak', 'warn'] };
const statusTag = (c) => tag(...(STATUS[c.status] || [c.status, '']));
const platCell = (p) => `<i class="dot ${p === 'Google' ? 'g' : ''}"></i>${esc(p)}`;
const sum = (list, k) => list.reduce((a, c) => a + c[k], 0);
const RANGES = [['today', 'Bugün'], ['yesterday', 'Dün'], ['3', '3 gün'], ['7', '7 gün'], ['30', '30 gün'], ['custom', 'Özel']];
const rangeQ = () => (S.range === 'custom' ? 'from=' + S.from + '&to=' + S.to : 'range=' + S.range);
// "Son N gün" Meta Reklam Yöneticisi'ndeki gibi dün biter, bugünü içermez; hangi günleri kapsadığı etikette yazar.
const dayAgo = (k) => { const d = new Date(Date.now() - k * 86400000); return String(d.getDate()).padStart(2, '0') + '.' + String(d.getMonth() + 1).padStart(2, '0'); };
const rangeLabel = () => ({ today: 'Bugün', yesterday: 'Dün', custom: day(S.from) + ' – ' + day(S.to) }[S.range] || 'Son ' + S.range + ' gün (' + dayAgo(Number(S.range)) + ' – ' + dayAgo(1) + ', bugün hariç)');
const localDay = (off) => { const d = new Date(Date.now() - off * 86400000); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); };
// Aktif / pasif süzgeci: pasif, yayında olmayan her şeydir (duraklatılmış ve taslak).
const statusFilter = (key, list) => { const [cur, html] = tabs(key, ['Tümü', 'Aktif', 'Pasif']); return [cur === 'Tümü' ? list : list.filter((q) => (q.status === 'active') === (cur === 'Aktif')), html]; };
const newCampaign = (draft) => { S.draft = draft || {}; go('#/panel/new'); };

// ---------- Meta'da kampanya yayınlama sihirbazı (Kampanya -> Reklam seti -> Reklam) ----------
const PUB_STEPS = ['Kampanya', 'Reklam seti', 'Reklam'];
const PUB_GOALS = [['sales', 'Satış'], ['traffic', 'Trafik'], ['messages', 'Mesaj'], ['engagement', 'Etkileşim'], ['awareness', 'Bilinirlik']];
const PUB_GOAL_HINT = { sales: 'Sitede satın alma. Piksel gerekir.', traffic: 'Siteye olabildiğince çok tıklama.', messages: 'WhatsApp, Messenger ya da Instagram\'dan yazışma başlatır; sitesi olmayan işletmeler için.', engagement: 'Beğeni, yorum ve paylaşım.', awareness: 'Olabildiğince çok kişiye gösterim.' };
const PUB_CHANNELS = [['whatsapp', 'WhatsApp', 'WhatsApp\'tan yaz'], ['messenger', 'Messenger', 'Mesaj gönder'], ['instagram', 'Instagram Direct', 'Mesaj gönder']];
const PUB_CTAS = { SHOP_NOW: 'Alışveriş yap', LEARN_MORE: 'Daha fazla bilgi', ORDER_NOW: 'Sipariş ver', GET_OFFER: 'Teklifi al', SIGN_UP: 'Kaydol', CONTACT_US: 'Bize ulaşın' };
const pubGrab = () => { const f = app.querySelector('form.f'); if (f) Object.assign(S.pub.v, Object.fromEntries(new FormData(f))); delete S.pub.v.file; pubCards(); };
// Çoklu görselde her kartın başlığı ve adresi form alanlarından kartın kendisine taşınır.
const pubCards = () => { const P = S.pub; if (!P) return; (P.cards || []).forEach((c, i) => { for (const k of ['h', 'l']) { const key = 'card_' + k + '_' + i; if (key in P.v) c[k] = String(P.v[key]).trim(); } }); for (const k of Object.keys(P.v)) if (/^card_[hl]_\d+$/.test(k)) delete P.v[k]; };
const PUB_MEDIA = [['image', 'Tek görsel'], ['carousel', 'Çoklu görsel'], ['video', 'Video']];
const mb = (b) => (b / 1048576).toFixed(b < 10485760 ? 1 : 0).replace('.', ',') + ' MB';
const pubVideoHtml = (V) => (!V ? '' : V.state === 'error' ? `<span class="small bad">${esc(V.error || 'Video yüklenemedi.')}</span>`
  : V.state === 'ready' ? `${V.thumb ? `<img class="pubprev" alt="Videonun kapak görseli" referrerpolicy="no-referrer" src="${esc(V.thumb)}">` : ''}<span class="small muted">▶ ${esc(V.name)} · ${mb(V.size)} · Meta'da hazır</span>`
  : `<div class="vidbar" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${V.pct}"><i style="width:${V.pct}%"></i></div><span class="small muted">${esc(V.name)} · ${esc(V.state === 'receiving' ? 'Yükleniyor %' + V.pct : V.state === 'sending' ? 'Meta\'ya gönderiliyor…' : 'Meta videoyu işliyor, bu bir iki dakika sürebilir…')}</span>`);
// Video 512 KB'lık parçalarla sunucuya, oradan Meta'ya gider; ekran yeniden çizilmeden yalnızca durum kutusu güncellenir.
async function pubVideo(P, file) {
  if (!file || !/\.(mp4|mov)$/i.test(file.name)) throw new Error('MP4 ya da MOV bir video seç.');
  if (file.size > 200 * 1048576) throw new Error('Video en çok 200 MB olabilir.');
  const V = P.video = { name: file.name, size: file.size, state: 'receiving', pct: 0 }, alive = () => S.pub === P && P.video === V;
  const paint = () => { const el = document.getElementById('vidbox'); if (el && alive()) { el.innerHTML = pubVideoHtml(V); pubPreviewPaint(); } };
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  paint();
  try {
    const st = await api('POST', '/meta/video', { name: file.name, size: file.size });
    V.token = st.token;
    let off = 0, tries = 0;
    while (off < file.size) {
      if (!alive()) return;
      let res, data = {};
      try { res = await fetch('/api/meta/video/' + st.token + '/chunk?offset=' + off, { method: 'POST', headers: { 'content-type': 'application/octet-stream', 'x-requested-with': 'panel' }, body: file.slice(off, off + st.chunk) }); data = await res.json().catch(() => ({})); } catch { res = null; }
      if (res && res.ok) { off = data.got; tries = 0; V.pct = Math.round((off / file.size) * 100); paint(); }
      else if (res && res.status === 409 && typeof data.got === 'number') off = data.got; // yarıda kalan parça: sunucunun bildiği yerden sürer
      else if (res && res.status !== 409 && res.status < 500 && res.status !== 429) throw new Error(data.error || 'Video yüklenemedi.');
      else { if (++tries > 4) throw new Error((data && data.error) || 'Bağlantı koptu, videoyu yeniden seç.'); await sleep(1500 * tries); }
    }
    await api('POST', '/meta/video/' + st.token + '/finish');
    V.state = 'sending'; paint();
    for (let i = 0; i < 300 && alive(); i++) {
      await sleep(i < 10 ? 2000 : 4000);
      const r = await api('GET', '/meta/video/' + st.token).catch(() => null);
      if (!r) continue;
      if (r.state !== V.state || r.thumb !== V.thumb) { Object.assign(V, { state: r.state, thumb: r.thumb, error: r.error }); paint(); }
      if (r.state === 'ready' || r.state === 'error') return;
    }
    if (alive() && V.state !== 'ready') { Object.assign(V, { state: 'error', error: 'Meta videoyu işlemeyi bitirmedi. Biraz sonra yeniden dene.' }); paint(); }
  } catch (e) { Object.assign(V, { state: 'error', error: e.message }); paint(); }
}
// Seçilen görsel tarayıcıda küçültülür: en uzun kenar 1440 piksel, yaklaşık 500 KB altı JPEG.
function pubImage(file) {
  return new Promise((ok, no) => {
    if (!file || !/^image\/(jpeg|png)$/.test(file.type)) return no(new Error('JPG ya da PNG bir görsel seç.'));
    const rd = new FileReader(); rd.onerror = () => no(new Error('Görsel okunamadı.'));
    rd.onload = () => { const im = new Image(); im.onerror = () => no(new Error('Görsel açılamadı.'));
      im.onload = () => {
        if (im.width < 600 || im.height < 600) return no(new Error('Görsel en az 600 × 600 piksel olmalı.'));
        const k = Math.min(1, 1440 / Math.max(im.width, im.height)), cv = document.createElement('canvas'); cv.width = Math.round(im.width * k); cv.height = Math.round(im.height * k);
        const cx = cv.getContext('2d'); cx.fillStyle = '#fff'; cx.fillRect(0, 0, cv.width, cv.height); cx.drawImage(im, 0, 0, cv.width, cv.height);
        let out; for (const q of [0.9, 0.82, 0.72, 0.6, 0.45]) { out = cv.toDataURL('image/jpeg', q); if (out.length <= 700000) break; }
        out.length <= 700000 ? ok({ data: out, w: cv.width, h: cv.height, name: file.name }) : no(new Error('Görsel çok büyük, daha küçük bir dosya dene.'));
      }; im.src = rd.result; };
    rd.readAsDataURL(file);
  });
}
// ---------- Reklam önizlemesi: yazdıkça güncellenen yaklaşık akış görünümü ----------
const pubPrice = (v) => Number(v).toLocaleString('tr-TR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' ₺';
const pubHost = (u) => { try { return new URL(u).hostname.replace(/^www\./, ''); } catch { return ''; } };
function pubPreviewHtml(c, f) {
  const cta = esc(c.cta || PUB_CTAS[f.cta] || PUB_CTAS.SHOP_NOW), host = esc(c.host || pubHost(f.link) || 'siteniz.com'), ph = (t) => `<span class="ap-ph">${esc(t)}</span>`;
  const im = (src, alt) => (src ? `<img alt="${esc(alt || '')}" referrerpolicy="no-referrer" src="${esc(src)}">` : `<div class="ap-empty">${esc(alt || 'Görsel seçilmedi')}</div>`);
  const strip = (title, desc) => `<div class="ap-strip"><div><span class="ap-host">${host}</span><b>${title}</b>${desc ? `<span class="ap-desc">${desc}</span>` : ''}</div><span class="ap-cta">${cta}</span></div>`;
  const slide = (src, alt, title, desc) => `<div class="ap-card">${im(src, alt)}<div class="ap-cardfoot"><div><b>${title}</b>${desc ? `<span class="ap-desc">${desc}</span>` : ''}</div><span class="ap-cta">${cta}</span></div></div>`;
  const headline = f.headline ? esc(f.headline) : ph('Başlık'), desc = f.description ? esc(f.description) : '';
  let text = f.text ? esc(f.text) : ph('Reklam metni burada görünür'), body, note = '';
  if (c.src === 'post_fb' || c.src === 'post_ig') {
    const post = c.post;
    text = post ? esc(post.text || '') : ph('Gönderi seçilmedi');
    body = `<div class="ap-media">${im(post && post.image, post ? 'Gönderide görsel yok' : 'Gönderi seçilmedi')}</div>` + (c.src === 'post_ig' && f.link ? strip(cta, '') : '');
  } else if (c.src === 'catalog') {
    const fill = (t, p, d) => (t ? esc(t.replace(/\{\{product\.name\}\}/g, p.name).replace(/\{\{product\.(current_price|price|sale_price)\}\}/g, (m0, k) => pubPrice(k === 'price' ? p.price : p.sale_price && k !== 'price' ? p.sale_price : p.price)).replace(/\{\{product\.[a-z_]+\}\}/g, '…')) : esc(d));
    const items = (c.products || []).length ? c.products : [1, 2, 3].map((i) => ({ name: 'Ürün ' + i, price: 0, image: '' }));
    body = `<div class="ap-rail">${items.map((p) => slide(p.image, p.image ? p.name : 'Ürün görseli', fill(f.headline, p, p.name), fill(f.description, p, p.price ? pubPrice(p.sale_price || p.price) : 'Fiyat'))).join('')}</div>`;
    note = (c.products || []).length ? 'Bağlı kataloğundan örnek ürünlerle. Tasarımlı katalogda görseller şablonlu gelir; hangi ürünün gösterileceğini Meta kişiye göre seçer.' : 'Ürün görselleri ve fiyatlar katalogdan gelir; hangi ürünün gösterileceğini Meta kişiye göre seçer.';
  } else if (c.kind === 'carousel') {
    const cs = c.cards.length ? c.cards : [{}, {}];
    body = `<div class="ap-rail">${cs.map((x, i) => slide(x.data, x.data ? x.name : (i + 1) + '. görsel', (f['card_h_' + i] !== undefined ? f['card_h_' + i] : x.h) ? esc(f['card_h_' + i] !== undefined ? f['card_h_' + i] : x.h) : headline, desc)).join('')}</div>`;
  } else if (c.kind === 'video') {
    const V = c.video;
    body = `<div class="ap-media ap-video">${im(V && V.state === 'ready' ? V.thumb : '', V ? (V.state === 'ready' ? 'Kapak görseli' : V.state === 'error' ? 'Video yüklenemedi' : 'Video hazırlanıyor…') : 'Video seçilmedi')}<span class="ap-play" aria-hidden="true">▶</span></div>` + strip(headline, desc);
  } else body = `<div class="ap-media">${im(c.image, 'Görsel seçilmedi')}</div>` + strip(headline, desc);
  return `<div class="ap"><div class="ap-head"><span class="ap-av" aria-hidden="true">${esc((c.page || '?').trim().charAt(0).toLocaleUpperCase('tr'))}</span><div><b>${esc(c.page)}</b><span>Sponsorlu</span></div></div>${text ? `<p class="ap-text">${text}</p>` : ''}${body}<div class="ap-acts" aria-hidden="true"><span>Beğen</span><span>Yorum yap</span><span>Paylaş</span></div></div>
    <p class="small muted">${esc(note || 'Yaklaşık görünüm. Yerleşime göre (akış, hikaye, Reels) kırpma ve metin uzunluğu değişir; kesin hali Meta Reklam Yöneticisi\'ndeki önizlemedir.')}</p>`;
}
function pubPreviewPaint() {
  const el = document.getElementById('adprev'), P = S.pub, f = app.querySelector('form.f');
  if (el && P && P.prev && f) el.innerHTML = pubPreviewHtml(P.prev(), Object.assign({}, P.v, Object.fromEntries(new FormData(f))));
}
app.addEventListener('input', (e) => { if (e.target.closest('form.f') && document.getElementById('adprev')) pubPreviewPaint(); });
app.addEventListener('change', (e) => { if (e.target.closest('form.f') && document.getElementById('adprev')) pubPreviewPaint(); });

async function publishWizard(ms) {
  if (!S.pub) S.pub = { step: 0, max: 0, image: null, v: { objective: 'sales', budget_level: 'adset', daily_budget: 150, advantage: 'on', age_min: 18, age_max: 65, gender: 'all', cta: 'SHOP_NOW', name: S.draft.name || '', aud: S.pubAud || '' } };
  if (S.pubGoal) { Object.assign(S.pub.v, { objective: S.pubGoal, advantage: S.pubAdv === false ? 'off' : 'on' }); if (S.pubGoal !== 'sales') S.pub.v.cta = 'LEARN_MORE'; S.pubGoal = ''; S.pubAdv = null; }
  S.pubAud = '';
  if (S.pubSet) { Object.assign(S.pub.v, { objective: 'sales', source: 'catalog', catset: S.pubSet }); S.pubSet = ''; }
  const P = S.pub, v = P.v, as = P.assets || (P.assets = await api('GET', '/meta/assets')), au = P.auds || (P.auds = await api('GET', '/meta/audiences').catch(() => ({ audiences: [], presets: [] })));
  const audOpts = [['', 'Seçim yok (geniş kitle)']].concat(au.presets.map((x) => ['p:' + x.id, 'Kayıtlı: ' + x.name]), au.audiences.map((x) => ['c:' + x.id, x.type + ': ' + x.name]));
  const goStep = (i) => () => { pubGrab(); if (i <= P.max) { P.step = i; render(); } };
  const next = (check) => (vals) => { Object.assign(v, vals); delete v.file; const err = check && check(); if (err) return toast(err, true); P.step++; P.max = Math.max(P.max, P.step); render(); };
  const back = `<div>${btn('Geri', goStep(P.step - 1), 'ghost sm')}</div>`;
  const head = `<div class="seg" role="group" aria-label="Adımlar">${PUB_STEPS.map((t, i) => `<button type="button" aria-pressed="${i === P.step}"${i > P.max ? ' disabled' : ''} ${on(goStep(i))}>${i + 1}. ${esc(t)}</button>`).join('')}</div>`;
  const safe = note('Kampanya Meta\'da kapalı olarak oluşturulur. Sen reklam yöneticisinden açana kadar hiç harcama yapmaz.', '');
  if (P.step === 0) return head + safe + box({ title: 'Kampanya', desc: ms.account.name, body: form([
    { name: 'name', label: 'Kampanya adı', value: v.name, ph: 'Örn. Kış sezonu satış' },
    { name: 'objective', label: 'Kampanya amacı', type: 'radio', value: v.objective, opts: PUB_GOALS },
    { name: 'budget_level', label: 'Bütçe nerede yönetilsin?', type: 'radio', value: v.budget_level, opts: [['adset', 'Reklam setinde'], ['campaign', 'Kampanyada (Meta setler arasında dağıtır)']] },
    { name: 'daily_budget', label: 'Günlük bütçe (₺)', type: 'number', value: v.daily_budget },
  ], 'İlerle', next(() => (!(Number(v.daily_budget) >= 1) ? 'Günlük bütçeyi yaz.' : ''))) + '<p class="small muted">' + PUB_GOALS.map((g) => '<b>' + esc(g[1]) + ':</b> ' + esc(PUB_GOAL_HINT[g[0]])).join(' ') + ' Potansiyel müşteri formu ve uygulama kampanyaları sonraki aşamada eklenecek.</p>' });
  if (P.step === 1) {
    const sales = v.objective === 'sales';
    if (sales && !as.pixels.length) return head + box({ title: 'Reklam seti', body: note('Bu reklam hesabında piksel bulunamadı. Satış kampanyası için piksel şart; Trafik ya da Bilinirlik amacını seçebilirsin.', 'warn', 'Amaca dön', goStep(0)) });
    return head + box({ title: 'Reklam seti', desc: 'Kime ve nasıl gösterilecek', body: form([
      { name: 'adset_name', label: 'Reklam seti adı (isteğe bağlı)', value: v.adset_name || '', required: false, ph: 'Boş bırakılırsa kampanya adından üretilir' },
    ].concat(sales ? [{ name: 'pixel_id', label: 'Satışları ölçecek piksel', type: 'radio', value: v.pixel_id || as.pixels[0].id, opts: as.pixels.map((x) => [x.id, x.name]) }] : []).concat([
      { name: 'aud', label: 'Hedef kitle (kayıtlı kitle seçilirse yaş, cinsiyet ve ilgi alanları ondan alınır)', type: 'select', value: v.aud || '', opts: audOpts },
      { name: 'advantage', label: 'Advantage+ kitle (Meta kitleyi kendisi genişletir)', type: 'radio', value: v.advantage, opts: [['on', 'Açık (önerilen)'], ['off', 'Kapalı, yaş aralığına sadık kal']] },
      { name: 'age_min', label: 'En düşük yaş', type: 'number', value: v.age_min },
      { name: 'age_max', label: 'En yüksek yaş (Advantage+ açıkken dikkate alınmaz)', type: 'number', value: v.age_max },
      { name: 'gender', label: 'Cinsiyet', type: 'radio', value: v.gender, opts: [['all', 'Hepsi'], ['female', 'Kadın'], ['male', 'Erkek']] },
      { name: 'end_date', label: 'Bitiş tarihi (isteğe bağlı)', type: 'date', value: v.end_date || '', required: false },
    ]), 'İlerle', next(() => { const lo = Number(v.age_min), hi = Number(v.age_max); return lo < 18 || hi > 65 || lo > hi ? 'Yaş aralığı 18 ile 65 arasında olmalı.' : v.advantage === 'on' && lo > 25 ? 'Advantage+ kitle açıkken en düşük yaş 25\'ten büyük olamaz.' : ''; }), back) +
      '<p class="small muted">Konum: Türkiye. Yerleşimler Meta tarafından otomatik seçilir. Kayıtlı ve özel kitleler Hedef kitle aşamasında eklenecek.</p>' });
  }
  if (!as.pages.length) return head + box({ title: 'Reklam', body: note('Meta bu bağlantı için hiç Facebook sayfası göstermedi. Yeniden bağlanırken Meta izin ekranında reklamın çıkacağı sayfayı ve işletmeyi seçili bırak. Bağlanan kişi o sayfada yetkili olmalı.', 'warn', S.me.role === 'owner' ? 'Yeniden bağlan' : '', async () => { location.href = (await api('POST', '/meta/connect')).url; }) + `<div>${btn('Sayfaları yeniden yükle', () => { pubGrab(); P.assets = null; render(); }, 'ghost sm')}</div>` });
  // Kreatif kaynağı: görsel yükleme, mevcut gönderi ya da katalog.
  const pg = as.pages.find((x) => x.id === v.page_id) || as.pages[0], sales = v.objective === 'sales', hasCat = sales && (as.catalogs || []).some((k) => k.sets.length);
  const msg = v.objective === 'messages', chans = PUB_CHANNELS.filter((x) => x[0] !== 'instagram' || pg.instagram), chan = msg ? (chans.find((x) => x[0] === v.channel) || chans[0]) : null;
  const SRC = msg ? [['upload', 'Manuel yükleme']] : [['upload', 'Manuel yükleme'], ['post_fb', 'Facebook gönderisi']].concat(pg.instagram && ms.instagram ? [['post_ig', 'Instagram gönderisi']] : [], hasCat ? [['catalog', 'Katalog']] : []);
  if (!SRC.some((x) => x[0] === v.source)) v.source = 'upload';
  if (msg && P.media === 'carousel') P.media = 'image';
  if (!SRC.some((x) => x[0] === v.source)) v.source = 'upload';
  const src = v.source, setSrc = (o) => { pubGrab(); v.source = SRC.find((x) => x[1] === o)[0]; v.post_id = ''; render(); };
  const srcSeg = `<div class="field"><span class="flabel">Kreatif kaynak</span>${seg('Kreatif kaynak', SRC.map((x) => x[1]), SRC.find((x) => x[0] === src)[1], setSrc)}${!hasCat && sales ? `<span class="small muted">${esc(as.catalogError ? 'Katalog okunamadı: ' + as.catalogError : 'Katalog seçeneği, bu reklam hesabının işletmesinde ürün seti olan bir katalog bulununca açılır. Entegrasyon ekranında eksik izin var mı kontrol et.')}</span>` : ''}</div>`;
  // Sayfa seçimi gönderi listesini ve Instagram seçeneğini değiştirdiği için form dışında, anında uygulanır.
  const pageSeg = `<div class="field"><span class="flabel">Hangi sayfa adına yayınlansın?</span><div class="choices">${as.pages.map((x) => `<button type="button" class="btn ghost sm${x.id === pg.id ? ' on' : ''}" aria-pressed="${x.id === pg.id}" ${on(() => { pubGrab(); v.page_id = x.id; v.post_id = ''; render(); })}>${esc(x.name + (x.instagram ? ' · @' + x.instagram.username : ' · Instagram bağlı değil'))}</button>`).join('')}</div></div>`;
  let media = '';
  const kind = src === 'upload' ? (PUB_MEDIA.some((x) => x[0] === P.media) ? P.media : 'image') : '', cards = P.cards || (P.cards = []);
  const kinds = PUB_MEDIA.filter((x) => !msg || x[0] !== 'carousel');
  const kindSeg = `<div class="field"><span class="flabel">Biçim</span>${seg('Biçim', kinds.map((x) => x[1]), (PUB_MEDIA.find((x) => x[0] === kind) || PUB_MEDIA[0])[1], (o) => { pubGrab(); P.media = PUB_MEDIA.find((x) => x[1] === o)[0]; render(); })}</div>`;
  if (kind === 'carousel') media = kindSeg + `<div class="field"><label for="pubfiles">Görseller (2 ile 10 arası, JPG ya da PNG, en az 600 × 600)</label><input id="pubfiles" type="file" name="file" multiple accept="image/jpeg,image/png" ${on(async (files) => {
      pubGrab(); const room = 10 - cards.length, list = [].concat(files).slice(0, Math.max(0, room)); let bad = '';
      if (!list.length) return toast('En çok 10 görsel eklenebilir.', true);
      toast(list.length + ' görsel Meta\'ya yükleniyor…');
      for (const f of list) { try { const im = await pubImage(f), up = await api('POST', '/meta/image', { image: im.data }); cards.push({ hash: up.hash, data: im.data, name: im.name, h: '', l: '' }); } catch (e) { bad = f.name + ': ' + e.message; } }
      pubGrab(); await render(); toast(bad || cards.length + ' görsel hazır.', !!bad);
    })}><span class="small muted">Kartlar bu sırayla gösterilir. Başlığı ya da adresi boş bırakılan kart, aşağıdaki genel başlığı ve adresi kullanır.</span>${cards.length ? `<div class="cards-up">${cards.map((c, i) => `<div class="cardup"><img alt="${esc(c.name)}" src="${esc(c.data)}"><input type="text" name="card_h_${i}" aria-label="${i + 1}. kartın başlığı" placeholder="${i + 1}. kart başlığı" maxlength="100" value="${esc(c.h || '')}"><input name="card_l_${i}" type="url" aria-label="${i + 1}. kartın adresi" placeholder="Adres (isteğe bağlı)" value="${esc(c.l || '')}"><div class="rowact">${i ? `<button type="button" class="icon" aria-label="${i + 1}. kartı öne al" ${on(() => { pubGrab(); cards.splice(i - 1, 0, cards.splice(i, 1)[0]); render(); })}>←</button>` : ''}<button type="button" class="icon danger" aria-label="${i + 1}. kartı kaldır" ${on(() => { pubGrab(); cards.splice(i, 1); render(); })}>🗑</button></div></div>`).join('')}</div>` : ''}</div>`;
  else if (kind === 'video') media = kindSeg + `<div class="field"><label for="pubvideo">Reklam videosu (MP4 ya da MOV, en çok 200 MB)</label><input id="pubvideo" type="file" name="file" accept="video/mp4,video/quicktime,.mp4,.mov" ${on((file) => pubVideo(P, file))}><div id="vidbox" class="vidbox" aria-live="polite">${pubVideoHtml(P.video)}</div><span class="small muted">Video önce panele, oradan Meta'ya yüklenir. Meta işlemeyi bitirince kapak görseli burada görünür; o zamana kadar metinleri doldurabilirsin.</span></div>`;
  else if (src === 'upload') media = kindSeg + `<div class="field"><label for="pubfile">Reklam görseli (JPG ya da PNG, en az 600 × 600)</label><input id="pubfile" type="file" name="file" accept="image/jpeg,image/png" ${on(async (file) => { pubGrab(); P.image = await pubImage(file); render(); })}>${P.image ? `<img class="pubprev" alt="Seçilen reklam görseli" src="${esc(P.image.data)}"><span class="small muted">${esc(P.image.name)} · ${P.image.w} × ${P.image.h}</span>` : ''}</div>`;
  else if (src === 'post_fb' || src === 'post_ig') {
    const key = pg.id + ':' + src; P.posts = P.posts || {};
    let posts = P.posts[key], err = '';
    if (!posts) { try { posts = P.posts[key] = (await api('GET', '/meta/posts?page_id=' + encodeURIComponent(pg.id) + '&source=' + (src === 'post_ig' ? 'ig' : 'fb'))).posts; } catch (e) { posts = []; err = e.message; } }
    media = `<div class="field"><span class="flabel">${src === 'post_ig' ? 'Instagram' : 'Facebook'} gönderisi seç</span>${err ? note(err, 'bad') : posts.length ? `<div class="posts">${posts.map((x) => `<button type="button" class="post${v.post_id === x.id ? ' sel' : ''}" aria-pressed="${v.post_id === x.id}" ${on(() => { pubGrab(); v.post_id = x.id; render(); })}>${x.image ? `<img alt="" loading="lazy" referrerpolicy="no-referrer" src="${esc(x.image)}">` : '<span class="noimg">Görsel yok</span>'}<span class="cap">${x.video ? '▶ ' : ''}${esc(x.text || 'Metinsiz gönderi')}</span><span class="small muted">${day(x.at)}</span></button>`).join('')}</div>` : '<div class="empty">Bu hesapta gönderi bulunamadı.</div>'}</div>`;
  }
  const catOpts = (as.catalogs || []).flatMap((k) => k.sets.map((x) => [k.id + ':' + x.id, k.name + ' › ' + x.name + ' (' + n(x.count) + ' ürün)']));
  const F = [
    { name: 'ad_name', label: 'Reklam adı (isteğe bağlı)', value: v.ad_name || '', required: false, ph: 'Boş bırakılırsa kampanya adından üretilir' },
  ].concat(as.pixels.length ? [{ name: 'track', label: 'Takip: internet sitesi olayları (piksel)', type: 'radio', value: v.track || 'on', opts: [['on', 'Açık · ' + ((as.pixels.find((x) => x.id === v.pixel_id) || as.pixels[0]).name)], ['off', 'Kapalı']] }] : [])
    .concat(src === 'catalog' ? [{ name: 'catset', label: 'Katalog ve ürün seti', type: 'select', value: v.catset || catOpts[0][0], opts: catOpts }] : [])
    .concat(src === 'post_fb' ? [] : src === 'post_ig' ? [] : [
      { name: 'text', label: 'Reklam metni', type: 'area', value: v.text || '', ph: 'Görselin üstünde görünen ana metin' },
      { name: 'headline', label: src === 'catalog' ? 'Başlık (boşsa ürün adı kullanılır)' : 'Başlık', value: v.headline || '', required: src !== 'catalog', ph: src === 'catalog' ? '{{product.name}}' : 'Örn. Yeni sezon çoraplar' },
      { name: 'description', label: src === 'catalog' ? 'Açıklama (boşsa ürün fiyatı kullanılır)' : 'Açıklama (isteğe bağlı)', value: v.description || '', required: false, ph: src === 'catalog' ? '{{product.price}}' : '' },
    ]).concat(src === 'post_fb' || msg ? [] : [
      { name: 'link', label: src === 'catalog' ? 'Site adresi (ürünler kendi sayfasına gider)' : 'Tıklayınca gidilecek adres', type: 'url', value: v.link || '', ph: 'https://' },
      { name: 'cta', label: 'Düğme yazısı', type: 'radio', value: v.cta, opts: as.ctas.map((k) => [k, PUB_CTAS[k] || k]) },
    ]);
  const send = (vals) => { Object.assign(v, vals); delete v.file;
    pubCards();
    if (kind === 'image' && !P.image) return toast('Reklam görseli seç.', true);
    if (kind === 'carousel' && cards.length < 2) return toast('Çoklu görsel için en az 2 görsel ekle.', true);
    if (kind === 'video' && !(P.video && P.video.state === 'ready')) return toast(P.video && P.video.state !== 'error' ? 'Video henüz hazır değil, Meta işlemeyi bitirince gönderebilirsin.' : 'Reklam videosunu seç.', true);
    if ((src === 'post_fb' || src === 'post_ig') && !v.post_id) return toast('Reklam yapılacak gönderiyi seç.', true);
    const page = pg, cs = String(v.catset || (catOpts[0] || [''])[0]).split(':');
    modal('Meta\'ya gönder', [], 'Kapalı olarak oluştur', async () => {
      const pre = String(v.aud || '').startsWith('p:') ? au.presets.find((x) => 'p:' + x.id === v.aud) : null, one = String(v.aud || '').startsWith('c:') ? [v.aud.slice(2)] : [];
      const tgt = pre ? { age_min: pre.age_min, age_max: pre.age_max, gender: pre.gender, interests: pre.interests, include_audiences: pre.include.map((x) => x.id), exclude_audiences: pre.exclude.map((x) => x.id) } : { age_min: Number(v.age_min), age_max: Number(v.age_max), include_audiences: one };
      const r = await api('POST', '/meta/publish', { ...v, ...tgt, source: src, channel: chan ? chan[0] : '', page_id: page.id, pixel_id: v.pixel_id || (as.pixels[0] || {}).id || '', track: v.track !== 'off', catalog_id: cs[0], product_set_id: cs[1], advantage: v.advantage !== 'off', daily_budget: Number(v.daily_budget), image: kind === 'image' ? P.image.data : '', media: kind, cards: kind === 'carousel' ? cards.map((c) => ({ hash: c.hash, headline: c.h, link: c.l })) : [], video: kind === 'video' ? P.video.token : '' });
      S.pub = null; S.draft = {}; S.plat = 'Meta'; toast('"' + r.name + '" Meta\'da kapalı olarak oluşturuldu.'); location.hash = '#/panel/ads';
    }, '"' + v.name + '" · ' + (PUB_GOALS.find((g) => g[0] === v.objective) || [])[1] + ' · günlük ' + tl(Number(v.daily_budget)) + ' · ' + SRC.find((x) => x[0] === src)[1] + (kind && kind !== 'image' ? ' (' + PUB_MEDIA.find((x) => x[0] === kind)[1].toLocaleLowerCase('tr') + ')' : '') + ' · ' + page.name + (page.instagram ? ' ve @' + page.instagram.username : '') + '. Kampanya, reklam seti ve reklam Meta\'da kapalı olarak oluşturulacak; açana kadar harcama olmaz.'); };
  // Katalog önizlemesi için panelde bağlı katalogdan birkaç örnek ürün alınır (yoksa boş kartlar gösterilir).
  if (src === 'catalog' && !P.prevProducts) P.prevProducts = await api('GET', '/catalog/products').then((r) => r.products.filter((x) => x.image).slice(0, 5)).catch(() => []);
  const selPost = (src === 'post_fb' || src === 'post_ig') ? ((P.posts || {})[pg.id + ':' + src] || []).find((x) => x.id === v.post_id) : null;
  P.prev = () => ({ src, kind, cta: chan ? chan[2] : '', host: chan ? chan[1] : '', page: pg.name, image: P.image && P.image.data, cards, video: P.video, post: selPost, products: P.prevProducts || [] });
  const preview = `<aside class="adprev" aria-label="Reklam önizlemesi"><span class="flabel">Önizleme</span><div id="adprev">${pubPreviewHtml(P.prev(), v)}</div></aside>`;
  return head + box({ title: 'Reklam', desc: 'İnsanların göreceği içerik', body: '<div class="pubgrid"><div class="pubmain">' + pageSeg + (msg ? `<div class="field"><span class="flabel">Mesaj hangi uygulamada açılsın?</span>${seg('Mesaj uygulaması', chans.map((x) => x[1]), chan[1], (o) => { pubGrab(); v.channel = chans.find((x) => x[1] === o)[0]; render(); })}<span class="small muted">${esc(chan[0] === 'whatsapp' ? 'Facebook sayfana bir WhatsApp Business numarası bağlı olmalı; değilse Meta reklamı kabul etmez.' : chan[0] === 'instagram' ? 'Mesajlar @' + pg.instagram.username + ' hesabının gelen kutusuna düşer.' : 'Mesajlar ' + pg.name + ' sayfasının Messenger gelen kutusuna düşer.')}</span></div>` : '') + (SRC.length > 1 ? srcSeg : '') + form(F, 'Meta\'ya gönder', send, back).replace(/^<form[^>]*>/, (m0) => m0 + media) +
    (src === 'catalog' ? '<p class="small muted">Katalog reklamında görseller ve fiyatlar katalogdan gelir. Metinlerde {{product.name}}, {{product.current_price}} (indirim varsa indirimli fiyat), {{product.brand}} gibi alanları kullanabilirsin; Meta her ürün için doldurur.</p>' : src === 'post_fb' ? '<p class="small muted">Facebook gönderisi olduğu gibi reklam olur; metni ve bağlantısı gönderiden gelir.</p>' : '') + '</div>' + preview + '</div>' });
}

// ---------- Panel ekranları ----------
// ---------- Reklam seti ve reklam düzenleme ekranı ----------
// Değerler Meta'dan okunur; kaydedince yalnızca değişen alanlar Meta'ya yazılır.
async function nodeEdit(A) {
  const E = A.edit, close = () => { A.edit = A.editData = null; };
  let D;
  try { D = A.editData && A.editData.id === E.id ? A.editData : (A.editData = Object.assign((await api('GET', '/meta/nodes/' + E.id + '/detail')).detail, { v: {}, found: [] })); } catch (e) { close(); throw e; }
  const v = D.v, fd = () => new FormData(app.querySelector('form.f')), grab = () => { const f = app.querySelector('form.f'); if (!f) return; const d = fd(); Object.assign(v, Object.fromEntries(d)); for (const k of ['inc', 'exc', 'ints']) if (f.querySelector(`[name=${k}]`)) v[k] = d.getAll(k); };
  const val = (k, d) => (v[k] !== undefined ? v[k] : d);
  const top = `<div class="crumbs">${btn('← Listeye dön', () => { close(); render(); }, 'ghost sm')}</div>`;
  const save = (title, warn, body) => modal(title, [], 'Meta\'ya kaydet', async () => { await api('PATCH', '/meta/nodes/' + E.id, body); close(); toast('Değişiklikler Meta\'ya kaydedildi.'); }, warn);
  if (!D.can_write) return top + box({ title: D.name, body: note('Bu bağlantıda yönetme izni yok; düzenleme için Entegrasyon ekranından yönetme izniyle yeniden bağlan.', 'warn') });
  if (D.level === 'adset') {
    const auds = [...new Map(D.audiences.concat(D.include, D.exclude).map((a) => [a.id, a])).values()].map((a) => [a.id, a.name || a.id]);
    const ints = D.ints || (D.ints = D.interests.slice());
    const intBox = D.complex ? note('Bu reklam setinde ilgi alanı dışında ayrıntılı hedefleme (davranış, demografi ya da birden çok grup) var. Panel bunları değiştirmez, olduğu gibi korur; değiştirmek için Meta Reklam Yöneticisi\'ni kullan.', 'info')
      : `<fieldset class="field"><legend>İlgi alanları (işareti kaldırılan çıkarılır)</legend>${ints.length ? `<div class="choices">${ints.map((i) => `<label><input type="checkbox" name="ints" value="${esc(i.id)}"${(v.ints ? v.ints.includes(i.id) : true) ? ' checked' : ''}><span>${esc(i.name)}</span></label>`).join('')}</div>` : '<span class="small muted">İlgi alanı seçili değil.</span>'}
        <div class="search"><input type="search" name="iq" aria-label="İlgi alanı ara" placeholder="İlgi alanı ara: çorap, moda, spor…" value="${esc(val('iq', ''))}"><button type="button" class="btn sm" ${on(async () => { grab(); const q = (v.iq || '').trim(); if (q.length < 2) return toast('Aramak için en az 2 harf yaz.', true); D.found = (await api('GET', '/meta/interests?q=' + encodeURIComponent(q))).interests; if (!D.found.length) toast('Bu aramada ilgi alanı bulunamadı.', true); render(); })}>Ara</button></div>
        ${D.found.length ? `<div class="rowact">${D.found.filter((f) => !ints.some((i) => i.id === f.id)).slice(0, 12).map((f) => btn('+ ' + f.name, () => { grab(); ints.push({ id: f.id, name: f.name }); if (v.ints) v.ints.push(f.id); render(); }, 'ghost sm')).join('')}</div>` : ''}</fieldset>`;
    const F = [{ name: 'name', label: 'Reklam seti adı', value: val('name', D.name) }]
      .concat(D.daily_budget != null ? [{ name: 'daily_budget', label: 'Günlük bütçe (₺)', type: 'number', value: val('daily_budget', D.daily_budget) }] : [])
      .concat([{ name: 'end_date', label: 'Bitiş tarihi (boş bırakılırsa süresiz)', type: 'date', value: val('end_date', D.end_date), required: false },
        { name: 'advantage', label: 'Advantage+ kitle (Meta kitleyi kendisi genişletir)', type: 'radio', value: val('advantage', D.advantage ? 'on' : 'off'), opts: [['on', 'Açık'], ['off', 'Kapalı, yaş aralığına sadık kal']] },
        { name: 'age_min', label: 'En düşük yaş', type: 'number', value: val('age_min', D.age_min) },
        { name: 'age_max', label: 'En yüksek yaş (Advantage+ açıkken dikkate alınmaz)', type: 'number', value: val('age_max', D.age_max) },
        { name: 'gender', label: 'Cinsiyet', type: 'radio', value: val('gender', D.gender), opts: [['all', 'Hepsi'], ['female', 'Kadın'], ['male', 'Erkek']] }])
      .concat(auds.length ? [{ name: 'inc', label: 'Dahil edilen kitleler (yalnızca bu kitlelere gösterilir)', type: 'check', value: v.inc || D.include.map((a) => a.id), opts: auds },
        { name: 'exc', label: 'Hariç tutulan kitleler', type: 'check', value: v.exc || D.exclude.map((a) => a.id), opts: auds }] : []);
    const submit = () => {
      grab();
      const lo = Number(v.age_min), hi = Number(v.age_max), adv = v.advantage === 'on';
      if (!(lo >= 18) || !(hi <= 65) || lo > hi) return toast('Yaş aralığı 18 ile 65 arasında olmalı.', true);
      if (adv && lo > 25) return toast('Advantage+ kitle açıkken en düşük yaş 25\'ten büyük olamaz.', true);
      const same = (a, b) => JSON.stringify([...a].sort()) === JSON.stringify([...b].sort()), body = {}, T = {}, inc = v.inc || D.include.map((a) => a.id), exc = v.exc || D.exclude.map((a) => a.id), keep = D.complex ? null : ints.filter((i) => (v.ints || ints.map((x) => x.id)).includes(i.id));
      if ((v.name || '').trim() && v.name.trim() !== D.name) body.name = v.name.trim();
      if (D.daily_budget != null && Number(v.daily_budget) !== D.daily_budget) body.daily_budget = Number(v.daily_budget);
      if ((v.end_date || '') !== D.end_date) body.end_date = v.end_date || '';
      if (adv !== D.advantage || lo !== D.age_min || (!adv && hi !== D.age_max)) Object.assign(T, { advantage: adv, age_min: lo, age_max: hi });
      if (v.gender !== D.gender) T.gender = v.gender;
      if (inc.some((x) => exc.includes(x))) return toast('Aynı kitle hem dahil hem hariç olamaz.', true);
      if (!same(inc, D.include.map((a) => a.id))) T.include = inc;
      if (!same(exc, D.exclude.map((a) => a.id))) T.exclude = exc;
      if (keep && !same(keep.map((i) => i.id), D.interests.map((i) => i.id))) T.interests = keep;
      if (Object.keys(T).length) body.targeting = T;
      if (!Object.keys(body).length) return toast('Değişiklik yok.', true);
      save('Reklam seti güncellensin mi?', '"' + D.name + '" Meta\'da hemen güncellenir.' + (body.targeting ? ' Yayındaki reklam setinde hedefleme değişikliği Meta\'nın öğrenme sürecini yeniden başlatabilir.' : ''), body);
    };
    const info = [['Optimizasyon', D.goal], ['İlişkilendirme', D.attribution], ['Konum', (D.countries.join(', ') || '–') + (D.other_geo ? ' ve bölge/şehir seçimleri' : '')], ['Yerleşim', D.manual_placements ? 'Elle seçilmiş' : 'Otomatik']].filter((x) => x[1]);
    return top + box({ title: 'Reklam setini düzenle', desc: D.name, body: form(F, 'Kaydet', submit, intBox) + `<p class="small muted">${info.map((x) => '<b>' + esc(x[0]) + ':</b> ' + esc(x[1])).join(' · ')}. Bu alanlar panelden değiştirilmez ve kaydederken olduğu gibi korunur.</p>` });
  }
  const thumb = D.thumb ? `<img class="pubprev" alt="Reklamın görseli" referrerpolicy="no-referrer" src="${esc(D.thumb)}">` : '';
  const KIND = { image: 'Tek görsel', carousel: 'Çoklu görsel', video: 'Video', catalog: 'Katalog', post: 'Mevcut gönderi' }[D.kind];
  const F = [{ name: 'name', label: 'Reklam adı', value: val('name', D.name) }].concat(!D.editable ? [] : [
    { name: 'text', label: 'Reklam metni', type: 'area', value: val('text', D.text) },
    { name: 'headline', label: 'Başlık', value: val('headline', D.headline), required: false },
    { name: 'description', label: 'Açıklama (isteğe bağlı)', value: val('description', D.description), required: false },
  ], D.editable && !D.messaging ? [
    { name: 'link', label: 'Site adresi', type: 'url', value: val('link', D.link) },
    { name: 'cta', label: 'Düğme', type: 'select', value: val('cta', D.cta), opts: Object.entries(PUB_CTAS).concat(D.cta && !PUB_CTAS[D.cta] ? [[D.cta, D.cta]] : []) },
  ] : []);
  const submit = (vals) => {
    Object.assign(v, vals);
    const body = {}, C = {};
    if ((v.name || '').trim() && v.name.trim() !== D.name) body.name = v.name.trim();
    if (D.editable) for (const k of ['text', 'headline', 'description', 'link', 'cta']) if (v[k] !== undefined && String(v[k]).trim() !== D[k]) C[k] = String(v[k]).trim();
    if (C.cta && !PUB_CTAS[C.cta]) delete C.cta;
    if (Object.keys(C).length) body.creative = C;
    if (!Object.keys(body).length) return toast('Değişiklik yok.', true);
    save('Reklam güncellensin mi?', '"' + D.name + '" Meta\'da hemen güncellenir.' + (body.creative ? ' İçerik değişince Meta reklamı yeniden incelemeye alır; eski reklamdaki beğeni ve yorumlar yeni içeriğe taşınmaz.' : ''), body);
  };
  return top + box({ title: 'Reklamı düzenle', desc: D.name + ' · ' + KIND, body: (D.editable ? '' : note(D.reason, 'info')) + thumb + form(F, 'Kaydet', submit) +
    (D.editable ? `<p class="small muted">Görsel ya da video buradan değiştirilmez; aynı medya korunur. ${D.messaging ? 'Mesaj reklamında düğme ve hedef sabittir. ' : ''}${D.kind === 'carousel' ? 'Kartların kendi başlıkları ve adresleri korunur. ' : ''}Yeni medya için yeni bir reklam oluştur.</p>` : '') });
}

// ---------- Strateji önerileri: hazır kurgular ----------
async function playbookLib(owner) {
  const L = S.lib || (S.lib = { cat: 'Tümü', biz: 'Tümü', pick: null, vids: null, sel: [], page: '' });
  const d = await api('GET', '/playbooks'), sig = d.signals, GOAL = Object.fromEntries(PUB_GOALS);
  if (!sig.linked) return note('Öneriler Meta hesabındaki veriye göre hazırlanır; önce Meta hesabını bağla.', 'warn', 'Entegrasyona git', () => go('#/panel/integ'));
  const run = async (pb, body) => {
    const r = await api('POST', '/playbooks/' + pb.id + '/apply', body || {});
    L.pick = null; L.vids = null; L.sel = [];
    const made = (r.created.length ? r.created.length + ' yeni kitle oluşturuldu' : 'Kitleler zaten vardı') + (r.reused.length && r.created.length ? ', ' + r.reused.length + ' kitle yeniden kullanıldı' : '') + '.';
    if (!r.preset_id) { toast(made + ' Benzer kitle henüz kurulamadı: ' + r.pending[0].error + ' Kaynak kitle Meta\'da dolunca (genelde birkaç saat) aynı öneriyi yeniden kur.', true); return render(); }
    toast(made + (r.pending.length ? ' Bir benzer kitle kurulamadı: ' + r.pending[0].error : '') + ' Şimdi kampanyayı tamamla.');
    S.pub = null; S.pubAud = 'p:' + r.preset_id; S.pubGoal = r.objective; S.pubAdv = r.advantage; go('#/panel/new');
  };
  const confirm = (pb, body) => modal('Öneri kurulsun mu?', [], 'Kitleleri kur ve devam et', () => run(pb, body), '"' + pb.title + '" için gereken kitleler Meta\'da oluşturulacak (aynı isimde varsa yeniden kullanılır) ve kampanya oluşturma ekranı bu hedeflemeyle açılacak. Kampanya sen görseli ve metni girip gönderene kadar oluşmaz.');
  // Video seçimi isteyen öneri: sayfanın videoları izlenmeye göre sıralı gelir.
  if (L.pick) {
    const pb = d.playbooks.find((x) => x.id === L.pick), page = sig.pages.find((x) => x.id === L.page) || sig.pages[0];
    if (!L.vids || L.vidsPage !== page.id) { L.vids = (await api('GET', '/meta/videos?page_id=' + page.id)).videos; L.vidsPage = page.id; L.sel = L.sel.filter((id) => L.vids.some((v) => v.id === id)); }
    const pageSeg = sig.pages.length > 1 ? `<div class="field"><span class="flabel">Hangi sayfanın videoları?</span><div class="seg" role="group" aria-label="Sayfa">${sig.pages.map((x) => `<button type="button" class="${x.id === page.id ? 'on' : ''}" aria-pressed="${x.id === page.id}" ${on(() => { L.page = x.id; L.sel = []; render(); })}>${esc(x.name)}</button>`).join('')}</div></div>` : '';
    const grid = L.vids.length ? `<div class="posts" style="grid-template-columns:repeat(auto-fill,minmax(190px,1fr))">${L.vids.map((v) => `<button type="button" class="post${L.sel.includes(v.id) ? ' sel' : ''}" aria-pressed="${L.sel.includes(v.id)}" ${on(() => { L.sel = L.sel.includes(v.id) ? L.sel.filter((x) => x !== v.id) : L.sel.concat(v.id).slice(0, 20); render(); })}>${v.image ? `<img alt="" loading="lazy" referrerpolicy="no-referrer" src="${esc(v.image)}">` : '<div class="ap-empty">Kapak yok</div>'}<b>${esc(v.title)}</b><span class="small muted">${n(v.views)} izlenme${v.seconds ? ' · ' + v.seconds + ' sn' : ''}${v.at ? ' · ' + day(v.at) : ''}</span></button>`).join('')}</div>`
      : note('Bu Facebook sayfasında video bulunamadı. Yalnızca Instagram\'da paylaşılan Reels videoları Meta tarafından bu yolla seçtirilmiyor; onlar için "Instagram takipçi ve etkileşenlerine benzeyenler" önerisini kullan.', 'info');
    return `<div class="crumbs">${btn('← Önerilere dön', () => { L.pick = null; render(); }, 'ghost sm')}</div>` + box({ title: pb.title, desc: 'Kitleye girecek videoları seç (en çok izlenen başta)', body: pageSeg + grid +
      `<div class="rowact" style="justify-content:flex-start">${owner && L.vids.length ? btn(L.sel.length ? L.sel.length + ' videoyla kur' : 'Video seç', () => (L.sel.length ? confirm(pb, { page_id: page.id, video_ids: L.sel }) : toast('En az bir video seç.', true)), 'primary') : ''}</div>
      <p class="small muted">Kitle, seçilen videoları son bir yılda en az 10 saniye izleyenlerden oluşur. Çok az izlenen videodan kurulan kitle reklam göstermek için yetersiz kalabilir.</p>` });
  }
  const cats = ['Tümü'].concat(d.cats), biz = [['Tümü', 'Tümü']].concat(Object.entries(d.biz)), bizKey = (biz.find((x) => x[1] === L.biz) || biz[0])[0];
  const shown = d.playbooks.filter((pb) => (L.cat === 'Tümü' || pb.cat === L.cat) && (bizKey === 'Tümü' || pb.biz.includes(bizKey))).sort((x, y) => x.missing.length - y.missing.length);
  const have = [['Piksel', sig.pixel], ['Satın alma verisi' + (sig.purchases ? ' (' + n(sig.purchases30) + ' / 30 gün)' : ''), sig.purchases], ['Instagram hesabı', sig.instagram], ['Facebook sayfası', sig.page]];
  const head = box({ title: 'Hesabında ne var?', desc: 'Öneriler bu veriye göre sıralanır; eksik veri gerektirenler sona düşer', body:
    `<div class="rowact" style="justify-content:flex-start;flex-wrap:wrap">${have.map((h) => tag((h[1] ? '✓ ' : '✕ ') + h[0], h[1] ? 'ok' : 'warn')).join('')}</div>
     <div class="tools"><div class="field"><span class="flabel">İşletme türü</span>${seg('İşletme türü', biz.map((x) => x[1]), L.biz, (o) => { L.biz = o; render(); })}</div></div>
     <div class="field"><span class="flabel">Amaç</span>${seg('Öneri türü', cats, L.cat, (o) => { L.cat = o; render(); })}</div>` });
  const card = (pb) => `<article class="pb${pb.missing.length ? ' off' : ''}"><div class="pb-top">${tag(pb.cat, 'info')}${tag(GOAL[pb.objective] || pb.objective)}</div><h3>${esc(pb.title)}</h3><p>${esc(pb.what)}</p>
    <ul>${pb.steps.map((st) => `<li><b>${esc(st.use)}:</b> ${esc(st.text)}</li>`).join('')}</ul><p class="small muted">${esc(pb.why)}</p>
    ${pb.missing.length ? `<p class="small bad">${esc(pb.missing.join('. '))}.</p>` : owner && sig.canWrite ? `<div>${btn(pb.pick === 'video' ? 'Video seç ve kur' : 'Kur', () => (pb.pick === 'video' ? (L.pick = pb.id, L.vids = null, render()) : confirm(pb)), 'sm')}</div>` : '<p class="small muted">Kurmak için işletme sahibi ve yönetme izni gerekir.</p>'}</article>`;
  return head + box({ title: 'Öneriler', desc: shown.length + ' kurgu' + (shown.some((x) => !x.missing.length) ? ' · ' + shown.filter((x) => !x.missing.length).length + ' tanesi şu an kurulabilir' : ''), body: shown.length ? `<div class="pbgrid">${shown.map(card).join('')}</div>` : note('Bu süzgeçte öneri yok.', 'info') }) +
    '<p class="small muted">"Kur" yalnızca kitleleri oluşturur ve kampanya ekranını açar; para harcatmaz. Kitleler Hedef kitle ekranında "RG ·" ile başlayan isimlerle görünür.</p>';
}

const SCREENS = {
  async home() {
    const d = await api('GET', '/overview?' + rangeQ()), c = d.campaigns;
    if (!c.length) return note('Henüz kampanya yok. Reklam hesabı bağlanana kadar taslak kampanya oluşturabilirsin.', '', 'Kampanya oluştur', () => newCampaign());
    const sp = sum(c, 'spend'), rev = sum(c, 'revenue'), conv = sum(c, 'conv'), meta = sum(c.filter((q) => q.platform === 'Meta'), 'spend');
    const share = sp ? Math.round((meta / sp) * 100) : 50, withSpend = c.filter((q) => q.spend > 0).sort((a, b) => b.revenue / b.spend - a.revenue / a.spend), best = withSpend[0];
    const maxR = Math.max(1, ...withSpend.map((q) => q.revenue / q.spend));
    const feed = d.feed.map((f) => [stamp(f.at).slice(-5), f.campaign_name, f.rule + ': ' + f.action]).concat([
      ['Şimdi', c.filter((q) => q.status === 'active').length + ' kampanya yayında', c.filter((q) => q.status === 'draft').length + ' taslak, ' + c.filter((q) => q.status === 'paused').length + ' duraklatıldı'],
      ['Şimdi', d.rulesOn + ' otomatik kural açık', 'Optimizasyon ekranından yönetilir'], ['Şimdi', d.products + ' ürün katalogda', 'Katalog ekranından yönetilir']]).slice(0, 5);
    const [mt, mtTabs] = tabs('Metrik', ['Dönüşüm', 'Trafik', 'Harcama']), [shown, stTabs] = statusFilter('Durum', c);
    const key = { 'Dönüşüm': 'revenue', 'Trafik': 'clicks', 'Harcama': 'spend' }[mt], fmt = key === 'clicks' ? n : tl;
    const cols = { 'Dönüşüm': [['Gelir', 1], ['ROAS', 1], ['Harcanan', 1]], 'Trafik': [['Tıklama', 1], ['TBM', 1], ['Harcanan', 1]], 'Harcama': [['Harcanan', 1], ['Günlük bütçe', 1], ['Gösterim', 1]] }[mt];
    const cell = (q) => ({ 'Dönüşüm': [tl(q.revenue), roas(q.revenue, q.spend) + meter(q.spend ? (q.revenue / q.spend / maxR) * 100 : 0), tl(q.spend)], 'Trafik': [n(q.clicks), q.clicks ? (q.spend / q.clicks).toFixed(2).replace('.', ',') + ' ₺' : '–', tl(q.spend)], 'Harcama': [tl(q.spend), tl(q.daily_budget || q.adset_budget || 0), n(q.impr)] }[mt]);
    return (d.hasDemo ? note('Şu an örnek veriyle çalışıyorsun. Gerçek reklam hesabı bağlanınca Hesabım ekranından örnek veriyi silebilirsin.', 'warn') : '') +
      `<div class="hero"><div class="big"><div>${tag('ROAS · ' + rangeLabel(), 'warn')}</div><strong>${roas(rev, sp)}</strong><p>${tl(sp)} harcama, ${tl(rev)} gelir.${best ? ' En iyi kampanya: ' + esc(best.name) + ' (' + roas(best.revenue, best.spend) + ').' : ''}</p>
        <div class="share"><div class="bar" aria-hidden="true"><i style="flex:${Math.max(1, share)}"></i><i style="flex:${Math.max(1, 100 - share)}"></i></div><div class="legend"><span><i class="dot"></i>Meta %${share}</span><span><i class="dot g"></i>Google %${100 - share}</span></div></div></div>
        <div class="feed"><h2>Canlı akış</h2><ul>${feed.map((f) => `<li><span>${esc(f[0])}</span><div><b>${esc(f[1])}</b><small>${esc(f[2])}</small></div></li>`).join('')}</ul></div></div>` +
      box({ plain: true, body: cards([
        { title: 'Tek tıkla kampanya', desc: 'Hedef, bütçe ve platformu gir; kampanya hazır.', foot: btn('Kampanya oluştur', () => newCampaign()) },
        { title: 'Optimizasyon', desc: 'Bütçe artır, azalt, kapat, aç kurallarını yönet.', foot: btn('Kuralları aç', () => go('#/panel/opt')) },
        { title: 'En iyi reklamı çoğalt', desc: 'ROAS değeri en yüksek kampanyanın taslak kopyasını oluşturur.', foot: best ? btn('Çoğalt', act(() => api('POST', `/campaigns/${best.id}/duplicate`), 'Kopya taslak olarak eklendi.')) : '' },
      ], 280) }) + mtTabs +
      kpis([['Harcama', tl(sp), rangeLabel()], ['Gelir', tl(rev), 'Reklamdan gelen'], ['Dönüşüm', n(conv), 'Satış ya da form'], ['EBM', conv ? tl(sp / conv) : '–', 'Edinme başı maliyet'], ['Tıklama', n(sum(c, 'clicks')), 'Tüm platformlar']]) +
      chart({ revenue: 'Gelir', clicks: 'Tıklama', spend: 'Harcama' }[key], d.daily, key, fmt) +
      box({ title: 'Kampanyalar', desc: rangeLabel() + ' · ' + shown.length + ' kampanya', act: ['Tümünü yönet', () => go('#/panel/ads')], body: stTabs + table([['Kampanya'], ['Durum'], ['Platform']].concat(cols), shown.map((q) => [esc(q.name), statusTag(q), platCell(q.platform)].concat(cell(q))), 'Bu süzgeçte kampanya yok.') });
  },

  async ads() {
    const A = S.ads || (S.ads = { q: '', sort: 'spend', dir: -1, camp: null, adset: null });
    if (A.edit) return nodeEdit(A);
    const ov = await api('GET', '/overview?' + rangeQ()), all = ov.campaigns.filter((q) => q.platform === S.plat);
    const isMeta = (q) => q.source === 'meta', owner = S.me.role === 'owner';
    const platSeg = seg('Platform', ['Meta', 'Google'], S.plat, (o) => { S.plat = o; A.camp = A.adset = null; render(); }, ['TikTok']);
    // Meta bağlıysa reklam seti ve reklam düzeyine inilebilir.
    const [lvl, lvlTabs] = S.plat === 'Meta' && all.some(isMeta) ? tabs('Seviye', ['Kampanyalar', 'Reklam setleri', 'Reklamlar']) : ['Kampanyalar', ''];
    const node = lvl !== 'Kampanyalar', kind = lvl === 'Reklamlar' ? 'ad' : 'adset';
    const list = node ? (await api('GET', '/meta/nodes?level=' + kind + '&' + rangeQ() + (A.camp ? '&campaign=' + A.camp.id : '') + (A.adset && kind === 'ad' ? '&adset=' + A.adset.id : ''))).nodes : all;
    const url = (q) => (node ? '/meta/nodes/' : '/campaigns/') + q.id, live = (q) => node || isMeta(q), noun = node ? (kind === 'ad' ? 'Reklam' : 'Reklam seti') : 'Kampanya';
    // Meta'daki kayıtlarda aç/kapa, bütçe, isim ve silme gerçek hesabı etkilediği için onay istenir.
    const budget = (q) => modal('Günlük bütçe: ' + q.name, [{ name: 'daily_budget', label: 'Günlük bütçe (₺)', type: 'number', value: q.daily_budget }], 'Kaydet', (v) => api('PATCH', url(q), { daily_budget: Number(v.daily_budget) }), live(q) ? 'Bu değişiklik Meta\'da hemen uygulanır.' : '');
    const rename = (q) => modal(noun + ' ismini düzenle', [{ name: 'name', label: 'İsim', value: q.name }], 'Onayla', (v) => api('PATCH', url(q), { name: v.name }), live(q) ? 'İsim Meta\'da da değişir.' : '');
    const remove = (q) => modal(noun + ' silinsin mi?', [], 'Kalıcı olarak sil', () => api('DELETE', url(q)), '"' + q.name + '" ' + (live(q) ? 'Meta\'dan kalıcı olarak silinecek' + (kind === 'ad' && node ? '.' : ', içindekilerle birlikte.') + ' Bu işlem geri alınamaz.' : 'silinecek.'));
    const flip = (q) => { const next = q.status === 'active' ? 'paused' : 'active', go2 = () => api('PATCH', url(q), { status: next });
      return live(q) ? () => modal(next === 'active' ? 'Yayına al' : 'Durdur', [], next === 'active' ? 'Yayına al' : 'Durdur', go2, '"' + q.name + '" Meta\'da ' + (next === 'active' ? 'yayına alınacak ve harcama başlayabilir.' : 'durdurulacak.')) : act(go2); };
    const canEdit = (q) => !live(q) || ov.metaWrite;
    const drill = (q) => () => { if (!node) { A.camp = { id: q.id, name: q.name }; A.adset = null; S.tabs['Seviye'] = 'Reklam setleri'; } else { A.adset = { id: q.id, name: q.name }; if (!A.camp) A.camp = { id: q.campaign_id, name: q.campaign }; S.tabs['Seviye'] = 'Reklamlar'; } render(); };
    const nameCell = (q) => `<div class="namecell">${(isMeta(q) && !node) || kind === 'adset' ? `<button type="button" class="linkbtn" title="İçindekileri göster" ${on(drill(q))}>${esc(q.name)}</button>` : `<b>${esc(q.name)}</b>`}${canEdit(q) ? `<button type="button" class="icon" aria-label="${esc(q.name)} ismini düzenle" ${on(() => rename(q))}>✎</button>` : ''}</div><small>${esc(node ? [q.campaign, q.adset].filter(Boolean).join(' › ') : [q.goal, q.audience].filter(Boolean).join(' · '))}</small>`;
    const bud = (q) => (node ? (q.daily_budget > 0 ? tl(q.daily_budget) + '<small>günlük</small>' : '<small>' + (q.level === 'ad' ? '–' : 'kampanyada') + '</small>') : tl(q.daily_budget || q.adset_budget || 0) + `<small>${!q.daily_budget && q.adset_budget ? 'reklam setlerinde' : 'günlük'}</small>`);
    const pct = (a, b) => (b ? '%' + ((a / b) * 100).toFixed(2).replace('.', ',') : '–'), money = (v) => (v ? v.toFixed(2).replace('.', ',') + ' ₺' : '–');
    const actions = (q) => (!canEdit(q) ? tag('Salt okunur', 'info')
      : (node && canEdit(q) ? btn('Düzenle', () => { A.edit = q; A.editData = null; render(); }, 'ghost sm') : '') + (q.daily_budget > 0 ? btn('Bütçe', () => budget(q), 'ghost sm') : '') + (q.status === 'draft' || !live(q) || owner ? `<button type="button" class="icon danger" aria-label="${esc(q.name)} sil" ${on(() => remove(q))}>🗑</button>` : ''));
    // Erişim tekil kişi sayısıdır, günler toplanarak bulunamaz; seçili dönem için Meta'dan ayrıca istenir.
    const reach = S.plat === 'Meta' && all.some(isMeta) ? (await api('GET', '/meta/reach?level=' + (node ? kind : 'campaign') + '&' + rangeQ()).catch(() => ({ reach: {} }))).reach : {};
    const rc = (q) => (live(q) && reach[q.id]) || null;
    // Toplu işlem: seçim yalnızca bu düzey ve süzgeç için geçerlidir.
    const selKey = [S.plat, lvl, A.camp && A.camp.id, A.adset && A.adset.id].join(':');
    if (A.selKey !== selKey) { A.selKey = selKey; A.sel = new Set(); }
    const sel = A.sel, pickable = (q) => canEdit(q);
    const bulkPaint = () => { const bar = document.getElementById('bulkbar'), all2 = document.getElementById('selall'), boxes = [...document.querySelectorAll('input[data-pick]')];
      if (bar) { bar.hidden = !sel.size; bar.querySelector('b').textContent = sel.size + ' seçili'; }
      if (all2) { all2.checked = boxes.length > 0 && boxes.every((x) => x.checked); all2.indeterminate = !all2.checked && boxes.some((x) => x.checked); } };
    const COLS = [
      { h: 'Seç', pick: 1, cell: (q) => (pickable(q) ? `<input type="checkbox" data-pick="${q.id}" aria-label="${esc(q.name)} seç"${sel.has(q.id) ? ' checked' : ''} ${on((v) => { if (v) sel.add(q.id); else sel.delete(q.id); bulkPaint(); })}>` : '') },
      { h: 'Durum', k: 'status', cell: (q) => `<div class="rowact">${q.status === 'draft' || !canEdit(q) ? '' : toggle(q.status === 'active', q.name + ' açık', flip(q))}${statusTag(q)}</div>`, val: (q) => q.status },
      { h: noun, k: 'name', cell: nameCell, val: (q) => q.name.toLocaleLowerCase('tr') },
      { h: 'Bütçe', r: 1, cell: bud, val: (q) => q.daily_budget || q.adset_budget || 0 },
      { h: 'Oluşturulma', cell: (q) => (q.created ? day(q.created) : '–'), val: (q) => q.created || '' },
      { h: 'Harcanan', k: 'spend', r: 1, cell: (q) => tl(q.spend), val: (q) => q.spend },
      { h: 'Sonuç', r: 1, cell: (q) => (q.conv ? n(q.conv) : '–'), val: (q) => q.conv },
      { h: 'Sonuç başı', r: 1, cell: (q) => (q.conv ? money(q.spend / q.conv) : '–'), val: (q) => (q.conv ? q.spend / q.conv : Infinity) },
      { h: 'Erişim', r: 1, cell: (q) => (rc(q) ? n(rc(q).reach) : '–'), val: (q) => (rc(q) ? rc(q).reach : 0) },
      { h: 'Sıklık', r: 1, cell: (q) => (rc(q) && rc(q).frequency ? rc(q).frequency.toFixed(2).replace('.', ',') : '–'), val: (q) => (rc(q) ? rc(q).frequency : 0) },
      { h: 'Gösterim', r: 1, cell: (q) => n(q.impr), val: (q) => q.impr },
      { h: 'Bağlantı tık.', r: 1, cell: (q) => (q.link_clicks ? n(q.link_clicks) : n(q.clicks)), val: (q) => q.link_clicks || q.clicks },
      { h: 'Tıklama oranı', r: 1, cell: (q) => pct(q.clicks, q.impr), val: (q) => (q.impr ? q.clicks / q.impr : 0) },
      { h: 'ROAS', r: 1, cell: (q) => roas(q.revenue, q.spend), val: (q) => (q.spend ? q.revenue / q.spend : 0) },
      { h: 'Gelir', r: 1, cell: (q) => tl(q.revenue), val: (q) => q.revenue },
      { h: '', r: 1, cell: (q) => `<div class="rowact">${actions(q)}</div>` },
    ];
    const [byStatus, stTabs] = statusFilter('Durum', list), needle = A.q.toLocaleLowerCase('tr');
    const found = needle ? byStatus.filter((q) => (q.name + ' ' + (q.campaign || '') + ' ' + (q.adset || '')).toLocaleLowerCase('tr').includes(needle)) : byStatus;
    const sc = COLS.find((c) => c.val && (c.h === A.sort || c.k === A.sort)) || COLS.find((c) => c.k === 'spend'), shown = found.slice().sort((a, b) => { const x = sc.val(a), y = sc.val(b); return (x < y ? -1 : x > y ? 1 : 0) * A.dir; });
    const sortBy = (c) => () => { const key = c.k || c.h; if (A.sort === key) A.dir = -A.dir; else { A.sort = key; A.dir = typeof c.val(list[0] || { name: '', status: '' }) === 'string' ? 1 : -1; } render(); };
    const grid = shown.length ? `<div class="scroll"><table style="--minw:1600px"><thead><tr>${COLS.map((c) => `<th${c.r ? ' class="right"' : ''}>${c.pick ? `<input type="checkbox" id="selall" aria-label="Listedekilerin hepsini seç" ${on((v) => { document.querySelectorAll('input[data-pick]').forEach((x) => { x.checked = v; const id = Number(x.dataset.pick); if (v) sel.add(id); else sel.delete(id); }); bulkPaint(); })}>` : c.val ? `<button type="button" class="sortbtn" ${on(sortBy(c))}>${esc(c.h)}${sc === c ? (A.dir < 0 ? ' ↓' : ' ↑') : ''}</button>` : esc(c.h)}</th>`).join('')}</tr></thead><tbody>${shown.map((q) => `<tr>${COLS.map((c) => `<td${c.r ? ' class="right num"' : ''}>${c.cell(q)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`
      : `<div class="empty">${esc(list.length ? 'Bu süzgeçte kayıt yok.' : node ? 'Bu düzeyde kayıt yok. Entegrasyon ekranından "Şimdi eşitle"ye basmayı dene.' : 'Bu platformda kampanya yok.')}</div>`;
    const crumbs = node && (A.camp || A.adset) ? `<div class="crumbs">${A.camp ? `<span class="pill">Kampanya: ${esc(A.camp.name)}<button type="button" class="icon" aria-label="Kampanya süzgecini kaldır" ${on(() => { A.camp = A.adset = null; render(); })}>✕</button></span>` : ''}${A.adset && kind === 'ad' ? `<span class="pill">Reklam seti: ${esc(A.adset.name)}<button type="button" class="icon" aria-label="Reklam seti süzgecini kaldır" ${on(() => { A.adset = null; render(); })}>✕</button></span>` : ''}</div>` : '';
    const search = `<form class="search" ${on((v) => { A.q = (v.q || '').trim(); render(); })}><input type="search" name="q" aria-label="${esc(noun)} ara" placeholder="${esc(noun)} ara…" value="${esc(A.q)}"><button class="btn sm">Ara</button></form>`;
    // Listede artık görünmeyen kayıtlar seçimden düşer.
    for (const id of [...sel]) if (!shown.some((q) => q.id === id && pickable(q))) sel.delete(id);
    const picked = () => shown.filter((q) => sel.has(q.id));
    const bulk = (label, verb, pickFn, doFn, warn) => () => {
      const items = picked().filter(pickFn), skipped = sel.size - items.length;
      if (!items.length) return toast('Seçilenler arasında ' + verb + ' kayıt yok.', true);
      const anyLive = items.some(live);
      modal(label + ': ' + items.length + ' ' + noun.toLocaleLowerCase('tr'), [], label, async () => {
        let done = 0, firstErr = '';
        for (const q of items) { try { await doFn(q); done++; sel.delete(q.id); } catch (e) { firstErr = firstErr || q.name + ': ' + e.message; if (/istek sınırı/i.test(e.message)) break; } }
        sel.clear();
        toast(done + ' kayıt tamamlandı' + (firstErr ? ', ' + (items.length - done) + ' tamamlanamadı. ' + firstErr : '.'), !!firstErr);
      }, items.slice(0, 6).map((q) => '"' + q.name + '"').join(', ') + (items.length > 6 ? ' ve ' + (items.length - 6) + ' kayıt daha' : '') + '. ' + (anyLive ? warn : '') + (skipped ? ' Seçili ' + skipped + ' kayıt bu işleme uygun olmadığı için atlanacak.' : ''));
    };
    const bulkBar = `<div id="bulkbar" class="bulkbar" role="region" aria-label="Toplu işlem"${sel.size ? '' : ' hidden'}><b>${sel.size} seçili</b>
      ${btn('Yayına al', bulk('Yayına al', 'yayına alınabilecek', (q) => q.status === 'paused', (q) => api('PATCH', url(q), { status: 'active' }), 'Meta\'da yayına alınacaklar ve harcama başlayabilir.'), 'ghost sm')}
      ${btn('Durdur', bulk('Durdur', 'durdurulabilecek', (q) => q.status === 'active', (q) => api('PATCH', url(q), { status: 'paused' }), 'Meta\'da durdurulacaklar.'), 'ghost sm')}
      ${btn('Sil', bulk('Kalıcı olarak sil', 'silinebilecek', (q) => q.status === 'draft' || !live(q) || owner, (q) => api('DELETE', url(q)), 'Meta\'dan içindekilerle birlikte kalıcı olarak silinecekler. Bu işlem geri alınamaz.'), 'ghost sm danger')}
      ${btn('Seçimi kaldır', () => { sel.clear(); document.querySelectorAll('input[data-pick]').forEach((x) => { x.checked = false; }); bulkPaint(); }, 'ghost sm')}</div>`;
    const sp = sum(shown, 'spend'), rev = sum(shown, 'revenue'), clicks = sum(shown, 'clicks');
    return platSeg + lvlTabs +
      kpis([['Harcanan', tl(sp)], ['Dönüşüm değeri', tl(rev)], ['ROAS', roas(rev, sp)], ['Tıklama', n(clicks)], ['TBM', clicks ? money(sp / clicks) : '–', 'Tıklama başı maliyet']]) +
      box({ title: node ? lvl : S.plat + ' kampanyaları', desc: rangeLabel() + ' · ' + shown.length + ' kayıt', act: ['Kampanya oluştur', () => newCampaign({ platforms: [S.plat] })], body: `<div class="tools">${search}${stTabs}</div>` + crumbs + (shown.some(pickable) ? bulkBar : '') + grid });
  },

  async new() {
    const d = S.draft, ms = await api('GET', '/meta/status'), linked = ms.connected && ms.account, owner = S.me.role === 'owner';
    const [mode, modeTabs] = linked ? tabs('Kampanya türü', ['Meta\'da yayınla', 'Taslak']) : ['Taslak', ''];
    if (mode !== 'Taslak') {
      if (!ms.canPublish) return modeTabs + box({ title: 'Meta\'da yayınla', desc: 'Bir izin daha gerekiyor', body: note('Panelden kampanya yayınlamak için Meta\'da sayfa izni de gerekiyor (reklamın hangi Facebook sayfası ve Instagram hesabı adına çıkacağını seçmek için). Tek seferlik yeniden bağlanman yeterli.', 'warn', owner ? 'İzin ver' : '', async () => { location.href = (await api('POST', '/meta/connect')).url; }) });
      return modeTabs + await publishWizard(ms);
    }
    return modeTabs + box({ title: 'Tek tıkla kampanya', desc: 'Hedefi ve bütçeyi gir, gerisini panel kursun.', body:
      note('Panel şimdilik reklam platformlarına yazmıyor: buradan oluşturulan kampanyalar taslak olarak kaydedilir, yayına çıkmaz.', 'warn') +
      form([
        { name: 'name', label: 'Kampanya adı', value: d.name || '', ph: 'Örn. Hafta sonu kampanyası' },
        { name: 'goal', label: 'Kampanya amacı', type: 'radio', value: 'Satış', opts: ['Satış', 'Potansiyel müşteri', 'Site trafiği', 'Mesaj'] },
        { name: 'platforms', label: 'Platform', type: 'check', value: d.platforms || ['Meta', 'Google'], opts: ['Meta', 'Google'] },
        { name: 'daily_budget', label: 'Toplam günlük bütçe (₺)', type: 'number', value: 300 },
        { name: 'audience', label: 'Hedef kitle (isteğe bağlı)', value: d.audience || '', required: false, ph: 'Hedef kitle ekranından da seçebilirsin' },
      ], 'Taslak olarak kaydet', async (v, f) => { const r = await api('POST', '/campaigns', { ...v, platforms: new FormData(f).getAll('platforms'), daily_budget: Number(v.daily_budget) }); S.draft = {}; toast(r.created + ' taslak kampanya oluşturuldu.'); S.plat = new FormData(f).getAll('platforms')[0]; go('#/panel/ads'); }) });
  },

  async strat() {
    const owner = S.me.role === 'owner';
    const [stTab, stTabs] = tabs('Strateji', ['Öneriler', 'Test ve ölçekleme']);
    if (stTab === 'Öneriler') return stTabs + await playbookLib(owner);
    return stTabs + await SCREENS.stratTest(owner);
  },
  async stratTest(owner) {
    let d = await api('GET', '/strategy');
    const how = box({ title: 'Nasıl çalışır?', desc: 'Test et, kazananı büyüt, kaybedeni kapat', body: cards([
      { tag: 'Aşama 1', kind: 'info', title: 'Test', desc: 'Seçtiğin testler eşit bütçeyle, katalog reklamı olarak kurulur. Her test en az birkaç gün ve bir günlük bütçesi kadar harcama yapmadan değerlendirilmez.' },
      { tag: 'Aşama 2', kind: 'info', title: 'Ölçekleme', desc: 'Hedef ROAS\'ın üstündeki testin bütçesi 72 saatte bir %20 artar. Altında kalan kapatılır, bütçesi kazananlara kayar. Toplam, verdiğin günlük bütçeyi aşmaz.' },
      { tag: 'Aşama 3', kind: 'warn', title: 'Sürekli döngü', desc: 'Yeni ürünler geldikçe testin yeniden başlaması sonraki sürümde eklenecek.' }]) });
    if (!d.linked) return note('AI strateji kampanyaları Meta\'da kurup yönettiği için önce Meta hesabını bağlaman gerekiyor.', 'warn', 'Entegrasyona git', () => go('#/panel/integ')) + how;
    if (!d.canPublish) return note('Strateji için Meta bağlantısında sayfa ve yayınlama izni gerekiyor. Entegrasyon ekranından yeniden bağlan.', 'warn', 'Entegrasyona git', () => go('#/panel/integ')) + how;
    const st = d.strategy;
    if (!st) {
      if (!owner) return note('Stratejiyi yalnızca işletme sahibi kurabilir.', '') + how;
      const T = S.stratNew || (S.stratNew = { tests: d.tests.map((t) => t.key), v: { daily_budget: 400, target_roas: 3, min_days: 3 }, cat: '' });
      const o = T.options || (T.options = (await api('GET', '/strategy?options=1')).options || { pages: [], pixels: [], catalogs: [] });
      const cats = o.catalogs.filter((k) => k.sets.length);
      if (!o.pages.length || !o.pixels.length || !cats.length) return note('Strateji katalog reklamıyla çalışır. Bunun için reklam hesabında bir Facebook sayfası, bir piksel ve ürün seti olan bir katalog bulunmalı. ' + (!cats.length ? 'Katalog bulunamadı; Entegrasyon ekranında katalog izni eksik olabilir.' : !o.pixels.length ? 'Piksel bulunamadı.' : 'Sayfa bulunamadı.'), 'warn') + how;
      const cat = cats.find((k) => k.id === T.cat) || cats[0], grab = () => { const f = app.querySelector('form.f'); if (f) Object.assign(T.v, Object.fromEntries(new FormData(f))); };
      const per = Math.floor((Number(T.v.daily_budget) || 0) / Math.max(1, T.tests.length)), setOpts = cat.sets.map((x) => [x.id, x.name + ' (' + n(x.count) + ' ürün)']);
      const guess = (re) => (cat.sets.find((x) => re.test(x.name)) || cat.sets[0]).id;
      const pickTests = `<div class="field"><span class="flabel">Kurulacak testler</span><div class="grid" style="--min:240px">${d.tests.map((t) => { const onn = T.tests.includes(t.key); return `<button type="button" class="post${onn ? ' sel' : ''}" aria-pressed="${onn}" ${on(() => { grab(); T.tests = onn ? T.tests.filter((k) => k !== t.key) : T.tests.concat([t.key]); render(); })}><span class="cap" style="font-size:15px">${onn ? '✓ ' : ''}${esc(t.title)}</span><span class="small muted">${esc(t.desc)}</span></button>`; }).join('')}</div><span class="small muted">${T.tests.length} test seçili. Test başına en az ${d.minPerTest} ₺ gerekir; şu anki bütçeyle test başına ${n(per)} ₺ düşüyor.</span></div>`;
      const catSeg = cats.length > 1 ? `<div class="field"><span class="flabel">Katalog</span><div class="choices">${cats.map((k) => `<button type="button" class="btn ghost sm${k.id === cat.id ? ' on' : ''}" aria-pressed="${k.id === cat.id}" ${on(() => { grab(); T.cat = k.id; delete T.v.set_all; delete T.v.set_best; render(); })}>${esc(k.name)}</button>`).join('')}</div></div>` : '';
      return how + box({ title: 'Strateji kur', desc: 'Önce taslak oluşur; kampanyalar sen onaylayınca kurulur ve sen başlatana kadar harcama olmaz', body: pickTests + catSeg + form([
        { name: 'daily_budget', label: 'Toplam günlük bütçe (₺)', type: 'number', value: T.v.daily_budget },
        { name: 'target_roas', label: 'Hedef ROAS (bunun altı verimsiz sayılır)', type: 'number', value: T.v.target_roas },
        { name: 'min_days', label: 'Bir test en az kaç gün çalışsın? (2–14)', type: 'number', value: T.v.min_days },
        { name: 'set_all', label: 'Tüm ürünler seti', type: 'select', value: T.v.set_all || guess(/all|tüm/i), opts: setOpts },
        { name: 'set_best', label: 'Çok satanlar seti', type: 'select', value: T.v.set_best || guess(/best|çok sat/i), opts: setOpts },
        { name: 'page_id', label: 'Facebook sayfası', type: 'select', value: T.v.page_id || o.pages[0].id, opts: o.pages.map((x) => [x.id, x.name + (x.instagram ? ' · @' + x.instagram.username : '')]) },
        { name: 'pixel_id', label: 'Piksel', type: 'select', value: T.v.pixel_id || o.pixels[0].id, opts: o.pixels.map((x) => [x.id, x.name]) },
        { name: 'text', label: 'Reklam metni (bütün testlerde kullanılır)', type: 'area', value: T.v.text || '', ph: 'Ürün adı ve fiyatı katalogdan gelir; buraya genel mesajını yaz' },
        { name: 'link', label: 'Site adresi', type: 'url', value: T.v.link || '', ph: 'https://' },
      ], 'Taslağı oluştur', async (v) => { Object.assign(T.v, v); await api('POST', '/strategy', { ...v, daily_budget: Number(v.daily_budget), target_roas: Number(String(v.target_roas).replace(',', '.')), min_days: Number(v.min_days), tests: T.tests, catalog_id: cat.id }); S.stratNew = null; toast('Taslak oluşturuldu. Kampanyaları kurmak için bir sonraki adıma geç.'); await render(); }) });
    }
    // ---- Mevcut strateji ----
    const STATUS = { draft: ['Taslak', 'info'], ready: ['Kuruldu, başlatılmadı', 'warn'], running: ['Çalışıyor', 'ok'], paused: ['Durduruldu', 'warn'] }, TS = { pending: ['Kurulacak', 'info'], ready: ['Kuruldu', 'info'], active: ['Test ediliyor', 'warn'], won: ['Kazanan', 'ok'], lost: ['Kapatıldı', 'bad'], error: ['Hata', 'bad'] };
    const call = (m, path, okMsg, body) => act(() => api(m, '/strategy' + path, body), okMsg);
    const ask = (title, label, text, fn) => () => modal(title, [], label, fn, text);
    const acts = !owner ? '' : `<div class="rowact" style="justify-content:flex-start;flex-wrap:wrap">${{
      draft: btn('Kampanyaları Meta\'da kur (kapalı)', ask('Kampanyaları kur', 'Kapalı olarak kur', st.tests.length + ' test kampanyası Meta\'da kapalı olarak kurulacak. Gerekirse yeniden hedefleme ve benzer kitleler de oluşturulur. Sen başlatana kadar harcama olmaz.', () => api('POST', '/strategy/build')), 'primary'),
      ready: btn('Stratejiyi başlat', ask('Stratejiyi başlat', 'Başlat, harcama başlasın', 'Kurulan kampanyalar yayına alınacak ve Meta günde toplam ' + tl(st.tests.filter((t) => t.status === 'ready').reduce((a, t) => a + t.budget, 0)) + ' harcamaya başlayacak. Kararlar "Öneri" modunda başlar: panel ne yapacağını yazar, sen Canlı\'ya geçene kadar hiçbir şeyi kendi değiştirmez.', () => api('POST', '/strategy/start')), 'primary') + (st.tests.some((t) => t.status === 'error') ? btn('Hatalıları yeniden dene', call('POST', '/build', 'Yeniden denendi.'), 'ghost sm') : ''),
      running: btn('Şimdi değerlendir', call('POST', '/evaluate', (r) => (r.done.length ? r.done.length + ' karar verildi, işlem geçmişine bak.' : 'Şu an karar verilecek test yok.')), 'sm') + btn('Durdur', ask('Stratejiyi durdur', 'Durdur', 'Çalışan bütün test kampanyaları Meta\'da durdurulacak. İstediğinde sürdürebilirsin.', () => api('POST', '/strategy/pause')), 'ghost sm'),
      paused: btn('Sürdür', ask('Stratejiyi sürdür', 'Sürdür, harcama başlasın', 'Kapatılmamış test kampanyaları yeniden yayına alınacak ve harcama başlayacak.', () => api('POST', '/strategy/start')), 'primary'),
    }[st.status]}${btn('Stratejiyi sonlandır', ask('Stratejiyi sonlandır', 'Sonlandır', 'Çalışan kampanyalar durdurulur ve strateji kapanır. Kampanyalar Meta\'da kapalı olarak kalır; istersen reklam yöneticisinden silebilirsin. Sonra yeni bir strateji kurabilirsin.', () => api('DELETE', '/strategy')), 'ghost sm')}</div>`;
    const modeBox = owner && ['running', 'paused', 'ready'].includes(st.status) ? `<div class="field"><span class="flabel">Karar modu</span>${seg('Karar modu', ['Öneri', 'Canlı'], st.mode === 'live' ? 'Canlı' : 'Öneri', (o) => (o === 'Canlı' ? modal('Canlı moda geç', [], 'Canlı modu aç', () => api('PUT', '/strategy', { mode: 'live' }), 'Panel verimsiz test kampanyalarını Meta\'da kendisi kapatacak ve kazananların bütçesini artıracak. Önce birkaç gün Öneri modunda sonuçlara bakman önerilir.') : act(() => api('PUT', '/strategy', { mode: 'dry' }))()))}<span class="small muted">${st.mode === 'live' ? 'Kararlar Meta\'da uygulanıyor.' : 'Kararlar yalnızca işlem geçmişine "Öneri" olarak yazılıyor; Meta\'da hiçbir şey değişmiyor.'}</span></div>` : '';
    const stage = (title, desc, list, empty) => box({ title, desc, body: table([['Test'], ['Durum'], ['Günlük bütçe', 1], ['Gün', 1], ['Harcanan', 1], ['Gelir', 1], ['ROAS', 1]],
      list.map((t) => [esc(t.title) + (t.note ? `<small>${esc(t.note)}</small>` : ''), tag(TS[t.status][0], TS[t.status][1]), tl(t.budget), t.started ? n(t.days) : '–', tl(t.spend), tl(t.revenue), roas(t.revenue, t.spend)]), empty, 720) });
    const KIND = { up: ['Bütçe artırma', 'ok'], off: ['Kapatma', 'bad'], dry: ['Öneri', 'info'], error: ['Hata', 'bad'], info: ['Bilgi', ''] };
    return kpis([['Günlük bütçe', tl(st.daily_budget), 'Dağıtılan ' + tl(st.allocated)], ['Hedef ROAS', String(st.target_roas).replace('.', ',') + 'x', 'En az ' + st.min_days + ' gün test'], ['Harcanan', tl(st.spend), 'Başlangıçtan beri'], ['Gelir', tl(st.revenue)], ['ROAS', roas(st.revenue, st.spend)]]) +
      box({ title: 'Strateji', desc: STATUS[st.status][0] + (st.started ? ' · ' + day(st.started.slice(0, 10)) + ' tarihinde başladı' : ''), body: acts + modeBox +
        (owner ? form([{ name: 'target_roas', label: 'Hedef ROAS', type: 'number', value: st.target_roas }, { name: 'min_days', label: 'En az test süresi (gün)', type: 'number', value: st.min_days }], 'Ayarları kaydet', act((v) => api('PUT', '/strategy', { target_roas: Number(String(v.target_roas).replace(',', '.')), min_days: Number(v.min_days) }), 'Ayarlar kaydedildi.')) : '') }) +
      stage('Aşama 1 · Test', 'Değerlendirme süresi dolmamış ya da henüz karar verilmemiş testler', st.tests.filter((t) => ['pending', 'ready', 'active'].includes(t.status)), 'Bu aşamada test yok.') +
      stage('Aşama 2 · Ölçekleme', 'Hedefin üstünde kalan, bütçesi büyütülen testler', st.tests.filter((t) => t.status === 'won'), 'Henüz kazanan yok.') +
      (st.tests.some((t) => ['lost', 'error'].includes(t.status)) ? stage('Kapatılanlar', 'Hedefin altında kalan ya da kurulamayan testler', st.tests.filter((t) => ['lost', 'error'].includes(t.status)), '') : '') +
      box({ title: 'İşlem geçmişi', desc: 'Stratejinin verdiği kararlar', body: table([['Zaman'], ['Tür'], ['Test'], ['İşlem']], st.log.map((l) => [stamp(l.at), tag((KIND[l.kind] || [l.kind, ''])[0], (KIND[l.kind] || [0, ''])[1]), esc(l.test || '–'), esc(l.text)]), 'Henüz işlem yok.', 700) });
  },

  async opt() {
    const d = await api('GET', '/rules?' + rangeQ()), m = await api('GET', '/meta/status'), owner = S.me.role === 'owner', onCount = d.rules.filter((r) => r.enabled).length, cnt = (k) => d.counts[k] || 0;
    const [flt, fltTabs] = tabs('Kural türü', ['Tüm kurallar', 'ROAS tabanlı', 'EBM tabanlı']);
    // Meta kampanyaları için kural modu: gerçek paraya dokunduğu için ayrı ve varsayılan olarak kapalı.
    const MODE = { off: 'Kapalı', dry: 'Öneri', live: 'Canlı' }, modeDesc = { off: 'Kurallar Meta kampanyalarına dokunmuyor.', dry: 'Kurallar ne yapacağını işlem geçmişine "Öneri" olarak yazıyor, Meta\'da hiçbir şey değişmiyor.', live: 'Kurallar Meta\'da kampanya bütçesini değiştiriyor, kampanya durdurup açıyor.' };
    const setMode = (mode, cap, adsets) => api('PUT', '/meta/rules', { mode, budgetCap: cap === undefined ? m.budgetCap : cap, adsets: adsets === undefined ? m.rulesAdsets : adsets });
    const pickMode = (label) => { const mode = Object.keys(MODE).find((k) => MODE[k] === label);
      if (mode === 'live') modal('Canlı moda geç', [], 'Canlı modu aç', () => setMode('live'), 'Açık kurallar Meta\'daki gerçek kampanyaların bütçesini değiştirecek, kampanya durdurup açacak. Önce "Öneri" modunda birkaç gün sonuçlara bakman önerilir.');
      else act(() => setMode(mode))(); };
    const metaBox = m.connected && m.account ? box({ title: 'Meta kampanyalarında kurallar', desc: modeDesc[m.rulesMode], body:
      (owner ? seg('Meta kural modu', Object.values(MODE), MODE[m.rulesMode], pickMode) : `<div>${tag(MODE[m.rulesMode], 'info')}</div>`) +
      (m.canWrite ? '' : note('Canlı mod için Meta bağlantısında yönetme izni gerekir (Entegrasyon ekranı).', 'warn')) +
      (owner && m.rulesMode !== 'off' ? `<div class="rowact" style="justify-content:flex-start">${toggle(m.rulesAdsets, 'Kurallar reklam setlerine de uygulansın', act(() => setMode(m.rulesMode, undefined, !m.rulesAdsets)))}<span><b>Reklam setlerine de uygula</b><br><span class="small muted">Bütçesi reklam setinde olan kampanyalarda kurallar seti hedefler: set bütçesini değiştirir, seti durdurur ya da açar. Aynı bekleme süreleri ve tavan geçerlidir.</span></span></div>` : '') +
      (owner ? form([{ name: 'cap', label: 'Kampanya başına günlük bütçe tavanı (₺, boş bırakılırsa tavan yok)', type: 'number', value: m.budgetCap ?? '', required: false, ph: 'Örn. 500' }], 'Tavanı kaydet', act((v) => setMode(m.rulesMode, v.cap === '' ? null : Number(v.cap)), 'Bütçe tavanı kaydedildi.')) : '') }) : '';
    const groups = { 'Artırma': 'İyi giden kampanyalara daha fazla bütçe.', 'Azaltma': 'Verimi düşen kampanyalardan bütçe çek.', 'Kapatma': 'Para yakan kampanyaları durdur.', 'Açma': 'Toparlanan kampanyaları yeniden yayına al.' };
    return kpis([['Açık kural', onCount + ' / ' + d.limit, 'Paket limiti'], ['Bütçe artırma', n(cnt('up')), rangeLabel()], ['Bütçe azaltma', n(cnt('down'))], ['Kapatma', n(cnt('off'))], ['Açma', n(cnt('on'))], ['Öneri', n(cnt('dry')), 'Uygulanmadı']]) +
      note('Açık kurallar saatte bir kendiliğinden çalışır. Aynı kampanyaya 24 saatte en fazla bir işlem, bütçesine 72 saatte en fazla bir değişiklik yapılır.', '', 'Şimdi çalıştır', act(() => api('POST', '/rules-run'), (r) => (r.done.length ? r.done.length + ' kampanyada işlem yapıldı.' : 'Kurallara uyan kampanya yok, işlem yapılmadı.'))) + metaBox + fltTabs +
      Object.keys(groups).map((g) => { const items = d.rules.filter((r) => r.group === g && (flt === 'Tüm kurallar' || flt.startsWith(r.basis))); return items.length ? box({ title: g + ' kuralları', desc: groups[g], body: cards(items.map((r) => ({ tag: r.basis + ' tabanlı', kind: r.basis === 'ROAS' ? 'info' : 'warn', title: r.title, desc: r.desc, foot: `<b class="small">${r.enabled ? 'Açık' : 'Kapalı'}</b>` + toggle(r.enabled, 'Kural açık: ' + r.title, act(() => api('PUT', '/rules/' + r.id, { enabled: !r.enabled }))) })), 300) }) : ''; }).join('') +
      (() => { const [hf, hfTabs] = tabs('Geçmiş', ['Tümü', 'Uygulanan', 'Öneri', 'Hata']), keep = { 'Tümü': () => true, 'Uygulanan': (l) => ['up', 'down', 'off', 'on'].includes(l.kind), 'Öneri': (l) => l.kind === 'dry', 'Hata': (l) => l.kind === 'error' }[hf], rows = d.log.filter(keep);
        const KIND = { up: ['Bütçe artırma', 'ok'], down: ['Bütçe azaltma', 'warn'], off: ['Kapatma', 'bad'], on: ['Açma', 'ok'], dry: ['Öneri', 'info'], error: ['Hata', 'bad'] };
        return box({ title: 'İşlem geçmişi', desc: rangeLabel() + ' · ' + rows.length + ' işlem' + (d.log.length >= 300 ? ' (son 300)' : ''), body: hfTabs + table([['Zaman'], ['Tür'], ['Kampanya / reklam seti'], ['Kural'], ['İşlem']], rows.map((l) => [stamp(l.at), tag((KIND[l.kind] || [l.kind, ''])[0], (KIND[l.kind] || [0, 'info'])[1]), esc(l.campaign_name) + `<small>${l.node_id ? 'Reklam seti' : 'Kampanya'} · ${esc(l.platform || '')}</small>`, esc(l.rule), esc(l.action)]), 'Bu aralıkta işlem yok.', 820) }); })();
  },

  async chat() {
    const d = await api('GET', '/assistant');
    const ask = (key, text) => act(async () => { const r = await api('POST', '/assistant', { key, text }); S.chat.unshift({ q: text, a: r.answer }); });
    return box({ title: 'Reklamların hakkında sor', desc: 'Hazır sorular bu işletmenin verisinden hesaplanır.', body:
      `<div style="display:flex;flex-wrap:wrap;gap:8px">${Object.entries(d.questions).map(([k, q]) => btn(q, ask(k, q), 'ghost')).join('')}</div>` +
      form([{ name: 'text', label: 'Kendi sorun', ph: 'Örn. Hangi kampanyayı kapatmalıyım?' }], 'Gönder', (v) => ask(null, v.text)()) + (d.freeText ? '' : '<p class="small muted">Serbest sorular için yapay zeka modeli henüz bağlı değil.</p>') }) +
      (S.chat.length ? box({ title: 'Konuşma', body: cards(S.chat.map((m) => ({ tag: 'Soru', kind: 'info', title: m.q, desc: m.a })), 2000) }) : '');
  },

  async aud() {
    const platSeg = seg('Platform', ['Meta', 'Google'], S.plat, (o) => { S.plat = o; render(); });
    if (S.plat !== 'Meta') return platSeg + box({ title: 'Google kitleleri', body: note('Google Ads bağlantısı henüz yapılmadı. Bağlantı kurulunca Google tarafındaki kitleler (yeniden pazarlama listeleri, benzer segmentler) burada yönetilecek.', '') });
    const d = await api('GET', '/meta/audiences'), owner = S.me.role === 'owner';
    if (!d.connected) return platSeg + box({ title: 'Hedef kitle', body: note('Kitleleri görmek ve oluşturmak için önce Meta hesabını bağla.', 'warn', 'Entegrasyona git', () => go('#/panel/integ')) });
    const [ty, tyTabs] = tabs('Kitle türü', ['Kitlelerim', 'Yeniden hedefleme', 'Benzer', 'Detaylı']);
    const size = (a) => (a.high ? n(a.low) + ' – ' + n(a.high) : a.subtype === 'LOOKALIKE' ? 'hesaplanıyor' : '1.000\'den az'), useIt = (key) => () => { S.pub = null; S.pubAud = key; go('#/panel/new'); };
    const made = (r) => { toast('"' + r.name + '" oluşturuldu. Meta kitleyi doldururken birkaç saat "hesaplanıyor" görünebilir.'); S.tabs['Kitle türü'] = 'Kitlelerim'; };
    const err = d.error ? note('Meta kitleleri okunamadı: ' + d.error, 'bad') : '', ro = !d.canWrite || !owner ? note('Kitle oluşturmak ve silmek için işletme sahibi olmak ve Meta yönetme izni gerekir.', '') : '';
    if (ty === 'Kitlelerim') return platSeg + tyTabs + err +
      box({ title: 'Meta kitleleri', desc: d.audiences.length + ' kitle · reklam hesabında kayıtlı', body: table([['Kitle'], ['Tür'], ['Tahmini boyut', 1], ['Oluşturulma'], ['', 1]],
        d.audiences.map((a) => [esc(a.name) + (a.status && !a.ready ? `<small>${esc(a.status)}</small>` : ''), tag(a.type, 'info'), size(a), a.created ? day(a.created) : '–',
          `<div class="rowact">${btn('Reklam oluştur', useIt('c:' + a.id), 'ghost sm')}${owner && d.canWrite ? `<button type="button" class="icon danger" aria-label="${esc(a.name)} sil" ${on(() => modal('Kitle silinsin mi?', [], 'Kalıcı olarak sil', () => api('DELETE', '/meta/audiences/' + a.id), '"' + a.name + '" Meta\'dan kalıcı olarak silinecek. Bu kitleyi kullanan reklam setleri etkilenir.'))}>🗑</button>` : ''}</div>`]),
        'Bu reklam hesabında henüz kitle yok. "Yeniden hedefleme" sekmesinden ilkini oluşturabilirsin.', 760) }) +
      box({ title: 'Kayıtlı hedeflemeler', desc: 'Panelde saklanan yaş, cinsiyet, ilgi alanı ve kitle birleşimleri', body: table([['Ad'], ['İçerik'], ['', 1]],
        d.presets.map((x) => [esc(x.name), esc([x.age_min + '–' + x.age_max + ' yaş', { all: 'herkes', female: 'kadın', male: 'erkek' }[x.gender], x.interests.length ? x.interests.map((q) => q.name).join(', ') : '', x.include.length ? 'dahil: ' + x.include.map((q) => q.name).join(', ') : '', x.exclude.length ? 'hariç: ' + x.exclude.map((q) => q.name).join(', ') : ''].filter(Boolean).join(' · ')),
          `<div class="rowact">${btn('Reklam oluştur', useIt('p:' + x.id), 'ghost sm')}<button type="button" class="icon danger" aria-label="${esc(x.name)} sil" ${on(act(() => api('DELETE', '/meta/presets/' + x.id)))}>🗑</button></div>`]),
        'Kayıtlı hedefleme yok. "Detaylı" sekmesinden oluşturabilirsin.', 640) });
    if (ty === 'Yeniden hedefleme') {
      const [srcT, srcTabs] = tabs('Kaynak', ['Site (piksel)', 'Instagram', 'Facebook sayfası']);
      const kind = { 'Site (piksel)': 'website', Instagram: 'instagram', 'Facebook sayfası': 'page' }[srcT], site = kind === 'website';
      return platSeg + tyTabs + ro + box({ title: 'Yeniden hedefleme kitlesi', desc: site ? 'Sitende belirli bir işlemi yapmış kişiler' : 'Hesabınla etkileşime girmiş kişiler', body: srcTabs + form(
        (site ? [{ name: 'event', label: 'Kimler?', type: 'radio', value: 'Purchase', opts: [['Purchase', 'Alışveriş yapanlar'], ['InitiateCheckout', 'Ödemeye başlayanlar'], ['AddToCart', 'Sepete ekleyenler'], ['ViewContent', 'Ürün görüntüleyenler'], ['all', 'Tüm site ziyaretçileri']] }] : [])
          .concat([{ name: 'days', label: 'Son kaç gün? (en fazla ' + (site ? 180 : 365) + ')', type: 'number', value: site ? 60 : 90 }, { name: 'name', label: 'Kitle adı (isteğe bağlı)', value: '', required: false, ph: 'Boş bırakılırsa kendiliğinden adlandırılır' }]),
        'Kitleyi oluştur', async (v) => { made(await api('POST', '/meta/audiences', { kind, event: v.event, days: Number(v.days), name: v.name })); await render(); }) +
        '<p class="small muted">Kitle Meta\'da oluşturulur ve kendiliğinden güncellenir: süresi dolan kişiler çıkar, yeni gelenler eklenir. Hariç tutmak için (örneğin alışveriş yapanları) "Detaylı" sekmesinde kayıtlı hedefleme oluştur.</p>' });
    }
    if (ty === 'Benzer') {
      const seeds = d.audiences.filter((a) => a.subtype !== 'LOOKALIKE');
      if (!seeds.length) return platSeg + tyTabs + box({ title: 'Benzer kitle', body: note('Benzer kitle bir kaynak kitleden üretilir. Önce "Yeniden hedefleme" sekmesinden bir kitle oluştur (örneğin son 60 gün alışveriş yapanlar).', 'warn') });
      return platSeg + tyTabs + ro + box({ title: 'Benzer kitle', desc: 'Kaynak kitleye en çok benzeyen kişiler; ülkeyi reklam setinin konumu belirler (Türkiye)', body: form([
        { name: 'origin_id', label: 'Kaynak kitle', type: 'select', value: seeds[0].id, opts: seeds.map((a) => [a.id, a.type + ': ' + a.name + ' (' + size(a) + ')']) },
        { name: 'ratio', label: 'Benzerlik oranı (küçük oran daha benzer, büyük oran daha geniş)', type: 'radio', value: '1', opts: [['1', '%1'], ['2', '%2'], ['3', '%3'], ['5', '%5'], ['10', '%10']] },
        { name: 'name', label: 'Kitle adı (isteğe bağlı)', value: '', required: false },
      ], 'Benzer kitleyi oluştur', async (v) => { made(await api('POST', '/meta/audiences', { kind: 'lookalike', origin_id: v.origin_id, ratio: Number(v.ratio), name: v.name })); await render(); }) +
        '<p class="small muted">Kaynak kitlede en az 100 kişi olmalı; yoksa Meta reddeder.</p>' });
    }
    // Detaylı: yaş, cinsiyet, ilgi alanı, dahil / hariç kitlelerden kayıtlı hedefleme.
    const B = S.audB || (S.audB = { v: { age_min: 18, age_max: 65, gender: 'all', name: '' }, interests: [], include: [], exclude: [], found: [], q: '' });
    const grab = () => { const f = app.querySelector('form.f'); if (f) Object.assign(B.v, Object.fromEntries(new FormData(f))); };
    const chip = (x, list) => `<span class="pill">${esc(x.name)}<button type="button" class="icon" aria-label="${esc(x.name)} kaldır" ${on(() => { grab(); B[list] = B[list].filter((q) => q.id !== x.id); render(); })}>✕</button></span>`;
    const pickAud = (list, other) => d.audiences.length ? `<div class="choices">${d.audiences.map((a) => { const onn = B[list].some((q) => q.id === a.id); return `<button type="button" class="btn ghost sm${onn ? ' on' : ''}" aria-pressed="${onn}" ${on(() => { grab(); B[list] = onn ? B[list].filter((q) => q.id !== a.id) : B[list].concat([{ id: a.id, name: a.name }]); B[other] = B[other].filter((q) => q.id !== a.id); render(); })}>${esc(a.name)}</button>`; }).join('')}</div>` : '<span class="small muted">Henüz Meta kitlesi yok.</span>';
    const search = `<form class="search" ${on(async (v) => { grab(); B.q = (v.q || '').trim(); B.found = B.q.length > 1 ? (await api('GET', '/meta/interests?q=' + encodeURIComponent(B.q))).interests : []; if (B.q.length > 1 && !B.found.length) toast('Bu aramada ilgi alanı bulunamadı.', true); render(); })}><input type="search" name="q" aria-label="İlgi alanı ara" placeholder="İlgi alanı ara: çorap, moda, spor…" value="${esc(B.q)}"><button class="btn sm">Ara</button></form>`;
    const found = B.found.length ? `<div class="choices">${B.found.filter((x) => !B.interests.some((q) => q.id === x.id)).map((x) => `<button type="button" class="btn ghost sm" ${on(() => { grab(); B.interests.push({ id: x.id, name: x.name }); render(); })}>+ ${esc(x.name)}${x.size ? ' · ' + n(x.size) : ''}</button>`).join('')}</div>` : '';
    return platSeg + tyTabs +
      box({ title: 'İlgi alanları', desc: 'Kitleyi ilgi alanına göre daralt (isteğe bağlı)', body: `<div class="tools">${search}</div>` + found + (B.interests.length ? `<div class="crumbs" style="margin-top:14px">${B.interests.map((x) => chip(x, 'interests')).join('')}</div>` : '') }) +
      box({ title: 'Kayıtlı hedefleme oluştur', desc: 'Kampanya oluştururken "Hedef kitle" listesinde çıkar', body:
        `<div class="field"><span class="flabel">Dahil edilecek kitleler</span>${pickAud('include', 'exclude')}</div><div class="field"><span class="flabel">Hariç tutulacak kitleler (örn. zaten alışveriş yapanlar)</span>${pickAud('exclude', 'include')}</div>` +
        form([{ name: 'name', label: 'Hedefleme adı', value: B.v.name, ph: 'Örn. Kadın 25–45, çorap ilgilileri' }, { name: 'age_min', label: 'En düşük yaş', type: 'number', value: B.v.age_min }, { name: 'age_max', label: 'En yüksek yaş', type: 'number', value: B.v.age_max },
          { name: 'gender', label: 'Cinsiyet', type: 'radio', value: B.v.gender, opts: [['all', 'Hepsi'], ['female', 'Kadın'], ['male', 'Erkek']] }],
        'Hedeflemeyi kaydet', async (v) => { await api('POST', '/meta/presets', { ...v, age_min: Number(v.age_min), age_max: Number(v.age_max), interests: B.interests, include: B.include, exclude: B.exclude }); S.audB = null; S.tabs['Kitle türü'] = 'Kitlelerim'; toast('Hedefleme kaydedildi.'); await render(); }) });
  },

  async design() {
    const d = await api('GET', '/design'), [ty, tyTabs] = tabs('Tasarım türü', ['Görsel', 'Video', 'UGC']);
    return tyTabs + kpis([['Kalan kredi', n(d.credits)], ['Bu işlemin maliyeti', d.cost[ty] + ' kredi', ty + ' başına'], ['İstek', n(d.items.length), 'Kayıtlı']]) +
      box({ title: ty + ' isteği', desc: 'Üretim modeli henüz bağlı değil: istekler kaydedilir, kredi düşülmez.', body: form([
        { name: 'prompt', label: ty === 'UGC' ? 'Senaryo (konuşma metni)' : 'İstek', type: 'area', ph: 'Örn. Ürünü sade bir arka plana yerleştir, üstte %20 indirim yazısı' },
        { name: 'ratio', label: 'En / boy oranı', type: 'radio', value: '1:1', opts: ['1:1', '4:5', '9:16', '16:9'] },
        ...(ty === 'Görsel' ? [] : [{ name: 'duration', label: 'Süre', type: 'radio', value: '4 sn', opts: ['4 sn', '8 sn'] }]),
      ], 'İsteği kaydet', act((v) => api('POST', '/design', { ...v, type: ty }), (r) => r.message)) }) +
      box({ title: 'İstekler', body: table([['Tarih'], ['Tür'], ['İstek'], ['Oran'], ['Durum']], d.items.map((i) => [stamp(i.created_at), esc(i.type), esc(i.prompt.slice(0, 80)), esc(i.ratio), tag('Model bekleniyor', 'warn')]), 'Henüz istek yok.') });
  },

  async rep() {
    const [ty, tyTabs] = tabs('Rapor', ['Tümü', 'Meta', 'Google'], ['TikTok']);
    const d = await api('GET', '/reports?' + rangeQ() + (ty === 'Tümü' ? '' : '&platform=' + ty)), c = d.campaigns;
    const sp = sum(c, 'spend'), rev = sum(c, 'revenue'), conv = sum(c, 'conv'), impr = sum(c, 'impr'), clicks = sum(c, 'clicks');
    // Meta kırılımları: yaş, cinsiyet, bölge, yerleşim, cihaz (her zaman son 30 günün toplamı).
    let breakdownBox = '';
    const bd = ty === 'Google' ? {} : (await api('GET', '/meta/breakdowns')).breakdowns, KINDS = { 'Yaş': 'age', 'Cinsiyet': 'gender', 'Bölge': 'region', 'Yerleşim': 'placement', 'Cihaz': 'device' };
    if (Object.keys(bd).length) {
      const WORDS = { female: 'Kadın', male: 'Erkek', unknown: 'Bilinmiyor', mobile_app: 'Mobil uygulama', mobile_web: 'Mobil web', desktop: 'Masaüstü', facebook: 'Facebook', instagram: 'Instagram', messenger: 'Messenger', audience_network: 'Audience Network', threads: 'Threads' };
      const pretty = (l) => l.split(' / ').map((w, i, a) => WORDS[w] || (i ? w.replace(a[0] + '_', '') : w).replace(/_/g, ' ')).join(' · ');
      const [bk, bkTabs] = tabs('Kırılım', Object.keys(KINDS)), rows = bd[KINDS[bk]] || [], total = sum(rows, 'spend');
      breakdownBox = box({ title: 'Kırılımlar', desc: 'Meta · son 30 gün', body: bkTabs + table([[bk], ['Harcama', 1], ['Pay', 1], ['Gelir', 1], ['ROAS', 1], ['Dönüşüm', 1], ['Tıklama', 1]],
        rows.map((r) => [esc(pretty(r.label)), tl(r.spend), '%' + (total ? Math.round((r.spend / total) * 100) : 0) + meter(total ? (r.spend / total) * 100 : 0), tl(r.revenue), roas(r.revenue, r.spend), n(r.conv), n(r.clicks)]), 'Bu kırılımda veri yok.') });
    }
    return tyTabs + kpis([['Gelir', tl(rev)], ['Harcama', tl(sp)], ['ROAS', roas(rev, sp)], ['Dönüşüm', n(conv)], ['Gösterim', n(impr)], ['Tıklama oranı', impr ? '%' + ((clicks / impr) * 100).toFixed(2).replace('.', ',') : '–']]) +
      chart('Gelir', d.daily, 'revenue', tl) + breakdownBox +
      box({ title: 'Kampanya kırılımı', body: table([['Kampanya'], ['Platform'], ['Harcanan', 1], ['Gelir', 1], ['ROAS', 1], ['Dönüşüm', 1], ['EBM', 1]], c.map((q) => [esc(q.name), platCell(q.platform), tl(q.spend), tl(q.revenue), roas(q.revenue, q.spend), n(q.conv), q.conv ? tl(q.spend / q.conv) : '–']), 'Bu aralıkta veri yok.') });
  },

  async cat() {
    const owner = S.me.role === 'owner';
    let d = await api('GET', '/catalog');
    if (!d.linked) return box({ title: 'Katalog', body: note('Katalog Meta\'daki ürün kataloğundan gelir. Önce Meta hesabını bağla.', 'warn', 'Entegrasyona git', () => go('#/panel/integ')) });
    if (!d.canCatalog) return box({ title: 'Katalog', body: note('Katalog için Meta bağlantısında katalog izni gerekiyor. Entegrasyon ekranından yeniden bağlan.', 'warn', 'Entegrasyona git', () => go('#/panel/integ')) });
    if (!d.catalog || S.catAdd) {
      d = await api('GET', '/catalog?options=1');
      const have = new Set((d.connected || []).map((k) => k.id)), list = (d.catalogs || []).filter((k) => !have.has(k.id));
      return (d.catalog ? `<div>${btn('Kataloglarıma dön', () => { S.catAdd = false; render(); }, 'ghost sm')}</div>` : '') + box({ title: d.catalog ? 'Katalog ekle' : 'Katalog bağla', desc: 'Reklam hesabının işletmesindeki ürün katalogları', body: d.catalogsError ? note('Kataloglar okunamadı: ' + d.catalogsError, 'bad') : !list.length ? note(d.catalog ? 'İşletmedeki bütün kataloglar zaten bağlı.' : 'Bu işletmede ürün kataloğu bulunamadı. Katalog, Meta Ticaret Yöneticisi\'nde oluşturulur ve sitenden beslenir.', 'warn')
        : table([['Katalog'], ['Ürün', 1], ['', 1]], list.map((k) => [esc(k.name), n(k.count), owner ? `<div class="rowact">${btn('Bu kataloğu bağla', act(async () => { const r = await api('POST', '/catalog/select', { catalog_id: k.id }); S.catAdd = false; S.setB = null; S.catView = null; return r; }, (r) => r.products + ' ürün çekildi.'), 'sm')}</div>` : '']), '', 520) });
    }
    const [ty, tyTabs] = tabs('Katalog', ['Ürün setleri', 'Ürünler', 'Ürün tasarımı']);
    const KIND = { best: ['Otomatik', 'ok', 'Son 7 günde reklamlardan satın alınan ürünler; her gün yenilenir'], fresh: ['Otomatik', 'ok', 'Kataloğa son 30 günde eklenen ürünler; her gün yenilenir'], custom: ['Özel', 'info', 'Elle seçilen ürünler'] };
    const pickCat = (id) => act(async () => { await api('POST', '/catalog/switch', { catalog_id: id }); S.setB = null; S.catView = null; });
    const catBar = `<div class="tools">${d.connected.length > 1 ? `<div class="choices">${d.connected.map((k) => `<button type="button" class="btn ghost sm${k.id === d.catalog.id ? ' on' : ''}" aria-pressed="${k.id === d.catalog.id}" ${on(k.id === d.catalog.id ? () => {} : pickCat(k.id))}>${esc(k.name)}</button>`).join('')}</div>` : ''}${owner ? btn('+ Katalog ekle', () => { S.catAdd = true; render(); }, 'ghost sm') + btn('Bu kataloğu kaldır', () => modal('Katalog panelden kaldırılsın mı?', [], 'Panelden kaldır', async () => { await api('DELETE', '/catalog/catalogs/' + d.catalog.id); S.setB = null; S.catView = null; }, '"' + d.catalog.name + '" panelden kaldırılır. Meta\'daki katalog, ürünler ve setler olduğu gibi kalır; istediğinde yeniden bağlayabilirsin.'), 'ghost sm') : ''}</div>`;
    const head = catBar + `<div class="note"><span><b>${esc(d.catalog.name)}</b> · ${n(d.products)} ürün · son güncelleme ${d.lastSync ? stamp(d.lastSync) : '–'}</span>${btn('Şimdi güncelle', act(() => api('POST', '/catalog/sync'), (r) => r.products + ' ürün güncellendi.' + (r.notes.length ? ' ' + r.notes.join(' ') : '')), 'sm')}</div>` + (d.note ? note(d.note, 'warn') : '');
    const view = (v) => () => { S.catView = v; S.tabs['Katalog'] = 'Ürünler'; render(); }, advert = (ext) => () => { S.pub = null; S.pubSet = d.catalog.id + ':' + ext; go('#/panel/new'); };
    if (ty === 'Ürün setleri') {
      const allMeta = d.metaSets.find((x) => /^(all products?|tüm ürünler)$/i.test(x.name.trim())) || d.metaSets.slice().sort((x, y) => y.count - x.count)[0];
      const B = S.setB || (S.setB = { name: '', q: '', picked: [], found: null, edit: null });
      const rows = [[`<b>Tüm ürünler</b><small>Kataloğun tamamı</small>`, tag('Otomatik', 'ok'), n(d.products), '–', `<div class="rowact">${btn('Ürünleri gör', view({}), 'ghost sm')}${allMeta ? btn('Reklam oluştur', advert(allMeta.id), 'sm') : ''}</div>`]]
        .concat(d.sets.map((x) => [`<b>${esc(x.kind === 'custom' ? x.name : x.kind === 'best' ? 'Çok satanlar' : 'Yeni ürünler')}</b><small>${esc(KIND[x.kind][2])}</small>`, tag(KIND[x.kind][0], KIND[x.kind][1]), n(x.count), stamp(x.updated),
          `<div class="rowact">${x.count ? btn('Ürünleri gör', view({ set: x.id, name: x.name }), 'ghost sm') : `<span class="small muted">${x.kind === 'fresh' ? 'Bağlantıdan sonra eklenen ürünler buraya girer' : x.kind === 'best' ? 'Henüz eşleşen satış yok' : 'Boş'}</span>`}${x.ext_id ? btn('Reklam oluştur', advert(x.ext_id), 'sm') : ''}${x.kind === 'custom' && owner ? btn('Düzenle', async () => { const cur = (await api('GET', '/catalog/products?set=' + x.id)).products; S.setB = { name: x.name, q: '', picked: cur.map((q) => ({ id: q.retailer_id, name: q.name, image: q.image })), found: null, edit: x.id }; render(); }, 'ghost sm') + `<button type="button" class="icon danger" aria-label="${esc(x.name)} sil" ${on(() => modal('Set silinsin mi?', [], 'Kalıcı olarak sil', () => api('DELETE', '/catalog/sets/' + x.id), '"' + x.name + '" Meta\'dan da silinecek. Bu seti kullanan reklamlar ürün gösteremez.'))}>🗑</button>` : ''}</div>`]));
      const grabName = () => { const el = app.querySelector('input[name=setname]'); if (el) B.name = el.value; };
      const find = `<form class="search" ${on(async (v) => { grabName(); B.q = (v.q || '').trim(); B.found = (await api('GET', '/catalog/products?q=' + encodeURIComponent(B.q))).products; render(); })}><input type="search" name="q" aria-label="Ürün ara" placeholder="Ürün adı ya da kodu ara…" value="${esc(B.q)}"><button class="btn sm">Ara</button></form>`;
      if (B.found === null) B.found = (await api('GET', '/catalog/products')).products;
      const card = (q) => { const onn = B.picked.some((x) => x.id === q.retailer_id); return `<button type="button" class="post${onn ? ' sel' : ''}" aria-pressed="${onn}" ${on(() => { grabName(); B.picked = onn ? B.picked.filter((x) => x.id !== q.retailer_id) : B.picked.concat([{ id: q.retailer_id, name: q.name, image: q.image }]); render(); })}>${q.image ? `<img alt="" loading="lazy" referrerpolicy="no-referrer" src="${esc(q.image)}">` : '<span class="noimg">Görsel yok</span>'}<span class="cap">${onn ? '✓ ' : ''}${esc(q.name)}</span><span class="small muted">${tl(q.sale_price || q.price)}${q.sold7 ? ' · ' + q.sold7 + ' satış' : ''}</span></button>`; };
      const builder = !owner ? '' : box({ title: B.edit ? 'Seti düzenle' : 'Özel set oluştur', desc: 'Katalogdan ürün seç; set Meta\'da oluşur ve katalog reklamında kullanılabilir', body:
        `<div class="field"><label for="setname">Set adı</label><input id="setname" name="setname" type="text" value="${esc(B.name)}" placeholder="Örn. Kış indirimi"></div><div class="tools">${find}<span class="small muted">${B.picked.length} ürün seçili</span></div>` +
        (B.picked.length ? `<div class="crumbs">${B.picked.map((x) => `<span class="pill">${esc(x.name)}<button type="button" class="icon" aria-label="${esc(x.name)} çıkar" ${on(() => { grabName(); B.picked = B.picked.filter((q) => q.id !== x.id); render(); })}>✕</button></span>`).join('')}</div>` : '') +
        (B.found.length ? `<div class="posts">${B.found.map(card).join('')}</div>` : '<div class="empty">Bu aramada ürün yok.</div>') +
        `<div class="rowact" style="justify-content:flex-start">${btn(B.edit ? 'Değişiklikleri kaydet' : 'Seti oluştur', async () => { grabName(); if (!B.name.trim()) return toast('Sete bir isim ver.', true); if (!B.picked.length) return toast('Sete en az bir ürün ekle.', true); const body = { name: B.name.trim(), retailer_ids: B.picked.map((x) => x.id) }; await (B.edit ? api('PUT', '/catalog/sets/' + B.edit, body) : api('POST', '/catalog/sets', body)); S.setB = null; toast('Set kaydedildi.'); await render(); }, 'primary')}${B.edit || B.picked.length ? btn('Vazgeç', () => { S.setB = null; render(); }, 'ghost sm') : ''}</div>` });
      return tyTabs + head + box({ title: 'Ürün setleri', desc: 'Otomatik setler kendiliğinden güncellenir', body: table([['Set'], ['Tür'], ['Ürün', 1], ['Güncelleme'], ['', 1]], rows, '', 760) }) + builder +
        (d.metaSets.length ? box({ title: 'Meta\'daki diğer setler', desc: 'Başka araçlarla oluşturulmuş setler; buradan yalnızca reklamda kullanılabilir', body: table([['Set'], ['Ürün', 1], ['', 1]], d.metaSets.map((x) => [esc(x.name), n(x.count), `<div class="rowact">${btn('Reklam oluştur', advert(x.id), 'ghost sm')}</div>`]), '', 520) }) : '');
    }
    if (ty === 'Ürünler') {
      const V = S.catView || (S.catView = {}), F = [['', 'Tümü'], ['best', 'Çok satanlar'], ['new', 'Yeni ürünler']];
      const qs = [V.q ? 'q=' + encodeURIComponent(V.q) : '', V.set ? 'set=' + V.set : '', V.only ? 'only=' + V.only : '', V.page ? 'page=' + V.page : ''].filter(Boolean).join('&');
      const r = await api('GET', '/catalog/products' + (qs ? '?' + qs : '')), pages = Math.ceil(r.total / r.size);
      const flt = seg('Ürün süzgeci', F.map((x) => x[1]), (F.find((x) => x[0] === (V.only || '')) || F[0])[1], (o) => { S.catView = { q: V.q, only: F.find((x) => x[1] === o)[0] }; render(); });
      const find = `<form class="search" ${on((v) => { S.catView = { ...V, q: (v.q || '').trim(), page: 0 }; render(); })}><input type="search" name="q" aria-label="Ürün ara" placeholder="Ürün adı ya da kodu ara…" value="${esc(V.q || '')}"><button class="btn sm">Ara</button></form>`;
      const crumb = V.set ? `<div class="crumbs"><span class="pill">Set: ${esc(V.name || '')}<button type="button" class="icon" aria-label="Set süzgecini kaldır" ${on(() => { S.catView = {}; render(); })}>✕</button></span></div>` : '';
      const pcard = (q) => `<article class="post" style="cursor:default">${q.image ? `<img alt="" loading="lazy" referrerpolicy="no-referrer" src="${esc(q.image)}">` : '<span class="noimg">Görsel yok</span>'}<span class="cap">${esc(q.name)}</span><span class="small">${q.sale_price ? `<s class="muted">${tl(q.price)}</s> <b>${tl(q.sale_price)}</b>` : `<b>${tl(q.price)}</b>`}</span><span class="rowact" style="justify-content:flex-start;gap:4px;flex-wrap:wrap">${tag(q.in_stock ? 'Stokta' : 'Tükendi', q.in_stock ? 'ok' : 'bad')}${q.fresh ? tag('Yeni', 'info') : ''}${q.sold7 ? tag(q.sold7 + ' satış', 'warn') : ''}</span></article>`;
      const pager = pages > 1 ? `<div class="rowact" style="justify-content:center">${btn('Önceki', () => { S.catView = { ...V, page: Math.max(0, (V.page || 0) - 1) }; render(); }, 'ghost sm')}<span class="small muted">Sayfa ${(V.page || 0) + 1} / ${pages}</span>${btn('Sonraki', () => { S.catView = { ...V, page: Math.min(pages - 1, (V.page || 0) + 1) }; render(); }, 'ghost sm')}</div>` : '';
      return tyTabs + head + box({ title: 'Ürünler', desc: n(r.total) + ' ürün', body: `<div class="tools">${find}${V.set ? '' : flt}</div>` + crumb + (r.products.length ? `<div class="posts" style="max-height:none">${r.products.map(pcard).join('')}</div>` : '<div class="empty">Bu süzgeçte ürün yok.</div>') + pager });
    }
    // ---- Ürün tasarımı: logo, hazır şablonlar, tasarımlı kataloglar ----
    const z = await api('GET', '/studio'), Z = S.dz || (S.dz = { tpl: z.templates[0].id, set: '' });
    if (S.ed) {
      const ed = S.ed, sample = (await api('GET', '/catalog/products')).products.slice().sort((x, y) => (y.sale_price ? 1 : 0) - (x.sale_price ? 1 : 0))[0];
      const leave = () => { S.ed = null; render(); };
      S.afterRender = () => mountEditor(document.getElementById('editor'), { name: ed.name, spec: ed.spec, sample, logoUrl: z.logo ? '/api/studio/logo.png?v=' + encodeURIComponent(z.logoAt) : '', images: (z.images || []).map((im) => ({ id: im.id, name: im.name, url: '/api/studio/image/' + im.id + '.png?v=' + encodeURIComponent(im.at) })), toast,
        onBack: leave, askLeave: () => modal('Kaydedilmemiş değişiklikler', [], 'Kaydetmeden çık', async () => { S.ed = null; }, 'Şablondaki değişiklikler kaydedilmedi. Çıkarsan kaybolur.'),
        preview: async (spec) => { const r = await fetch('/api/studio/preview', { method: 'POST', headers: { 'content-type': 'application/json', 'x-requested-with': 'panel' }, body: JSON.stringify({ spec }) }); if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || 'Önizleme üretilemedi.'); return URL.createObjectURL(await r.blob()); },
        onSave: async (name, spec) => { const r = ed.id ? await api('PUT', '/studio/templates/' + ed.id, { name, spec }) : await api('POST', '/studio/templates', { name, spec }); S.dz = { tpl: ed.id || r.id, set: '' }; S.ed = null; toast('Şablon kaydedildi.'); await render(); } });
      return '<div id="editor"></div>';
    }
    const openEd = (id, copy) => async () => { const t = id ? await api('GET', '/studio/templates/' + id) : null; S.ed = { id: t && !copy ? t.id : null, name: t ? (copy ? t.name + ' (kopya)' : t.name) : '', spec: t ? t.spec : null }; render(); };
    if (!z.templates.some((t) => t.id === Z.tpl)) Z.tpl = z.templates[0].id;
    const logoPick = async (file) => {
      if (!file || !/^image\/(png|jpeg)$/.test(file.type)) throw new Error('PNG ya da JPG bir logo seç.');
      const data = await new Promise((ok, no) => { const rd = new FileReader(); rd.onerror = () => no(new Error('Logo okunamadı.')); rd.onload = () => { const im = new Image(); im.onerror = () => no(new Error('Logo açılamadı.'));
        im.onload = () => { const k = Math.min(1, 600 / Math.max(im.width, im.height)), cv = document.createElement('canvas'); cv.width = Math.max(1, Math.round(im.width * k)); cv.height = Math.max(1, Math.round(im.height * k)); cv.getContext('2d').drawImage(im, 0, 0, cv.width, cv.height); ok(cv.toDataURL('image/png')); }; im.src = rd.result; }; rd.readAsDataURL(file); });
      await api('POST', '/studio/logo', { image: data }); toast('Logo kaydedildi.'); await render();
    };
    // Ek görseller: en uzun kenarı 1080'e indirilir; sunucunun 1 MB sınırına sığana kadar küçültülür.
    const imgPick = async (files) => {
      const list = [].concat(files).slice(0, Math.max(0, 12 - z.images.length)); let bad = '', done = 0;
      if (!list.length) return toast('En çok 12 ek görsel yüklenebilir.', true);
      for (const file of list) {
        try {
          if (!/^image\/(png|jpeg)$/.test(file.type)) throw new Error('PNG ya da JPG olmalı.');
          const data = await new Promise((ok, no) => { const rd = new FileReader(); rd.onerror = () => no(new Error('Dosya okunamadı.')); rd.onload = () => { const im = new Image(); im.onerror = () => no(new Error('Görsel açılamadı.'));
            im.onload = () => { let k = Math.min(1, 1080 / Math.max(im.width, im.height)), out = ''; for (let i = 0; i < 6; i++) { const cv = document.createElement('canvas'); cv.width = Math.max(1, Math.round(im.width * k)); cv.height = Math.max(1, Math.round(im.height * k)); cv.getContext('2d').drawImage(im, 0, 0, cv.width, cv.height); out = cv.toDataURL('image/png'); if (out.length < 900000) break; k *= 0.75; } out.length < 900000 ? ok(out) : no(new Error('Görsel çok büyük.')); }; im.src = rd.result; }; rd.readAsDataURL(file); });
          await api('POST', '/studio/images', { image: data, name: file.name }); done++;
        } catch (e) { bad = file.name + ': ' + e.message; }
      }
      await render(); toast(bad || done + ' görsel eklendi.', !!bad);
    };
    const imgBox = `<div class="field" style="margin-top:14px"><span class="flabel">Ek görseller (${z.images.length} / 12)</span><span class="small muted">İkinci logo, rozet, çerçeve, kampanya etiketi gibi dosyalar. Şablon editöründe "Ekle" satırında adlarıyla çıkar; istediğin yere koyup boyutlandırırsın.</span>
      ${z.images.length ? `<div class="imglib">${z.images.map((im) => `<figure><img alt="${esc(im.name)}" loading="lazy" src="/api/studio/image/${im.id}.png?v=${encodeURIComponent(im.at)}"><figcaption>${esc(im.name)}</figcaption>${owner ? `<button type="button" class="icon danger" aria-label="${esc(im.name)} görselini sil" ${on(() => modal('Görsel silinsin mi?', [], 'Sil', () => api('DELETE', '/studio/images/' + im.id), '"' + im.name + '" kitaplıktan silinecek.'))}>🗑</button>` : ''}</figure>`).join('')}</div>` : ''}
      ${owner && z.images.length < 12 ? `<div><label class="btn ghost sm filebtn">Görsel ekle<input type="file" multiple accept="image/png,image/jpeg" ${on(imgPick)}></label></div>` : ''}</div>`;
    const logoBox = box({ title: 'Logolar ve görseller', desc: 'Ana logo şablonlardaki logo alanına basılır; ek görselleri kendi şablonlarına yerleştirirsin. Arka planı saydam PNG en iyi sonucu verir', body:
      `<div class="rowact" style="justify-content:flex-start;flex-wrap:wrap">${z.logo ? `<img class="logoprev" alt="Yüklü logo" src="/api/studio/logo.png?v=${encodeURIComponent(z.logoAt)}">` : '<span class="small muted">Logo yüklenmedi; şablonlar logosuz çizilir.</span>'}${owner ? `<label class="btn ghost sm filebtn">${z.logo ? 'Logoyu değiştir' : 'Logo yükle'}<input type="file" accept="image/png,image/jpeg" ${on(logoPick)}></label>${z.logo ? btn('Logoyu kaldır', act(() => api('DELETE', '/studio/logo')), 'ghost sm') : ''}` : ''}</div>` + imgBox });
    const setOpts = [['', 'Tüm ürünler (' + n(d.products) + ')']].concat(d.sets.filter((x) => x.count).map((x) => [String(x.id), (x.kind === 'best' ? 'Çok satanlar' : x.kind === 'fresh' ? 'Yeni ürünler' : x.name) + ' (' + n(x.count) + ')']));
    const grabSet = () => { const el = app.querySelector('select[name=dzset]'); if (el) Z.set = el.value; };
    const gallery = box({ title: 'Şablonlar', desc: 'Hazır şablonlar ve kendi oluşturdukların. Önizlemeler kendi ürününle çizilir; indirimli üründe eski fiyat ve indirim rozeti kendiliğinden çıkar', body:
      `<div class="posts" style="max-height:none;grid-template-columns:repeat(auto-fill,minmax(220px,1fr))">${z.templates.map((t) => `<button type="button" class="post${t.id === Z.tpl ? ' sel' : ''}" aria-pressed="${t.id === Z.tpl}" ${on(() => { grabSet(); Z.tpl = t.id; render(); })}><img alt="${esc(t.name)} önizlemesi" loading="lazy" src="/api/studio/preview.jpg?template=${encodeURIComponent(t.id)}&v=${encodeURIComponent(z.logoAt)}"><span class="cap">${t.id === Z.tpl ? '✓ ' : ''}${esc(t.name)}</span><span class="small muted">${t.builtin ? 'Hazır şablon' : 'Benim şablonum'}</span></button>`).join('')}</div>` +
      (() => { const t = z.templates.find((q) => q.id === Z.tpl); return `<div class="rowact" style="justify-content:flex-start;flex-wrap:wrap">${btn('+ Boş şablon oluştur', openEd(null), 'ghost sm')}${btn(t.builtin ? 'Seçili şablonu kopyalayıp düzenle' : 'Seçili şablonu düzenle', openEd(t.id, t.builtin), 'ghost sm')}${t.builtin ? '' : btn('Kopyasını oluştur', openEd(t.id, true), 'ghost sm') + btn('Şablonu sil', () => modal('Şablon silinsin mi?', [], 'Sil', async () => { await api('DELETE', '/studio/templates/' + t.id); S.dz = null; }, '"' + t.name + '" silinecek. Bu işlem geri alınamaz.'), 'ghost sm')}</div>`; })() +
      (owner ? `<div class="field"><label for="dzset">Hangi ürünlere uygulansın?</label><select id="dzset" name="dzset">${setOpts.map(([v, l]) => `<option value="${esc(v)}"${Z.set === v ? ' selected' : ''}>${esc(l)}</option>`).join('')}</select></div>` +
        (z.publicUrl ? '' : note('Tasarımlı katalog için panelin https adresi sunucu ayarında (APP_URL) tanımlı olmalı.', 'warn')) +
        `<div>${btn('Tasarımlı katalog oluştur', () => { grabSet(); const t = z.templates.find((q) => q.id === Z.tpl); modal('Tasarımlı katalog oluştur', [], 'Oluştur', async () => { await api('POST', '/studio/designs', { template: Z.tpl, set_id: Z.set ? Number(Z.set) : null }); toast('Tasarımlı katalog oluşturuldu. Meta ürünleri işlerken birkaç dakika boş görünebilir.'); }, '"' + t.name + '" şablonu ' + (setOpts.find((q) => q[0] === Z.set) || setOpts[0])[1] + ' ürünlerine uygulanacak. Meta\'da yeni bir katalog açılır; görselleri ve fiyatları her gün panelden yeniden okur. Asıl kataloğun değişmez.'); }, 'primary')}</div>` : '') });
    const tplName = (id) => (z.templates.find((t) => t.id === id) || { name: 'Silinmiş şablon' }).name, setName = (id) => (id ? (setOpts.find((q) => q[0] === String(id)) || ['', 'Silinmiş set'])[1] : 'Tüm ürünler');
    const list = box({ title: 'Tasarımlı kataloglarım', desc: 'Bu kataloğa bağlı tasarımlar', body: table([['Tasarım'], ['Şablon'], ['Ürünler'], ['Oluşturulma'], ['', 1]],
      z.designs.map((x) => [esc(x.name) + (x.note ? `<small>${esc(x.note)}</small>` : ''), esc(tplName(x.template)), esc(setName(x.set_id)) + `<small>${n(x.products)} ürün beslemede</small>`, stamp(x.created),
        `<div class="rowact">${x.ext_set ? btn('Reklam oluştur', () => { S.pub = null; S.pubSet = x.ext_catalog + ':' + x.ext_set; go('#/panel/new'); }, 'sm') : ''}${owner ? btn('Meta\'ya yeniden okut', act(() => api('POST', '/studio/designs/' + x.id + '/refresh'), 'Meta beslemeyi yeniden okuyor.'), 'ghost sm') + `<button type="button" class="icon danger" aria-label="${esc(x.name)} sil" ${on(() => modal('Tasarımlı katalog silinsin mi?', [], 'Kalıcı olarak sil', () => api('DELETE', '/studio/designs/' + x.id), '"' + x.name + '" Meta\'dan da silinecek. Bu kataloğu kullanan reklamlar ürün gösteremez.'))}>🗑</button>` : ''}</div>`]),
      'Henüz tasarımlı katalog yok. Yukarıdan bir şablon ve ürün seti seçip oluşturabilirsin.', 820) });
    return tyTabs + head + logoBox + gallery + list;
  },

  async seo() {
    const d = await api('GET', '/seo'), sel = d.reports.find((r) => r.id === S.seoSel) || d.reports[0];
    const L = { ok: ['Sorunsuz', 'ok'], warn: ['Orta sorun', 'warn'], bad: ['Ciddi sorun', 'bad'] }, cnt = (k) => sel.checks.filter((c) => c.level === k).length;
    return box({ title: 'Site analizi', desc: 'Ana sayfa taranır ve temel SEO kontrolleri yapılır.', body: form([{ name: 'url', label: 'Site adresi', ph: 'www.ornek.com' }], 'Analiz et', act(async (v) => { S.seoSel = (await api('POST', '/seo', v)).id; }, 'Analiz tamamlandı.')) }) +
      (sel ? kpis([['SEO puanı', String(sel.score), sel.url], ['Sorunsuz', String(cnt('ok'))], ['Orta sorun', String(cnt('warn'))], ['Ciddi sorun', String(cnt('bad'))]]) +
        box({ title: 'Kontroller', desc: sel.url + ' · ' + stamp(sel.created_at), body: table([['Kontrol'], ['Durum'], ['Sonuç']], sel.checks.map((c) => [esc(c.name), tag(...L[c.level]), esc(c.detail)])) }) : '') +
      (d.reports.length > 1 ? box({ title: 'Önceki analizler', body: table([['Site'], ['Puan', 1], ['Tarih'], ['', 1]], d.reports.map((r) => [esc(r.url), String(r.score), stamp(r.created_at), `<div class="rowact">${btn('Aç', () => { S.seoSel = r.id; render(); }, 'ghost sm')}</div>`]), '', 480) }) : '');
  },

  async integ() {
    const m = await api('GET', '/meta/status'), owner = S.me.role === 'owner';
    let body;
    if (!m.configured) body = note('Meta uygulama bilgileri sunucuda henüz tanımlı değil. Tanımlanınca bu ekrandan bağlanabilirsin.', 'warn');
    else if (!m.connected) body = note('Reklam hesabını bağla; kampanyaların ve rakamların panele gelsin. Meta izin ekranında okuma ve yönetme izni istenir.', '', owner ? 'Meta hesabını bağla' : '', async () => { location.href = (await api('POST', '/meta/connect')).url; });
    else if (!m.account || S.pickAccount) {
      const a = (await api('GET', '/meta/accounts')).accounts;
      body = (m.lastError ? note(m.lastError, 'bad') : '') + (a.length ? note('Kullanılacak reklam hesabını seç.', '') : note('Bu Meta kullanıcısının erişebildiği bir reklam hesabı yok.', 'warn')) +
        cards(a.map((x) => ({ tag: x.active ? 'Aktif' : 'Kapalı', kind: x.active ? 'ok' : 'bad', title: x.name, desc: 'Hesap no: ' + x.id + ' · ' + x.currency, foot: owner ? btn('Bu hesabı kullan', act(async () => { const r = await api('POST', '/meta/account', { id: x.id }); S.pickAccount = false; return r; }, (r) => r.campaigns + ' kampanya çekildi.')) : '' })), 260);
    } else body = kpis([['Reklam hesabı', m.account.name, 'No: ' + m.account.id], ['Kampanya', n(m.campaigns), 'Panele çekilen'], ['Son eşitleme', m.lastSync ? stamp(m.lastSync) : '–', 'Saatte bir yenilenir'], ['Bağlantı bitişi', day(m.expiresAt), 'Sonra yeniden bağlanılır']]) +
      (m.lastError ? note(m.lastError, 'bad') : '') +
      (m.account.currency && m.account.currency !== 'TRY' ? note('Bu hesabın para birimi ' + m.account.currency + '. Panel tutarları ₺ işaretiyle gösteriyor; rakamlar ' + m.account.currency + ' cinsindendir.', 'warn') : '') +
      (m.hasDemo ? note('Örnek veri hâlâ duruyor ve gerçek rakamlarla karışıyor.', 'warn', owner ? 'Örnek veriyi sil' : '', act(() => api('DELETE', '/demo'), 'Örnek veri silindi.')) : '') +
      `<div style="display:flex;flex-wrap:wrap;gap:8px">${btn('Şimdi eşitle', act(() => api('POST', '/meta/sync'), (r) => r.warning || r.campaigns + ' kampanya, ' + r.adsets + ' reklam seti, ' + r.ads + ' reklam eşitlendi.'))}${owner ? btn('Hesabı değiştir', () => { S.pickAccount = true; render(); }, 'ghost') + btn('Bağlantıyı kes', () => modal('Meta bağlantısını kes', [], 'Bağlantıyı kes', () => api('DELETE', '/meta', { removeData: true }), 'Bağlantı kesilir ve Meta\'dan çekilen kampanya verisi panelden silinir. Meta\'daki reklamların etkilenmez; istediğinde yeniden bağlayabilirsin.'), 'danger') : ''}</div>`;
    const G = [['Reklam platformları', ['Google Ads', 'TikTok Ads']], ['Raporlama', ['Google Analytics', 'Search Console']], ['E-ticaret altyapıları', ['Shopify', 'ikas', 'Ticimax', 'ideasoft']]];
    const PERM = { ads_read: 'reklam verilerini okuma', ads_management: 'reklamları yönetme', pages_show_list: 'sayfa listesi', pages_read_engagement: 'sayfa gönderilerini okuma', business_management: 'işletme portföyü', instagram_basic: 'Instagram gönderilerini okuma', catalog_management: 'katalog' };
    if (m.connected && m.account && m.canWrite && m.missing && m.missing.length) body = note('Meta şu izinleri vermedi: ' + m.missing.map((x) => (PERM[x] || x) + ' (' + x + ')').join(', ') + '. Bunlara bağlı özellikler çalışmaz. İzin ekranında işaretli bıraktığın halde gelmiyorsa, izin Meta geliştirici panelinde uygulamaya eklenmemiş demektir.', 'warn', owner ? 'Yeniden bağlan' : '', async () => { location.href = (await api('POST', '/meta/connect')).url; }) + body;
    if (m.connected && m.account) body += note('Manuel yükleme ve katalog reklamı için Meta uygulamasının "Canlı" modda olması gerekir; geliştirme modundaki uygulama yeni reklam içeriği oluşturamaz. Gizlilik politikası adresi olarak ' + location.origin + '/gizlilik.html kullanılabilir.', '');
    const igOk = m.instagram;
    if (owner && m.connected && m.account && !igOk) body += `<div>${btn('Instagram izniyle bağlan', async () => { location.href = (await api('POST', '/meta/connect', { instagram: true })).url; }, 'ghost sm')}</div><p class="small muted">Instagram gönderilerini reklam yapabilmek için gerekir. Önce Meta uygulamasına instagram_basic izni eklenmiş olmalı; eklenmeden basılırsa Meta "Invalid Scopes" hatası verir.</p>`;
    if (m.connected && m.account && !m.canWrite) body = note('Panel şu an yalnızca okuyabiliyor. Kampanya açma/kapama, bütçe değiştirme ve otomatik kurallar için yönetme izni gerekir.', 'warn', owner ? 'Yönetme izni ver' : '', async () => { location.href = (await api('POST', '/meta/connect')).url; }) + body;
    return box({ title: 'Meta Ads' + (m.connected && m.account ? ' · Bağlı' : ' · Bağlı değil'), desc: m.connected ? 'Bağlı kullanıcı: ' + (m.userName || '–') + ' · ' + (m.canWrite ? 'okuma ve yönetme' : 'salt okuma') : 'Facebook ve Instagram reklamları', body }) +
      G.map((g) => box({ title: g[0], body: cards(g[1].map((s) => ({ tag: 'Bağlı değil', kind: '', title: s, desc: 'Bu bağlantı henüz hazır değil. Hazır olunca servisin kendi giriş ekranından izin verilerek yapılacak; şifre paylaşılmaz.', foot: '<button type="button" class="btn ghost sm" disabled>Hesap bağla (yakında)</button>' })), 220) })).join('');
  },

  async billing() {
    const d = await api('GET', '/billing'), s = d.subscription, owner = S.me.role === 'owner';
    const ST = { trial: ['Deneme', 'info'], active: ['Aktif', 'ok'], expired: ['Süresi doldu', 'bad'], canceled: ['İptal edildi', 'bad'], past_due: ['Ödeme bekliyor', 'bad'], none: ['Yok', ''] };
    const pick = act(async (id) => { const r = await api('POST', '/billing/checkout', { planId: id }); location.hash = r.url; });
    return kpis([['Paket', s.planName, ST[s.status][0]], ['Kalan süre', s.daysLeft + ' gün', 'Bitiş: ' + day(s.periodEnd)], ['Kural', d.usage.rules + ' / ' + s.limits.max_rules], ['Kullanıcı', d.usage.members + ' / ' + s.limits.max_members], ['Kampanya', d.usage.campaigns + ' / ' + s.limits.max_campaigns], ['Kredi', n(d.credits)]]) +
      (s.status === 'active' && owner ? note(s.cancelAtPeriodEnd ? 'Aboneliğin dönem sonunda (' + day(s.periodEnd) + ') sona erecek.' : 'Aboneliğin ' + day(s.periodEnd) + ' tarihinde yenilenecek.', s.cancelAtPeriodEnd ? 'warn' : 'ok', s.cancelAtPeriodEnd ? 'İptalden vazgeç' : 'Aboneliği iptal et', act(() => api('POST', '/billing/cancel', { resume: s.cancelAtPeriodEnd }))) : '') +
      (d.provider === 'mock' ? note('Ödeme sistemi test modunda: gerçek tahsilat yapılmaz.', 'warn') : '') +
      box({ title: 'Paketler', desc: 'Aylık fiyatlar', body: cards(d.plans.map((p) => ({ tag: p.id === s.planId && s.status === 'active' ? 'Mevcut paket' : '', kind: 'ok', title: p.name + ' · ' + tl(p.price) + ' / ay', desc: `${p.max_rules} otomatik kural · ${p.max_members} kullanıcı · ${p.max_campaigns} kampanya · ayda ${p.monthly_credits} tasarım kredisi`, foot: owner ? btn(p.id === s.planId && s.status === 'active' ? 'Yenile' : 'Bu paketi seç', () => pick(p.id)) : '' })), 280) }) +
      box({ title: 'Faturalar', body: table([['Tarih'], ['Paket'], ['Tutar', 1], ['Durum'], ['Dönem']], d.invoices.map((i) => [stamp(i.created_at), esc(i.plan_id), tl(i.amount), tag(i.status === 'paid' ? 'Ödendi' : 'Başarısız', i.status === 'paid' ? 'ok' : 'bad'), i.period_end ? day(i.period_start) + ' – ' + day(i.period_end) : '–']), 'Henüz fatura yok.') });
  },

  async acct() {
    const t = await api('GET', '/team'), owner = S.me.role === 'owner';
    return box({ title: 'Profil', body: form([{ name: 'name', label: 'Ad soyad', value: S.me.user.name }, ...(owner ? [{ name: 'business', label: 'İşletme adı', value: S.me.business.name }] : [])], 'Kaydet', act((v) => api('PUT', '/account', v), 'Kaydedildi.')) }) +
      box({ title: 'Şifre', body: form([{ name: 'current', label: 'Mevcut şifre', type: 'password', auto: 'current-password' }, { name: 'next', label: 'Yeni şifre (en az 8 karakter)', type: 'password' }], 'Şifreyi değiştir', act((v) => api('PUT', '/account/password', v), 'Şifre değiştirildi.')) }) +
      box({ title: 'Ekip', desc: t.members.length + ' / ' + t.limit + ' kullanıcı', body: table([['Ad'], ['E-posta'], ['Rol'], ['Son giriş'], ['', 1]], t.members.map((m) => [esc(m.name), esc(m.email), tag(m.role === 'owner' ? 'Sahip' : 'Üye', m.role === 'owner' ? 'info' : ''), m.last_login ? stamp(m.last_login) : '–', owner && m.role !== 'owner' ? `<div class="rowact">${btn('Çıkar', act(() => api('DELETE', '/team/' + m.id), 'Kullanıcı çıkarıldı.'), 'danger sm')}</div>` : ''])) +
        (owner ? form([{ name: 'name', label: 'Ad soyad' }, { name: 'email', label: 'E-posta', type: 'email' }, { name: 'password', label: 'Geçici şifre (en az 8 karakter)', type: 'password' }], 'Kullanıcı ekle', act((v) => api('POST', '/team', v), 'Kullanıcı eklendi.')) : '') }) +
      (owner ? box({ title: 'Örnek veri', desc: 'Kayıt sırasında yüklenen örnek kampanya ve ürünleri kalıcı olarak siler.', body: `<div>${btn('Örnek veriyi sil', act(() => api('DELETE', '/demo'), 'Örnek veri silindi.'), 'danger')}</div>` }) : '');
  },
};
const NAV = [['Komuta', [['home', 'Ana ekran'], ['ads', 'Reklam yöneticisi']]], ['Yapay zeka', [['strat', 'AI strateji'], ['opt', 'Optimizasyon'], ['chat', 'AI asistan'], ['aud', 'Hedef kitle'], ['design', 'Tasarım']]], ['Varlıklar', [['rep', 'Raporlar'], ['cat', 'Katalog'], ['seo', 'SEO']]], ['Hesap', [['integ', 'Entegrasyon'], ['billing', 'Abonelik'], ['acct', 'Hesabım']]]];

// ---------- Yönetim ekranları ----------
const ADMIN = {
  async ozet() {
    const d = await api('GET', '/admin/summary');
    return kpis([['Aylık yinelenen gelir', tl(d.mrr), 'Aktif, iptal etmemiş aboneler'], ['Son 30 gün tahsilat', tl(d.revenue30)], ['Aktif abone', n(d.active)], ['Denemede', n(d.trial)], ['Süresi biten', n(d.ended)], ['İşletme', n(d.businesses), 'Son 30 günde ' + d.signups30 + ' yeni'], ['Kullanıcı', n(d.users)]]) +
      (d.metaAlerts.length ? box({ title: 'Meta bağlantısı ilgi bekleyenler', desc: 'Süresi 7 gün içinde dolacak ya da hata veren bağlantılar', body: table([['İşletme'], ['Kalan gün', 1], ['Durum']], d.metaAlerts.map((x) => [esc(x.name), x.daysLeft === null ? '–' : String(x.daysLeft), esc(x.error || 'Yeniden bağlanmalı')]), '', 480) }) : '') +
      (d.provider === 'mock' ? note('Ödeme sağlayıcısı test modunda (mock). Satışa açmadan önce gerçek sağlayıcı bağlanmalı; şu an gelir rakamları test ödemelerinden oluşur.', 'warn') : '');
  },
  async isletmeler() {
    const d = await api('GET', '/admin/businesses');
    const ST = { trial: ['Deneme', 'info'], active: ['Aktif', 'ok'], expired: ['Süresi doldu', 'bad'], canceled: ['İptal', 'bad'], past_due: ['Ödeme bekliyor', 'bad'], none: ['Yok', ''] };
    const manage = (b) => modal('Yönet: ' + b.name, [
      { name: 'planId', label: 'Paket tanımla (30 gün, faturasız)', type: 'radio', value: '', opts: [['', 'Değiştirme']].concat(d.plans.map((p) => [p.id, p.name])) },
      { name: 'extendDays', label: 'Süreyi uzat (gün)', type: 'number', required: false, ph: '0' }, { name: 'addCredits', label: 'Kredi ekle / çıkar', type: 'number', required: false, ph: '0' },
    ], 'Uygula', async (v) => { const body = {}; if (v.planId) body.planId = v.planId; if (Number(v.extendDays)) body.extendDays = Number(v.extendDays); if (Number(v.addCredits)) body.addCredits = Number(v.addCredits); if (Object.keys(body).length) await api('PATCH', '/admin/businesses/' + b.id, body); toast('Uygulandı.'); });
    const add = () => modal('Yeni işletme', [
      { name: 'business', label: 'İşletme adı' }, { name: 'name', label: 'Sahibinin adı soyadı' }, { name: 'email', label: 'Sahibinin e-postası', type: 'email' },
      { name: 'password', label: 'Geçici şifre (en az 8 karakter)', type: 'password' },
      { name: 'planId', label: 'Paket', type: 'radio', value: d.plans[d.plans.length - 1].id, opts: d.plans.map((p) => [p.id, p.name]) },
      { name: 'days', label: 'Süre (gün)', type: 'number', value: 365 },
      { name: 'demo', label: 'Örnek veri', type: 'radio', value: '1', opts: [['1', 'Yüklensin'], ['', 'Boş başlasın']] },
    ], 'İşletmeyi aç', async (v) => { await api('POST', '/admin/businesses', { ...v, days: Number(v.days), demo: !!v.demo }); toast('İşletme açıldı. Giriş bilgilerini sahibine ilet.'); });
    const remove = (b) => modal('İşletmeyi sil: ' + b.name, [{ name: 'confirm', label: 'Onaylamak için işletme adını aynen yaz', ph: b.name }], 'Kalıcı olarak sil',
      async (v) => { await api('DELETE', '/admin/businesses/' + b.id, { confirm: v.confirm }); toast('İşletme silindi.'); }, 'İşletmenin kampanyaları, rakamları, bağlantıları, faturaları ve kullanıcıları kalıcı olarak silinir. Bu işlem geri alınamaz.');
    return box({ title: 'İşletmeler', desc: d.businesses.length + ' kayıt', act: ['+ İşletme ekle', add], body: table([['İşletme'], ['Paket'], ['Abonelik'], ['Bitiş'], ['Kredi', 1], ['Kullanıcı', 1], ['Kampanya', 1], ['', 1]], d.businesses.map((b) => [
      esc(b.name) + `<small>${esc(b.owner || '')}</small>`, esc(b.subscription.planName), tag(...ST[b.subscription.status]) + (b.status === 'suspended' ? ' ' + tag('Askıda', 'bad') : ''), day(b.subscription.periodEnd), n(b.credits), n(b.members), n(b.campaigns),
      `<div class="rowact">${btn('Yönet', () => manage(b), 'ghost sm')}${btn(b.status === 'active' ? 'Askıya al' : 'Aç', act(() => api('PATCH', '/admin/businesses/' + b.id, { status: b.status === 'active' ? 'suspended' : 'active' })), b.status === 'active' ? 'danger sm' : 'sm')}${btn('Olarak gör', async () => { await api('POST', '/admin/impersonate/' + b.id); go('#/panel/home'); }, 'sm')}${btn('Sil', () => remove(b), 'danger sm')}</div>`]), 'Henüz işletme yok.', 1100) });
  },
  async kullanicilar() {
    const d = await api('GET', '/admin/users');
    return box({ title: 'Kullanıcılar', desc: d.users.length + ' kayıt', body: table([['Ad'], ['E-posta'], ['İşletme'], ['Rol'], ['Kayıt'], ['Son giriş'], ['', 1]], d.users.map((u) => [esc(u.name), esc(u.email), esc(u.business || '–'), u.is_admin ? tag('Yönetici', 'info') : tag('Kullanıcı'), day(u.created_at), u.last_login ? stamp(u.last_login) : '–',
      `<div class="rowact">${btn('Şifre sıfırla', () => modal('Şifre sıfırla: ' + u.email, [{ name: 'password', label: 'Yeni şifre (en az 8 karakter)', type: 'password' }], 'Şifreyi değiştir', async (v) => { await api('POST', '/admin/users/' + u.id + '/password', v); toast('Şifre değiştirildi. Yeni şifreyi kullanıcıya ilet.'); }, 'Kullanıcının açık oturumları kapatılır.'), 'ghost sm')}</div>`]), '', 900) });
  },
  async paketler() {
    const d = await api('GET', '/admin/plans'), F = [['price', 'Aylık fiyat (₺)'], ['max_rules', 'Kural limiti'], ['max_members', 'Kullanıcı limiti'], ['max_campaigns', 'Kampanya limiti'], ['monthly_credits', 'Aylık kredi']];
    const edit = (p) => modal('Paket: ' + p.name, [{ name: 'name', label: 'Paket adı', value: p.name }].concat(F.map((f) => ({ name: f[0], label: f[1], type: 'number', value: p[f[0]] }))).concat([{ name: 'active', label: 'Satışta', type: 'radio', value: p.active ? '1' : '0', opts: [['1', 'Evet'], ['0', 'Hayır']] }]), 'Kaydet',
      async (v) => { await api('PUT', '/admin/plans/' + p.id, { name: v.name, active: v.active === '1', ...Object.fromEntries(F.map((f) => [f[0], Number(v[f[0]])])) }); toast('Paket güncellendi.'); });
    return box({ title: 'Paketler', desc: 'Fiyat ve limit değişiklikleri yeni dönemlerde geçerli olur.', body: cards(d.plans.map((p) => ({ tag: p.active ? 'Satışta' : 'Kapalı', kind: p.active ? 'ok' : 'bad', title: p.name + ' · ' + tl(p.price) + ' / ay', desc: `${p.max_rules} kural · ${p.max_members} kullanıcı · ${p.max_campaigns} kampanya · ${p.monthly_credits} kredi`, foot: btn('Düzenle', () => edit(p)) })), 280) });
  },
  async faturalar() {
    const d = await api('GET', '/admin/invoices');
    return box({ title: 'Faturalar', desc: 'Son 200 kayıt', body: table([['Tarih'], ['İşletme'], ['Paket'], ['Tutar', 1], ['Durum'], ['Sağlayıcı']], d.invoices.map((i) => [stamp(i.created_at), esc(i.business || '–'), esc(i.plan_id), tl(i.amount), tag(i.status === 'paid' ? 'Ödendi' : 'Başarısız', i.status === 'paid' ? 'ok' : 'bad'), esc(i.provider || '')]), 'Henüz fatura yok.') });
  },
  async kayitlar() {
    const d = await api('GET', '/admin/audit');
    return box({ title: 'Kayıt defteri', desc: 'Son 200 işlem', body: table([['Zaman'], ['Kullanıcı'], ['İşletme'], ['İşlem'], ['Ayrıntı']], d.audit.map((a) => [stamp(a.at), esc(a.user || 'sistem'), esc(a.business || '–'), esc(a.action), esc(a.detail)]), 'Kayıt yok.') });
  },
};
const ADMIN_NAV = [['ozet', 'Özet'], ['isletmeler', 'İşletmeler'], ['kullanicilar', 'Kullanıcılar'], ['paketler', 'Paketler'], ['faturalar', 'Faturalar'], ['kayitlar', 'Kayıt defteri']];

// ---------- Sayfa kabukları ----------
function authPage(register) {
  const submit = async (v) => { await api('POST', register ? '/auth/register' : '/auth/login', { ...v, demo: v.demo === 'on' }); S.me = null; go('#/panel/home'); };
  return `<div class="auth"><div class="bento">
    <div class="lead"><div class="brand" style="padding:0"><i></i>Reggie ADS</div><h1>Reklam işi, kolay hali.</h1></div>
    <div style="background:var(--peach)"><span>Tek panel</span><strong>Meta + Google</strong></div>
    <div style="background:var(--lemon)"><span>Otomatik kurallar</span><strong>7/24</strong></div>
    <div style="background:var(--ink);color:#fff"><span>Raporlar</span><strong>Tek ekran</strong></div>
    <div class="wide">${tag('Kampanyalar', 'info')}${tag('Raporlar', 'warn')}${tag('SEO', 'ok')}<span>Kampanya, kural ve rapor aynı yerde; karmaşık menü yok.</span></div>
  </div><div class="authcard"><form ${on(submit)}>
    <div><h2>${register ? 'Hesap oluştur' : 'Tekrar hoş geldin'}</h2><p class="muted" style="margin:6px 0 0">${register ? '14 gün ücretsiz dene, kart gerekmez.' : 'Kaldığın yerden devam edelim.'}</p></div>
    ${(register ? [{ name: 'name', label: 'Ad soyad' }, { name: 'business', label: 'İşletme adı' }] : []).concat([{ name: 'email', label: 'E-posta', type: 'email', ph: 'ad@isletme.com' }, { name: 'password', label: register ? 'Şifre (en az 8 karakter)' : 'Şifre', type: 'password', auto: register ? 'new-password' : 'current-password' }]).map(field).join('')}
    ${register ? '<label class="check"><input type="checkbox" name="demo" checked><span>Örnek veriyle başla (sonra silinebilir)</span></label>' : ''}
    <button class="btn primary">${register ? 'Hesabı oluştur' : 'Panele gir'}</button>
    <p class="muted" style="margin:0;text-align:center">${register ? 'Zaten hesabın var mı? <a href="#/giris">Giriş yap</a>' : S.signup ? 'Hesabın yok mu? <a href="#/kayit">Kayıt ol</a>' : 'Hesap açtırmak için yöneticinle iletişime geç.'}</p>
  </form></div></div>`;
}
const logout = async () => { await api('POST', '/auth/logout'); S.me = null; S.chat = []; go('#/giris'); };
function shell(title, sub, navHtml, body, topRight) {
  const m = S.me;
  return `<div class="shell"><aside class="side"><div class="brand"><i></i>Reggie ADS</div>
    <div class="bizbox"><span class="label">${esc(sub.label)}</span><b>${esc(sub.name)}</b><span class="small muted">${esc(sub.info)}</span></div>
    <nav aria-label="Ana menü">${navHtml}</nav>${btn('Çıkış yap', logout, 'ghost')}</aside>
    <main class="main"><div class="top"><div><span class="muted" style="font-weight:500">${esc(m.user.name)}</span>${m.user.isAdmin ? tag('Yönetici', 'info') : ''}${btn('Çıkış', logout, 'ghost sm')}</div><div>${topRight || ''}</div></div>
    <header class="head"><div><div class="label">${esc(sub.name)}</div><h1>${esc(title)}</h1></div></header>${body}</main></div>`;
}
const navLinks = (groups, base, cur) => { let i = 0; return groups.map((g) => `<div><span class="label">${esc(g[0])}</span>${g[1].map(([id, label]) => `<a href="${base}${id}"${id === cur ? ' aria-current="page"' : ''}><span>${String(++i).padStart(2, '0')}</span>${esc(label)}${g[0] === 'Yapay zeka' ? '<em>AI</em>' : ''}</a>`).join('')}</div>`).join(''); };

async function payPage(token) {
  const p = await api('GET', '/billing/payment/' + token), pay = (outcome) => async () => { await api('POST', '/billing/mock-pay', { token, outcome }); toast(outcome === 'success' ? 'Ödeme alındı, aboneliğin aktif.' : 'Ödeme başarısız oldu.', outcome !== 'success'); go('#/panel/billing'); };
  return `<div class="auth" style="justify-content:center;align-items:center"><div class="authcard" style="flex:0 1 520px"><div style="display:flex;flex-direction:column;gap:18px;width:100%">
    ${note('Test ödeme ekranı: gerçek tahsilat yapılmaz.', 'warn')}<div><h2>${esc(p.planName)} paketi</h2><p class="muted" style="margin:6px 0 0">Aylık abonelik</p></div>
    <div class="kpi" style="background:var(--lemon)"><b>Ödenecek tutar</b><div><strong>${tl(p.amount)}</strong><span>30 günlük dönem</span></div></div>
    ${p.status === 'pending' ? btn('Ödemeyi onayla (test)', pay('success'), 'primary') + btn('Başarısız ödeme dene', pay('fail'), 'ghost') : note('Bu ödeme zaten işlendi.', '')}
    ${btn('Vazgeç', () => go('#/panel/billing'), 'ghost')}</div></div></div>`;
}

async function render() {
  H = []; secNo = 0;
  const [, area, rawName] = location.hash.split('/'), [name, query] = (rawName || '').split('?');
  // Meta'dan dönüşte adres çubuğundaki sonuç kodu bir bildirime çevrilir ve temizlenir.
  const metaMsg = { ok: 'Meta hesabı bağlandı, kampanyalar çekildi.', hesap: 'Meta bağlandı. Şimdi kullanılacak reklam hesabını seç.', iptal: 'Meta girişi iptal edildi.', gecersiz: 'Bağlantı isteği geçersiz ya da süresi dolmuş; tekrar dene.', hata: 'Meta bağlantısı kurulamadı; tekrar dene.', ayar: 'Meta uygulama bilgileri sunucuda tanımlı değil.' }[new URLSearchParams(query || '').get('meta')];
  if (metaMsg) { history.replaceState(null, '', '#/' + area + '/' + name); toast(metaMsg, !/bağlandı/.test(metaMsg)); }
  try { S.me = await api('GET', '/auth/me'); } catch { S.me = null; }
  const m = S.me;
  try {
    if (!m) { S.signup = (await api('GET', '/auth/config')).signup; app.innerHTML = authPage(S.signup && area === 'kayit'); return; }
    if (area === 'odeme' && m.business) { app.innerHTML = await payPage(name); return; }
    if (area === 'admin' && m.user.isAdmin) {
      const cur = ADMIN[name] ? name : 'ozet';
      app.innerHTML = shell(ADMIN_NAV.find((a) => a[0] === cur)[1], { label: 'Yönetim paneli', name: 'Tüm işletmeler', info: 'Yalnızca yöneticiler görür' }, navLinks([['Yönetim', ADMIN_NAV]], '#/admin/', cur) + (m.business ? `<div><a href="#/panel/home">← Panele dön</a></div>` : ''), await ADMIN[cur]());
      return;
    }
    if (!m.business) { if (m.user.isAdmin) return go('#/admin/ozet'); app.innerHTML = `<div class="auth">${note('Bu hesaba bağlı bir işletme yok.', 'bad', 'Çıkış yap', logout)}</div>`; return; }
    const cur = SCREENS[name] ? name : 'home', s = m.subscription;
    const title = cur === 'new' ? 'Kampanya oluştur' : NAV.flatMap((g) => g[1]).find((x) => x[0] === cur)[1];
    const banners = (m.impersonating ? note('Bu işletmeyi yönetici olarak görüntülüyorsun.', 'warn', 'Yönetime dön', async () => { await api('POST', '/admin/impersonate-stop'); go('#/admin/isletmeler'); }) : '') +
      (m.business.status !== 'active' ? note('İşletme hesabı askıya alınmış. Panel salt okunur.', 'bad') : s.locked ? note('Aboneliğin sona erdi. Panel salt okunur; devam etmek için bir paket seç.', 'bad', 'Paketleri gör', () => go('#/panel/billing')) : s.status === 'trial' && cur !== 'billing' ? note('Ücretsiz deneme: ' + s.daysLeft + ' gün kaldı.', '', 'Paket seç', () => go('#/panel/billing')) : '');
    const health = m.meta && m.meta.warn && cur !== 'integ' ? note(m.meta.error || (m.meta.daysLeft > 0 ? 'Meta bağlantısı ' + m.meta.daysLeft + ' gün sonra sona eriyor; kesinti olmaması için yeniden bağlan.' : 'Meta bağlantısının süresi doldu; rakamlar güncellenmiyor.'), 'warn', 'Entegrasyona git', () => go('#/panel/integ')) : '';
    const pickRange = (o) => { S.range = RANGES.find((r) => r[1] === o)[0]; if (S.range === 'custom' && !S.from) { S.from = localDay(29); S.to = localDay(0); } render(); };
    const dates = S.range === 'custom' ? `<form class="dates" ${on((v) => { if (!v.from || !v.to || v.from > v.to) return toast('Başlangıç tarihi bitişten sonra olamaz.', true); S.from = v.from; S.to = v.to; render(); })}><input type="date" name="from" aria-label="Başlangıç tarihi" value="${esc(S.from)}" max="${localDay(0)}" required><span>–</span><input type="date" name="to" aria-label="Bitiş tarihi" value="${esc(S.to)}" max="${localDay(0)}" required><button class="btn sm">Uygula</button></form>` : '';
    const top = seg('Tarih aralığı', RANGES.map((r) => r[1]), RANGES.find((r) => r[0] === S.range)[1], pickRange) + dates + btn('+ Kampanya oluştur', () => newCampaign(), 'primary');
    app.innerHTML = shell(title, { label: 'İşletme', name: m.business.name, info: s.planName + ' · ' + n(m.business.credits) + ' kredi' }, navLinks(NAV, '#/panel/', cur === 'new' ? 'ads' : cur) + (m.user.isAdmin ? `<div><a href="#/admin/ozet">Yönetim paneli →</a></div>` : ''), banners + health + await SCREENS[cur](), top);
    // Kendi olay dinleyicileriyle çalışan bileşenler (şablon editörü) sayfa çizildikten sonra bağlanır.
    if (S.afterRender) { const f = S.afterRender; S.afterRender = null; f(); }
  } catch (e) {
    if (e.status === 401) { S.me = null; return go('#/giris'); }
    app.innerHTML = `<div class="auth">${note('Ekran yüklenemedi: ' + e.message, 'bad', 'Tekrar dene', render)}</div>`;
  }
}

// Olaylar tek noktadan dinlenir; her düğme ve form data-on ile kendi işleyicisine bağlanır.
const run = async (fn, ...a) => { try { await fn(...a); } catch (e) { toast(e.message, true); } };
document.addEventListener('change', (e) => { const el = e.target.closest('input[type=checkbox][data-on]'); if (el) run(H[el.dataset.on], el.checked, el); });
document.addEventListener('click', (e) => { const el = e.target.closest('button[data-on]'); if (el) { e.preventDefault(); run(H[el.dataset.on]); } });
document.addEventListener('submit', async (e) => { const f = e.target.closest('form[data-on]'); if (!f) return; e.preventDefault(); if (f.dataset.busy) return; f.dataset.busy = '1'; const b = f.querySelector('button.primary'); if (b) b.disabled = true; try { await run(H[f.dataset.on], Object.fromEntries(new FormData(f)), f); } finally { delete f.dataset.busy; if (b) b.disabled = false; } });
document.addEventListener('change', (e) => { const el = e.target.closest('input[type=file][data-on]'); if (el && el.files[0]) run(H[el.dataset.on], el.multiple ? [...el.files] : el.files[0]); });
window.addEventListener('hashchange', render);
render();
