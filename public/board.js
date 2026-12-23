'use strict';

// ---------- config ----------
// Everything the top strip can show; the user picks which ones (saved per browser).
const INDEX_CATALOG = [
  { group: 'ไทย', items: [
    { symbol: '^SET.BK', label: 'SET', name: 'ดัชนีตลาดหลักทรัพย์แห่งประเทศไทย (SET)' },
    { symbol: '^SET50.BK', label: 'SET50', name: 'ดัชนี SET50 (หุ้นใหญ่ 50 ตัวของไทย)' },
    { symbol: '^SET100.BK', label: 'SET100', name: 'ดัชนี SET100 (หุ้นใหญ่ 100 ตัวของไทย)' },
    { symbol: '^SETHD.BK', label: 'SETHD', name: 'ดัชนี SETHD (หุ้นปันผลสูง)' },
    { symbol: '^SSET.BK', label: 'sSET', name: 'ดัชนี sSET (หุ้นขนาดเล็ก)' },
    { symbol: '^MAI.BK', label: 'mai', name: 'ดัชนีตลาดหลักทรัพย์ เอ็ม เอ ไอ (mai)' },
  ] },
  { group: 'สหรัฐฯ', items: [
    { symbol: '^GSPC', label: 'S&P 500', name: 'ดัชนี S&P 500 (สหรัฐฯ)' },
    { symbol: '^IXIC', label: 'Nasdaq', name: 'ดัชนี Nasdaq Composite (สหรัฐฯ)' },
    { symbol: '^DJI', label: 'Dow Jones', name: 'ดัชนี Dow Jones (สหรัฐฯ)' },
    { symbol: '^RUT', label: 'Russell 2000', name: 'ดัชนี Russell 2000 (หุ้นขนาดเล็กสหรัฐฯ)' },
    { symbol: '^VIX', label: 'VIX', name: 'ดัชนีความผันผวน VIX (สหรัฐฯ)' },
  ] },
  { group: 'เอเชีย', items: [
    { symbol: '^N225', label: 'Nikkei 225', name: 'ดัชนี Nikkei 225 (ญี่ปุ่น)' },
    { symbol: '^HSI', label: 'Hang Seng', name: 'ดัชนี Hang Seng (ฮ่องกง)' },
    { symbol: '000001.SS', label: 'Shanghai', name: 'ดัชนี Shanghai Composite (จีน)' },
    { symbol: '^KS11', label: 'KOSPI', name: 'ดัชนี KOSPI (เกาหลีใต้)' },
    { symbol: '^TWII', label: 'Taiwan', name: 'ดัชนี TAIEX (ไต้หวัน)' },
    { symbol: '^STI', label: 'STI', name: 'ดัชนี Straits Times (สิงคโปร์)' },
    { symbol: '^NSEI', label: 'Nifty 50', name: 'ดัชนี Nifty 50 (อินเดีย)' },
    { symbol: '^JKSE', label: 'Jakarta', name: 'ดัชนี Jakarta Composite (อินโดนีเซีย)' },
    { symbol: '^KLSE', label: 'KLCI', name: 'ดัชนี FTSE Bursa Malaysia KLCI (มาเลเซีย)' },
    { symbol: '^AXJO', label: 'ASX 200', name: 'ดัชนี S&P/ASX 200 (ออสเตรเลีย)' },
  ] },
  { group: 'ยุโรป', items: [
    { symbol: '^GDAXI', label: 'DAX', name: 'ดัชนี DAX (เยอรมนี)' },
    { symbol: '^FTSE', label: 'FTSE 100', name: 'ดัชนี FTSE 100 (อังกฤษ)' },
    { symbol: '^FCHI', label: 'CAC 40', name: 'ดัชนี CAC 40 (ฝรั่งเศส)' },
    { symbol: '^STOXX50E', label: 'Euro Stoxx 50', name: 'ดัชนี Euro Stoxx 50 (ยุโรป)' },
  ] },
  { group: 'อื่นๆ', items: [
    { symbol: 'GC=F', label: 'ทองคำ' },
    { symbol: 'THB=X', label: 'USD/THB' },
    { symbol: 'BTC-USD', label: 'Bitcoin' },
  ] },
];
const CATALOG = new Map(INDEX_CATALOG.flatMap((g) => g.items).map((i) => [i.symbol, i]));
// nothing is pinned to start with: the user picks what to follow
const DEFAULT_INDICES = [];
const MAX_INDICES = 10;
const SYMBOL_OK = /^[A-Za-z0-9.^=\-&]{1,24}$/;
const INDEX_KEY = 'stockboard.indices.v1';

const DEFAULT_WATCH = [];

const FRIENDLY = {
  'GC=F': 'ทองคำ (USD/ออนซ์)', 'THB=X': 'ดอลลาร์สหรัฐ / บาท (บาทต่อ 1 ดอลลาร์)', 'BTC-USD': 'Bitcoin (ดอลลาร์สหรัฐ)',
  ...Object.fromEntries([...CATALOG.values()].filter((i) => i.name).map((i) => [i.symbol, i.name])),
};
const STATE_TEXT = { open: 'ตลาดเปิด', pre: 'ก่อนเปิดตลาด', post: 'หลังปิดตลาด', closed: 'ตลาดปิด', unknown: '' };
const STORE_KEY = 'stockboard.watchlist.v1';

// ---------- state ----------
let watchlist = loadWatchlist();
let indices = loadIndices();
let filter = 'all';
const quotes = new Map(); // symbol -> latest quote
const rowEls = new Map(); // symbol -> { tr, price, chg, ... }
const idxEls = new Map();
let es = null;
let detail = { symbol: null, range: '1d', timer: null, points: [], prevClose: null, tz: null };

// ---------- helpers ----------
const $ = (s, el = document) => el.querySelector(s);
// Yahoo marks indices with a leading ^ (e.g. ^SET.BK); hide it on screen, keep it for requests.
// Friendlier codes for a few Yahoo symbols; requests still use the real symbol.
const DISPLAY_SYM = { 'GC=F': 'GOLD', 'THB=X': 'USD/THB', 'BTC-USD': 'BTC' };
const showSym = (s) => DISPLAY_SYM[s] || String(s ?? '').replace(/^\^/, '');
// Yahoo ends non-US symbols with a market suffix (PTT.BK, 7203.T, 0700.HK). Show the code alone;
// the market goes in a small tag (table) or the exchange column (search).
const MARKETS = {
  BK: 'SET', T: 'Tokyo', HK: 'HK', SS: 'Shanghai', SZ: 'Shenzhen', SI: 'SGX', KS: 'Korea', KQ: 'KOSDAQ',
  JK: 'Jakarta', KL: 'Bursa', TW: 'Taiwan', TWO: 'Taiwan', NS: 'NSE', BO: 'BSE', VN: 'Vietnam', AX: 'ASX', NZ: 'NZX',
  L: 'London', DE: 'XETRA', F: 'Frankfurt', PA: 'Paris', AS: 'Amsterdam', MI: 'Milan', MC: 'Madrid', SW: 'Swiss',
  ST: 'Stockholm', OL: 'Oslo', CO: 'Copenhagen', HE: 'Helsinki', TO: 'Toronto', V: 'TSXV', SA: 'B3', MX: 'Mexico',
};
const marketSuffix = (s) => (/\.([A-Z]{1,3})$/.exec(String(s ?? '')) || [])[1] || '';
const thaiSym = (s) => DISPLAY_SYM[s] || showSym(s).replace(/\.[A-Z]{1,3}$/, '');
const marketTag = (s) => { const x = marketSuffix(s); return x ? MARKETS[x] || x : ''; };
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

function loadWatchlist() {
  try {
    const v = JSON.parse(localStorage.getItem(STORE_KEY));
    if (Array.isArray(v)) return v;
  } catch {}
  return [...DEFAULT_WATCH];
}
function loadIndices() {
  try {
    const v = JSON.parse(localStorage.getItem(INDEX_KEY));
    if (Array.isArray(v)) return v.filter((s) => SYMBOL_OK.test(s)).slice(0, MAX_INDICES);
  } catch {}
  return [...DEFAULT_INDICES];
}
const saveIndices = () => localStorage.setItem(INDEX_KEY, JSON.stringify(indices));
const saveWatchlist = () => localStorage.setItem(STORE_KEY, JSON.stringify(watchlist));

function category(symbol, q) {
  if (symbol.endsWith('.BK')) return 'th';
  const t = q?.type;
  if (t === 'CRYPTOCURRENCY' || t === 'CURRENCY' || t === 'FUTURE' || /-USD$|=X$|=F$/.test(symbol)) return 'other';
  return 'global';
}

function decimals(q) {
  if (!q || q.price == null) return 2;
  if (q.price < 1) return 4;
  return Math.min(Math.max(q.priceHint ?? 2, 2), 4);
}
const fmt = (v, d = 2) => (v == null || Number.isNaN(v) ? '–' : v.toLocaleString('th-TH', { minimumFractionDigits: d, maximumFractionDigits: d }));
const fmtSigned = (v, d = 2) => (v == null ? '–' : (v > 0 ? '+' : v < 0 ? '−' : '') + fmt(Math.abs(v), d));
const fmtVol = (v) => (v == null || v === 0 ? '–' : new Intl.NumberFormat('th-TH', { notation: 'compact', maximumFractionDigits: 1 }).format(v));
const dirClass = (v) => (v == null || Math.abs(v) < 1e-9 ? 'flat' : v > 0 ? 'up' : 'down');
const arrow = (v) => (v == null || Math.abs(v) < 1e-9 ? '' : v > 0 ? '▲ ' : '▼ ');

function fmtTime(ms, tz, withDate = false) {
  if (!ms) return '';
  const opts = { hour: '2-digit', minute: '2-digit', hour12: false };
  if (withDate) Object.assign(opts, { day: 'numeric', month: 'short' });
  try { return new Date(ms).toLocaleString('th-TH', { ...opts, timeZone: tz || undefined }); }
  catch { return new Date(ms).toLocaleString('th-TH', opts); }
}

// Minutes between now and the time of the last trade, only meaningful while the market is open.
function lagMinutes(q) {
  if (!q || q.state !== 'open' || !q.marketTime) return null;
  return Math.max(0, Math.round((Date.now() - q.marketTime) / 60000));
}
const LATE_MIN = 3;

function timeLabel(q) {
  if (!q || !q.marketTime) return { text: '', late: false };
  const sameDay = new Date(q.marketTime).toDateString() === new Date().toDateString();
  const t = `${fmtTime(q.marketTime, q.timezone, !sameDay)} น.`;
  return { text: t, late: false };
}

// ---------- currency ----------
const CUR_SIGN = {
  THB: '฿', USD: '$', JPY: '¥', HKD: 'HK$', EUR: '€', GBP: '£', CNY: 'CN¥', SGD: 'S$',
  KRW: '₩', TWD: 'NT$', AUD: 'A$', CAD: 'C$', INR: '₹', CHF: 'CHF ', MYR: 'RM', IDR: 'Rp', VND: '₫',
};
const CUR_NAME = { THB: 'บาท', USD: 'ดอลลาร์สหรัฐ', JPY: 'เยน', HKD: 'ดอลลาร์ฮ่องกง', EUR: 'ยูโร', GBP: 'ปอนด์', CNY: 'หยวน', SGD: 'ดอลลาร์สิงคโปร์' };
// Guess from the symbol until Yahoo's own currency arrives (details load a little later).
const SUFFIX_CUR = [
  [/\.BK$/, 'THB'], [/\.T$/, 'JPY'], [/\.HK$/, 'HKD'], [/\.(SS|SZ)$/, 'CNY'], [/\.SI$/, 'SGD'],
  [/\.(KS|KQ)$/, 'KRW'], [/\.(TW|TWO)$/, 'TWD'], [/\.AX$/, 'AUD'], [/\.(TO|V)$/, 'CAD'], [/\.L$/, 'GBp'],
  [/\.(DE|F|PA|AS|MI|MC|BR|LS|HE|VI)$/, 'EUR'], [/\.(NS|BO)$/, 'INR'], [/\.KL$/, 'MYR'], [/\.JK$/, 'IDR'],
  [/=X$/, null], [/-USD$|=F$|^[A-Z.\-]+$/, 'USD'],
];
// Indices are points, not money (Yahoo still tags some of them with a currency).
function currencyOf(symbol, q) {
  if (symbol.startsWith('^') || (CATALOG.has(symbol) && CATALOG.get(symbol).name)) return null;
  if (q?.currency) return q.currency;
  for (const [re, cur] of SUFFIX_CUR) if (re.test(symbol)) return cur;
  return null;
}
// Minor units (GBp = pence, ILA = agorot, ZAc = cents) are priced in 1/100 of the main currency.
function majorUnit(cur) {
  if (cur === 'GBp') return { cur: 'GBP', div: 100 };
  if (cur === 'ILA') return { cur: 'ILS', div: 100 };
  if (cur === 'ZAc') return { cur: 'ZAR', div: 100 };
  return { cur, div: 1 };
}
function money(v, d, cur) {
  if (v == null) return '–';
  if (!cur) return fmt(v, d);
  if (cur === 'GBp') return `${fmt(v, d)}p`;
  const sign = CUR_SIGN[cur];
  return sign ? `${sign}${fmt(v, d)}` : `${fmt(v, d)} ${cur}`;
}
const fxSymbol = (cur) => `${cur}THB=X`;
// Approximate price in baht, or null when it's already baht / not money / no rate yet.
function toThb(v, symbol, q) {
  const raw = currencyOf(symbol, q);
  if (!raw || v == null) return null;
  const { cur, div } = majorUnit(raw);
  if (cur === 'THB') return null;
  const rate = quotes.get(fxSymbol(cur))?.price;
  return rate ? (v / div) * rate : null;
}
const thbText = (v) => `≈ ฿${fmt(v, v >= 1000 ? 0 : 2)}`;

function sparkSVG(values, base, w = 110, h = 32, cls = 'spark') {
  if (!values || values.length < 2) return `<svg class="${cls}" viewBox="0 0 ${w} ${h}" aria-hidden="true"></svg>`;
  let min = Math.min(...values), max = Math.max(...values);
  if (base != null) { min = Math.min(min, base); max = Math.max(max, base); }
  const span = max - min || 1;
  const y = (v) => (h - 2 - ((v - min) / span) * (h - 4)).toFixed(1);
  const pts = values.map((v, i) => `${((i / (values.length - 1)) * w).toFixed(1)},${y(v)}`).join(' ');
  const color = values[values.length - 1] >= (base ?? values[0]) ? 'var(--up)' : 'var(--down)';
  const baseLine = base != null ? `<line class="base" x1="0" x2="${w}" y1="${y(base)}" y2="${y(base)}" />` : '';
  return `<svg class="${cls}" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" aria-hidden="true">${baseLine}<polyline class="line" stroke="${color}" points="${pts}" /></svg>`;
}

function flash(el, oldV, newV) {
  if (oldV == null || newV == null || oldV === newV) return;
  el.classList.remove('flash-up', 'flash-down');
  void el.offsetWidth; // restart
  el.classList.add(newV > oldV ? 'flash-up' : 'flash-down');
  setTimeout(() => el.classList.remove('flash-up', 'flash-down'), 450);
}

// ---------- indices strip ----------
const stripLabel = (symbol) => CATALOG.get(symbol)?.label || thaiSym(symbol);

// The strip is a ticker when the cards are wider than the screen: the group is doubled and the
// track slides by half its width so the loop is seamless (right → left). Otherwise it sits still.
const TICKER_SPEED = 40; // px per second
const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)');
let tickerWidth = 0;

function makeCard(symbol, clone) {
  const b = document.createElement('button');
  b.className = 'idx';
  b.type = 'button';
  if (clone) { b.tabIndex = -1; b.setAttribute('aria-hidden', 'true'); }
  b.innerHTML = `<span class="idx-name">${esc(stripLabel(symbol))}</span><span class="idx-price">–</span><span class="idx-chg flat">กำลังโหลด…</span><span class="idx-state"></span>`;
  b.addEventListener('click', () => openDetail(symbol));
  const el = { root: b, price: $('.idx-price', b), chg: $('.idx-chg', b), state: $('.idx-state', b) };
  if (!idxEls.has(symbol)) idxEls.set(symbol, []);
  idxEls.get(symbol).push(el);
  return b;
}

function makeGroup(clone) {
  const g = document.createElement('div');
  g.className = 'ticker-group';
  if (clone) g.setAttribute('aria-hidden', 'true');
  for (const symbol of indices) g.appendChild(makeCard(symbol, clone));
  return g;
}

function renderIndices() {
  const view = $('#ticker-view');
  const track = $('#indices');
  track.innerHTML = '';
  track.style.removeProperty('--dur');
  idxEls.clear();
  $('#strip-edit-label').textContent = indices.length ? 'ปรับแต่ง' : 'เพิ่มรายการ';
  view.classList.toggle('empty', !indices.length);
  if (!indices.length) {
    track.innerHTML = '<p class="ticker-empty">ยังไม่มีรายการ กดปุ่มด้านขวาเพื่อเพิ่มหุ้นหรือดัชนีที่ต้องการติดตาม</p>';
    view.classList.remove('moving');
    return;
  }
  const first = makeGroup(false);
  track.appendChild(first);
  // Only scroll when the cards don't fit. A short list sits still instead of repeating itself.
  view.classList.remove('moving');
  const cs = getComputedStyle(view);
  const room = view.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
  const groupW = first.offsetWidth || 1;
  const scroll = !reduceMotion.matches && groupW > room;
  if (scroll) {
    // the list is already wider than the screen, so one copy is enough for a seamless loop
    track.appendChild(makeGroup(true));
    track.style.setProperty('--dur', `${(groupW / TICKER_SPEED).toFixed(1)}s`);
  }
  view.classList.toggle('moving', scroll);
  tickerWidth = view.clientWidth;
  for (const symbol of indices) { const q = quotes.get(symbol); if (q) updateIndex(q, null); }
}

// Re-lay the ticker when the screen width changes or the web font finishes loading.
let tickerTimer = null;
addEventListener('resize', () => {
  clearTimeout(tickerTimer);
  tickerTimer = setTimeout(() => { if ($('#ticker-view').clientWidth !== tickerWidth) renderIndices(); }, 200);
});
reduceMotion.addEventListener?.('change', renderIndices);
document.fonts?.ready.then(() => renderIndices());

// ---------- strip picker: search anything, pin up to MAX_INDICES ----------
const pickDlg = $('#idx-picker');
const pickInput = $('#pick-input');
let pickSeq = 0, pickTimer = null;

function openIndexPicker() {
  pickInput.value = '';
  renderPicked();
  renderSuggestions();
  pickDlg.showModal();
  if (matchMedia('(pointer: fine)').matches) pickInput.focus();
}

function setIndices(next) {
  indices = next;
  saveIndices();
  renderIndices();
  connect();
  renderPicked();
  // refresh the add/added state of whatever list is showing
  document.querySelectorAll('#pick-list [data-sym]').forEach((b) => paintToggle(b));
}

function togglePin(symbol) {
  if (indices.includes(symbol)) setIndices(indices.filter((x) => x !== symbol));
  else if (indices.length < MAX_INDICES) setIndices([...indices, symbol]);
}

function renderPicked() {
  $('#idx-count').textContent = `แสดงอยู่ ${indices.length}/${MAX_INDICES}`;
  $('#pick-chosen').innerHTML = indices.length
    ? indices.map((s) => `<span class="chip">${esc(stripLabel(s))}<button type="button" data-unpin="${esc(s)}" aria-label="เอา ${esc(stripLabel(s))} ออก"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg></button></span>`).join('')
    : '<span class="muted small">ยังไม่ได้เลือก ค้นหาด้านบนหรือแตะรายการแนะนำ</span>';
}

function paintToggle(btn) {
  const on = indices.includes(btn.dataset.sym);
  const full = !on && indices.length >= MAX_INDICES;
  btn.classList.toggle('on', on);
  btn.disabled = full;
  btn.textContent = on ? '✓ แสดงอยู่' : full ? 'เต็มแล้ว' : '+ เพิ่ม';
  btn.setAttribute('aria-pressed', String(on));
}

function rowHTML(symbol, title, sub) {
  return `<li class="pick-row">
    <div class="pick-info"><span class="pick-sym">${esc(title)}</span><span class="pick-sub">${esc(sub)}</span></div>
    <button type="button" class="pick-toggle" data-sym="${esc(symbol)}"></button>
  </li>`;
}

function renderSuggestions() {
  $('#pick-heading').textContent = 'แนะนำ';
  $('#pick-list').innerHTML = INDEX_CATALOG.map((g) =>
    `<li class="pick-group-title">${esc(g.group)}</li>` +
    g.items.map((i) => rowHTML(i.symbol, i.label, i.name || FRIENDLY[i.symbol] || showSym(i.symbol))).join('')
  ).join('');
  document.querySelectorAll('#pick-list [data-sym]').forEach(paintToggle);
}

async function runPickSearch(q) {
  const seq = ++pickSeq;
  $('#pick-heading').textContent = 'กำลังค้นหา…';
  try {
    const r = await fetch(`/api/search?q=${encodeURIComponent(q)}`).then((x) => x.json());
    if (seq !== pickSeq) return;
    const list = r.results || [];
    // let people pin an exact symbol even if search finds nothing
    const raw = q.trim().toUpperCase();
    if (SYMBOL_OK.test(raw) && !list.some((x) => x.symbol === raw)) list.push({ symbol: raw, name: 'เพิ่มด้วยชื่อย่อนี้โดยตรง', exchange: '' });
    $('#pick-heading').textContent = list.length ? `ผลการค้นหา “${q}”` : `ไม่พบ “${q}”`;
    $('#pick-list').innerHTML = list.map((x) =>
      rowHTML(x.symbol, thaiSym(x.symbol), [x.name, x.exchange, x.type].filter(Boolean).join(' · '))).join('');
    document.querySelectorAll('#pick-list [data-sym]').forEach(paintToggle);
  } catch {
    if (seq !== pickSeq) return;
    $('#pick-heading').textContent = 'ค้นหาไม่สำเร็จในตอนนี้ ลองอีกครั้ง';
    $('#pick-list').innerHTML = '';
  }
}

pickInput.addEventListener('input', () => {
  clearTimeout(pickTimer);
  const q = pickInput.value.trim();
  if (!q) { pickSeq++; renderSuggestions(); return; }
  pickTimer = setTimeout(() => runPickSearch(q), 250);
});
pickInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    e.preventDefault();
    $('#pick-list [data-sym]:not(:disabled)')?.click();
  }
});
$('#pick-list').addEventListener('click', (e) => {
  const b = e.target.closest('[data-sym]');
  if (b && !b.disabled) togglePin(b.dataset.sym);
});
$('#pick-chosen').addEventListener('click', (e) => {
  const b = e.target.closest('[data-unpin]');
  if (b) togglePin(b.dataset.unpin);
});
// clear every pinned card, after a second click to confirm
$('#idx-reset').addEventListener('click', (e) => {
  const b = e.currentTarget;
  if (b.dataset.confirm !== '1') { b.dataset.confirm = '1'; b.textContent = 'กดอีกครั้งเพื่อล้าง'; return; }
  b.dataset.confirm = ''; b.textContent = 'ล้างทั้งหมด';
  setIndices([...DEFAULT_INDICES]);
});
$('#strip-edit').addEventListener('click', openIndexPicker);
$('#idx-done').addEventListener('click', () => pickDlg.close());
pickDlg.addEventListener('close', () => { const b = $('#idx-reset'); b.dataset.confirm = ''; b.textContent = 'ล้างทั้งหมด'; });
$('#idx-close').addEventListener('click', () => pickDlg.close());
pickDlg.addEventListener('click', (e) => { if (e.target === pickDlg) pickDlg.close(); });

function indexStateText(q) {
  const { text } = timeLabel(q);
  return `${STATE_TEXT[q.state] || ''} ${text}`.trim();
}

function updateIndex(q, prev) {
  const els = idxEls.get(q.symbol);
  if (!els) return;
  for (const el of els) {
    if (q.error) { el.chg.textContent = 'ไม่มีข้อมูล'; continue; }
    const d = decimals(q);
    el.price.textContent = money(q.price, d, currencyOf(q.symbol, q));
    flash(el.price, prev?.price, q.price);
    el.chg.className = `idx-chg ${dirClass(q.change)}`;
    el.chg.textContent = `${arrow(q.change)}${fmtSigned(q.change, d)} (${fmtSigned(q.changePct)}%)`;
    el.state.textContent = indexStateText(q);
    el.root.setAttribute('aria-label', `${showSym(q.symbol)} ${fmt(q.price, d)} ${fmtSigned(q.changePct)}%`);
  }
}

// ---------- watchlist table ----------
function renderRows() {
  const tbody = $('#rows');
  tbody.innerHTML = '';
  rowEls.clear();
  const visible = watchlist.filter((s) => filter === 'all' || category(s, quotes.get(s)) === filter);
  $('#empty').hidden = visible.length > 0;
  $('#empty').textContent = watchlist.length ? 'ยังไม่มีหุ้นในหมวดนี้ พิมพ์ชื่อหุ้นในช่องค้นหาด้านบนเพื่อเพิ่ม' : 'ยังไม่มีหุ้นที่ติดตาม พิมพ์ชื่อหุ้นในช่องค้นหาด้านบนเพื่อเพิ่ม';
  const rb = $('#reset-btn');
  rb.hidden = !watchlist.length;
  rb.dataset.confirm = ''; rb.textContent = 'ล้างรายการทั้งหมด';

  for (const symbol of visible) {
    const tr = document.createElement('tr');
    tr.tabIndex = 0;
    tr.innerHTML = `
      <td class="c-sym"><div class="sym"><span class="state-dot"></span><span>${esc(thaiSym(symbol))}</span>${marketTag(symbol) ? `<span class="flag">${esc(marketTag(symbol))}</span>` : ''}</div><div class="nm">${esc(FRIENDLY[symbol] || '')}</div></td>
      <td class="c-spark"></td>
      <td class="c-num c-price"><span class="price loading">…</span><span class="sub"><span class="thb"></span><span class="ts"></span></span></td>
      <td class="c-num"><span class="chg flat"><span class="abs">–</span><span class="pct"></span></span></td>
      <td class="c-num c-hide-sm range-cell">–</td>
      <td class="c-num c-hide-md range-cell vol">–</td>
      <td class="c-act"><button class="icon-btn rm" type="button" aria-label="ลบ ${esc(symbol)} ออกจากรายการ"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg></button></td>`;
    tr.addEventListener('click', (e) => { if (!e.target.closest('.rm')) openDetail(symbol); });
    tr.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target === tr) openDetail(symbol); });
    $('.rm', tr).addEventListener('click', () => removeSymbol(symbol));
    tbody.appendChild(tr);
    const tds = tr.children;
    rowEls.set(symbol, {
      dot: $('.state-dot', tr), nm: $('.nm', tr), spark: tds[1], price: $('.price', tr), ts: $('.ts', tr), thb: $('.thb', tr),
      chg: $('.chg', tr), abs: $('.abs', tr), pct: $('.pct', tr), range: tds[4], vol: tds[5],
    });
    const q = quotes.get(symbol);
    if (q) updateRow(q, null);
  }
}

function updateRow(q, prev) {
  const el = rowEls.get(q.symbol);
  if (!el) return;
  if (q.error) {
    el.price.className = 'price err-cell';
    el.price.textContent = 'ไม่พบข้อมูล';
    el.nm.textContent = 'ตรวจสอบชื่อย่อหุ้นอีกครั้ง';
    return;
  }
  const d = decimals(q);
  el.dot.className = `state-dot ${q.state}`;
  el.dot.title = STATE_TEXT[q.state] || '';
  el.nm.textContent = FRIENDLY[q.symbol] || q.name;
  el.nm.title = q.name;
  el.spark.innerHTML = sparkSVG(q.spark, q.prevClose);
  el.price.className = 'price';
  el.price.textContent = money(q.price, d, currencyOf(q.symbol, q));
  flash(el.price, prev?.price, q.price);
  el.chg.className = `chg ${dirClass(q.change)}`;
  el.abs.textContent = `${arrow(q.change)}${fmtSigned(q.change, d)}`;
  el.pct.textContent = `${fmtSigned(q.changePct)}%`;
  el.range.textContent = q.dayLow != null ? `${fmt(q.dayLow, d)} – ${fmt(q.dayHigh, d)}` : '–';
  el.vol.textContent = fmtVol(q.volume);
  updateRowTime(q);
  updateRowThb(q);
}

function updateRowThb(q) {
  const el = rowEls.get(q.symbol);
  if (!el || q.error) return;
  const v = toThb(q.price, q.symbol, q);
  const text = v == null ? '' : thbText(v);
  if (el.thb.textContent !== text) el.thb.textContent = text;
  el.thb.title = v == null ? '' : 'ราคาโดยประมาณเป็นเงินบาท คำนวณจากอัตราแลกเปลี่ยนล่าสุด';
}

function updateRowTime(q) {
  const el = rowEls.get(q.symbol);
  if (!el || q.error) return;
  const { text, late } = timeLabel(q);
  el.ts.textContent = text;
  el.ts.classList.toggle('late', late);
  el.ts.title = late ? 'ราคานี้เป็นราคาจากเวลาที่แสดง แหล่งข้อมูลส่งมาช้ากว่าเวลาจริง' : 'เวลาของราคาล่าสุด';
}

function refreshTimes() {
  for (const q of quotes.values()) {
    updateRowTime(q);
    if (!q.error) for (const el of idxEls.get(q.symbol) || []) el.state.textContent = indexStateText(q);
  }
}

function addSymbol(symbol) {
  symbol = symbol.trim().toUpperCase();
  if (!symbol) return;
  if (!watchlist.includes(symbol)) {
    watchlist.unshift(symbol);
    saveWatchlist();
    connect();
  }
  const cat = category(symbol, quotes.get(symbol));
  if (filter !== 'all' && filter !== cat) setFilter('all');
  else renderRows();
}

function removeSymbol(symbol) {
  watchlist = watchlist.filter((s) => s !== symbol);
  saveWatchlist();
  renderRows();
  connect();
}

function setFilter(f) {
  filter = f;
  document.querySelectorAll('.tabs button').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.filter === f)));
  renderRows();
}

// ---------- live stream ----------
function setConn(kind, text, title = '') {
  const c = $('#conn');
  c.className = `conn ${kind}`;
  c.title = title;
  $('#conn-text').textContent = text;
}

let fxSubscribed = new Set();
function fxNeeded() {
  const set = new Set();
  for (const s of watchlist) {
    const raw = currencyOf(s, quotes.get(s));
    if (!raw) continue;
    const { cur } = majorUnit(raw);
    if (cur !== 'THB') set.add(fxSymbol(cur));
  }
  return [...set];
}

function connect() {
  fxSubscribed = new Set(fxNeeded());
  if (es) es.close();
  const symbols = [...new Set([...indices, ...fxNeeded(), ...watchlist])];
  es = new EventSource(`/api/stream?symbols=${encodeURIComponent(symbols.join(','))}`);
  es.addEventListener('quotes', (e) => {
    const { quotes: list, at, status } = JSON.parse(e.data);
    for (const q of list) {
      if (q.pending) continue; // server is still fetching this one
      const prev = quotes.get(q.symbol);
      if (q.error && prev && !prev.error) continue; // keep last good value on a transient error
      if (!q.error && prev && prev.updatedAt === q.updatedAt && prev.name === q.name && prev.volume === q.volume) continue; // nothing new
      quotes.set(q.symbol, q);
      updateIndex(q, prev);
      updateRow(q, prev);
      if (detail.symbol === q.symbol) updateDetailHeader(q, prev);
    }
    for (const q of quotes.values()) updateRowThb(q);
    if (fxNeeded().some((s) => !fxSubscribed.has(s))) connect(); // a real currency differed from the guess
    if (status?.limited) {
      setConn('err', `ข้อมูลล่าช้า ลองใหม่ใน ${status.retryIn} วิ`, 'แหล่งข้อมูลจำกัดการเรียกชั่วคราว ระหว่างนี้แสดงราคาล่าสุดที่มี');
    } else {
      setConn('live', `ดึงล่าสุด ${new Date(at).toLocaleTimeString('th-TH', { hour12: false })}`, 'เวลาที่เซิร์ฟเวอร์ดึงข้อมูลครั้งล่าสุด ไม่ใช่เวลาของราคา');
    }
    });
  es.onerror = () => setConn('err', 'การเชื่อมต่อขาด กำลังลองใหม่…');
}

// ---------- search ----------
const input = $('#search-input');
const list = $('#search-results');
let searchTimer = null, results = [], active = -1, searchSeq = 0;

function showResults(show) {
  list.hidden = !show;
  input.setAttribute('aria-expanded', String(show));
}

function renderResults(query) {
  list.innerHTML = '';
  if (!results.length) {
    const raw = query.trim().toUpperCase();
    list.innerHTML = `<li class="r-empty">ไม่พบ “${esc(query)}” ลองพิมพ์ชื่อย่อ เช่น ${esc(raw)}.BK สำหรับหุ้นไทย แล้วกด Enter</li>`;
    showResults(true);
    return;
  }
  results.forEach((r, i) => {
    const li = document.createElement('li');
    li.setAttribute('role', 'option');
    li.id = `opt-${i}`;
    li.setAttribute('aria-selected', String(i === active));
    const added = watchlist.includes(r.symbol);
    li.innerHTML = `<span class="r-sym">${esc(thaiSym(r.symbol))}</span><span class="r-name">${esc(r.name)}</span><span class="${added ? 'r-added' : 'r-ex'}">${added ? 'อยู่ในรายการแล้ว' : esc(r.exchange || '')}</span>`;
    li.addEventListener('mousedown', (e) => { e.preventDefault(); pick(i); });
    list.appendChild(li);
  });
  showResults(true);
}

function pick(i) {
  const r = results[i];
  if (r) addSymbol(r.symbol);
  input.value = '';
  results = [];
  showResults(false);
}

input.addEventListener('input', () => {
  clearTimeout(searchTimer);
  const q = input.value.trim();
  if (!q) { showResults(false); return; }
  searchTimer = setTimeout(async () => {
    const seq = ++searchSeq;
    try {
      const r = await fetch(`/api/search?q=${encodeURIComponent(q)}`).then((x) => x.json());
      if (seq !== searchSeq) return;
      if (r.error) throw new Error(r.error);
      results = r.results || [];
      active = results.length ? 0 : -1;
      renderResults(q);
    } catch {
      results = [];
      list.innerHTML = `<li class="r-empty">ค้นหาไม่สำเร็จในตอนนี้ พิมพ์ชื่อย่อเต็ม เช่น ${esc(q.toUpperCase())}.BK แล้วกด Enter เพื่อเพิ่มได้เลย</li>`;
      showResults(true);
    }
  }, 250);
});

input.addEventListener('keydown', (e) => {
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    if (!results.length) return;
    e.preventDefault();
    active = (active + (e.key === 'ArrowDown' ? 1 : -1) + results.length) % results.length;
    [...list.children].forEach((li, i) => li.setAttribute('aria-selected', String(i === active)));
    input.setAttribute('aria-activedescendant', `opt-${active}`);
  } else if (e.key === 'Enter') {
    e.preventDefault();
    if (results.length && active >= 0) pick(active);
    else if (/^[A-Za-z0-9.^=\-&]{1,24}$/.test(input.value.trim())) { addSymbol(input.value); input.value = ''; showResults(false); }
  } else if (e.key === 'Escape') {
    showResults(false);
  }
});
input.addEventListener('blur', () => setTimeout(() => showResults(false), 120));

// ---------- dividends (inside the detail dialog) ----------
// Indices, currencies, futures and crypto never pay dividends: skip the request for those.
const noDividend = (symbol) => symbol.startsWith('^') || /=X$|=F$|-USD$/.test(symbol) || (CATALOG.get(symbol)?.name != null);
const thDate = (iso) => (iso ? new Date(`${iso}T00:00:00`).toLocaleDateString('th-TH', { day: 'numeric', month: 'short', year: 'numeric' }) : '–');
const daysFrom = (iso) => Math.round((new Date(`${iso}T00:00:00`) - new Date(new Date().toDateString())) / 86400000);
const pctText = (v) => (v == null ? '–' : `${fmt(v, 2)}%`);
let divSeq = 0;

async function loadDividends(symbol) {
  const box = $('#d-div');
  const my = ++divSeq;
  if (noDividend(symbol)) { box.hidden = true; box.innerHTML = ''; return; }
  box.hidden = false;
  box.innerHTML = '<h3 class="dv-title" id="dv-title">ปันผล</h3><p class="dv-msg">กำลังโหลดข้อมูลปันผล…</p>';
  try {
    const r = await fetch(`/api/dividends?symbol=${encodeURIComponent(symbol)}`);
    const d = await r.json();
    if (my !== divSeq) return;
    if (!r.ok || d.error) throw new Error(d.error === 'rate_limited' ? 'แหล่งข้อมูลจำกัดการเรียกชั่วคราว ลองเปิดใหม่อีกสักครู่' : 'ไม่มีข้อมูลปันผล');
    renderDividends(d);
  } catch (err) {
    if (my === divSeq) box.innerHTML = `<h3 class="dv-title" id="dv-title">ปันผล</h3><p class="dv-msg">${esc(err.message)}</p>`;
  }
}

function renderDividends(d) {
  const box = $('#d-div');
  const cur = d.currency;
  // as many decimals as the payout really has (0.9 → 0.90, 0.475 → 0.475), between 2 and 4
  const places = (v) => Math.min(4, Math.max(2, (String(+(+v).toFixed(4)).split('.')[1] || '').length));
  const m = (v) => money(v, v == null ? 2 : places(v), cur);
  if (!d.paysDividend) {
    box.innerHTML = '<h3 class="dv-title" id="dv-title">ปันผล</h3><p class="dv-msg">หุ้นนี้ไม่มีประวัติการจ่ายปันผล</p>';
    return;
  }
  const s = d.summary || {};
  // Yahoo's own yield ignores one-off special dividends; the last-12-months figure includes them.
  const mainYield = s.dividendYield ?? d.ttm.yield;
  const spiky = s.dividendYield != null && d.ttm.yield != null && d.ttm.yield > s.dividendYield * 1.4;
  const nextXd = s.exDividendDate && daysFrom(s.exDividendDate) > 0 ? s.exDividendDate : null;
  const pay = s.paymentDate && daysFrom(s.paymentDate) >= -30 ? s.paymentDate : null;

  const kpis = [
    ['hero', 'อัตราผลตอบแทนปันผล', pctText(mainYield), s.dividendYield != null ? 'ต่อปี' : 'จาก 12 เดือนล่าสุด'],
    ...(nextXd ? [['', 'XD ครั้งถัดไป', thDate(nextXd), `อีก ${daysFrom(nextXd)} วัน`]] : []),
    ['', 'ปันผลครั้งล่าสุด', m(d.last.amount), `XD ${thDate(d.last.exDate)}`],
    ['', 'รวม 12 เดือน', m(d.ttm.amount), `${d.ttm.count} ครั้ง · ${pctText(d.ttm.yield)}`],
    ['', 'ความถี่', d.frequency.label || '–', `จ่ายมาแล้ว ${d.totalPayments} ครั้ง`],
    ['', 'จ่ายจากกำไร', pctText(s.payoutRatio), 'Payout ratio'],
    ['', 'เฉลี่ย 5 ปี', pctText(s.fiveYearAvgYield), 'อัตราผลตอบแทน'],
    ...(pay ? [['', 'วันจ่ายเงิน', thDate(pay), daysFrom(pay) > 0 ? `อีก ${daysFrom(pay)} วัน` : 'จ่ายแล้ว']] : []),
  ];

  const thisYear = new Date().getFullYear();
  const years = Array.from({ length: 10 }, (_, i) => String(thisYear - 9 + i));
  const max = Math.max(...years.map((y) => d.byYear[y] || 0)) || 1;
  const bars = years.map((y) => {
    const v = d.byYear[y] || 0;
    const be = +y + 543; // Thai Buddhist year, e.g. 2026 → 2569
    return `<div class="dv-bar${+y === thisYear ? ' now' : ''}" title="พ.ศ. ${be}: ${m(v)}"><span class="v">${v ? fmt(v, 2) : ''}</span><span class="col" style="height:${((v / max) * 100).toFixed(1)}%"></span><span class="y">${be}</span></div>`;
  }).join('');

  const SHOW = 6;
  const rows = (list) => list.map((h) => `<tr><td>${thDate(h.exDate)}</td><td class="r">${m(h.amount)}</td><td class="r muted">${d.price ? pctText((h.amount / d.price) * 100) : '–'}</td></tr>`).join('');

  box.innerHTML = `
    <h3 class="dv-title" id="dv-title">ปันผล <span class="muted small">ก่อนหักภาษี</span></h3>
    <dl class="dv-kpis">${kpis.map(([c, k, v, sub]) => `<div class="dv-kpi ${c}"><dt>${k}</dt><dd>${v}<small>${sub}</small></dd></div>`).join('')}</dl>
    ${spiky ? `<p class="dv-warn">ปันผล 12 เดือนล่าสุด (${pctText(d.ttm.yield)}) สูงกว่าปกติ น่าจะมีปันผลพิเศษรวมอยู่ จึงแสดงอัตราต่อปีที่ Yahoo คำนวณเป็นหลัก</p>` : ''}
    <p class="dv-sub">ปันผลรวมรายปี (ต่อหุ้น)</p>
    <div class="dv-bars" role="img" aria-label="ปันผลรวมรายปี 10 ปีล่าสุด">${bars}</div>
    <p class="dv-sub">ประวัติการจ่าย</p>
    <table class="dv-hist">
      <thead><tr><th>วัน XD</th><th class="r">ปันผล/หุ้น</th><th class="r">เทียบราคาปัจจุบัน</th></tr></thead>
      <tbody id="dv-rows">${rows(d.history.slice(0, SHOW))}</tbody>
    </table>
    ${d.history.length > SHOW ? `<button type="button" class="link-btn dv-more" id="dv-more">ดูทั้งหมด ${d.history.length} ครั้ง</button>` : ''}`;
  $('#dv-more')?.addEventListener('click', (e) => { $('#dv-rows').innerHTML = rows(d.history); e.target.remove(); });
}

// ---------- detail dialog ----------
const dlg = $('#detail');

function openDetail(symbol) {
  detail.symbol = symbol;
  const q = quotes.get(symbol);
  $('#d-symbol').textContent = thaiSym(symbol);
  $('#d-name').textContent = q ? (FRIENDLY[symbol] || q.name) : '';
  if (q) updateDetailHeader(q, null);
  else { $('#d-thb').textContent = ''; $('#d-last').textContent = '–'; $('#d-chg').textContent = ''; $('#d-meta').textContent = ''; $('#d-stats').innerHTML = ''; }
  setRange('1d');
  loadDividends(symbol);
  if (!dlg.open) dlg.showModal();
}

function updateDetailHeader(q, prev) {
  if (q.error) return;
  const d = decimals(q);
  const last = $('#d-last');
  const cur = currencyOf(q.symbol, q);
  last.textContent = money(q.price, d, cur);
  const thb = toThb(q.price, q.symbol, q);
  $('#d-thb').textContent = thb == null ? '' : thbText(thb);
  flash(last, prev?.price, q.price);
  const chg = $('#d-chg');
  chg.className = `d-chg ${dirClass(q.change)}`;
  chg.textContent = `${arrow(q.change)}${fmtSigned(q.change, d)} (${fmtSigned(q.changePct)}%)`;
  $('#d-name').textContent = FRIENDLY[q.symbol] || q.name;
  const major = cur ? majorUnit(cur).cur : null;
  const rate = major && major !== 'THB' ? quotes.get(fxSymbol(major))?.price : null;
  const curText = !cur ? 'หน่วยเป็นจุด (ดัชนี)' : `สกุลเงิน ${CUR_NAME[major] || major}${rate ? ` (1 ${major} ≈ ${fmt(rate, rate < 1 ? 4 : 2)} บาท)` : ''}`;
  $('#d-meta').textContent = `${q.exchange || ''}, ${curText}, ${STATE_TEXT[q.state] || ''} ราคา ณ ${fmtTime(q.marketTime, q.timezone, true)} น. (เวลาท้องถิ่นของตลาด)`;
  const stats = [
    ['ราคาปิดก่อนหน้า', fmt(q.prevClose, d)],
    ['ต่ำสุดวันนี้', fmt(q.dayLow, d)],
    ['สูงสุดวันนี้', fmt(q.dayHigh, d)],
    ['ปริมาณซื้อขาย', fmtVol(q.volume)],
    ['ต่ำสุด 52 สัปดาห์', fmt(q.low52, d)],
    ['สูงสุด 52 สัปดาห์', fmt(q.high52, d)],
  ];
  $('#d-stats').innerHTML = stats.map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join('');
}

async function setRange(range) {
  detail.range = range;
  document.querySelectorAll('.ranges button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.range === range)));
  clearInterval(detail.timer);
  await loadChart();
  if (range === '1d') detail.timer = setInterval(loadChart, 30000);
}

async function loadChart() {
  const { symbol, range } = detail;
  const svg = $('#d-chart');
  const wrap = svg.parentElement;
  wrap.querySelector('.chart-msg')?.remove();
  try {
    const r = await fetch(`/api/chart?symbol=${encodeURIComponent(symbol)}&range=${range}`).then((x) => x.json());
    if (symbol !== detail.symbol || range !== detail.range) return;
    if (r.error === 'rate_limited') throw new Error('limited');
    if (r.error || !(r.points?.length >= 2)) throw new Error(r.error || 'empty'); // one point can't make a line
    detail.points = r.points;
    detail.prevClose = r.prevClose;
    detail.tz = r.timezone;
    drawChart();
    if (r.partial) {
      const since = new Date(r.points[0][0]).toLocaleDateString('th-TH', { day: 'numeric', month: 'short', year: 'numeric' });
      wrap.insertAdjacentHTML('beforeend', `<div class="chart-msg chart-note">แหล่งข้อมูลมีย้อนหลังถึง ${since} เท่านั้น</div>`);
    }
  } catch (err) {
    svg.innerHTML = '';
    detail.points = [];
    const msg = err.message === 'limited'
      ? 'แหล่งข้อมูลจำกัดการเรียกชั่วคราว ลองเลือกช่วงเวลาอีกครั้งในอีกสักครู่'
      : 'ไม่มีข้อมูลกราฟสำหรับช่วงเวลานี้';
    wrap.insertAdjacentHTML('beforeend', `<div class="chart-msg">${msg}</div>`);
  }
}

const CW = 1000, CH = 260;
function chartScale() {
  const vals = detail.points.map((p) => p[1]);
  if (detail.prevClose != null && detail.range === '1d') vals.push(detail.prevClose);
  const min = Math.min(...vals), max = Math.max(...vals);
  const pad = (max - min) * 0.08 || 1;
  return { min: min - pad, max: max + pad };
}

function drawChart() {
  const svg = $('#d-chart');
  const pts = detail.points;
  const { min, max } = chartScale();
  svg.setAttribute('viewBox', `0 0 ${CW} ${CH}`);
  const x = (i) => (i / Math.max(pts.length - 1, 1)) * CW;
  const y = (v) => CH - ((v - min) / (max - min)) * CH;
  const line = pts.map((p, i) => `${x(i).toFixed(1)},${y(p[1]).toFixed(1)}`).join(' ');
  const ref = detail.prevClose ?? pts[0][1];
  const color = pts[pts.length - 1][1] >= ref ? 'var(--up)' : 'var(--down)';
  const base = detail.range === '1d' && detail.prevClose != null ? `<line class="base" x1="0" x2="${CW}" y1="${y(detail.prevClose)}" y2="${y(detail.prevClose)}" />` : '';
  svg.innerHTML = `
    <polygon class="area" fill="${color}" points="0,${CH} ${line} ${CW},${CH}" />
    ${base}
    <polyline class="line" stroke="${color}" points="${line}" />
    <line class="cross" x1="0" x2="0" y1="0" y2="${CH}" visibility="hidden" />`;
}

function chartHover(e) {
  const svg = $('#d-chart');
  const tip = $('#d-tip');
  const pts = detail.points;
  if (!pts.length) return;
  const rect = svg.getBoundingClientRect();
  const ratio = Math.min(Math.max((e.clientX - rect.left) / rect.width, 0), 1);
  const i = Math.round(ratio * (pts.length - 1));
  const [t, v] = pts[i];
  const px = (i / Math.max(pts.length - 1, 1)) * CW;
  const cross = svg.querySelector('.cross');
  cross?.setAttribute('x1', px); cross?.setAttribute('x2', px); cross?.setAttribute('visibility', 'visible');
  const q = quotes.get(detail.symbol);
  const withDate = detail.range !== '1d';
  const dateOnly = ['1mo', '6mo', '1y', '5y'].includes(detail.range);
  const when = dateOnly
    ? new Date(t).toLocaleDateString('th-TH', { day: 'numeric', month: 'short', year: '2-digit', timeZone: detail.tz || undefined })
    : fmtTime(t, detail.tz, withDate) + ' น.';
  tip.textContent = `${fmt(v, decimals(q))}  ${when}`;
  tip.hidden = false;
  const half = tip.offsetWidth / 2;
  const left = Math.min(Math.max(ratio * rect.width, half), rect.width - half);
  tip.style.left = `${left.toFixed(0)}px`;
}

$('#d-chart').addEventListener('pointermove', chartHover);
$('#d-chart').addEventListener('pointerdown', chartHover); // tap on touch screens
$('#d-chart').addEventListener('pointerleave', () => {
  $('#d-tip').hidden = true;
  $('#d-chart .cross')?.setAttribute('visibility', 'hidden');
});
document.querySelectorAll('.ranges button').forEach((b) => b.addEventListener('click', () => setRange(b.dataset.range)));
$('#d-close').addEventListener('click', () => dlg.close());
dlg.addEventListener('click', (e) => {
  if (e.target !== dlg) return;
  const r = dlg.getBoundingClientRect();
  const inside = e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom;
  if (!inside) dlg.close(); // clicked the backdrop
});
dlg.addEventListener('close', () => { clearInterval(detail.timer); detail.symbol = null; divSeq++; });

// After a dialog closes the browser refocuses the button that opened it; drop that focus when the
// dialog was used with a mouse/touch so the ticker doesn't stay paused.
for (const d of [pickDlg, dlg]) d.addEventListener('close', () => {
  const el = document.activeElement;
  if (el?.closest('.ticker') && !el.matches(':focus-visible')) el.blur();
});

// ---------- boot ----------
document.querySelectorAll('.tabs button').forEach((b) => b.addEventListener('click', () => setFilter(b.dataset.filter)));
// clear the whole watchlist, after a second click to confirm
$('#reset-btn').addEventListener('click', (e) => {
  const b = e.currentTarget;
  if (b.dataset.confirm !== '1') { b.dataset.confirm = '1'; b.textContent = `กดอีกครั้งเพื่อล้าง ${watchlist.length} รายการ`; return; }
  watchlist = [...DEFAULT_WATCH];
  saveWatchlist();
  renderRows();
  connect();
});

renderIndices();
renderRows();
connect();
setInterval(refreshTimes, 30000);
