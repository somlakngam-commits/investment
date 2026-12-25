// Shared by the debts page and the refinance page: reading debts from the Sheet, interest by period (fixed or MLR-linked),
// replaying payments, projecting the payoff, and the line chart. Loaded before the page's own script.
window.DebtCore = (() => {
  // MLR of every bank: filled by fetchMlr(); pages share this object as their own state
  const state = { mlr: new Map(), banks: [], mlrError: '' };
  const API = window.APP_CONFIG && window.APP_CONFIG.sheetApi;
  const $ = (s) => document.querySelector(s);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const num = (v, d = 2) => (v == null || !isFinite(v) ? '–' : Number(v).toLocaleString('th-TH', { minimumFractionDigits: d, maximumFractionDigits: d }));
  const money = (v, d = 2) => (v == null || !isFinite(v) ? '–' : `${v < 0 ? '−' : ''}฿${num(Math.abs(v), d)}`);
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
  // full Buddhist year, for lists whose dates run decades ahead (rate periods), where "08" would read as 2508
  const dayMonthFull = (ms) => { const d = new Date(ms); return `${d.getDate()} ${TH_MONTHS[d.getMonth()]} ${d.getFullYear() + 543}`; };
  const addMonths = (ms, n) => { const d = new Date(ms); d.setMonth(d.getMonth() + n); return d.getTime(); };
  const span = (n) => { const y = Math.floor(n / 12), m = n % 12; return [y ? `${y} ปี` : '', m ? `${m} เดือน` : ''].filter(Boolean).join(' ') || 'ไม่ถึงเดือน'; };
  const showError = (el, msg) => { el.textContent = msg; el.hidden = !msg; };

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

  // ---------- storage: Debts and DebtPayments tabs ----------
  const fromDebtRow = (r) => ({
    id: r.id, name: r.name, type: r.type, method: r.method, rate: r.rate ?? '', installment: r.installment ?? '',
    balance: Number(r.balance) || 0, start: r.start_date, due: r.due_day ?? '', created: r.created_at, pays: [],
    plan: r.method === 'reducing' ? parsePlan(r.rate_plan) : null,
  });
  const toDebtRow = (l) => ({ name: l.name, type: l.type, method: l.method, rate: l.rate, installment: l.installment, balance: l.balance, start_date: l.start, due_day: l.due, rate_plan: l.plan || '' });
  function parsePlan(v) {
    if (!v) return null;
    try { const p = typeof v === 'string' ? JSON.parse(v) : v; return p && p.from && Array.isArray(p.periods) && p.periods.length ? p : null; } catch { return null; }
  }
  const fromPayRow = (r) => ({ id: r.id, date: r.date, amount: Number(r.amount) || 0, extra: r.kind === 'extra', note: r.note || '' });
  const toPayRow = (loanId, p) => ({ debt_id: loanId, date: p.date, amount: p.amount, kind: p.extra ? 'extra' : 'regular', note: p.note });

  async function loadAll() {
    const [d, p] = await Promise.all([api({ action: 'list', sheet: 'debts' }), api({ action: 'list', sheet: 'debt_payments' })]);
    const loans = d.rows.map(fromDebtRow).sort((a, b) => String(a.created || '').localeCompare(String(b.created || '')));
    const byId = new Map(loans.map((l) => [l.id, l]));
    for (const r of p.rows) byId.get(r.debt_id)?.pays.push(fromPayRow(r));
    return loans;
  }

  // ---------- the math ----------
  const byDate = (a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : String(a.id).localeCompare(String(b.id)));

  // ---------- interest: one rate, or periods counted from the contract start (fixed, or the bank's MLR ± a margin) ----------
  const isoOf = (ms) => new Date(ms).toLocaleDateString('en-CA');
  const periodEnd = (plan, k) => isoOf(addMonths(isoMs(plan.from), plan.periods[k].until * 12)); // first day after period k
  function mlrAt(bank, iso) {
    const pts = state.mlr.get(bank);
    if (!pts?.length) return null;
    let v = pts[0].mlr;
    for (const p of pts) { if (p.date <= iso) v = p.mlr; else break; }
    return v;
  }
  function periodIndex(plan, iso) {
    for (let k = 0; k < plan.periods.length; k++) if (iso < periodEnd(plan, k)) return k;
    return plan.periods.length - 1; // past the last period: keep its rule until the user adds the next one
  }
  function rateAt(loan, iso) {
    if (loan.method !== 'reducing') return 0;
    const plan = loan.plan;
    if (!plan) return Number(loan.rate) || 0;
    const p = plan.periods[periodIndex(plan, iso)];
    if (p.kind === 'fixed') return p.value;
    const m = mlrAt(plan.bank, iso);
    return m == null ? Number(loan.rate) || 0 : Math.max(0, m + p.value);
  }
  const rateNow = (loan) => rateAt(loan, today());
  // days between a and b where the rate can change: period ends, and the bank's MLR changes
  function rateBreaks(loan, a, b) {
    const plan = loan.plan;
    if (!plan) return [];
    const out = plan.periods.map((_, k) => periodEnd(plan, k));
    if (plan.periods.some((p) => p.kind === 'mlr')) for (const p of state.mlr.get(plan.bank) || []) out.push(p.date);
    return [...new Set(out)].filter((d) => d > a && d < b).sort();
  }
  /** Interest on bal from day a to day b: rate × days / 365, piece by piece where the rate changes. */
  function accrue(loan, bal, a, b) {
    if (!(b > a) || loan.method !== 'reducing') return 0;
    let sum = 0, from = a;
    for (const d of [...rateBreaks(loan, a, b), b]) {
      sum += bal * (rateAt(loan, from) / 100) * ((isoMs(d) - isoMs(from)) / DAY) / 365;
      from = d;
    }
    return sum;
  }
  const signed = (v) => `${v < 0 ? '−' : '+'} ${num(Math.abs(v), 2)}%`;
  /** "MLR กสิกรไทย 6.52% − 3.70%" or "คงที่" for one period */
  const ruleText = (plan, p, iso) => (p.kind === 'fixed' ? 'คงที่'
    : `MLR ${plan.bank}${mlrAt(plan.bank, iso) != null ? ` ${num(mlrAt(plan.bank, iso), 2)}%` : ''} ${signed(p.value)}`);

  /**
   * Replays the payments in date order.
   * Reducing balance: interest builds up daily on what is owed (rate × days / 365); each payment pays that interest first,
   * the rest comes off the principal. Flat / no interest: every baht paid comes off what is owed.
   */
  function replay(loan, pays = loan.pays, { skipExtra = false } = {}) {
    let bal = Number(loan.balance) || 0, last = loan.start, interestPaid = 0, principalPaid = 0, paid = 0, extraPaid = 0, owedInterest = 0;
    const rows = [];
    for (const p of [...pays].sort(byDate)) {
      if (skipExtra && p.extra) continue;
      owedInterest += accrue(loan, bal, last, p.date);
      if (p.date > last) last = p.date;
      const toInterest = Math.min(p.amount, owedInterest);
      owedInterest -= toInterest;
      const toPrincipal = Math.min(p.amount - toInterest, bal);
      bal -= toPrincipal;
      interestPaid += toInterest; principalPaid += toPrincipal; paid += p.amount;
      if (p.extra) extraPaid += p.amount;
      rows.push({ ...p, interest: toInterest, principal: toPrincipal, bal, over: p.amount - toInterest - toPrincipal });
    }
    return { rows, bal: Math.max(0, bal), interestPaid, principalPaid, paid, extraPaid, last };
  }

  const ym = (iso) => iso.slice(0, 7);
  const paidThisMonth = (loan) => loan.pays.some((p) => !p.extra && ym(p.date) === ym(today()));

  /**
   * The installment due on a day: the rate period's own installment when the plan gives one
   * (banks step it up when the rate changes, e.g. 13,700 → 17,000 → 24,300), else the loan's installment.
   */
  function installmentAt(loan, iso) {
    const p = loan.plan?.periods?.[periodIndex(loan.plan, iso)];
    return Number(p?.pay) > 0 ? Number(p.pay) : Number(loan.installment) || 0;
  }
  const installmentNow = (loan) => installmentAt(loan, today());
  /** The day the n-th coming installment is due: the loan's due day in that month (the 1st when none is set). */
  function dueDate(loan, firstMs, n) {
    const m = new Date(addMonths(firstMs, n)), last = new Date(m.getFullYear(), m.getMonth() + 1, 0).getDate();
    return new Date(m.getFullYear(), m.getMonth(), Math.min(Number(loan.due) || 1, last)).getTime();
  }

  /**
   * From what is owed now, paying the installment every month: how many months until it is paid off, and the interest on the way.
   * Months are counted from the next installment (this month's, unless it has been paid already). Each month uses the rate and
   * the installment of the rate period its due day falls in.
   */
  function project(loan, bal, { paidNow = paidThisMonth(loan), extra = null } = {}) {
    const first = addMonths(isoMs(`${ym(today())}-01`), paidNow ? 1 : 0);
    if (bal <= 0.005) return { months: 0, interest: 0, end: null, points: [], done: true };
    if (!(installmentNow(loan) > 0)) return null;
    let b = bal, interest = 0, n = 0, extraPaid = 0;
    const points = [[Date.now(), b]];
    while (b > 0.005 && n < 600) {
      const t = dueDate(loan, first, n), iso = isoOf(t);
      const P = installmentAt(loan, iso);
      const int = b * rateAt(loan, iso) / 1200; // future MLR: assumed to stay at today's
      const add = extra ? extra(n) : 0; // what-if: an extra payment on top of this month's installment
      if (P + add <= int) return { never: true };
      interest += int;
      const pay = Math.min(P + add, b + int);
      extraPaid += Math.max(0, pay - P);
      b = Math.max(0, b + int - pay);
      points.push([t, b]);
      n++;
    }
    return { months: n, interest, end: points.at(-1)[0], points, extraPaid };
  }

  /** What the extra payments made so far did: months sooner, interest saved. */
  function extraEffect(loan) {
    const with_ = replay(loan), without = replay(loan, loan.pays, { skipExtra: true });
    if (!with_.extraPaid) return null;
    const a = project(loan, with_.bal), b = project(loan, without.bal);
    if (!a || !b || a.never || b.never) return { extra: with_.extraPaid };
    return {
      extra: with_.extraPaid,
      sooner: b.months - a.months,
      saved: (without.interestPaid + b.interest) - (with_.interestPaid + a.interest),
    };
  }

  function loanView(loan) {
    const rp = replay(loan);
    const pr = project(loan, rp.bal);
    const start = Number(loan.balance) || 0;
    return { loan, rp, pr, start, share: start ? Math.min(1, (start - rp.bal) / start) : 0, done: rp.bal <= 0.005 };
  }

  // ---------- chart ----------
  function niceTicks(min, max, n = 4) {
    if (max === min) { max = min + 1; }
    const raw = (max - min) / n, mag = 10 ** Math.floor(Math.log10(raw));
    const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw);
    const lo = Math.floor(min / step) * step, out = [];
    for (let v = lo; ; v += step) { out.push(+v.toFixed(6)); if (v >= max - step * 1e-6) break; }
    return out;
  }
  function lineChart(el, { series, xLabel, height = 240, yMin }) {
    const W = Math.max(el.clientWidth, 280), H = height, pad = { l: 56, r: 12, t: 14, b: 26 };
    const all = series.flatMap((s) => s.points);
    if (all.length < 2) { el.innerHTML = '<p class="muted small gr-loading">บันทึกการจ่ายแล้วกราฟจะแสดงที่นี่</p>'; return; }
    const xs = all.map((p) => p[0]);
    const x0 = Math.min(...xs), x1 = Math.max(...xs);
    const ticks = niceTicks(yMin ?? Math.min(...all.map((p) => p[1])), Math.max(...all.map((p) => p[1])));
    const y0 = ticks[0], y1 = ticks[ticks.length - 1];
    const X = (v) => pad.l + ((v - x0) / (x1 - x0 || 1)) * (W - pad.l - pad.r);
    const Y = (v) => pad.t + (1 - (v - y0) / (y1 - y0 || 1)) * (H - pad.t - pad.b);
    // a balance stays put between payments: draw it as steps
    const path = (pts, step) => pts.map((p, i) => (i && step ? `H${X(p[0]).toFixed(1)}V${Y(p[1]).toFixed(1)}` : `${i ? 'L' : 'M'}${X(p[0]).toFixed(1)},${Y(p[1]).toFixed(1)}`)).join('');
    const xt = W < 520 ? 2 : 4;
    const xticks = Array.from({ length: xt + 1 }, (_, i) => x0 + ((x1 - x0) * i) / xt).filter((t, i, a) => i === 0 || xLabel(t) !== xLabel(a[i - 1]));
    el.innerHTML = `<svg viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="${esc(series.map((s) => s.name).join(', '))}">
      <g class="grid">${ticks.map((t) => `<line x1="${pad.l}" x2="${W - pad.r}" y1="${Y(t)}" y2="${Y(t)}"/><text x="${pad.l - 8}" y="${Y(t) + 4}" text-anchor="end">${compact(t)}</text>`).join('')}</g>
      <g class="xaxis">${xticks.map((t, i) => `<text x="${X(t)}" y="${H - 6}" text-anchor="${i === 0 ? 'start' : i === xticks.length - 1 ? 'end' : 'middle'}">${xLabel(t)}</text>`).join('')}</g>
      ${series.map((s) => `${s.area ? `<path class="area" d="${path(s.points, s.step ?? !s.dash)}L${X(s.points.at(-1)[0])},${Y(y0)}L${X(s.points[0][0])},${Y(y0)}Z" style="fill:${s.color}"/>` : ''}
        <path class="line${s.dash ? ' dash' : ''}" d="${path(s.points, s.step ?? !s.dash)}" style="stroke:${s.color}"/>`).join('')}
      ${series.filter((s) => s.endDot).map((s) => `<circle class="dot" cx="${X(s.points.at(-1)[0])}" cy="${Y(s.points.at(-1)[1])}" r="5" style="fill:${s.color}"/>`).join('')}
      <g class="hover" hidden><line class="cross" y1="${pad.t}" y2="${H - pad.b}"/><circle r="5"/></g>
      <rect class="hit" x="${pad.l}" y="${pad.t}" width="${W - pad.l - pad.r}" height="${H - pad.t - pad.b}"/>
    </svg><div class="gr-tip" hidden></div>`;
    const svg = el.querySelector('svg'), hover = svg.querySelector('.hover'), tip = el.querySelector('.gr-tip');
    // one point per x, taken from whichever line covers it
    const pts = series.flatMap((s, si) => s.points.map((p) => ({ p, s }))).sort((a, b) => a.p[0] - b.p[0]);
    const move = (e) => {
      const r = svg.getBoundingClientRect();
      const t = x0 + ((((e.clientX - r.left) / r.width) * W - pad.l) / (W - pad.l - pad.r)) * (x1 - x0);
      const near = pts.reduce((a, q) => (Math.abs(q.p[0] - t) < Math.abs(a.p[0] - t) ? q : a), pts[0]);
      const xAt = X(near.p[0]);
      hover.hidden = false; tip.hidden = false;
      const c = hover.querySelector('circle'), cross = hover.querySelector('.cross');
      cross.setAttribute('x1', xAt); cross.setAttribute('x2', xAt);
      c.setAttribute('cx', xAt); c.setAttribute('cy', Y(near.p[1])); c.style.fill = near.s.color;
      tip.innerHTML = `<b>${xLabel(near.p[0], true)}</b><span><i style="background:${near.s.color}"></i>${esc(near.s.name)} <b>${money(near.p[1], 0)}</b></span>`;
      tip.style.left = `${Math.min(Math.max((xAt / W) * r.width, 90), r.width - 90)}px`;
    };
    svg.addEventListener('pointermove', move);
    svg.addEventListener('pointerdown', move);
    svg.addEventListener('pointerleave', () => { hover.hidden = true; tip.hidden = true; });
  }
  const legend = (el, items) => { el.innerHTML = items.map((s) => `<li><i class="${s.dash ? 'dash' : ''}" style="--c:${s.color}"></i>${esc(s.name)}</li>`).join(''); };

  const DEL_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>';

  /** Every bank's MLR history (Bank of Thailand, cached in the sheet); a failure only matters for MLR-linked periods. */
  async function fetchMlr() {
    try {
      const r = await api({ action: 'mlr' });
      const map = new Map();
      for (const p of r.points) {
        if (p.mlr === '' || p.mlr == null) continue;
        (map.get(p.bank) || map.set(p.bank, []).get(p.bank)).push({ date: p.date, mlr: Number(p.mlr) });
      }
      for (const pts of map.values()) pts.sort((a, b) => a.date.localeCompare(b.date));
      state.mlr = map;
      state.banks = [...map].map(([bank, pts]) => ({ bank, mlr: pts.at(-1).mlr, since: pts.at(-1).date })).filter((b) => b.mlr > 0);
      state.mlrError = '';
    } catch (ex) {
      state.mlrError = ex.message;
    }
  }

  return { state, dayMonthFull, installmentAt, installmentNow, dueDate, API, $, esc, num, money, compact, TH_MONTHS, today, DAY, isoMs, monthYear, dayMonth, addMonths, span, showError, api, fromDebtRow, toDebtRow, parsePlan, fromPayRow, toPayRow, loadAll, byDate, isoOf, periodEnd, mlrAt, periodIndex, rateAt, rateNow, rateBreaks, accrue, signed, ruleText, replay, ym, paidThisMonth, project, extraEffect, loanView, niceTicks, lineChart, legend, DEL_ICON, fetchMlr };
})();
