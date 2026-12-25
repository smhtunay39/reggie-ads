// Strateji önerileri: işletmenin türüne ve hesabındaki veriye göre hazır kurgular.
// Bir öneri "kurulunca" gereken özel/benzer kitleler Meta'da oluşturulur (aynı isimde varsa yeniden kullanılır),
// bunlardan bir kayıtlı hedefleme yapılır ve kampanya sihirbazı bu hedefleme ile açılır. Kampanyanın kendisi
// (görsel, metin, bütçe) sihirbazda tamamlanır; hiçbir şey kendiliğinden yayına girmez.
const crypto = require('crypto');
const express = require('express');
const { db, now, audit } = require('./db');
const { requireBusiness, requireOwner, requireWritable, fail } = require('./auth');
const meta = require('./meta');
const { dayOf } = require('./period');

const M = meta.internals;
const wrap = (fn) => (req, res, next) => fn(req, res).catch(next);

// Kitle tanımları: use = include (hedeflenir), exclude (hariç tutulur), seed (yalnızca benzer kitlenin kaynağı).
const W = (event, days, use) => ({ kind: 'website', event, days, use });
const IG = (days, use, event) => ({ kind: 'instagram', days, use, event: event || 'all' });
const PG = (days, use) => ({ kind: 'page', days, use });
const VID = (days, use, event) => ({ kind: 'video', days, use, event: event || 'video_view_10s' });
const LAL = (ratio, use) => ({ kind: 'lookalike', ratio, use: use || 'include' }); // kaynağı: kendisinden önceki kitle

const EVENT_TR = { all: 'Site ziyaretçileri', ViewContent: 'Ürün görüntüleyenler', AddToCart: 'Sepete ekleyenler', InitiateCheckout: 'Ödemeye başlayanlar', Purchase: 'Alışveriş yapanlar' };
const CATS = ['Benzer kitle', 'Yeniden hedefleme', 'Yeni müşteri', 'Sosyal medya', 'Mesaj ve hizmet'];
const BIZ = { eticaret: 'E-ticaret', hizmet: 'Hizmet ve randevu', yerel: 'Yerel işletme', icerik: 'İçerik ve topluluk' };
const NEED_TR = { pixel: 'Reklam hesabında piksel yok', purchases: 'Son 30 günde pikselde satın alma görünmüyor', instagram: 'Sayfaya bağlı Instagram hesabı yok', page: 'Facebook sayfası bulunamadı', video: 'Sayfada video yok' };

const PLAYBOOKS = [
  // ---- Benzer kitle ----
  { id: 'lal-buyers-60', cat: 'Benzer kitle', biz: ['eticaret'], objective: 'sales', advantage: true, needs: ['pixel', 'purchases'],
    title: 'Son 60 günün alıcılarına benzeyenler', what: 'Son 60 günde alışveriş yapanlardan bir kitle kurar, Türkiye\'de onlara en çok benzeyen %1\'lik kesimi hedefler. Zaten alışveriş yapmış olanlar hariç tutulur.',
    why: 'En yeni alıcılar, bugünkü ürünlerini ve fiyatlarını beğenen kişilerdir; benzerleri yeni müşteri bulmanın en isabetli yoludur.', aud: [W('Purchase', 60, 'seed'), LAL(1), W('Purchase', 30, 'exclude')] },
  { id: 'lal-buyers-180', cat: 'Benzer kitle', biz: ['eticaret'], objective: 'sales', advantage: true, needs: ['pixel', 'purchases'],
    title: 'Tüm alıcılara benzeyen geniş kitle', what: 'Son 180 günün alıcılarından %3 benzer kitle kurar. %1\'e göre daha geniştir, daha ucuz gösterim ama biraz daha düşük isabet verir.',
    why: 'Günlük bütçe yükseldiğinde dar kitle tükenir; %3 benzer kitle ölçeklemek için yer açar.', aud: [W('Purchase', 180, 'seed'), LAL(3), W('Purchase', 30, 'exclude')] },
  { id: 'lal-cart', cat: 'Benzer kitle', biz: ['eticaret'], objective: 'sales', advantage: true, needs: ['pixel'],
    title: 'Sepete ekleyenlere benzeyenler', what: 'Son 30 günde sepete ürün ekleyenlerden %2 benzer kitle kurar.',
    why: 'Satın alma sayın henüz azsa alıcı kitlesi Meta\'nın öğrenmesi için küçük kalır; sepete ekleyenler daha kalabalık ve yine satın almaya yakın bir kaynaktır.', aud: [W('AddToCart', 30, 'seed'), LAL(2), W('Purchase', 30, 'exclude')] },
  { id: 'lal-visitors', cat: 'Benzer kitle', biz: ['eticaret', 'hizmet', 'yerel'], objective: 'traffic', advantage: true, needs: ['pixel'],
    title: 'Site ziyaretçilerine benzeyenler', what: 'Son 180 günde siteni gezenlerden %2 benzer kitle kurar ve siteye trafik çeker.',
    why: 'Satış verisi olmayan ya da yeni açılmış sitelerde elde olan en iyi kaynak ziyaretçilerdir.', aud: [W('all', 180, 'seed'), LAL(2)] },
  { id: 'lal-video', cat: 'Benzer kitle', biz: ['icerik', 'yerel', 'hizmet', 'eticaret'], objective: 'engagement', advantage: true, needs: ['page', 'video'], pick: 'video',
    title: 'Çok izlenen videoyu izleyenlere benzeyenler', what: 'Seçtiğin videoları en az 10 saniye izleyenlerden bir kitle, ondan da %2 benzer kitle kurar.',
    why: 'Satış yapmayan bir işletmede "ilgilenen kişi" verisi videoyu izleyenlerdir. İyi tutan bir videonun izleyicilerine benzeyenler, aynı içeriğe ilgi gösterme olasılığı en yüksek kişilerdir.', aud: [VID(365, 'seed'), LAL(2)] },
  { id: 'lal-instagram', cat: 'Benzer kitle', biz: ['icerik', 'yerel', 'hizmet', 'eticaret'], objective: 'engagement', advantage: true, needs: ['instagram'],
    title: 'Instagram takipçi ve etkileşenlerine benzeyenler', what: 'Son 365 günde Instagram hesabınla etkileşime girenlerden %1 benzer kitle kurar.',
    why: 'Hesabını zaten seven kitleye benzeyenler, yeni takipçi ve etkileşim için en verimli soğuk kitledir.', aud: [IG(365, 'seed'), LAL(1)] },
  { id: 'lal-instagram-msg', cat: 'Benzer kitle', biz: ['hizmet', 'yerel'], objective: 'messages', advantage: true, needs: ['instagram'],
    title: 'Instagram kitlene benzeyenlerden mesaj topla', what: 'Instagram ile etkileşenlerin %2 benzerini hedefleyen bir mesaj kampanyası açar.',
    why: 'Sitesi olmayan ya da randevuyla çalışan işletmelerde hedef satış değil yazışmadır; benzer kitle yeni müşteri adayını mesaja çeker.', aud: [IG(365, 'seed'), LAL(2)] },
  { id: 'lal-page', cat: 'Benzer kitle', biz: ['yerel', 'icerik', 'hizmet'], objective: 'engagement', advantage: true, needs: ['page'],
    title: 'Facebook sayfasıyla etkileşenlere benzeyenler', what: 'Son 365 günde Facebook sayfanla etkileşenlerden %2 benzer kitle kurar.',
    why: 'Kitlesi ağırlıklı olarak Facebook\'ta olan işletmeler için Instagram kaynağının karşılığıdır.', aud: [PG(365, 'seed'), LAL(2)] },

  // ---- Yeniden hedefleme ----
  { id: 'rt-cart-7', cat: 'Yeniden hedefleme', biz: ['eticaret'], objective: 'sales', advantage: false, needs: ['pixel'],
    title: 'Sepeti terk edenler (son 7 gün)', what: 'Son 7 günde sepete ekleyip satın almayanları hedefler.',
    why: 'Satın almaya en yakın kitle budur; küçük bütçeyle en yüksek ROAS genelde buradan gelir. Kitle küçük olduğu için bütçeyi düşük tut.', aud: [W('AddToCart', 7, 'include'), W('Purchase', 7, 'exclude')] },
  { id: 'rt-cart-30', cat: 'Yeniden hedefleme', biz: ['eticaret'], objective: 'sales', advantage: false, needs: ['pixel'],
    title: 'Sepeti terk edenler (son 30 gün)', what: 'Son 30 günde sepete ekleyip satın almayanları hedefler.',
    why: '7 günlük kitle çok küçük kalıyorsa (günde birkaç sepet) 30 günlük sürüm reklamın gösterilebilmesi için yeterli kalabalığı sağlar.', aud: [W('AddToCart', 30, 'include'), W('Purchase', 30, 'exclude')] },
  { id: 'rt-checkout', cat: 'Yeniden hedefleme', biz: ['eticaret'], objective: 'sales', advantage: false, needs: ['pixel'],
    title: 'Ödemede vazgeçenler', what: 'Son 14 günde ödeme adımına gelip siparişi tamamlamayanları hedefler.',
    why: 'Kargo ücreti ya da ödeme sorunu yüzünden son adımda bırakan kişiler; bir indirim ya da ücretsiz kargo mesajıyla geri kazanılır.', aud: [W('InitiateCheckout', 14, 'include'), W('Purchase', 14, 'exclude')] },
  { id: 'rt-viewers', cat: 'Yeniden hedefleme', biz: ['eticaret'], objective: 'sales', advantage: false, needs: ['pixel'],
    title: 'Ürüne bakıp almayanlar', what: 'Son 14 günde ürün sayfası görüntüleyip satın almayanları hedefler. Katalog reklamıyla en iyi sonucu verir: herkes baktığı ürünü görür.',
    why: 'Sepet kitlesinden daha kalabalıktır; katalog reklamıyla birleşince kişiye özel hatırlatma olur.', aud: [W('ViewContent', 14, 'include'), W('Purchase', 14, 'exclude')] },
  { id: 'rt-visitors', cat: 'Yeniden hedefleme', biz: ['eticaret', 'hizmet', 'yerel'], objective: 'sales', advantage: false, needs: ['pixel'],
    title: 'Siteyi gezip almayanlar (son 30 gün)', what: 'Son 30 günde siteye gelen ama alışveriş yapmayan herkesi hedefler.',
    why: 'En geniş yeniden hedefleme kitlesidir; trafiği az sitelerde diğer kitleler yetersiz kalınca kullanılır.', aud: [W('all', 30, 'include'), W('Purchase', 30, 'exclude')] },
  { id: 'rt-winback', cat: 'Yeniden hedefleme', biz: ['eticaret'], objective: 'sales', advantage: false, needs: ['pixel', 'purchases'],
    title: 'Eski müşteriyi geri kazan', what: 'Son 180 günde alışveriş yapmış ama son 60 günde yapmamış kişileri hedefler.',
    why: 'Bir kez almış kişi ikinci kez almaya yeni birinden çok daha yakındır; yeni sezon ya da kampanya duyurusu için uygundur.', aud: [W('Purchase', 180, 'include'), W('Purchase', 60, 'exclude')] },
  { id: 'rt-recent-buyers', cat: 'Yeniden hedefleme', biz: ['eticaret'], objective: 'sales', advantage: false, needs: ['pixel', 'purchases'],
    title: 'Yeni alıcıya tamamlayıcı ürün', what: 'Son 30 günde alışveriş yapanları hedefler.',
    why: 'Tamamlayıcı ürün, çoklu paket ya da ikinci alışveriş indirimi göstermek için. Aynı ürünü tekrar göstermemeye dikkat et.', aud: [W('Purchase', 30, 'include')] },
  { id: 'rt-instagram-sales', cat: 'Yeniden hedefleme', biz: ['eticaret'], objective: 'sales', advantage: false, needs: ['instagram', 'pixel'],
    title: 'Instagram\'da etkileşenleri satışa çevir', what: 'Son 90 günde Instagram hesabınla etkileşen ama son 30 günde alışveriş yapmamış kişileri hedefler.',
    why: 'Gönderilerini beğenen, kaydeden ya da profiline bakan kişiler markayı tanıyor ama henüz almamış; siteye hiç gelmemiş olsalar bile ulaşabilirsin.', aud: [IG(90, 'include'), W('Purchase', 30, 'exclude')] },
  { id: 'rt-video', cat: 'Yeniden hedefleme', biz: ['icerik', 'yerel', 'hizmet', 'eticaret'], objective: 'traffic', advantage: false, needs: ['page', 'video'], pick: 'video',
    title: 'Videoyu izleyenlere ikinci adım', what: 'Seçtiğin videoları en az 10 saniye izleyenleri hedefler ve siteye yönlendirir.',
    why: 'Videoyu izleyen kişi konuyla ilgilidir; ona ürünü, menüyü ya da randevu sayfasını göstermek soğuk kitleye göstermekten ucuzdur.', aud: [VID(180, 'include')] },

  // ---- Yeni müşteri ----
  { id: 'new-broad', cat: 'Yeni müşteri', biz: ['eticaret'], objective: 'sales', advantage: true, needs: ['pixel', 'purchases'],
    title: 'Geniş kitle, mevcut müşteriler hariç', what: 'Kitle sınırlaması koymaz, yalnızca son 180 günün alıcılarını hariç tutar. Kimi hedefleyeceğine Meta karar verir.',
    why: 'Pikselde yeterli satın alma verisi olan hesaplarda Meta\'nın kendi hedeflemesi çoğu zaman elle kurulan kitlelerden iyi sonuç verir; alıcıları hariç tutmak bütçeyi yeni müşteriye yönlendirir.', aud: [W('Purchase', 180, 'exclude')] },
  { id: 'new-broad-cold', cat: 'Yeni müşteri', biz: ['eticaret', 'hizmet', 'yerel'], objective: 'traffic', advantage: true, needs: ['pixel'],
    title: 'Siteyi hiç görmemiş kişiler', what: 'Geniş kitleyi hedefler, son 180 günde siteye gelmiş herkesi hariç tutar.',
    why: 'Yalnızca yeni kişilere ulaşıp ziyaretçi havuzunu büyütmek için; yeniden hedefleme kampanyalarıyla aynı kişiye iki kez ödeme yapmamış olursun.', aud: [W('all', 180, 'exclude')] },

  // ---- Sosyal medya ----
  { id: 'so-instagram-boost', cat: 'Sosyal medya', biz: ['icerik', 'yerel', 'hizmet', 'eticaret'], objective: 'engagement', advantage: false, needs: ['instagram'],
    title: 'Yeni gönderiyi mevcut kitlene göster', what: 'Son 90 günde Instagram hesabınla etkileşenleri hedefleyen bir etkileşim kampanyası açar.',
    why: 'Organik erişim takipçilerin küçük bir kısmına ulaşır; önemli bir duyuruyu ya da kampanyayı seni zaten tanıyan herkese göstermenin yolu budur.', aud: [IG(90, 'include')] },
  { id: 'so-instagram-warm', cat: 'Sosyal medya', biz: ['icerik', 'yerel', 'hizmet'], objective: 'engagement', advantage: false, needs: ['instagram'],
    title: 'İçerikle etkileşenlere özel', what: 'Yalnızca gönderi, Reels ya da reklamlarınla etkileşime girenleri (profili ziyaret edip geçenler hariç) hedefler.',
    why: 'Daha küçük ama daha sıcak bir kitledir; bir etkinlik, çekiliş ya da yeni hizmet duyurusunda yüksek etkileşim verir.', aud: [IG(60, 'include', 'engaged')] },
  { id: 'so-page-boost', cat: 'Sosyal medya', biz: ['yerel', 'icerik'], objective: 'engagement', advantage: false, needs: ['page'],
    title: 'Facebook sayfa kitlene duyuru', what: 'Son 180 günde Facebook sayfanla etkileşenleri hedefleyen bir etkileşim kampanyası açar.',
    why: 'Kitlesi Facebook\'ta olan yerel işletmeler için duyuru ve etkinlik gönderilerini öne çıkarır.', aud: [PG(180, 'include')] },

  // ---- Mesaj ve hizmet ----
  { id: 'msg-instagram', cat: 'Mesaj ve hizmet', biz: ['hizmet', 'yerel'], objective: 'messages', advantage: false, needs: ['instagram'],
    title: 'Seni tanıyanlardan mesaj al', what: 'Son 90 günde Instagram hesabınla etkileşenlere WhatsApp ya da Direct\'ten yazdıran bir kampanya açar.',
    why: 'Randevu, fiyat teklifi ya da rezervasyonla çalışan işletmelerde en ucuz mesaj, seni zaten takip eden kişiden gelir.', aud: [IG(90, 'include')] },
  { id: 'msg-visitors', cat: 'Mesaj ve hizmet', biz: ['hizmet', 'yerel', 'eticaret'], objective: 'messages', advantage: false, needs: ['pixel'],
    title: 'Siteye gelip yazmayanlara ulaş', what: 'Son 30 günde siteni gezenlere mesaj kampanyası gösterir.',
    why: 'Fiyatı ya da hizmeti inceleyip iletişime geçmeyen kişiye "sorunuz varsa yazın" demek, formu doldurmasını beklemekten kolaydır.', aud: [W('all', 30, 'include')] },
  { id: 'msg-video', cat: 'Mesaj ve hizmet', biz: ['hizmet', 'yerel', 'icerik'], objective: 'messages', advantage: false, needs: ['page', 'video'], pick: 'video',
    title: 'Videoyu izleyenlerden mesaj al', what: 'Seçtiğin videoları en az 10 saniye izleyenlere mesaj kampanyası gösterir.',
    why: 'Tanıtım ya da "önce / sonra" videosunu izleyen kişi hizmetle ilgileniyor demektir; bir sonraki adım yazışmadır.', aud: [VID(180, 'include')] },
];

// Kitle isimleri: aynı kurgu ikinci kez kurulunca yeni kitle açılmasın diye öngörülebilir tutulur.
function audName(a, prev, opts) {
  if (a.kind === 'lookalike') return prev + ' · %' + a.ratio + ' benzer';
  if (a.kind === 'website') return 'RG · ' + EVENT_TR[a.event] + ' · ' + a.days + ' gün';
  if (a.kind === 'instagram') return 'RG · Instagram ' + (a.event === 'engaged' ? 'içerik etkileşimi' : 'etkileşimi') + ' · ' + a.days + ' gün';
  if (a.kind === 'page') return 'RG · Facebook sayfa etkileşimi · ' + a.days + ' gün';
  return 'RG · Video izleyenler · ' + a.days + ' gün · ' + crypto.createHash('sha1').update(opts.video_ids.slice().sort().join(',')).digest('hex').slice(0, 6);
}
const stepText = (a) => (a.kind === 'lookalike' ? 'Bu kitlenin Türkiye\'deki %' + a.ratio + ' benzeri' : a.kind === 'website' ? EVENT_TR[a.event] + ' (son ' + a.days + ' gün)' : a.kind === 'instagram' ? 'Instagram ' + (a.event === 'engaged' ? 'içerikleriyle' : 'hesabıyla') + ' etkileşenler (son ' + a.days + ' gün)'
  : a.kind === 'page' ? 'Facebook sayfasıyla etkileşenler (son ' + a.days + ' gün)' : 'Seçilen videoları en az 10 saniye izleyenler (son ' + a.days + ' gün)');
const USE_TR = { include: 'Hedeflenir', exclude: 'Hariç tutulur', seed: 'Kaynak' };

async function signals(bid) {
  const c = M.conn(bid);
  if (!c || !c.account_id) return { linked: false };
  const have = await M.assets(bid);
  const conv = db.prepare("SELECT COALESCE(SUM(m.conv), 0) AS n FROM metrics m JOIN campaigns k ON k.id = m.campaign_id WHERE k.business_id = ? AND k.source = 'meta' AND m.day >= ?").get(bid, dayOf(30)).n;
  return { linked: true, canWrite: M.canWrite(bid), pixel: have.pixels.length > 0, purchases: conv > 0, purchases30: conv, instagram: have.pages.some((p) => p.instagram), page: have.pages.length > 0, video: have.pages.length > 0,
    pages: have.pages.map((p) => ({ id: p.id, name: p.name, instagram: p.instagram ? p.instagram.username : '' })) };
}

const r = express.Router();
r.use(requireBusiness);

r.get('/', wrap(async (req, res) => {
  const sig = await signals(req.business.id);
  res.json({ signals: sig, cats: CATS, biz: BIZ, playbooks: PLAYBOOKS.map((p) => {
    const missing = sig.linked ? p.needs.filter((k) => !sig[k]).map((k) => NEED_TR[k]) : ['Meta hesabı bağlı değil'];
    return { id: p.id, cat: p.cat, biz: p.biz, title: p.title, what: p.what, why: p.why, objective: p.objective, pick: p.pick || '', missing, steps: p.aud.map((a) => ({ use: USE_TR[a.use], text: stepText(a) })) };
  }) });
}));

// Öneriyi kurar: kitleleri oluşturur, kayıtlı hedefleme yapar. Kampanya açmaz.
r.post('/:id/apply', requireOwner, requireWritable, wrap(async (req, res) => {
  const bid = req.business.id, p = PLAYBOOKS.find((x) => x.id === req.params.id) || fail(404, 'Öneri bulunamadı.'), b = req.body || {};
  const sig = await signals(bid);
  if (!sig.linked) fail(409, 'Önce Meta hesabını bağla.');
  if (!sig.canWrite) fail(409, 'Kitle oluşturmak için Meta bağlantısında yönetme izni gerekiyor. Entegrasyon ekranından yeniden bağlan.');
  const miss = p.needs.filter((k) => !sig[k]);
  if (miss.length) fail(409, NEED_TR[miss[0]] + '. Bu öneri şu an kurulamaz.');
  const needsPage = p.aud.some((a) => ['instagram', 'page', 'video'].includes(a.kind));
  const page = needsPage ? (sig.pages.find((x) => x.id === String(b.page_id)) || sig.pages.find((x) => !p.needs.includes('instagram') || x.instagram) || fail(400, 'Sayfayı seç.')) : null;
  if (page && p.needs.includes('instagram') && !page.instagram) fail(400, 'Seçilen sayfaya bağlı bir Instagram hesabı yok.');
  const opts = { video_ids: [...new Set((Array.isArray(b.video_ids) ? b.video_ids : []).map(String))].slice(0, 20) };
  if (p.pick === 'video' && !opts.video_ids.length) fail(400, 'En az bir video seç.');

  const byName = new Map((await M.listAudiences(bid)).map((a) => [a.name, a]));
  const created = [], reused = [], pending = [], include = [], exclude = [];
  let prev = null;
  for (const a of p.aud) {
    const name = audName(a, prev && prev.name, opts);
    let hit = byName.get(name);
    if (hit) reused.push(name);
    else if (a.kind === 'lookalike' && !prev.id) { pending.push({ name, error: 'Kaynak kitle oluşturulamadığı için atlandı.' }); hit = null; }
    else {
      try {
        hit = await M.makeAudience(bid, a.kind === 'lookalike' ? { kind: 'lookalike', origin_id: prev.id, ratio: a.ratio, name } : { kind: a.kind, event: a.event, days: a.days, page_id: page && page.id, video_ids: opts.video_ids, name });
        created.push(name); byName.set(name, hit);
      } catch (e) {
        // Benzer kitle, kaynağı Meta'da henüz dolmadıysa reddedilebilir; kaynak kitle kalır, sonra yeniden denenir.
        if (a.kind !== 'lookalike') throw e;
        pending.push({ name, error: e.message }); hit = null;
      }
    }
    const row = { id: hit ? hit.id : null, name };
    if (hit && a.use === 'include') include.push({ id: hit.id, name });
    if (hit && a.use === 'exclude') exclude.push({ id: hit.id, name });
    prev = row;
  }
  const wantsInclude = p.aud.some((a) => a.use === 'include');
  let presetId = null;
  if (!wantsInclude || include.length) {
    const pname = 'Strateji: ' + p.title;
    db.prepare('DELETE FROM audience_presets WHERE business_id = ? AND name = ?').run(bid, pname);
    if (db.prepare('SELECT COUNT(*) n FROM audience_presets WHERE business_id = ?').get(bid).n >= 50) fail(409, 'En fazla 50 kayıtlı kitle tutulabilir. Hedef kitle ekranından kullanmadıklarını sil.');
    presetId = Number(db.prepare('INSERT INTO audience_presets (business_id, name, spec, created_at) VALUES (?,?,?,?)').run(bid, pname, JSON.stringify({ age_min: 18, age_max: 65, gender: 'all', interests: [], include, exclude }), now()).lastInsertRowid);
  }
  audit(req.user.id, bid, 'strateji_onerisi', p.title + ': ' + created.length + ' yeni kitle');
  res.json({ ok: true, preset_id: presetId, objective: p.objective, advantage: p.advantage, created, reused, pending });
}));

module.exports = { router: r, PLAYBOOKS };
