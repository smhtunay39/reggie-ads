// Testler için sahte Meta sunucusu: giriş penceresi, anahtar değişimi, reklam hesapları, kampanyalar ve rakamlar.
// Tek başına da çalışır:  node test/mock-meta.mjs 4999 http://localhost:3111
import http from 'node:http';
import crypto from 'node:crypto';

export function startMock({ secret = 'sir', port = 0 } = {}) {
  const hits = [], writes = [], created = [], deleted = [], ranges = [];
  // Testlerin değiştirebildiği durum: verilen izinler, yazma hatası, kampanyaların o anki hali.
  const state = { dcats: {}, uploads: [], psets: {}, sold: [{ product_id: 'Kırmızı çorap, sku2', actions: [{ action_type: 'omni_purchase', value: '9' }] }, { product_id: 'sku3', actions: [{ action_type: 'omni_purchase', value: '4' }] }, { product_id: 'Bilinmeyen, yok', actions: [{ action_type: 'omni_purchase', value: '50' }] }, { product_id: 'Beyaz çorap, sku1', actions: [{ action_type: 'link_click', value: '30' }] }],
    products: [{ id: '501', retailer_id: 'sku1', name: 'Beyaz çorap', price: '89,90 TL', sale_price: '64,90 TL', currency: 'TRY', image_url: 'https://ornek.com/1.jpg', url: 'https://ornek.com/p/1', availability: 'in stock', brand: 'Baff' },
      { id: '502', retailer_id: 'sku2', name: 'Kırmızı çorap', price: '₺1.234,50', currency: 'TRY', image_url: 'https://ornek.com/2.jpg', availability: 'in stock' }, { id: '503', retailer_id: 'sku3', name: 'Havlu çorap', price: '34.90', url: 'https://ornek.com/p/3', availability: 'out of stock' }],
    perms: ['ads_read'], fail: false, failAt: null, seq: 0, noTos: false, audiences: { 90001: { name: 'Eski müşteri listesi', subtype: 'CUSTOM', approximate_count_lower_bound: 2000, approximate_count_upper_bound: 2500, time_created: 1790000000 } }, campaigns: {
    c1: { name: 'Satış kampanyası', objective: 'OUTCOME_SALES', effective_status: 'ACTIVE', daily_budget: '25000', created_time: '2026-06-23T10:00:00+0300' },
    c2: { name: 'Form kampanyası', objective: 'OUTCOME_LEADS', effective_status: 'PAUSED' } },
    adsets: { s1: { name: 'Geniş kitle', campaign_id: 'c1', effective_status: 'ACTIVE' }, s2: { name: 'İstanbul 25-45', campaign_id: 'c2', effective_status: 'CAMPAIGN_PAUSED', daily_budget: '5000' } },
    ads: { a1: { name: 'Görsel A', adset_id: 's1', campaign_id: 'c1', effective_status: 'ACTIVE' }, a2: { name: 'Video B', adset_id: 's1', campaign_id: 'c1', effective_status: 'PAUSED' }, a3: { name: 'Form reklamı', adset_id: 's2', campaign_id: 'c2', effective_status: 'CAMPAIGN_PAUSED' }, a4: { name: 'Silinmiş', adset_id: 's1', campaign_id: 'c1', effective_status: 'DELETED' } } };
  const buy = (n, v) => ({ actions: [{ action_type: 'omni_purchase', value: String(n) }], action_values: [{ action_type: 'omni_purchase', value: String(v) }] });
  const srv = http.createServer(async (q, s) => {
    const u = new URL(q.url, 'http://x'), p = u.pathname; hits.push(p);
    let raw = ''; if (q.method === 'POST') for await (const ch of q) raw += ch;
    const form = new URLSearchParams(raw), g = (k) => (form.has(k) ? form.get(k) : u.searchParams.get(k));
    const j = (o, c = 200) => { s.statusCode = c; s.setHeader('content-type', 'application/json'); s.end(JSON.stringify(o)); };
    const base = 'http://127.0.0.1:' + srv.address().port;
    // Reklam videosu: çok parçalı gövdeyle gelir; ilk durum sorgusunda işleniyor, sonrakinde hazır döner.
    state.videos = state.videos || {};
    if (q.method === 'POST' && p === '/v27.0/act_111/advideos') {
      if (state.failAt === 'advideos') return j({ error: { message: 'Bad video', error_user_msg: 'Video kabul edilmedi.', code: 100 } }, 400);
      const id = 'v' + (Object.keys(state.videos).length + 1);
      state.videos[id] = { bytes: Buffer.byteLength(raw, 'latin1'), multipart: /multipart\/form-data/.test(q.headers['content-type'] || ''), named: /name="source"; filename="[^"]+\.(mp4|mov)"/i.test(raw), polls: 0 };
      return j({ id });
    }
    const vid = /^\/v27\.0\/(v\d+)$/.exec(p);
    if (vid && state.videos[vid[1]]) { const v = state.videos[vid[1]]; v.polls++; return j(v.polls < 3 ? { id: vid[1], status: { video_status: 'processing' } } : { id: vid[1], status: { video_status: 'ready' }, picture: base + '/kapak.jpg', thumbnails: { data: [{ uri: base + '/t1.jpg', is_preferred: false }, { uri: base + '/t2.jpg', is_preferred: true }] } }); }
    // Giriş penceresi: kullanıcı izin vermiş gibi hemen geri yönlendirir.
    if (p === '/v27.0/dialog/oauth') { s.statusCode = 302; s.setHeader('location', g('redirect_uri') + '?code=iyi-kod&state=' + encodeURIComponent(g('state'))); return s.end(); }
    if (p === '/v27.0/oauth/access_token') {
      if (g('client_secret') !== secret) return j({ error: { message: 'Invalid client secret', code: 1 } }, 400);
      if (g('grant_type') === 'fb_exchange_token') return g('fb_exchange_token') === 'kisa' ? j({ access_token: 'uzun-anahtar', token_type: 'bearer', expires_in: 5183944 }) : j({ error: { message: 'bad token' } }, 400);
      return g('code') === 'iyi-kod' && g('redirect_uri').endsWith('/api/meta/callback') ? j({ access_token: 'kisa', token_type: 'bearer', expires_in: 3600 }) : j({ error: { message: 'Invalid verification code', code: 100 } }, 400);
    }
    const proof = crypto.createHmac('sha256', secret).update('uzun-anahtar').digest('hex');
    if (g('access_token') !== 'uzun-anahtar' || g('appsecret_proof') !== proof) return j({ error: { message: 'Invalid OAuth access token', code: 190 } }, 400);
    if (p === '/v27.0/me') return j({ name: 'Ali Reklamcı', id: '1' });
    if (p === '/v27.0/me/permissions') return j({ data: state.perms.map((x) => ({ permission: x, status: 'granted' })).concat([{ permission: 'email', status: 'declined' }]) });
    // Kampanya güncelleme: POST /{kampanya-id}
    const cid = p.replace('/v27.0/', '');
    const target = state.campaigns[cid] || state.adsets[cid] || state.ads[cid];
    // Düzenleme ekranı: reklam setinin hedeflemesi ya da reklamın kreatifi tek kayıt olarak okunur.
    if (q.method === 'GET' && target && /targeting|creative/.test(g('fields') || '')) {
      if (state.adsets[cid]) return j({ id: cid, name: target.name, effective_status: target.effective_status, daily_budget: target.daily_budget, optimization_goal: target.optimization_goal || 'OFFSITE_CONVERSIONS', ...(target.end_time ? { end_time: target.end_time } : {}), ...(target.attribution_spec ? { attribution_spec: target.attribution_spec } : {}), targeting: target.targeting || { geo_locations: { countries: ['TR'] }, age_min: 18, age_max: 65 } });
      const made = created.find((x) => x.kind === 'adcreatives' && x.id === target.creative_id), cb = made ? made.body : null;
      return j({ id: cid, name: target.name, effective_status: target.effective_status, creative: cb ? { id: made.id, thumbnail_url: base + '/kucuk.jpg', ...(cb.object_story_spec ? { object_story_spec: JSON.parse(cb.object_story_spec) } : {}), ...(cb.object_story_id ? { object_story_id: cb.object_story_id } : {}), ...(cb.product_set_id ? { product_set_id: cb.product_set_id } : {}) } : { id: 'cr0', object_story_id: 'p1_1' } });
    }
    if (q.method === 'POST' && target) {
      if (!state.perms.includes('ads_management')) return j({ error: { message: '(#200) Requires ads_management permission', code: 200 } }, 403);
      if (state.fail) return j({ error: { message: 'Invalid parameter', error_user_msg: 'Bütçe izin verilen en düşük tutarın altında.', code: 100 } }, 400);
      const w = { id: cid }; if (form.get('status')) { target.effective_status = form.get('status'); w.status = form.get('status'); }
      if (form.get('name')) { target.name = form.get('name'); w.name = form.get('name'); }
      if (form.get('daily_budget')) { target.daily_budget = form.get('daily_budget'); w.daily_budget = form.get('daily_budget'); }
      if (form.get('targeting')) { target.targeting = JSON.parse(form.get('targeting')); w.targeting = target.targeting; }
      if (form.get('end_time') !== null) { if (form.get('end_time') === '0') delete target.end_time; else target.end_time = form.get('end_time'); w.end_time = form.get('end_time'); }
      if (form.get('creative')) { target.creative_id = JSON.parse(form.get('creative')).creative_id; w.creative = target.creative_id; }
      writes.push(w); return j({ success: true });
    }
    // Yayınlama: yeni kampanya, reklam seti, görsel, kreatif, reklam
    if (p === '/v27.0/me/accounts') return j({ data: [{ id: 'p1', name: 'Kafe Sayfası', instagram_business_account: { id: 'ig1', username: 'kafe' } }, { id: 'p2', name: 'İkinci Sayfa' }] });
    if (p === '/v27.0/act_111/promote_pages') return j({ data: [{ id: 'p3', name: 'Portföy Sayfası' }, { id: 'p1', name: 'Kafe Sayfası' }] });
    if (p === '/v27.0/act_111/instagram_accounts') return j({ data: [{ id: 'ig1', username: 'kafe' }, { id: 'ig9', username: 'diger' }] });
    if (p === '/v27.0/act_111') return j({ id: 'act_111', business: { id: 'biz1', name: 'Kafe İşletmesi' } });
    if (p === '/v27.0/biz1/owned_product_catalogs' && q.method !== 'POST') return j({ data: [{ id: 'k1', name: 'Ana katalog', product_count: 541, product_sets: { data: [{ id: 'ps1', name: 'Tüm ürünler', product_count: 541 }, { id: 'ps2', name: 'Çok satanlar', product_count: 25 }].concat(Object.entries(state.psets).map(([id, x]) => ({ id, name: x.name, product_count: 2 }))) } }, { id: 'k2', name: 'İkinci katalog', product_count: 1, product_sets: { data: [{ id: 'ps9', name: 'All Products', product_count: 1 }] } }] });
    if (p === '/v27.0/biz1/client_product_catalogs') return j({ data: [] });
    if (p === '/v27.0/p1') return j({ id: 'p1', access_token: 'uzun-anahtar' });
    if (p === '/v27.0/p1/videos') return j({ data: state.noVideos ? [] : [{ id: '700001', title: 'Az izlenen', picture: 'https://ornek.com/v1.jpg', views: 120, length: 14.2, created_time: '2026-11-01T10:00:00+0000' }, { id: '700002', description: 'Çok izlenen tanıtım', picture: 'https://ornek.com/v2.jpg', views: 54000, length: 31, created_time: '2026-10-01T10:00:00+0000' }] });
    if (/^\/v27\.0\/p\d\/videos$/.test(p)) return j({ data: [] });
    if (p === '/v27.0/p1/published_posts') return j({ data: [{ id: 'p1_900', message: 'Yeni sezon geldi', full_picture: 'https://ornek.com/a.jpg', created_time: '2026-12-01T10:00:00+0000', permalink_url: 'https://facebook.com/p1/posts/900' }] });
    if (p === '/v27.0/ig1/media') return j({ data: [{ id: '777', caption: 'Reels', media_type: 'VIDEO', thumbnail_url: 'https://ornek.com/t.jpg', permalink: 'https://instagram.com/p/x', timestamp: '2026-12-02T10:00:00+0000' }] });
    if (p === '/v27.0/act_111/customaudiences' && q.method === 'POST') {
      const body = Object.fromEntries(form); delete body.access_token; delete body.appsecret_proof;
      if (state.noTos) return j({ error: { message: 'Custom audience terms have not been accepted', code: 2650 } }, 400);
      if (state.noLookalike && body.subtype === 'LOOKALIKE') return j({ error: { message: 'Source audience is too small', error_user_msg: 'Kaynak kitle benzer kitle için henüz çok küçük.', code: 2654 } }, 400);
      const id = '9000' + (++state.seq); state.audiences[id] = { name: body.name, subtype: body.subtype || (JSON.parse(body.rule).inclusions.rules[0].event_sources[0].type === 'pixel' ? 'WEBSITE' : 'ENGAGEMENT'), approximate_count_lower_bound: 1000, approximate_count_upper_bound: 1500, time_created: 1797000000 };
      created.push({ kind: 'audiences', id, body }); return j({ id });
    }
    if (p === '/v27.0/act_111/customaudiences') return j({ data: Object.entries(state.audiences).map(([id, a]) => ({ id, ...a })) });
    if (q.method === 'DELETE' && state.audiences[cid]) { delete state.audiences[cid]; deleted.push(cid); return j({ success: true }); }
    if (p === '/v27.0/search') return j({ data: [{ id: '6003107902433', name: 'Çorap', audience_size_upper_bound: 5000000, topic: 'Giyim' }, { id: '6003348604581', name: 'Moda', audience_size_upper_bound: 90000000 }] });
    // Tasarımlı katalog: yeni katalog, piksel bağlama, besleme
    if (p === '/v27.0/biz1/owned_product_catalogs' && q.method === 'POST') { const id = 'kat' + (++state.seq); state.dcats[id] = { name: form.get('name'), vertical: form.get('vertical') }; return j({ id }); }
    const dps = /^\/v27\.0\/(kat\d+)\/product_sets$/.exec(p);
    if (dps && q.method === 'POST' && state.dcats[dps[1]] && state.emptyCat) return j({ error: { message: 'Empty product set', error_user_msg: 'Boş ürün seti oluşturulmasına izin vermiyoruz.', code: 100 } }, 400);
    if (dps && q.method === 'POST' && state.dcats[dps[1]]) { const id = 'dset' + (++state.seq); state.psets[id] = { name: form.get('name'), filter: form.get('filter') }; state.dcats[dps[1]].set = id; return j({ id }); }
    const dk = /^\/v27\.0\/(kat\d+)\/(external_event_sources|product_feeds)$/.exec(p);
    if (dk && q.method === 'POST' && state.dcats[dk[1]]) { if (dk[2] === 'product_feeds') { const id = 'feed' + (++state.seq); state.dcats[dk[1]].feed = id; state.dcats[dk[1]].schedule = JSON.parse(form.get('schedule')); return j({ id }); } state.dcats[dk[1]].pixels = JSON.parse(form.get('external_event_sources')); return j({ success: true }); }
    const up = /^\/v27\.0\/(feed\d+)\/uploads$/.exec(p);
    if (up && q.method === 'POST') { state.uploads.push({ feed: up[1], url: form.get('url') }); return j({ id: 'u1' }); }
    if (q.method === 'DELETE' && state.dcats[cid]) { delete state.dcats[cid]; deleted.push(cid); return j({ success: true }); }
    // Katalog: ürünler, ürün setleri
    if (p === '/v27.0/k1/products') return j({ data: state.products });
    if (p === '/v27.0/k2/products') return j({ data: [{ id: '901', retailer_id: 'x1', name: 'Atkı', price: '120,00 TL', availability: 'in stock' }] });
    if (p === '/v27.0/k2/product_sets' && q.method !== 'POST') return j({ data: [{ id: 'ps9', name: 'All Products', product_count: 1 }] });
    if (p === '/v27.0/k1/product_sets' && q.method === 'POST') { const id = 'set' + (++state.seq); state.psets[id] = { name: form.get('name'), filter: form.get('filter') }; created.push({ kind: 'psets', id, body: Object.fromEntries(form) }); return j({ id }); }
    if (p === '/v27.0/k1/product_sets') return j({ data: [{ id: 'ps1', name: 'Tüm ürünler', product_count: 541 }].concat(Object.entries(state.psets).map(([id, x]) => ({ id, name: x.name, product_count: JSON.parse(x.filter).retailer_id.is_any.length }))) });
    if (q.method === 'POST' && state.psets[cid]) { state.psets[cid] = { name: form.get('name') || state.psets[cid].name, filter: form.get('filter') || state.psets[cid].filter }; writes.push({ id: cid, pset: true }); return j({ success: true }); }
    if (q.method === 'DELETE' && state.psets[cid]) { delete state.psets[cid]; deleted.push(cid); return j({ success: true }); }
    if (p === '/v27.0/act_111/adspixels') return j({ data: [{ id: 'px1', name: 'Site pikseli' }] });
    const made = /^\/v27\.0\/act_111\/(campaigns|adsets|adimages|adcreatives|ads)$/.exec(p);
    if (q.method === 'POST' && made) {
      const kind = made[1], body = Object.fromEntries(form); delete body.access_token; delete body.appsecret_proof;
      if (state.failAt === kind) return j({ error: { message: 'Invalid parameter', error_user_msg: 'Meta bu adımı reddetti.', code: 100 } }, 400);
      if (kind === 'adsets' && state.noAttribution && body.attribution_spec) { state.attributionRejected = (state.attributionRejected || 0) + 1; return j({ error: { message: 'Invalid attribution_spec for this account', code: 100 } }, 400); }
      const id = 'n' + (++state.seq); created.push({ kind, id, body });
      if (kind === 'campaigns') state.campaigns[id] = { name: body.name, objective: body.objective, effective_status: body.status, ...(body.daily_budget ? { daily_budget: body.daily_budget } : {}) };
      if (kind === 'adsets') state.adsets[id] = { name: body.name, campaign_id: body.campaign_id, effective_status: body.status, optimization_goal: body.optimization_goal, ...(body.daily_budget ? { daily_budget: body.daily_budget } : {}), ...(body.targeting ? { targeting: JSON.parse(body.targeting) } : {}), ...(body.end_time ? { end_time: body.end_time } : {}), ...(body.attribution_spec ? { attribution_spec: JSON.parse(body.attribution_spec) } : {}) };
      if (kind === 'ads') state.ads[id] = { name: body.name, adset_id: body.adset_id, campaign_id: state.adsets[body.adset_id].campaign_id, effective_status: body.status, creative_id: body.creative ? JSON.parse(body.creative).creative_id : null };
      if (kind === 'adimages') return j({ images: { bytes: { hash: 'h' + id } } });
      return j({ id });
    }
    if (q.method === 'DELETE' && (state.adsets[cid] || state.ads[cid])) { if (state.adsets[cid]) for (const [i, v] of Object.entries(state.ads)) if (v.adset_id === cid) delete state.ads[i]; delete state.adsets[cid]; delete state.ads[cid]; deleted.push(cid); return j({ success: true }); }
    if (q.method === 'DELETE' && state.campaigns[cid]) { delete state.campaigns[cid]; for (const k of ['adsets', 'ads']) for (const [i, v] of Object.entries(state[k])) if (v.campaign_id === cid) delete state[k][i]; deleted.push(cid); return j({ success: true }); }
    if (p === '/v27.0/me/adaccounts') return j({ data: [{ account_id: '111', name: 'Kafe Hesabı', currency: 'TRY', account_status: 1 }, { account_id: '222', name: 'İkinci Hesap', currency: 'USD', account_status: 1 }] });
    if (state.limit && p === '/v27.0/act_111/campaigns') return j({ error: { message: '(#17) User request limit reached', code: 17 } }, 400);
    if (p === '/v27.0/act_111/campaigns') {
      if (g('after') === '2') return j({ data: [{ id: 'c3', name: 'Arşivlenmiş', objective: 'OUTCOME_SALES', effective_status: 'ARCHIVED' }] });
      return j({ data: Object.entries(state.campaigns).map(([id, c]) => ({ id, ...c })),
        paging: { next: `${base}/v27.0/act_111/campaigns?after=2&access_token=uzun-anahtar&appsecret_proof=${proof}` } });
    }
    if (p === '/v27.0/act_111/adsets') return state.noNodes ? j({ error: { message: 'Simulated adset failure', code: 2 } }, 500) : j({ data: Object.entries(state.adsets).map(([id, c]) => ({ id, ...c })) });
    if (p === '/v27.0/act_111/ads') return j({ data: Object.entries(state.ads).map(([id, c]) => ({ id, ...c })) });
    if (p === '/v27.0/act_111/insights') {
      const tr = JSON.parse(g('time_range')); ranges.push(tr);
      // Son tam gün: veriler düne yazılır (panelde "son N gün" bugünü içermez).
      const lastDay = tr ? new Date(Date.parse(tr.until) - 86400000).toISOString().slice(0, 10) : '';
      // Erişim günlere bölünmeden, dönem toplamı olarak istenir.
      if (/(^|,)reach(,|$)/.test(g('fields') || '')) { state.reachCalls = (state.reachCalls || 0) + 1; const k = g('level') + '_id', id = { campaign: 'c1', adset: 's1', ad: 'a1' }[g('level')]; return j({ data: [{ [k]: id, reach: '3100', frequency: '2.258' }, { [k]: 'yok', reach: '5', frequency: '1' }] }); }
      const row = (extra, spend, impr, clicks, more) => ({ ...extra, spend: String(spend), impressions: String(impr), clicks: String(clicks), ...(more || {}) });
      if (g('breakdowns')) {
        const B = {
          'age': [row({ age: '25-34' }, 150, 5000, 110, buy(7, 900)), row({ age: '35-44' }, 70.5, 2000, 50, buy(3, 440))],
          'gender': [row({ gender: 'female' }, 160, 5200, 120, buy(8, 1000)), row({ gender: 'male' }, 60.5, 1800, 40, buy(2, 340))],
          'region': [row({ region: 'Istanbul' }, 140, 4500, 100, buy(6, 800)), row({ region: 'Izmir' }, 80.5, 2500, 60, buy(4, 540))],
          'publisher_platform,platform_position': [row({ publisher_platform: 'instagram', platform_position: 'instagram_reels' }, 130, 4200, 95, buy(6, 780)), row({ publisher_platform: 'facebook', platform_position: 'feed' }, 90.5, 2800, 65, buy(4, 560))],
          'device_platform': [row({ device_platform: 'mobile_app' }, 200, 6400, 150, buy(9, 1200)), row({ device_platform: 'desktop' }, 20.5, 600, 10, buy(1, 140))],
        };
        if (g('breakdowns') === 'product_id') return j({ data: state.sold });
        return B[g('breakdowns')] ? j({ data: B[g('breakdowns')] }) : j({ error: { message: 'Invalid breakdown', code: 100 } }, 400);
      }
      if (g('level') === 'adset') return j({ data: [row({ adset_id: 's1', date_start: lastDay }, 120.5, 4000, 90, buy(6, 840)), row({ adset_id: 's1', date_start: tr.since }, 100, 3000, 70, buy(4, 500)), row({ adset_id: 's2', date_start: lastDay }, 50, 1000, 20, { actions: [{ action_type: 'lead', value: '5' }] })] });
      if (g('level') === 'ad') return j({ data: [row({ ad_id: 'a1', date_start: lastDay }, 80, 2600, 60, buy(4, 600)), row({ ad_id: 'a2', date_start: lastDay }, 40.5, 1400, 30, buy(2, 240)), row({ ad_id: 'a1', date_start: tr.since }, 100, 3000, 70, buy(4, 500)), row({ ad_id: 'a3', date_start: lastDay }, 50, 1000, 20, { actions: [{ action_type: 'lead', value: '5' }] })] });
      return j({ data: [
        { campaign_id: 'c1', date_start: lastDay, spend: '120.50', impressions: '4000', clicks: '90', inline_link_clicks: '61', actions: [{ action_type: 'link_click', value: '90' }, { action_type: 'omni_purchase', value: '6' }], action_values: [{ action_type: 'omni_purchase', value: '840.00' }] },
        { campaign_id: 'c1', date_start: tr.since, spend: '100', impressions: '3000', clicks: '70', actions: [{ action_type: 'purchase', value: '4' }], action_values: [{ action_type: 'purchase', value: '500' }] },
        { campaign_id: 'c2', date_start: lastDay, spend: '50', impressions: '1000', clicks: '20', actions: [{ action_type: 'lead', value: '5' }] }] });
    }
    if (p.startsWith('/v27.0/act_222/')) return j({ data: [] });
    j({ error: { message: 'Bilinmeyen yol: ' + p } }, 404);
  }).listen(port);
  return { srv, hits, writes, created, deleted, ranges, state, base: () => 'http://127.0.0.1:' + srv.address().port };
}

if (process.argv[1] && process.argv[1].endsWith('mock-meta.mjs')) { const m = startMock({ port: Number(process.argv[2]) || 4999 }); if (process.env.MOCK_PERMS) m.state.perms = process.env.MOCK_PERMS.split(','); m.srv.on('listening', () => console.log('sahte Meta: ' + m.base())); }
