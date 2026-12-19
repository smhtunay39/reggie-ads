// Tarih aralığı yardımcıları. Günler işletmenin saat dilimine göre hesaplanır (varsayılan Türkiye).
const fmt = new Intl.DateTimeFormat('en-CA', { timeZone: process.env.PANEL_TZ || 'Europe/Istanbul' });
const dayOf = (offset = 0) => fmt.format(new Date(Date.now() - offset * 86400000));
const ISO = /^\d{4}-\d{2}-\d{2}$/;

// ?range=today|yesterday|3|7|30 ya da ?from=YYYY-AA-GG&to=YYYY-AA-GG. Geçersiz değerlerde son 30 gün (dün dahil, bugün hariç).
// withToday: işlem geçmişi gibi bugünün de görünmesi gereken listeler için aralık bugüne kadar uzatılır.
function period(q, withToday) {
  const from = String(q.from || ''), to = String(q.to || '');
  if (ISO.test(from) && ISO.test(to) && from <= to && !isNaN(Date.parse(from)) && !isNaN(Date.parse(to))) return { from, to };
  if (q.range === 'today') return { from: dayOf(0), to: dayOf(0) };
  if (q.range === 'yesterday') return { from: dayOf(1), to: dayOf(1) };
  const days = { 3: 3, 7: 7, 30: 30 }[q.range] || 30;
  // Meta Reklam Yöneticisi'ndeki gibi "son N gün" bugünü içermez, dün biter; rakamlar orayla birebir karşılaştırılabilsin diye.
  return { from: dayOf(days), to: dayOf(withToday ? 0 : 1) };
}
module.exports = { period, dayOf };
