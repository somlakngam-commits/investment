// Growth page: goals measured against the portfolio from the investment page, and the portfolio's history.
(() => {
  const API = window.APP_CONFIG && window.APP_CONFIG.sheetApi;
  const $ = (s) => document.querySelector(s);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const shortSym = (s) => String(s ?? '').replace(/\.[A-Z]{1,3}$/, '');
  const num = (v, d = 2) => (v == null || !isFinite(v) ? '–' : Number(v).toLocaleString('th-TH', { minimumFractionDigits: d, maximumFractionDigits: d }));
  const money = (v, d = 2) => (v == null || !isFinite(v) ? '–' : `${v < 0 ? '−' : ''}฿${num(Math.abs(v), d)}`);
  const signed = (v) => (v == null || !isFinite(v) ? '–' : `${v > 0 ? '+' : ''}${money(v)}`);
  const pct = (v) => (v == null || !isFinite(v) ? '' : `${v > 0 ? '+' : v < 0 ? '−' : ''}${num(Math.abs(v), 2)}%`);
  const compact = (v) => {
    const a = Math.abs(v);
    const t = a >= 1e6 ? `${+(a / 1e6).toFixed(a >= 1e7 ? 0 : 2)}M` : a >= 1e3 ? `${+(a / 1e3).toFixed(a >= 1e4 ? 0 : 1)}K` : `${Math.round(a)}`;
    return `${v < 0 ? '−' : ''}฿${t}`;
  };
  const TH_MONTHS = ['ม.ค.', 'ก.พ.', 'มี.ค.', 'เม.ย.', 'พ.ค.', 'มิ.ย.', 'ก.ค.', 'ส.ค.', 'ก.ย.', 'ต.ค.', 'พ.ย.', 'ธ.ค.'];
  const today = () => new Date().toLocaleDateString('en-CA');
  const DAY = 86400000;
  const isoMs = (iso) => Date.parse(`${iso}T00:00:00`);
  const monthYear = (ms) => { const d = new Date(ms); return `${TH_MONTHS[d.getMonth()]} ${d.getFullYear() + 543}`; };
  const dayMonth = (ms) => { const d = new Date(ms); return `${d.getDate()} ${TH_MONTHS[d.getMonth()]} ${String(d.getFullYear() + 543).slice(2)}`; };
  const tone = (el, v) => { el.classList.remove('up', 'down'); if (v > 0) el.classList.add('up'); else if (v < 0) el.classList.add('down'); };
  const showError = (el, msg) => { el.textContent = msg; el.hidden = !msg; };

  const state = { allTrades: [], allRecs: [], everything: false, goals: [], quotes: new Map(), hist: new Map(), goalId: null, range: '1y', series: null };

  async function api(body) {
    if (!API) throw new Error('ยังไม่ได้ตั้งค่า sheetApi ใน config.js');
    const key = localStorage.getItem('stockboard.dbkey.v1') || sessionStorage.getItem('stockboard.dbkey.v1') || '';
    let r;
    try {
      r = await fetch(API, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify({ key, ...body }) });
    } catch {
      throw new Error('เชื่อมต่อฐานข้อมูลไม่ได้ ตรวจสอบอินเทอร์เน็ต');
    }
    const j = await r.json().catch(() => ({ ok: false, error: 'bad_response' }));
    if (!j.ok) throw new Error(j.error === 'unauthorized' ? 'ฐานข้อมูลต้องใช้รหัสผ่าน เปิดหน้าการลงทุนเพื่อใส่รหัสก่อน' : j.error || 'เกิดข้อผิดพลาด');
    return j;
  }

  // ---------- portfolio (same average-cost method as the investment page) ----------
  const isFund = (t) => t.asset === 'fund';
  const sorted = () => [...state.trades].sort((a, b) => (a.date > b.date ? 1 : a.date < b.date ? -1 : String(a.created_at).localeCompare(String(b.created_at))));
  function holdingsAt(iso) {
    const map = new Map();
    let realized = 0;
    for (const t of sorted()) {
      if (t.date > iso) break;
      const cur = isFund(t) ? 'THB' : t.currency || 'THB';
      const fx = cur === 'THB' ? 1 : Number(t.fx_thb) || fxNow(cur) || 0;
      const qty = Number(t.qty) || 0, price = Number(t.price) || 0, fee = Number(t.fee) || 0;
      const h = map.get(t.symbol) || { symbol: t.symbol, cur, fund: isFund(t), qty: 0, costThb: 0 };
      if (t.side === 'BUY') { h.qty += qty; h.costThb += (qty * price + fee) * fx; }
      else if (h.qty > 0) {
        const sold = Math.min(qty, h.qty);
        const avg = h.costThb / h.qty;
        realized += (sold * price - fee) * fx - avg * sold;
        h.costThb -= avg * sold; h.qty -= sold;
      }
      map.set(t.symbol, h);
    }
    return { held: [...map.values()].filter((h) => h.qty > 1e-9), realized };
  }
  function fxNow(cur) { return cur === 'THB' ? 1 : state.quotes.get(`${cur}THB=X`)?.price ?? null; }
  function now() {
    const { held, realized } = holdingsAt(today());
    let value = 0, ok = true;
    for (const h of held) {
      const p = state.quotes.get(h.symbol)?.price, fx = fxNow(h.cur);
      if (p == null || fx == null) { ok = false; value += h.costThb; } else value += p * h.qty * fx;
    }
    const cost = held.reduce((s, h) => s + h.costThb, 0);
    const divs = state.recs.reduce((s, r) => {
      const fx = (r.currency || 'THB') === 'THB' ? 1 : Number(r.fx_thb) || fxNow(r.currency) || 0;
      return s + ((Number(r.amount) || 0) - (Number(r.tax) || 0)) * fx;
    }, 0);
    return { held, value, cost, realized, divs, ok };
  }
  // average baht put in per month over the last 12 months (buys minus sells), used when a goal gives none
  function autoMonthly() {
    const from = new Date(Date.now() - 365 * DAY).toLocaleDateString('en-CA');
    let net = 0;
    for (const t of state.trades) {
      if (t.date < from || t.kind === 'auto') continue;
      const fx = (t.currency || 'THB') === 'THB' ? 1 : Number(t.fx_thb) || 0;
      const amt = (Number(t.qty) || 0) * (Number(t.price) || 0) * fx;
      net += t.side === 'BUY' ? amt : -amt;
    }
    return Math.max(0, Math.round(net / 12 / 100) * 100);
  }

  // ---------- prices ----------
  async function loadQuotes() {
    const { held } = allScope(() => holdingsAt(today()));
    const stocks = held.filter((h) => !h.fund).map((h) => h.symbol);
    const curs = [...new Set(state.allTrades.filter((t) => !isFund(t)).map((t) => t.currency || 'THB'))].filter((c) => c !== 'THB');
    const syms = [...stocks, ...curs.map((c) => `${c}THB=X`)];
    const funds = held.filter((h) => h.fund).map((h) => h.symbol);
    await Promise.all([
      syms.length && fetch(`../api/quotes?symbols=${syms.map(encodeURIComponent).join(',')}`).then((r) => r.json())
        .then((j) => (j.quotes || []).forEach((q) => q && q.price != null && state.quotes.set(q.symbol, q))).catch(() => {}),
      funds.length && api({ action: 'fundNav', symbols: funds })
        .then(({ navs }) => (navs || []).forEach((n) => n.nav != null && state.quotes.set(n.symbol, { symbol: n.symbol, price: n.nav }))).catch(() => {}),
    ]);
  }

  async function loadHistory() {
    const first = allScope(() => sorted()[0]?.date);
    if (!first) return;
    const range = Date.now() - isoMs(first) < 330 * DAY ? '1y' : '5y';
    const stocks = [...new Set(state.allTrades.filter((t) => !isFund(t)).map((t) => t.symbol))];
    const curs = [...new Set(state.allTrades.filter((t) => !isFund(t)).map((t) => t.currency || 'THB'))].filter((c) => c !== 'THB').map((c) => `${c}THB=X`);
    await Promise.all([...stocks, ...curs].map(async (s) => {
      try {
        const j = await fetch(`../api/chart?symbol=${encodeURIComponent(s)}&range=${range}`).then((r) => r.json());
        if (j.points?.length) state.hist.set(s, j.points);
      } catch { /* left out: that stock counts at cost */ }
    }));
  }
  // last close on or before a time
  function priceAt(points, ms) {
    if (!points?.length) return null;
    let lo = 0, hi = points.length - 1;
    if (ms < points[0][0]) return points[0][1];
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (points[mid][0] <= ms + DAY - 1) lo = mid; else hi = mid - 1; }
    return points[lo][1];
  }

  // value and cost of the portfolio over time, one point a day (or a week for spans over 400 days)
  function buildSeries() {
    const first = sorted()[0]?.date;
    if (!first) return null;
    const start = isoMs(first), end = isoMs(today());
    const step = end - start > 400 * DAY ? 7 * DAY : DAY;
    const dates = [];
    for (let t = start; t < end; t += step) dates.push(t);
    dates.push(end);
    const value = [], cost = [];
    let approx = false;
    for (const ms of dates) {
      const iso = new Date(ms).toLocaleDateString('en-CA');
      const { held } = holdingsAt(iso);
      let v = 0, c = 0;
      for (const h of held) {
        c += h.costThb;
        const last = ms === end;
        const p = last ? state.quotes.get(h.symbol)?.price : h.fund ? null : priceAt(state.hist.get(h.symbol), ms);
        const fx = h.cur === 'THB' ? 1 : last ? fxNow(h.cur) : priceAt(state.hist.get(`${h.cur}THB=X`), ms);
        if (p == null || fx == null) { v += h.costThb; approx = true; } else v += p * h.qty * fx;
      }
      value.push([ms, v]); cost.push([ms, c]);
    }
    return { value, cost, approx, hasFunds: state.trades.some(isFund) };
  }

  // ---------- SVG line chart with a hover crosshair ----------
  const COLORS = { value: 'var(--accent)', cost: 'var(--flat)', goal: 'var(--up)', proj: 'var(--accent)' };
  function niceTicks(min, max, n = 4) {
    if (max === min) { max = min + 1; }
    const raw = (max - min) / n, mag = 10 ** Math.floor(Math.log10(raw));
    const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw);
    const lo = Math.floor(min / step) * step, out = [];
    for (let v = lo; v <= max + step * 0.5; v += step) out.push(+v.toFixed(6));
    return out;
  }
  function lineChart(el, { series, refs = [], marks = [], xLabel, height = 260, yMin }) {
    const W = Math.max(el.clientWidth, 280), H = height, pad = { l: 56, r: 12, t: 14, b: 26 };
    const all = series.flatMap((s) => s.points);
    if (!all.length) { el.innerHTML = '<p class="muted small gr-loading">ยังไม่มีข้อมูล</p>'; return; }
    const xs = all.map((p) => p[0]);
    const x0 = Math.min(...xs), x1 = Math.max(...xs);
    const ys = [...all.map((p) => p[1]), ...refs.map((r) => r.y)];
    const ticks = niceTicks(yMin ?? Math.min(...ys), Math.max(...ys));
    const y0 = ticks[0], y1 = ticks[ticks.length - 1];
    const X = (v) => pad.l + ((v - x0) / (x1 - x0 || 1)) * (W - pad.l - pad.r);
    const Y = (v) => pad.t + (1 - (v - y0) / (y1 - y0 || 1)) * (H - pad.t - pad.b);
    const path = (pts) => pts.map((p, i) => `${i ? 'L' : 'M'}${X(p[0]).toFixed(1)},${Y(p[1]).toFixed(1)}`).join('');
    const xt = W < 520 ? 2 : 4;
    // evenly spaced dates, skipping any that would print the same label twice
    const xticks = Array.from({ length: xt + 1 }, (_, i) => x0 + ((x1 - x0) * i) / xt)
      .filter((t, i, a) => i === 0 || xLabel(t) !== xLabel(a[i - 1]));
    el.innerHTML = `<svg viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="${esc(series.map((s) => s.name).join(', '))}">
      <g class="grid">${ticks.map((t) => `<line x1="${pad.l}" x2="${W - pad.r}" y1="${Y(t)}" y2="${Y(t)}"/><text x="${pad.l - 8}" y="${Y(t) + 4}" text-anchor="end">${compact(t)}</text>`).join('')}</g>
      <g class="xaxis">${xticks.map((t, i) => `<text x="${X(t)}" y="${H - 6}" text-anchor="${i === 0 ? 'start' : i === xticks.length - 1 ? 'end' : 'middle'}">${xLabel(t)}</text>`).join('')}</g>
      ${refs.map((r) => `<g class="ref"><line x1="${pad.l}" x2="${W - pad.r}" y1="${Y(r.y)}" y2="${Y(r.y)}" style="stroke:${r.color}"/><text x="${pad.l + 6}" y="${Y(r.y) - 6}" text-anchor="start" style="fill:${r.color}">${esc(r.label)}</text></g>`).join('')}
      ${series.map((s) => `${s.area ? `<path class="area" d="${path(s.points)}L${X(s.points.at(-1)[0])},${Y(y0)}L${X(s.points[0][0])},${Y(y0)}Z" style="fill:${s.color}"/>` : ''}
        <path class="line${s.dash ? ' dash' : ''}" d="${path(s.points)}" style="stroke:${s.color}"/>`).join('')}
      ${marks.map((m) => `<g class="mark"><line x1="${X(m.x)}" x2="${X(m.x)}" y1="${Y(m.y)}" y2="${H - pad.b}"/><circle cx="${X(m.x)}" cy="${Y(m.y)}" r="5.5" style="fill:${m.color}"/>
        <text x="${X(m.x) - 10}" y="${Y(m.y) - 8}" text-anchor="end" style="fill:${m.color}">${esc(m.label)}</text></g>`).join('')}
      ${series.filter((s) => s.endDot).map((s) => `<circle class="dot" cx="${X(s.points.at(-1)[0])}" cy="${Y(s.points.at(-1)[1])}" r="5" style="fill:${s.color}"/>`).join('')}
      <g class="hover" hidden><line class="cross" y1="${pad.t}" y2="${H - pad.b}"/>${series.map((s) => `<circle r="5" style="fill:${s.color}"/>`).join('')}</g>
      <rect class="hit" x="${pad.l}" y="${pad.t}" width="${W - pad.l - pad.r}" height="${H - pad.t - pad.b}"/>
    </svg><div class="gr-tip" hidden></div>`;
    const svg = el.querySelector('svg'), hover = svg.querySelector('.hover'), tip = el.querySelector('.gr-tip');
    const move = (e) => {
      const r = svg.getBoundingClientRect();
      const mx = ((e.clientX - r.left) / r.width) * W;
      const t = x0 + ((mx - pad.l) / (W - pad.l - pad.r)) * (x1 - x0);
      const near = (pts) => pts.reduce((a, p) => (Math.abs(p[0] - t) < Math.abs(a[0] - t) ? p : a), pts[0]);
      const pts = series.map((s) => near(s.points));
      const xAt = X(pts[0][0]);
      hover.hidden = false; tip.hidden = false;
      hover.querySelector('.cross').setAttribute('x1', xAt); hover.querySelector('.cross').setAttribute('x2', xAt);
      hover.querySelectorAll('circle').forEach((c, i) => { c.setAttribute('cx', X(pts[i][0])); c.setAttribute('cy', Y(pts[i][1])); });
      tip.innerHTML = `<b>${xLabel(pts[0][0], true)}</b>${series.map((s, i) => `<span><i style="background:${s.color}"></i>${esc(s.name)} <b>${money(pts[i][1], 0)}</b></span>`).join('')}`;
      const left = (xAt / W) * r.width;
      tip.style.left = `${Math.min(Math.max(left, 90), r.width - 90)}px`;
    };
    svg.addEventListener('pointermove', move);
    svg.addEventListener('pointerdown', move);
    svg.addEventListener('pointerleave', () => { hover.hidden = true; tip.hidden = true; });
  }
  const legend = (el, items) => { el.innerHTML = items.map((s) => `<li><i class="${s.dash ? 'dash' : ''}" style="--c:${s.color}"></i>${esc(s.name)}</li>`).join(''); };

  // ---------- goals ----------
  const goal = () => state.goals.find((g) => g.id === state.goalId) || state.goals[0] || null;
  // ---------- one portfolio per goal ----------
  // a trade's goal column says whose portfolio it is (picked on the investment page); with one goal, everything is that goal's
  const goalOf = (t) => (state.goals.some((g) => g.id === t.goal) ? t.goal : state.goals.length === 1 ? state.goals[0].id : '');
  const scope = () => (state.everything || state.goals.length < 2 ? '' : goal()?.id || '');
  Object.defineProperty(state, 'trades', {
    get() { const id = scope(); return id ? state.allTrades.filter((t) => goalOf(t) === id) : state.allTrades; },
    set(v) { state.allTrades = v; },
  });
  Object.defineProperty(state, 'recs', {
    get() { if (!scope()) return state.allRecs; const syms = new Set(state.trades.map((t) => t.symbol)); return state.allRecs.filter((r) => syms.has(r.symbol)); },
    set(v) { state.allRecs = v; },
  });
  // prices are fetched for every portfolio at once
  function allScope(fn) { state.everything = true; try { return fn(); } finally { state.everything = false; } }
  // months until value reaches target, saving `monthly` each month at `rate` % a year; null if never (within 100 years)
  function monthsToTarget(v, target, monthly, rate) {
    const i = (1 + rate / 100) ** (1 / 12) - 1;
    for (let n = 0; n <= 1200; n++) {
      if (v >= target) return n;
      v = v * (1 + i) + monthly;
    }
    return null;
  }
  function monthlyNeeded(v, target, months, rate) {
    if (months <= 0) return null;
    const i = (1 + rate / 100) ** (1 / 12) - 1;
    const g = (1 + i) ** months;
    const need = i ? ((target - v * g) * i) / (g - 1) : (target - v) / months;
    return Math.max(0, need);
  }
  const addMonths = (ms, n) => { const d = new Date(ms); d.setMonth(d.getMonth() + n); return d.getTime(); };
  const span = (n) => { const y = Math.floor(n / 12), m = n % 12; return [y ? `${y} ปี` : '', m ? `${m} เดือน` : ''].filter(Boolean).join(' ') || 'เดือนนี้'; };

  function renderGoal() {
    const g = goal();
    $('#goal-empty').hidden = Boolean(g);
    $('#goal-body').hidden = !g;
    const many = state.goals.length > 1;
    $('#goal-name').hidden = many || !g;
    $('#goal-edit').hidden = !g;
    const valueOf = (id) => { const keep = state.goalId; state.goalId = id; const v = now().value; state.goalId = keep; return v; };
    $('#goal-tabs').innerHTML = many ? state.goals.map((x) => {
      const T = Number(x.target) || 0, pct = T ? Math.min(valueOf(x.id) / T, 1) * 100 : 0;
      return `<button type="button" role="tab" data-goal="${esc(x.id)}" aria-selected="${x.id === g?.id}">
        <span class="gr-gt-name">${esc(x.name)}</span>
        <span class="gr-gt-sub">${compact(T)}${x.year ? ` · ปี ${esc(x.year)}` : ''}</span>
        <span class="gr-gt-bar" aria-hidden="true"><i style="width:${pct}%"></i></span>
        <span class="gr-gt-pct">${num(pct, pct < 10 ? 1 : 0)}%</span>
      </button>`;
    }).join('') : '';
    if (!g) return;
    state.goalId = g.id;
    const p = now();
    const v = p.value, T = Number(g.target);
    const rate = g.rate === '' || g.rate == null ? 6 : Number(g.rate);
    const auto = g.monthly === '' || g.monthly == null;
    const monthly = auto ? autoMonthly() : Number(g.monthly);
    const share = Math.min(v / T, 1);

    $('#goal-name').textContent = g.name;
    $('#hist-title').textContent = many ? `การเติบโตของพอร์ต${g.name}` : 'การเติบโตของพอร์ต';
    // trades not filed under any goal yet: counted nowhere, so say so
    const loose = many ? state.allTrades.filter((t) => !goalOf(t)) : [];
    const looseEl = $('#goal-loose');
    looseEl.hidden = !loose.length;
    if (loose.length) {
      const syms = [...new Set(loose.map((t) => shortSym(t.symbol)))];
      looseEl.innerHTML = `มี ${syms.length} ตัวที่ยังไม่ได้เลือกพอร์ต (${esc(syms.slice(0, 4).join(', '))}${syms.length > 4 ? ' …' : ''}) จึงยังไม่นับในเป้าหมายไหน · <a href="../invest/">เลือกพอร์ตที่หน้าการลงทุน</a>`;
    }
    $('#goal-now').textContent = money(v, 0);
    $('#goal-target').textContent = money(T, 0);
    $('#goal-fill').style.width = `${share * 100}%`;
    $('#goal-bar').setAttribute('aria-valuenow', String(Math.round(share * 100)));
    $('#goal-pct').textContent = `${num(Math.min((v / T) * 100, 999), 1)}%`;
    $('#goal-left').textContent = v >= T ? 'ถึงเป้าหมายแล้ว' : `เหลืออีก ${money(T - v, 0)}`;

    const nowMs = isoMs(today());
    const n = monthsToTarget(v, T, monthly, rate);
    const answers = [];
    if (v >= T) answers.push(['done', 'ถึงเป้าหมายแล้ว', `เกินเป้า ${money(v - T, 0)}`]);
    else if (monthly > 0) answers.push(['eta', n == null ? 'ยังไม่ถึงเป้าในอีก 100 ปี' : `ถึงเป้าประมาณ ${monthYear(addMonths(nowMs, n))}`,
      n == null ? 'ลองเพิ่มเงินลงทุนต่อเดือน หรือผลตอบแทนที่คาด' : `อีก ${span(n)} · ลงทุนเพิ่มเดือนละ ${money(monthly, 0)}`]);
    // nothing added each month: say so plainly, the growth comes from returns alone
    else answers.push(['eta', n == null ? 'ถ้าไม่ลงทุนเพิ่ม ยังไม่ถึงเป้าในอีก 100 ปี' : `ถ้าไม่ลงทุนเพิ่ม จะถึงเป้าประมาณ ${monthYear(addMonths(nowMs, n))}`,
      n == null ? 'ผลตอบแทนอย่างเดียวไม่พอ ลองตั้งเงินลงทุนต่อเดือนด้านล่าง' : `อีก ${span(n)} จากผลตอบแทน ${num(rate, 1)}% ต่อปีอย่างเดียว`]);
    let endMs = n != null ? addMonths(nowMs, n) : addMonths(nowMs, 30 * 12);
    if (g.year) {
      const dl = Date.parse(`${Number(g.year) - 543}-12-31T00:00:00`);
      const m = Math.round((dl - nowMs) / (30.44 * DAY));
      const need = monthlyNeeded(v, T, m, rate);
      if (v < T) answers.push(['need', m <= 0 ? `เลยปี ${g.year} มาแล้ว` : need === 0 ? `ถึงเป้าภายในปี ${g.year} ได้ ไม่ต้องลงทุนเพิ่ม` : `ถ้าจะถึงภายในปี ${g.year}`,
        m <= 0 ? 'แก้ปีเป้าหมายได้ที่ปุ่มแก้ไข' : need === 0 ? 'ผลตอบแทนอย่างเดียวพอ' : `ต้องลงทุนเดือนละ ${money(need, 0)}${need > monthly && monthly > 0 ? ` (มากกว่าตอนนี้ ${money(need - monthly, 0)})` : ''}`]);
      endMs = Math.max(endMs, dl);
    }
    $('#goal-answers').innerHTML = answers.map(([k, a, b]) => `<li class="${k}"><b>${esc(a)}</b><span>${esc(b)}</span></li>`).join('');
    $('#goal-assume').textContent = `สมมติผลตอบแทน ${num(rate, 1)}% ต่อปี`;

    // what if: a few monthly amounts and when each would reach the goal (a guide only)
    const showIf = v < T && monthly === 0;
    $('#goal-whatif').hidden = !showIf;
    if (showIf) {
      const dl = g.year ? Math.round((Date.parse(`${Number(g.year) - 543}-12-31T00:00:00`) - nowMs) / (30.44 * DAY)) : 0;
      const need = dl > 0 ? monthlyNeeded(v, T, dl, rate) : null;
      const opts = [...new Set([5000, 10000, 20000, need && need <= 200000 ? Math.ceil(need / 1000) * 1000 : null].filter(Boolean))].sort((a, b) => a - b);
      $('#whatif-opts').innerHTML = opts.map((m) => {
        const k = monthsToTarget(v, T, m, rate);
        const onTime = g.year && k != null && addMonths(nowMs, k) <= Date.parse(`${Number(g.year) - 543}-12-31T00:00:00`);
        return `<div class="gr-whatif-opt${onTime ? ' ontime' : ''}">
          <b>${money(m, 0)}<small>/เดือน</small></b>
          <span>${k == null ? 'เกิน 100 ปี' : `ถึงเป้า ${monthYear(addMonths(nowMs, k))}`}</span>
          ${onTime ? `<em>ทันปี ${g.year}</em>` : ''}
        </div>`;
      }).join('');
    }

    // milestones on the way: a quarter, half, three quarters, the goal
    $('#goal-miles').innerHTML = [0.25, 0.5, 0.75, 1].map((f) => {
      const amt = T * f, k = v >= amt ? 0 : monthsToTarget(v, amt, monthly, rate);
      const done = v >= amt;
      return `<li class="${done ? 'done' : ''}">
        <span class="pct">${f * 100}%</span><b>${compact(amt)}</b>
        <small>${done ? 'ถึงแล้ว ✓' : k == null ? 'ยังไม่ถึงใน 100 ปี' : monthYear(addMonths(nowMs, k))}</small>
      </li>`;
    }).join('');

    // projection: month by month from today, capped at 40 years
    endMs = Math.min(Math.max(endMs, addMonths(nowMs, 12)), addMonths(nowMs, 480));
    const i = (1 + rate / 100) ** (1 / 12) - 1;
    const proj = [];
    let val = v;
    for (let k = 0, t = nowMs; t <= endMs + DAY; k++, t = addMonths(nowMs, k)) { proj.push([t, val]); val = val * (1 + i) + monthly; }
    const series = [{ name: monthly > 0 ? 'มูลค่าพอร์ตที่คาด' : 'มูลค่าพอร์ตที่คาด (ไม่ลงทุนเพิ่ม)', color: COLORS.proj, points: proj, area: true }];
    const refs = [{ y: T, label: `เป้าหมาย ${compact(T)}`, color: COLORS.goal }];
    legend($('#proj-legend'), [...series, { name: 'เป้าหมาย', color: COLORS.goal, dash: true }]);
    const marks = n != null && n > 0 ? [{ x: addMonths(nowMs, n), y: T, label: `ถึงเป้า ${monthYear(addMonths(nowMs, n))}`, color: COLORS.goal }] : [];
    let h = 240;
    if (matchMedia('(min-width: 901px)').matches) {
      const left = $('.gr-progress').offsetHeight;
      const used = $('.gr-proj .gr-chart-head').offsetHeight + $('#goal-miles').offsetHeight + 24;
      h = Math.max(220, left - used);
    }
    lineChart($('#proj-chart'), { series, refs, marks, height: h, yMin: 0, xLabel: (t, long) => (long ? monthYear(t) : String(new Date(t).getFullYear() + 543)) });
  }

  // ---------- history ----------
  function renderHistory() {
    const p = now();
    $('#s-value').textContent = money(p.value);
    $('#s-cost').textContent = money(p.cost);
    const gain = p.value - p.cost + p.realized + p.divs;
    $('#s-gain').textContent = signed(gain); tone($('#s-gain'), gain);
    $('#s-gain-sub').textContent = `ถือ ${signed(p.value - p.cost)} · ขายแล้ว ${signed(p.realized)}${p.divs ? ` · ปันผล ${signed(p.divs)}` : ''}`;
    const s = state.series;
    if (!s) return;
    const cut = { '3m': 92, '1y': 366 }[state.range];
    const from = cut ? Date.now() - cut * DAY : 0;
    const pick = (pts) => { const f = pts.filter((q) => q[0] >= from); return f.length > 1 ? f : pts; };
    const value = pick(s.value), cost = pick(s.cost);
    const label = { '3m': '3 เดือน', '1y': '1 ปี', all: 'ทั้งหมด' }[state.range];
    // change in value, not counting money put in (buys) or taken out (sale proceeds) during the period
    const fromIso = new Date(value[0][0]).toLocaleDateString('en-CA');
    const flow = state.trades.filter((t) => t.date > fromIso).reduce((sum, t) => {
      const fx = (isFund(t) ? 'THB' : t.currency || 'THB') === 'THB' ? 1 : Number(t.fx_thb) || 0;
      const gross = (Number(t.qty) || 0) * (Number(t.price) || 0), fee = Number(t.fee) || 0;
      return sum + (t.side === 'BUY' ? (gross + fee) * fx : -(gross - fee) * fx);
    }, 0);
    const growth = value.at(-1)[1] - value[0][1] - flow;
    $('#s-change-label').textContent = `เติบโตช่วง ${label}`;
    $('#s-change').textContent = signed(growth); tone($('#s-change'), growth);
    $('#s-change-sub').textContent = Math.abs(flow) < 0.5 ? 'ไม่มีเงินเข้าออกในช่วงนี้' : `ไม่นับเงิน${flow > 0 ? 'ลงเพิ่ม' : 'ที่ขายออกไป'} ${money(Math.abs(flow), 0)}`;
    const series = [
      { name: 'มูลค่าพอร์ต', color: COLORS.value, points: value, area: true, endDot: true },
      { name: 'ต้นทุน', color: COLORS.cost, points: cost },
    ];
    legend($('#hist-legend'), series);
    const spanDays = (value.at(-1)[0] - value[0][0]) / DAY;
    lineChart($('#hist-chart'), { series, height: 280, xLabel: (t, long) => (long || spanDays < 200 ? dayMonth(t) : monthYear(t)) });
    $('#hist-note').textContent = [s.hasFunds ? 'กองทุนคิดที่ต้นทุนในช่วงก่อนวันนี้ เพราะไม่มี NAV ย้อนหลัง' : '', s.approx && !s.hasFunds ? 'บางวันไม่มีราคา จึงคิดที่ต้นทุน' : ''].filter(Boolean).join(' · ');
  }

  // ---------- goal form ----------
  const gform = $('#goal-form'), gdialog = $('#g-dialog');
  let editing = null;
  function openGoal(g) {
    editing = g?.id || null;
    gform.reset();
    const preset = g || { name: 'เกษียณ', target: 2000000, year: new Date().getFullYear() + 543 + 20, rate: 6, monthly: '' };
    for (const k of ['name', 'target', 'year', 'rate', 'monthly']) gform[k].value = preset[k] ?? '';
    $('#g-monthly').placeholder = `ค่าเฉลี่ยตอนนี้ ${num(autoMonthly(), 0)}`;
    $('#g-title').textContent = g ? 'แก้ไขเป้าหมาย' : 'ตั้งเป้าหมาย';
    $('#g-delete').hidden = !g;
    $('#g-delete').textContent = 'ลบเป้าหมาย';
    showError($('#g-error'), '');
    preview();
    gdialog.showModal();
    gform.name.focus();
  }
  // "อีก 19 ปี" inside the year field; typing a small number (1–80) means that many years from now
  const thisBE = () => new Date().getFullYear() + 543;
  function yearLeft() {
    const y = Number(gform.year.value), tag = $('#g-year-left');
    const d = y > 0 && y <= 80 ? y : y >= thisBE() ? y - thisBE() : null;
    tag.textContent = d == null ? '' : y <= 80 ? `= ปี ${thisBE() + y}` : d === 0 ? 'ปีนี้' : `อีก ${d} ปี`;
  }
  gform.year.addEventListener('input', yearLeft);
  gform.year.addEventListener('change', () => {
    const y = Number(gform.year.value);
    if (y > 0 && y <= 80) { gform.year.value = thisBE() + y; yearLeft(); preview(); }
  });
  function preview() {
    yearLeft();
    const T = Number(gform.target.value), rate = gform.rate.value === '' ? 6 : Number(gform.rate.value);
    const monthly = gform.monthly.value === '' ? autoMonthly() : Number(gform.monthly.value);
    if (!(T > 0)) { $('#g-preview').textContent = ''; return; }
    const v = now().value, n = monthsToTarget(v, T, monthly, rate);
    $('#g-preview').textContent = v >= T ? 'พอร์ตตอนนี้ถึงเป้านี้แล้ว'
      : n == null ? 'ด้วยค่าที่ใส่ จะยังไม่ถึงเป้าในอีก 100 ปี' : `จะถึงเป้าประมาณ ${monthYear(addMonths(isoMs(today()), n))} (อีก ${span(n)})`;
  }
  gform.addEventListener('input', preview);
  async function saveGoals(next, msg) {
    await api({ action: 'setSetting', name: 'goals', value: next });
    state.goals = next;
    renderGoal();
    toast(msg);
  }
  gform.addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(gform));
    if (!String(f.name).trim()) return showError($('#g-error'), 'กรุณาใส่ชื่อเป้าหมาย');
    if (!(Number(f.target) > 0)) return showError($('#g-error'), 'กรุณาใส่จำนวนเงินเป้าหมาย');
    if (f.year && Number(f.year) > 0 && Number(f.year) <= 80) f.year = String(thisBE() + Number(f.year));
    if (f.year && (Number(f.year) < thisBE() || Number(f.year) > thisBE() + 80)) return showError($('#g-error'), `ปีเป้าหมายต้องอยู่ระหว่าง ${thisBE()}–${thisBE() + 80} (พ.ศ.) หรือใส่จำนวนปี เช่น 20`);
    const row = { id: editing || Date.now().toString(36), name: String(f.name).trim(), target: Number(f.target), year: f.year ? Number(f.year) : '', rate: f.rate === '' ? '' : Number(f.rate), monthly: f.monthly === '' ? '' : Number(f.monthly) };
    const next = editing ? state.goals.map((g) => (g.id === editing ? row : g)) : [...state.goals, row];
    const btn = $('#g-submit');
    btn.disabled = true; btn.textContent = 'กำลังบันทึก…';
    try {
      state.goalId = row.id;
      await saveGoals(next, editing ? `แก้ไขเป้าหมาย ${row.name} แล้ว` : `ตั้งเป้าหมาย ${row.name} แล้ว`);
      gdialog.close();
    } catch (ex) {
      showError($('#g-error'), ex.message);
    } finally {
      btn.disabled = false; btn.textContent = 'บันทึกเป้าหมาย';
    }
  });
  $('#g-delete').addEventListener('click', async () => {
    const b = $('#g-delete');
    if (b.textContent !== 'ยืนยันลบ') { b.textContent = 'ยืนยันลบ'; return; }
    b.disabled = true;
    try {
      const g = state.goals.find((x) => x.id === editing);
      state.goalId = null;
      await saveGoals(state.goals.filter((x) => x.id !== editing), `ลบเป้าหมาย ${g?.name || ''} แล้ว`);
      gdialog.close();
    } catch (ex) {
      showError($('#g-error'), ex.message);
    } finally { b.disabled = false; }
  });
  $('#g-close').addEventListener('click', () => gdialog.close());
  gdialog.addEventListener('mousedown', (e) => { if (e.target === gdialog) gdialog.close(); });
  $('#goal-add').addEventListener('click', () => openGoal(null));
  $('#goal-first').addEventListener('click', () => openGoal(null));
  $('#goal-edit').addEventListener('click', () => openGoal(goal()));
  $('#goal-tabs').addEventListener('click', (e) => {
    const b = e.target.closest('[data-goal]');
    if (!b) return;
    state.goalId = b.dataset.goal;
    renderGoal();
    if (state.histReady) { state.series = buildSeries(); renderHistory(); }
  });
  document.querySelector('.gr-range').addEventListener('click', (e) => {
    const b = e.target.closest('[data-range]');
    if (!b) return;
    state.range = b.dataset.range;
    document.querySelectorAll('.gr-range button').forEach((x) => x.setAttribute('aria-selected', String(x === b)));
    renderHistory();
  });

  let toastTimer;
  function toast(msg) {
    const el = $('#inv-toast');
    el.textContent = msg; el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { el.hidden = true; }, 3500);
  }

  // charts are drawn to the card's width: redraw when it changes
  let rw;
  window.addEventListener('resize', () => { clearTimeout(rw); rw = setTimeout(() => { renderGoal(); renderHistory(); }, 150); });

  // ---------- start ----------
  async function start() {
    try {
      const [t, d, s] = await Promise.all([
        api({ action: 'list', sheet: 'trades' }),
        api({ action: 'list', sheet: 'dividends' }).catch(() => ({ rows: [] })),
        api({ action: 'getSettings' }),
      ]);
      state.trades = t.rows; state.recs = d.rows;
      state.goals = Array.isArray(s.settings?.goals) ? s.settings.goals : [];
      renderGoal(); renderHistory();
      await loadQuotes();
      renderGoal(); renderHistory();
      $('#gr-updated').textContent = `ราคา ณ ${new Date().toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit' })}`;
      await loadHistory();
      state.histReady = true;
      state.series = buildSeries();
      if (!state.series) $('#hist-chart').innerHTML = '<p class="muted small gr-loading">ยังไม่มีรายการซื้อขาย บันทึกที่หน้าการลงทุนก่อน</p>';
      renderHistory();
    } catch (ex) {
      showError($('#gr-error'), ex.message);
    }
  }
  start();
})();
