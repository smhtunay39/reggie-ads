// Testler için sahte Meta sunucusu: giriş penceresi, anahtar değişimi, reklam hesapları, kampanyalar ve rakamlar.
// Tek başına da çalışır:  node test/mock-meta.mjs 4999 http://localhost:3111
import http from 'node:http';
import crypto from 'node:crypto';

export function startMock({ secret = 'sir', port = 0 } = {}) {
  const hits = [], writes = [];
  // Testlerin değiştirebildiği durum: verilen izinler, yazma hatası, kampanyaların o anki hali.
  const state = { perms: ['ads_read'], fail: false, campaigns: {
    c1: { name: 'Satış kampanyası', objective: 'OUTCOME_SALES', effective_status: 'ACTIVE', daily_budget: '25000' },
    c2: { name: 'Form kampanyası', objective: 'OUTCOME_LEADS', effective_status: 'PAUSED' } } };
  const srv = http.createServer(async (q, s) => {
    const u = new URL(q.url, 'http://x'), p = u.pathname; hits.push(p);
    let raw = ''; if (q.method === 'POST') for await (const ch of q) raw += ch;
    const form = new URLSearchParams(raw), g = (k) => (form.has(k) ? form.get(k) : u.searchParams.get(k));
    const j = (o, c = 200) => { s.statusCode = c; s.setHeader('content-type', 'application/json'); s.end(JSON.stringify(o)); };
    const base = 'http://127.0.0.1:' + srv.address().port;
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
    if (q.method === 'POST' && state.campaigns[cid]) {
      if (!state.perms.includes('ads_management')) return j({ error: { message: '(#200) Requires ads_management permission', code: 200 } }, 403);
      if (state.fail) return j({ error: { message: 'Invalid parameter', error_user_msg: 'Bütçe izin verilen en düşük tutarın altında.', code: 100 } }, 400);
      const w = { id: cid }; if (form.get('status')) { state.campaigns[cid].effective_status = form.get('status'); w.status = form.get('status'); }
      if (form.get('daily_budget')) { state.campaigns[cid].daily_budget = form.get('daily_budget'); w.daily_budget = form.get('daily_budget'); }
      writes.push(w); return j({ success: true });
    }
    if (p === '/v27.0/me/adaccounts') return j({ data: [{ account_id: '111', name: 'Kafe Hesabı', currency: 'TRY', account_status: 1 }, { account_id: '222', name: 'İkinci Hesap', currency: 'USD', account_status: 1 }] });
    if (p === '/v27.0/act_111/campaigns') {
      if (g('after') === '2') return j({ data: [{ id: 'c3', name: 'Arşivlenmiş', objective: 'OUTCOME_SALES', effective_status: 'ARCHIVED' }] });
      return j({ data: Object.entries(state.campaigns).map(([id, c]) => ({ id, ...c })),
        paging: { next: `${base}/v27.0/act_111/campaigns?after=2&access_token=uzun-anahtar&appsecret_proof=${proof}` } });
    }
    if (p === '/v27.0/act_111/insights') {
      const tr = JSON.parse(g('time_range'));
      return j({ data: [
        { campaign_id: 'c1', date_start: tr.until, spend: '120.50', impressions: '4000', clicks: '90', actions: [{ action_type: 'link_click', value: '90' }, { action_type: 'omni_purchase', value: '6' }], action_values: [{ action_type: 'omni_purchase', value: '840.00' }] },
        { campaign_id: 'c1', date_start: tr.since, spend: '100', impressions: '3000', clicks: '70', actions: [{ action_type: 'purchase', value: '4' }], action_values: [{ action_type: 'purchase', value: '500' }] },
        { campaign_id: 'c2', date_start: tr.until, spend: '50', impressions: '1000', clicks: '20', actions: [{ action_type: 'lead', value: '5' }] }] });
    }
    if (p === '/v27.0/act_222/campaigns' || p === '/v27.0/act_222/insights') return j({ data: [] });
    j({ error: { message: 'Bilinmeyen yol: ' + p } }, 404);
  }).listen(port);
  return { srv, hits, writes, state, base: () => 'http://127.0.0.1:' + srv.address().port };
}

if (process.argv[1] && process.argv[1].endsWith('mock-meta.mjs')) { const m = startMock({ port: Number(process.argv[2]) || 4999 }); if (process.env.MOCK_PERMS) m.state.perms = process.env.MOCK_PERMS.split(','); m.srv.on('listening', () => console.log('sahte Meta: ' + m.base())); }
