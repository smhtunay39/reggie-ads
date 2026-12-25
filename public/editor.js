// Şablon editörü: 1080 × 1080 tuvalde ürün görseli, metin, şekil ve logo katmanlarıyla katalog şablonu hazırlanır.
// Tuvaldeki görünüm yaklaşık bir önizlemedir; "Gerçek önizleme" sunucunun ürettiği görseli gösterir.
const esc = (t) => String(t == null ? '' : t).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const SIZE = 1080;
const FIELDS = [['{{name}}', 'Ürün adı'], ['{{sale_price}}', 'Satış fiyatı'], ['{{old_price}}', 'Eski fiyat'], ['{{discount}}', 'İndirim %'], ['{{price}}', 'Liste fiyatı'], ['{{brand}}', 'Marka']];
const WHEN = [['', 'Her üründe'], ['sale', 'Yalnızca indirimli üründe'], ['nosale', 'Yalnızca indirimsiz üründe']];
const TYPE = { product: 'Ürün görseli', text: 'Metin', rect: 'Şekil', logo: 'Logo', image: 'Görsel' };
const NEW = {
  product: () => ({ t: 'product', x: 90, y: 90, w: 900, h: 700, fit: 'cover', r: 40 }),
  text: () => ({ t: 'text', x: 90, y: 840, w: 600, text: '{{name}}', size: 48, weight: 700, font: 'Outfit', color: '#1B1340', align: 'left', lines: 2, strike: false }),
  rect: () => ({ t: 'rect', x: 660, y: 820, w: 330, h: 160, fill: '#FFE45C', r: 40, o: 1 }),
  logo: () => ({ t: 'logo', x: 60, y: 60, w: 220, h: 110 }),
};
const tl = (n) => (Math.round(n * 100) % 100 === 0 ? Math.round(n).toLocaleString('tr-TR') : n.toLocaleString('tr-TR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })) + ' ₺';

export function mountEditor(root, o) {
  // o: { name, spec, sample (ürün), logoUrl, onSave(name, spec), onBack(), askLeave(), preview(spec) -> blob adresi, toast(msg, bad) }
  const E = { name: o.name || '', spec: JSON.parse(JSON.stringify(o.spec || { bg: '#FFFFFF', layers: [NEW.product(), NEW.text()] })), sel: 0, onSale: true, dirty: false };
  const p = o.sample || { name: 'Örnek ürün adı', price: 129.9, sale_price: 89.9, brand: 'Marka', image: '' };
  const hasSale = !!(p.sale_price && p.sale_price < p.price);
  const fields = () => { const sale = E.onSale; const price = p.price || 129.9, sp = hasSale ? p.sale_price : Math.round(price * 0.7 * 100) / 100;
    return { name: p.name || '', brand: p.brand || '', price: tl(price), sale_price: tl(sale ? sp : price), old_price: sale ? tl(price) : '', discount: sale ? '%' + Math.round((1 - sp / price) * 100) : '', sale }; };
  const fill = (t) => String(t).replace(/\{\{(\w+)\}\}/g, (m, k) => { const f = fields(); return typeof f[k] === 'string' ? f[k] : ''; });

  root.innerHTML = `<div class="ed">
    <div class="ed-bar"><button type="button" class="btn ghost sm" data-a="back">← Şablonlara dön</button><input class="ed-name" type="text" maxlength="80" placeholder="Şablon adı" aria-label="Şablon adı" value="${esc(E.name)}">
      <label class="ed-check"><input type="checkbox" data-a="sale" checked> İndirimli ürün gibi göster</label>
      <button type="button" class="btn ghost sm" data-a="preview">Gerçek önizleme</button><button type="button" class="btn primary" data-a="save">Şablonu kaydet</button></div>
    <div class="ed-main">
      <div class="ed-tools"><b>Ekle</b>${Object.keys(NEW).map((k) => `<button type="button" class="btn ghost sm" data-add="${k}">+ ${TYPE[k]}</button>`).join('')}${(o.images || []).map((im) => `<button type="button" class="btn ghost sm" data-addimg="${im.id}">+ ${esc(im.name)}</button>`).join('')}
        <b>Arka plan</b><input type="color" data-a="bg" aria-label="Arka plan rengi" value="${esc(E.spec.bg)}"><b>Katmanlar</b><div class="ed-layers"></div><span class="small muted">Üstteki katman önde durur.</span></div>
      <div class="ed-stagewrap"><div class="ed-stage" tabindex="0" aria-label="Şablon tuvali"></div><span class="small muted">Öğeyi sürükleyerek taşı, sağ alt köşesinden boyutlandır. Ok tuşları 1, Shift ile 10 piksel kaydırır.</span></div>
      <div class="ed-props"></div>
    </div>
    <div class="ed-prev" hidden><b>Gerçek önizleme (sunucunun üreteceği görsel)</b><img alt="Şablonun gerçek ürünle önizlemesi"></div>
  </div>`;
  const $ = (q) => root.querySelector(q), stage = $('.ed-stage'), props = $('.ed-props'), layersEl = $('.ed-layers');
  const k = () => stage.clientWidth / SIZE;
  const cur = () => E.spec.layers[E.sel];

  function drawStage() {
    const s = k();
    stage.style.background = E.spec.bg;
    stage.innerHTML = E.spec.layers.map((l, i) => {
      const f = fields(), hidden = (l.when === 'sale' && !f.sale) || (l.when === 'nosale' && f.sale);
      const box = `left:${l.x * s}px;top:${l.y * s}px;width:${l.w * s}px;` + (l.t === 'text' ? '' : `height:${l.h * s}px;`);
      let inner = '', style = '';
      if (l.t === 'rect') style = `background:${l.fill};border-radius:${l.r * s}px;opacity:${l.o};`;
      else if (l.t === 'product') { style = `border-radius:${l.r * s}px;overflow:hidden;background:#ECE8FB;`; inner = p.image ? `<img alt="" draggable="false" referrerpolicy="no-referrer" src="${esc(p.image)}" style="width:100%;height:100%;object-fit:${l.fit}">` : '<span class="ed-ph">Ürün görseli</span>'; }
      else if (l.t === 'image') { const im = (o.images || []).find((x) => x.id === l.img); style = `opacity:${l.o};`; inner = im ? `<img alt="" draggable="false" src="${esc(im.url)}" style="width:100%;height:100%;object-fit:contain">` : '<span class="ed-ph">Silinmiş görsel</span>'; }
      else if (l.t === 'logo') inner = o.logoUrl ? `<img alt="" draggable="false" src="${esc(o.logoUrl)}" style="width:100%;height:100%;object-fit:contain">` : '<span class="ed-ph">Logo</span>';
      else { style = `font-family:'${l.font}',sans-serif;font-weight:${l.weight};font-size:${l.size * s}px;line-height:1.18;color:${l.color};text-align:${l.align};${l.strike ? 'text-decoration:line-through;' : ''}display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:${l.lines};overflow:hidden;word-break:break-word;`; inner = esc(fill(l.text) || '(boş metin)'); }
      return `<div class="ed-lay${i === E.sel ? ' sel' : ''}${hidden ? ' off' : ''}" data-i="${i}" style="${box}${style}">${inner}${i === E.sel ? '<i class="ed-h" data-h="1"></i>' : ''}</div>`;
    }).join('');
  }
  function drawLayers() {
    layersEl.innerHTML = E.spec.layers.map((l, i) => ({ l, i })).reverse().map(({ l, i }) => `<div class="ed-row${i === E.sel ? ' sel' : ''}"><button type="button" class="ed-pick" data-pick="${i}">${esc(TYPE[l.t])}${l.t === 'text' ? ': ' + esc(String(l.text).slice(0, 18)) : l.t === 'image' ? ': ' + esc(((o.images || []).find((x) => x.id === l.img) || { name: 'silinmiş' }).name) : ''}</button>
      <button type="button" class="icon" data-up="${i}" aria-label="Öne al" ${i === E.spec.layers.length - 1 ? 'disabled' : ''}>↑</button><button type="button" class="icon" data-down="${i}" aria-label="Arkaya al" ${i === 0 ? 'disabled' : ''}>↓</button><button type="button" class="icon danger" data-del="${i}" aria-label="Katmanı sil">✕</button></div>`).join('') || '<span class="small muted">Katman yok.</span>';
  }
  const numIn = (key, label, v, min, max, step) => `<label>${label}<input type="number" data-k="${key}" value="${Math.round(v * 100) / 100}" min="${min}" max="${max}" step="${step || 1}"></label>`;
  const sel = (key, label, v, opts) => `<label>${label}<select data-k="${key}">${opts.map(([val, t]) => `<option value="${esc(val)}"${String(v ?? '') === String(val) ? ' selected' : ''}>${esc(t)}</option>`).join('')}</select></label>`;
  function drawProps() {
    const l = cur();
    if (!l) { props.innerHTML = '<span class="small muted">Düzenlemek için tuvalden bir öğe seç ya da soldan yeni bir öğe ekle.</span>'; return; }
    let h = `<b>${TYPE[l.t]}</b><div class="ed-grid">${numIn('x', 'Sol', l.x, -1080, 2160)}${numIn('y', 'Üst', l.y, -1080, 2160)}${numIn('w', 'Genişlik', l.w, 1, 2160)}${l.t === 'text' ? '' : numIn('h', 'Yükseklik', l.h, 1, 2160)}</div>`;
    if (l.t === 'text') h += `<label>Metin<textarea data-k="text" rows="2" maxlength="200">${esc(l.text)}</textarea></label><div class="ed-chips">${FIELDS.map(([f, t]) => `<button type="button" class="btn ghost sm" data-field="${esc(f)}">+ ${t}</button>`).join('')}</div>
      <div class="ed-grid">${numIn('size', 'Yazı boyutu', l.size, 10, 300)}${numIn('lines', 'En çok satır', l.lines, 1, 8)}${sel('weight', 'Kalınlık', l.weight, [[400, 'Normal'], [500, 'Orta'], [600, 'Yarı kalın'], [700, 'Kalın'], [800, 'Çok kalın']])}${sel('font', 'Yazı tipi', l.font, [['Outfit', 'Outfit'], ['DM Sans', 'DM Sans']])}
      ${sel('align', 'Hizalama', l.align, [['left', 'Sola'], ['center', 'Ortaya'], ['right', 'Sağa']])}<label>Renk<input type="color" data-k="color" value="${esc(l.color)}"></label></div><label class="ed-check"><input type="checkbox" data-k="strike" ${l.strike ? 'checked' : ''}> Üstü çizili (eski fiyat için)</label>`;
    if (l.t === 'rect') h += `<div class="ed-grid"><label>Renk<input type="color" data-k="fill" value="${esc(l.fill)}"></label>${numIn('r', 'Köşe yuvarlaklığı', l.r, 0, 540)}${numIn('o', 'Opaklık (0–1)', l.o, 0, 1, 0.05)}</div><span class="small muted">Köşe yuvarlaklığını yükseltip genişlikle yüksekliği eşitlersen daire olur.</span>`;
    if (l.t === 'product') h += `<div class="ed-grid">${sel('fit', 'Yerleşim', l.fit, [['cover', 'Alanı doldur (kırpar)'], ['contain', 'Tamamını göster']])}${numIn('r', 'Köşe yuvarlaklığı', l.r, 0, 540)}</div>`;
    if (l.t === 'image') h += `<div class="ed-grid">${numIn('o', 'Opaklık (0–1)', l.o, 0, 1, 0.05)}</div><span class="small muted">Görsel bu alana oranı bozulmadan sığdırılır. Yenilerini Ürün tasarımı sekmesindeki "Logolar ve görseller" bölümünden yüklersin.</span>`;
    if (l.t === 'logo') h += '<span class="small muted">Logo, Ürün tasarımı sekmesinde yüklediğin dosyadan gelir ve bu alana sığdırılır.</span>';
    if (l.t !== 'product') h += sel('when', 'Ne zaman görünsün?', l.when || '', WHEN);
    props.innerHTML = h;
  }
  const drawAll = () => { drawStage(); drawLayers(); drawProps(); };
  const touch = () => { E.dirty = true; };

  // ---- Tuvalde taşıma ve boyutlandırma ----
  let drag = null;
  stage.addEventListener('pointerdown', (e) => {
    const el = e.target.closest('.ed-lay');
    if (!el) { return; }
    const i = Number(el.dataset.i), l = E.spec.layers[i], resize = !!e.target.dataset.h;
    if (i !== E.sel) { E.sel = i; drawAll(); }
    drag = { i, resize, sx: e.clientX, sy: e.clientY, x: l.x, y: l.y, w: l.w, h: l.h || 0 };
    stage.setPointerCapture(e.pointerId); e.preventDefault();
  });
  stage.addEventListener('pointermove', (e) => {
    if (!drag) return;
    const l = E.spec.layers[drag.i], dx = (e.clientX - drag.sx) / k(), dy = (e.clientY - drag.sy) / k();
    if (drag.resize) { l.w = Math.max(20, Math.round(drag.w + dx)); if (l.t !== 'text') l.h = Math.max(20, Math.round(drag.h + dy)); }
    else { l.x = Math.round(drag.x + dx); l.y = Math.round(drag.y + dy); }
    touch(); drawStage();
  });
  const endDrag = () => { if (drag) { drag = null; drawProps(); } };
  stage.addEventListener('pointerup', endDrag); stage.addEventListener('pointercancel', endDrag);
  stage.addEventListener('keydown', (e) => {
    const l = cur(), d = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
    if (l && d) { const n = e.shiftKey ? 10 : 1; l.x += d[0] * n; l.y += d[1] * n; touch(); drawStage(); drawProps(); e.preventDefault(); }
    if (l && (e.key === 'Delete' || e.key === 'Backspace')) { E.spec.layers.splice(E.sel, 1); E.sel = Math.max(0, E.sel - 1); touch(); drawAll(); e.preventDefault(); }
  });

  // ---- Özellik paneli ----
  props.addEventListener('input', (e) => {
    const key = e.target.dataset.k, l = cur();
    if (!key || !l) return;
    const v = e.target.type === 'checkbox' ? e.target.checked : e.target.type === 'number' ? Number(e.target.value) : e.target.value;
    if (e.target.type === 'number' && !Number.isFinite(v)) return;
    l[key] = key === 'weight' ? Number(v) : key === 'when' ? (v || undefined) : v;
    touch(); drawStage(); if (key === 'text') drawLayers();
  });
  props.addEventListener('click', (e) => {
    const f = e.target.dataset.field, l = cur();
    if (!f || !l) return;
    const ta = props.querySelector('textarea[data-k=text]'), at = ta ? ta.selectionStart : l.text.length;
    l.text = (l.text.slice(0, at) + f + l.text.slice(ta ? ta.selectionEnd : at)).slice(0, 200);
    touch(); drawAll();
  });

  // ---- Araçlar, katman listesi, üst çubuk ----
  root.addEventListener('click', async (e) => {
    const t = e.target.closest('button'); if (!t) return;
    const d = t.dataset;
    if (d.add) { if (E.spec.layers.length >= 40) return o.toast('Bir şablonda en çok 40 öğe olabilir.', true); E.spec.layers.push(NEW[d.add]()); E.sel = E.spec.layers.length - 1; touch(); drawAll(); }
    else if (d.addimg) { if (E.spec.layers.length >= 40) return o.toast('Bir şablonda en çok 40 öğe olabilir.', true); E.spec.layers.push({ t: 'image', img: Number(d.addimg), x: 760, y: 60, w: 260, h: 260, o: 1 }); E.sel = E.spec.layers.length - 1; touch(); drawAll(); }
    else if (d.pick !== undefined) { E.sel = Number(d.pick); drawAll(); }
    else if (d.del !== undefined) { E.spec.layers.splice(Number(d.del), 1); E.sel = Math.min(E.sel, E.spec.layers.length - 1); touch(); drawAll(); }
    else if (d.up !== undefined || d.down !== undefined) { const i = Number(d.up ?? d.down), j = d.up !== undefined ? i + 1 : i - 1; if (j < 0 || j >= E.spec.layers.length) return; [E.spec.layers[i], E.spec.layers[j]] = [E.spec.layers[j], E.spec.layers[i]]; E.sel = j; touch(); drawAll(); }
    else if (d.a === 'back') { if (E.dirty) o.askLeave(); else o.onBack(); }
    else if (d.a === 'preview') {
      t.disabled = true;
      try { const url = await o.preview(E.spec), box = $('.ed-prev'), img = box.querySelector('img'); if (img.src.startsWith('blob:')) URL.revokeObjectURL(img.src); img.src = url; box.hidden = false; box.scrollIntoView({ behavior: 'smooth', block: 'nearest' }); }
      catch (err) { o.toast(err.message, true); } finally { t.disabled = false; }
    } else if (d.a === 'save') {
      const name = $('.ed-name').value.trim();
      if (!name) { o.toast('Şablona bir isim ver.', true); return $('.ed-name').focus(); }
      if (!E.spec.layers.length) return o.toast('Şablona en az bir öğe ekle.', true);
      t.disabled = true;
      try { await o.onSave(name, E.spec); E.dirty = false; } catch (err) { o.toast(err.message, true); } finally { t.disabled = false; }
    }
  });
  root.addEventListener('input', (e) => {
    const a = e.target.dataset.a;
    if (a === 'bg') { E.spec.bg = e.target.value; touch(); drawStage(); }
    if (a === 'sale') { E.onSale = e.target.checked; drawStage(); }
    if (e.target.classList.contains('ed-name')) touch();
  });
  const onResize = () => { if (document.body.contains(root)) drawStage(); else window.removeEventListener('resize', onResize); };
  window.addEventListener('resize', onResize);
  drawAll();
}
