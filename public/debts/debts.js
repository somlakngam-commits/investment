// Debts page: what is left on the house loan, house insurance, car loan…
// The user records each payment (the regular installment, or an extra "โปะ"); balances, interest and the payoff date follow.
// Stored in the Sheet: tab Debts (one row per debt) and tab DebtPayments (one row per payment).
(() => {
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
  const addMonths = (ms, n) => { const d = new Date(ms); d.setMonth(d.getMonth() + n); return d.getTime(); };
  const span = (n) => { const y = Math.floor(n / 12), m = n % 12; return [y ? `${y} ปี` : '', m ? `${m} เดือน` : ''].filter(Boolean).join(' ') || 'ไม่ถึงเดือน'; };
  const showError = (el, msg) => { el.textContent = msg; el.hidden = !msg; };

  const KINDS = {
    house: { label: 'บ้าน', name: 'สินเชื่อบ้าน', method: 'reducing' },
    insurance: { label: 'ประกันบ้าน', name: 'ประกันบ้าน', method: 'none' },
    car: { label: 'รถ', name: 'สินเชื่อรถ', method: 'flat' },
    other: { label: 'อื่นๆ', name: '', method: 'none' },
  };
  const METHOD = { reducing: 'ลดต้นลดดอก', flat: 'ดอกเบี้ยคงที่', none: 'ไม่มีดอกเบี้ย' };

  const state = { loans: [], sel: null, year: null, mlr: new Map(), banks: [], mlrError: '', order: [] };
  // card order the user dragged into place: kept in Settings (all devices) and in this browser for a quick first paint
  const ORDER_KEY = 'stockboard.debtOrder.v1';
  try { state.order = JSON.parse(localStorage.getItem(ORDER_KEY) || '[]'); } catch { state.order = []; }
  function sortByOrder(loans) {
    const at = new Map(state.order.map((id, k) => [id, k]));
    return loans.slice().sort((a, b) => (at.get(a.id) ?? 1e9) - (at.get(b.id) ?? 1e9)
      || String(a.created || '').localeCompare(String(b.created || '')));
  }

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
   * From what is owed now, paying the installment every month: how many months until it is paid off, and the interest on the way.
   * Months are counted from the next installment (this month's, unless it has been paid already).
   */
  function project(loan, bal, { paidNow = paidThisMonth(loan), extra = null } = {}) {
    const P = Number(loan.installment) || 0;
    const first = addMonths(isoMs(`${ym(today())}-01`), paidNow ? 1 : 0);
    if (bal <= 0.005) return { months: 0, interest: 0, end: null, points: [], done: true };
    if (!(P > 0)) return null;
    let b = bal, interest = 0, n = 0, extraPaid = 0;
    const points = [[Date.now(), b]];
    while (b > 0.005 && n < 600) {
      const int = b * rateAt(loan, isoOf(addMonths(first, n))) / 1200; // future MLR: assumed to stay at today's
      const add = extra ? extra(n) : 0; // what-if: an extra payment on top of this month's installment
      if (P + add <= int) return { never: true };
      interest += int;
      const pay = Math.min(P + add, b + int);
      extraPaid += Math.max(0, pay - P);
      b = Math.max(0, b + int - pay);
      points.push([addMonths(first, n), b]);
      n++;
    }
    return { months: n, interest, end: addMonths(first, n - 1), points, extraPaid };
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

  // ---------- small UI helpers ----------
  const ICONS = {
    house: '<path d="M4 11l8-6 8 6M6 10v10h12V10M10 20v-5h4v5"/>',
    insurance: '<path d="M12 3l7 3v5c0 4.5-3 8-7 10-4-2-7-5.5-7-10V6l7-3z"/><path d="M9 12l2 2 4-4"/>',
    car: '<path d="M5 16V12l2-5h10l2 5v4M5 16h14M5 16v2M19 16v2"/><circle cx="8" cy="13.5" r="0.8"/><circle cx="16" cy="13.5" r="0.8"/>',
    other: '<rect x="3.5" y="6" width="17" height="12" rx="2"/><path d="M3.5 10h17M7 14.5h4"/>',
  };
  const icon = (kind) => `<svg viewBox="0 0 24 24" aria-hidden="true">${ICONS[kind] || ICONS.other}</svg>`;
  document.querySelectorAll('.db-ico[data-kind]').forEach((el) => { el.innerHTML = icon(el.dataset.kind); });

  function dueText(loan) {
    if (paidThisMonth(loan)) return { cls: 'ok', text: 'เดือนนี้จ่ายแล้ว' };
    const d = Number(loan.due);
    if (!d) return { cls: 'wait', text: 'เดือนนี้ยังไม่ได้บันทึก' };
    const t = new Date(isoMs(today()));
    const last = new Date(t.getFullYear(), t.getMonth() + 1, 0).getDate();
    const due = new Date(t.getFullYear(), t.getMonth(), Math.min(d, last));
    const left = Math.round((due - t) / DAY);
    if (left < 0) return { cls: 'late', text: `เลยกำหนด ${-left} วัน (วันที่ ${d})` };
    if (left === 0) return { cls: 'soon', text: 'ครบกำหนดวันนี้' };
    return { cls: left <= 5 ? 'soon' : 'wait', text: `ครบกำหนดอีก ${left} วัน (วันที่ ${d})` };
  }
  const endText = (v) => (v.done ? 'ปิดหนี้แล้ว' : !v.pr ? 'ใส่ค่างวดเพื่อคำนวณ' : v.pr.never ? 'ค่างวดไม่พอจ่ายดอกเบี้ย' : `ปิดได้ประมาณ ${monthYear(v.pr.end)}`);

  // ---------- render ----------
  function render() {
    const has = state.loans.length > 0;
    $('#db-loading').hidden = true;
    $('#db-empty').hidden = has;
    $('#db-sum').hidden = !has;
    $('#db-list-wrap').hidden = !has;
    $('#db-detail').hidden = !has;
    if (!has) return;
    const views = sortByOrder(state.loans).map(loanView);
    const many = views.length > 1;
    if (!views.some((v) => v.loan.id === state.sel)) state.sel = views[0].loan.id;

    // summary
    const left = views.reduce((s, v) => s + v.rp.bal, 0), start = views.reduce((s, v) => s + v.start, 0);
    const share = start ? Math.min(1, (start - left) / start) : 0;
    $('#s-left').textContent = money(left, 0);
    $('#s-start').textContent = money(start, 0);
    $('#s-fill').style.width = `${share * 100}%`;
    $('#s-bar').setAttribute('aria-valuenow', String(Math.round(share * 100)));
    $('#s-pct').textContent = `ลดลงแล้ว ${num(share * 100, 1)}%`;
    $('#s-paid').textContent = `เงินต้นที่ลดไป ${money(start - left, 0)}`;
    const active = views.filter((v) => !v.done);
    $('#s-monthly').textContent = money(active.reduce((s, v) => s + (Number(v.loan.installment) || 0), 0), 0);
    const y = String(new Date().getFullYear());
    const yearPays = state.loans.flatMap((l) => l.pays).filter((p) => p.date.startsWith(y));
    $('#s-year-label').textContent = `จ่ายปี ${Number(y) + 543}`;
    $('#s-year').textContent = money(yearPays.reduce((s, p) => s + p.amount, 0), 0);
    const yExtra = yearPays.filter((p) => p.extra).reduce((s, p) => s + p.amount, 0);
    $('#s-year-sub').textContent = yExtra ? `รวมโปะ ${money(yExtra, 0)}` : '';
    const unpaid = active.filter((v) => !paidThisMonth(v.loan));
    $('#s-month').textContent = unpaid.length ? `ยังไม่จ่าย ${unpaid.length} รายการ` : 'จ่ายครบแล้ว';
    $('#s-month').className = unpaid.length ? 'warn' : 'up';
    $('#s-month-sub').textContent = unpaid.map((v) => v.loan.name).join(', ');

    // cards
    $('#db-loans').innerHTML = views.map((v) => {
      const l = v.loan, due = v.done ? { cls: 'ok', text: 'ปิดหนี้แล้ว' } : dueText(l);
      return `<li data-id="${esc(l.id)}">
        <article class="db-loan${l.id === state.sel ? ' sel' : ''}${v.done ? ' done' : ''}">
          <button type="button" class="db-loan-main" data-sel="${esc(l.id)}" aria-pressed="${l.id === state.sel}">
            <span class="db-loan-top"><span class="db-ico">${icon(l.type)}</span><span class="db-loan-name"><b>${esc(l.name)}</b><small>${esc(KINDS[l.type]?.label || '')} · ${METHOD[l.method]}${rateNow(l) ? ` ${num(rateNow(l), 2)}%` : ''}</small></span></span>
            <span class="db-loan-left"><b>${money(v.rp.bal, 0)}</b><small>คงเหลือ จาก ${money(v.start, 0)}</small></span>
            <span class="gr-bar"><i style="width:${v.share * 100}%"></i></span>
            <span class="db-loan-foot"><span>${endText(v)}</span>${l.installment ? `<span>งวดละ ${money(Number(l.installment), 0)}</span>` : ''}</span>
          </button>
          ${many ? `<button type="button" class="db-grip" data-grip="${esc(l.id)}" title="ลากเพื่อย้ายตำแหน่ง (หรือกดลูกศรซ้าย/ขวา)" aria-label="ย้ายตำแหน่ง ${esc(l.name)}"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="9" cy="6" r="1.6"/><circle cx="15" cy="6" r="1.6"/><circle cx="9" cy="12" r="1.6"/><circle cx="15" cy="12" r="1.6"/><circle cx="9" cy="18" r="1.6"/><circle cx="15" cy="18" r="1.6"/></svg></button>` : ''}
          <div class="db-loan-acts">
            <span class="db-due ${due.cls}">${esc(due.text)}</span>
            ${v.done ? '' : `<button type="button" class="inv-cancel inv-pill" data-pay="${esc(l.id)}">บันทึกจ่าย</button>`}
          </div>
        </article>
      </li>`;
    }).join('');

    renderDetail(views.find((v) => v.loan.id === state.sel));
  }

  /** One line per period: its dates, its rule and the rate it gives (today's MLR for periods still to come). */
  function renderRates(l) {
    const el = $('#d-rates'), plan = l.plan;
    el.hidden = !plan;
    if (!plan) return;
    const t = today(), cur = periodIndex(plan, t);
    el.innerHTML = plan.periods.map((p, k) => {
      const a = k ? periodEnd(plan, k - 1) : plan.from, b = isoOf(isoMs(periodEnd(plan, k)) - DAY);
      const fromY = k ? plan.periods[k - 1].until + 1 : 1;
      const at = t < a ? a : t > b ? b : t;
      const r = p.kind === 'fixed' ? p.value : rateAt(l, at);
      const state2 = t > b ? 'past' : k === cur ? 'now' : 'next';
      return `<li class="${state2}"><span class="db-rl-years">ปีที่ ${fromY === p.until ? fromY : `${fromY}–${p.until}`}</span>
        <span class="db-rl-when">${dayMonth(isoMs(a))} – ${dayMonth(isoMs(b))}</span>
        <span class="db-rl-rule">${esc(ruleText(plan, p, at))}</span>
        <b>${num(r, 2)}%</b>${state2 === 'now' ? '<span class="db-rl-tag">ตอนนี้</span>' : ''}</li>`;
    }).join('') + (t >= periodEnd(plan, plan.periods.length - 1) ? '' : `<li class="db-rl-after">หลังปีที่ ${plan.periods.at(-1).until} คิดตามช่วงสุดท้ายไปก่อน จนกว่าจะเพิ่มช่วงใหม่</li>`)
      + (state.mlrError && plan.periods.some((p) => p.kind === 'mlr') ? `<li class="db-rl-after">โหลด MLR ไม่สำเร็จ ใช้อัตราล่าสุดที่บันทึกไว้ (${num(Number(l.rate) || 0, 2)}%)</li>` : '');
  }

  function renderDetail(v) {
    const l = v.loan, flat = l.method !== 'reducing';
    $('#d-ico').innerHTML = icon(l.type);
    $('#d-name').textContent = l.name;
    renderRates(l);
    $('#d-meta').textContent = [KINDS[l.type]?.label, METHOD[l.method] + (rateNow(l) ? ` ${num(rateNow(l), 2)}% ต่อปี${l.plan ? ' ตอนนี้' : ''}` : ''), l.installment ? `ค่างวด ${money(Number(l.installment), 0)}` : '', `เริ่มบันทึก ${dayMonth(isoMs(l.start))}`].filter(Boolean).join(' · ');
    $('#d-pay').hidden = v.done;

    $('#ds-left-label').textContent = flat ? 'ยอดคงเหลือ' : 'เงินต้นคงเหลือ';
    $('#ds-left').textContent = money(v.rp.bal);
    $('#ds-left-sub').textContent = l.method === 'flat' ? 'ตามสัญญา รวมดอกเบี้ยแล้ว' : `จาก ${money(v.start, 0)}`;
    $('#ds-paid').textContent = money(v.rp.paid);
    $('#ds-paid-sub').textContent = l.method === 'reducing' ? `เงินต้น ${money(v.rp.principalPaid, 0)} · ดอกเบี้ย ${money(v.rp.interestPaid, 0)}` : `${v.rp.rows.length} ครั้ง`;
    $('#ds-extra').textContent = money(v.rp.extraPaid, 0);
    $('#ds-extra-sub').textContent = `${v.rp.rows.filter((r) => r.extra).length} ครั้ง`;
    $('#ds-end').textContent = v.done ? 'ปิดแล้ว' : !v.pr ? '–' : v.pr.never ? 'ไม่ได้' : monthYear(v.pr.end);
    $('#ds-end-sub').textContent = v.done ? '' : !v.pr ? 'ใส่ค่างวดที่ปุ่มแก้ไข' : v.pr.never ? 'ค่างวดน้อยกว่าดอกเบี้ย' : `อีก ${span(v.pr.months)}${l.method === 'reducing' && v.pr.interest ? ` · ดอกเบี้ยอีก ~${money(v.pr.interest, 0)}` : ''}`;

    // what the extra payments did
    const fx = extraEffect(l);
    const eff = $('#d-effect');
    eff.hidden = !fx;
    if (fx) {
      const bits = [];
      if (fx.sooner > 0) bits.push(`ปิดเร็วขึ้น <b>${span(fx.sooner)}</b>`);
      if (fx.saved > 0.5) bits.push(`ประหยัดดอกเบี้ย <b>${money(fx.saved, 0)}</b>`);
      eff.innerHTML = `โปะไปแล้ว <b>${money(fx.extra, 0)}</b>${bits.length ? ` ทำให้${bits.join(' และ ')}` : ''}${l.method === 'flat' ? '<small>สัญญาเช่าซื้อแบบดอกเบี้ยคงที่ ส่วนลดดอกเบี้ยเมื่อปิดก่อนกำหนดขึ้นกับสัญญา</small>' : ''}`;
    }
    $('#d-whatif').hidden = v.done || !v.pr || v.pr.never;

    // balance chart: what happened, then what is ahead at the current installment
    const actual = [[isoMs(l.start), Number(l.balance) || 0], ...v.rp.rows.map((r) => [isoMs(r.date), r.bal])];
    const series = [{ name: 'คงเหลือ', color: 'var(--accent)', points: actual, area: true, endDot: !v.done }];
    if (v.pr && !v.pr.never && v.pr.points.length > 1) series.push({ name: 'คาดการณ์', color: 'var(--flat)', points: [actual.at(-1), ...v.pr.points.slice(1)], dash: true });
    detailChart = { series, actual };
    whatIf();

    // payments, by year
    const years = [...new Set(v.rp.rows.map((r) => r.date.slice(0, 4)))].sort().reverse();
    if (!years.includes(state.year)) state.year = years[0] || null;
    $('#d-years').innerHTML = years.length > 1 ? years.map((y) => {
      const sum = v.rp.rows.filter((r) => r.date.startsWith(y)).reduce((s, r) => s + r.amount, 0);
      return `<button type="button" role="tab" data-year="${y}" aria-selected="${y === state.year}"><span>${Number(y) + 543}</span><small>${compact(sum)}</small></button>`;
    }).join('') : '';
    const rows = v.rp.rows.filter((r) => r.date.startsWith(state.year || '')).reverse();
    $('#d-norows').hidden = rows.length > 0;
    document.querySelector('.db-table').hidden = !rows.length;
    document.querySelector('.db-table').classList.toggle('no-int', l.method !== 'reducing');
    $('#d-rows').innerHTML = rows.map((r) => `<tr class="${r.extra ? 'extra' : ''}">
      <td><div class="db-when"><span class="db-date">${dayMonth(isoMs(r.date))}</span>${r.extra ? '<span class="db-tag">โปะ</span>' : ''}${r.note ? `<small class="muted">${esc(r.note)}</small>` : ''}</div></td>
      <td class="num">${money(r.amount)}</td>
      <td class="num db-int-col muted">${money(r.interest)}</td>
      <td class="num db-int-col">${money(r.principal)}</td>
      <td class="num"><b>${money(r.bal)}</b></td>
      <td class="db-row-act"><button class="inv-act" type="button" data-editpay="${esc(r.id)}" aria-label="แก้ไขรายการ ${esc(dayMonth(isoMs(r.date)))}"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 20h4L19 9l-4-4L4 16v4zM13.5 6.5l4 4" /></svg></button></td>
    </tr>`).join('');
  }

  // the balance chart, drawn with the what-if line when there is one
  let detailChart = null;
  function drawDetailChart(extraSeries) {
    if (!detailChart) return;
    const series = extraSeries ? [...detailChart.series, extraSeries] : detailChart.series;
    legend($('#d-legend'), series);
    const end = Math.max(...series.map((x) => x.points.at(-1)[0]));
    const spanDays = (end - detailChart.actual[0][0]) / DAY;
    lineChart($('#d-chart'), { series, height: 240, yMin: 0, xLabel: (t, long) => (long || spanDays < 200 ? dayMonth(t) : monthYear(t)) });
  }

  // try extra payments (once, every month or every year), without saving anything
  const WI = {
    once: { hint: 'เช่น 100000', what: 'โปะครั้งเดียว', extra: (x) => (n) => (n === 0 ? x : 0) },
    month: { hint: 'เช่น 2000', what: 'โปะเพิ่มทุกเดือน', extra: (x) => () => x },
    year: { hint: 'เช่น 20000', what: 'โปะเพิ่มปีละครั้ง', extra: (x) => (n) => (n % 12 === 0 ? x : 0) },
  };
  const wiMode = () => document.querySelector('[name=wi_mode]:checked')?.value || 'once';
  function whatIf() {
    const out = $('#wi-out');
    const l = state.loans.find((x) => x.id === state.sel);
    const mode = WI[wiMode()], x = Number($('#wi-amount').value);
    $('#wi-amount').placeholder = mode.hint;
    if (!l || !(x > 0)) { out.innerHTML = '<span class="muted">ใส่ยอดที่อยากโปะ เพื่อดูว่าจะปิดหนี้เร็วขึ้นเท่าไร และประหยัดดอกเบี้ยได้เท่าไร</span>'; drawDetailChart(); return; }
    const rp = replay(l), a = project(l, rp.bal), b = project(l, rp.bal, { extra: mode.extra(x) });
    if (!a || a.never || !b || b.never) { out.textContent = ''; drawDetailChart(); return; }
    const sooner = a.months - b.months, saved = a.interest - b.interest, reducing = l.method === 'reducing';
    const last = detailChart.actual.at(-1);
    drawDetailChart({ name: 'ถ้าโปะ', color: 'var(--up)', points: [last, ...b.points.slice(1)], dash: true });
    out.innerHTML = `
      <span class="db-wi-big"><span>ปิดหนี้</span><b>${b.months <= 1 ? 'ภายในเดือนนี้' : monthYear(b.end)}</b>${sooner > 0 ? `<em>เร็วขึ้น ${span(sooner)}</em>` : ''}</span>
      <span class="db-wi-grid">
        ${reducing ? `<span><small>ประหยัดดอกเบี้ย</small><b class="up">${money(Math.max(0, saved), 0)}</b></span>` : ''}
        <span><small>โปะรวม</small><b>${money(b.extraPaid, 0)}</b></span>
        <span><small>จากเดิม</small><b>${monthYear(a.end)}</b></span>
      </span>
      ${reducing && b.extraPaid > 0 && saved > 0 ? `<small class="muted">โปะทุก 100 บาท ลดดอกเบี้ยได้ ~${num(saved / b.extraPaid * 100, 0)} บาท · คิดจากดอกเบี้ยวันนี้ ไม่บันทึก</small>` : ''}`;
  }
  $('#wi-amount').addEventListener('input', whatIf);
  document.querySelectorAll('[name=wi_mode]').forEach((r) => r.addEventListener('change', () => { whatIf(); $('#wi-amount').focus(); }));

  // ---------- chart ----------
  function niceTicks(min, max, n = 4) {
    if (max === min) { max = min + 1; }
    const raw = (max - min) / n, mag = 10 ** Math.floor(Math.log10(raw));
    const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw);
    const lo = Math.floor(min / step) * step, out = [];
    for (let v = lo; v <= max + step * 0.5; v += step) out.push(+v.toFixed(6));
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
      ${series.map((s) => `${s.area ? `<path class="area" d="${path(s.points, !s.dash)}L${X(s.points.at(-1)[0])},${Y(y0)}L${X(s.points[0][0])},${Y(y0)}Z" style="fill:${s.color}"/>` : ''}
        <path class="line${s.dash ? ' dash' : ''}" d="${path(s.points, !s.dash)}" style="stroke:${s.color}"/>`).join('')}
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

  // ---------- debt form ----------
  const lform = $('#loan-form'), ldialog = $('#l-dialog');
  let editingLoan = null;
  for (let d = 1; d <= 31; d++) lform.due.insertAdjacentHTML('beforeend', `<option value="${d}">วันที่ ${d}</option>`);
  // interest periods being edited; kind fixed / mlr- / mlr+, value as typed (never negative)
  let periods = [];
  const defaultPeriods = () => [{ until: 1, kind: 'fixed', value: '' }, { until: 3, kind: 'mlr-', value: '' }];
  const planMode = () => lform.rate_mode.value === 'plan';
  const DEL_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>';

  function fillBanks(selected) {
    const sel = lform.plan_bank;
    const keep = selected ?? sel.value;
    if (!state.banks.length) {
      sel.innerHTML = `<option value="${esc(keep || '')}">${state.mlrError ? 'โหลดรายชื่อธนาคารไม่สำเร็จ' : 'กำลังโหลดรายชื่อธนาคาร…'}</option>`;
      return;
    }
    sel.innerHTML = '<option value="">เลือกธนาคาร</option>' + state.banks.map((b) => `<option value="${esc(b.bank)}"${b.bank === keep ? ' selected' : ''}>${esc(b.bank)} · MLR ${num(b.mlr, 2)}%</option>`).join('');
  }
  // the plan as typed; null when something needed is still missing
  function readPlan({ strict = false } = {}) {
    const plan = {
      bank: lform.plan_bank.value, from: lform.plan_from.value,
      periods: periods.map((p) => ({ until: p.until, kind: p.kind === 'fixed' ? 'fixed' : 'mlr', value: (p.kind === 'mlr-' ? -1 : 1) * Number(p.value) })),
    };
    let problem = '';
    if (!plan.from) problem = 'กรุณาเลือกวันเริ่มสัญญากู้';
    else if (periods.some((p) => p.value === '' || !(Number(p.value) >= 0))) problem = 'กรุณาใส่ตัวเลขดอกเบี้ยให้ครบทุกช่วง';
    else if (plan.periods.some((p) => p.kind === 'mlr') && !plan.bank) problem = 'กรุณาเลือกธนาคาร เพื่อใช้ค่า MLR';
    if (strict) return { plan: problem ? null : plan, problem };
    return problem ? null : plan;
  }
  function periodsNow() {
    const plan = { bank: lform.plan_bank.value, from: lform.plan_from.value || today(), periods: [] };
    let prev = 0;
    planPeriodsEl.querySelectorAll('.db-period').forEach((li, k) => {
      const p = periods[k];
      plan.periods.push({ until: p.until, kind: p.kind === 'fixed' ? 'fixed' : 'mlr', value: (p.kind === 'mlr-' ? -1 : 1) * (Number(p.value) || 0) });
      const a = prev ? periodEnd(plan, k - 1) : plan.from, b = isoOf(isoMs(periodEnd(plan, k)) - DAY);
      prev = p.until;
      const when = lform.plan_from.value ? `${dayMonth(isoMs(a))} – ${dayMonth(isoMs(b))}` : 'ใส่วันเริ่มสัญญาเพื่อดูช่วงวันที่';
      let rate = '';
      if (p.value !== '') {
        if (p.kind === 'fixed') rate = ` · <b>${num(Number(p.value), 2)}%</b>`;
        else {
          const t = today(), at = t < a ? a : t > b ? b : t, m = mlrAt(plan.bank, at);
          rate = m == null ? (plan.bank ? ' · ไม่มีข้อมูล MLR' : ' · เลือกธนาคารเพื่อคำนวณ')
            : ` · MLR ${num(m, 2)}% ${signed(plan.periods[k].value)} = <b>${num(Math.max(0, m + plan.periods[k].value), 2)}%</b>${at === t ? ' ตอนนี้' : ' ตามค่า MLR วันนี้'}`;
        }
      }
      li.querySelector('.db-period-now').innerHTML = when + rate;
    });
    const last = periods.at(-1);
    $('#l-plan-note').textContent = last ? `หลังปีที่ ${last.until} ระบบคิดตามช่วงสุดท้ายไปก่อน เพิ่มช่วงได้เมื่อรู้อัตรา · MLR ในอนาคตคิดเท่ากับวันนี้ และปรับตามจริงเมื่อธนาคารประกาศ (ข้อมูลจาก ธปท.)` : '';
    const b = state.banks.find((x) => x.bank === lform.plan_bank.value);
    $('#l-mlr-now').textContent = b ? `MLR วันนี้ ${num(b.mlr, 2)}% มีผลตั้งแต่ ${dayMonth(isoMs(b.since))}` : state.mlrError ? 'ดึงค่า MLR ไม่ได้ในตอนนี้' : '';
  }
  const planPeriodsEl = $('#l-periods');
  function renderPeriods() {
    planPeriodsEl.innerHTML = periods.map((p, k) => {
      const fromY = k ? periods[k - 1].until + 1 : 1;
      const years = [];
      for (let y = fromY; y <= fromY + 29; y++) years.push(`<option value="${y}"${y === p.until ? ' selected' : ''}>ถึงปีที่ ${y}</option>`);
      return `<li class="db-period" data-k="${k}">
        <div class="db-period-head"><b>ปีที่ ${fromY === p.until ? fromY : `${fromY}–${p.until}`}</b>
          ${periods.length > 1 ? `<button class="db-period-del" type="button" data-del="${k}" title="ลบช่วงนี้" aria-label="ลบช่วงปีที่ ${fromY}">${DEL_ICON}</button>` : ''}</div>
        <div class="db-period-fields">
          <select data-f="until" aria-label="ช่วงนี้ถึงปีที่">${years.join('')}</select>
          <select data-f="kind" aria-label="วิธีคิดดอกเบี้ยช่วงนี้">
            <option value="fixed"${p.kind === 'fixed' ? ' selected' : ''}>อัตราคงที่</option>
            <option value="mlr-"${p.kind === 'mlr-' ? ' selected' : ''}>MLR ลบ</option>
            <option value="mlr+"${p.kind === 'mlr+' ? ' selected' : ''}>MLR บวก</option>
          </select>
          <span class="db-period-val"><input data-f="value" type="number" inputmode="decimal" min="0" max="40" step="any" value="${esc(p.value)}" placeholder="${p.kind === 'fixed' ? 'เช่น 1.8' : 'เช่น 3.7'}" aria-label="ตัวเลขดอกเบี้ยช่วงนี้" /><i aria-hidden="true">%</i></span>
        </div>
        <span class="db-period-now"></span>
      </li>`;
    }).join('');
    periodsNow();
  }
  planPeriodsEl.addEventListener('input', (e) => {
    const li = e.target.closest('.db-period'), f = e.target.dataset.f;
    if (!li || f !== 'value') return;
    periods[li.dataset.k].value = e.target.value;
    periodsNow();
  });
  planPeriodsEl.addEventListener('change', (e) => {
    const li = e.target.closest('.db-period'), f = e.target.dataset.f;
    if (!li || !f || f === 'value') return;
    const k = Number(li.dataset.k);
    if (f === 'kind') periods[k].kind = e.target.value;
    if (f === 'until') {
      periods[k].until = Number(e.target.value);
      for (let j = k + 1; j < periods.length; j++) if (periods[j].until <= periods[j - 1].until) periods[j].until = periods[j - 1].until + 1;
    }
    renderPeriods();
    lpreview();
    planPeriodsEl.querySelector(`[data-k="${k}"] [data-f="${f}"]`)?.focus();
  });
  planPeriodsEl.addEventListener('click', (e) => {
    const b = e.target.closest('[data-del]');
    if (!b) return;
    periods.splice(Number(b.dataset.del), 1);
    renderPeriods();
    lpreview();
  });
  $('#l-add-period').addEventListener('click', () => {
    const last = periods.at(-1);
    periods.push({ until: (last?.until || 0) + (last ? 1 : 1), kind: last?.kind === 'fixed' ? 'mlr-' : last?.kind || 'fixed', value: '' });
    renderPeriods();
    lpreview();
    planPeriodsEl.querySelector('.db-period:last-child [data-f="value"]')?.focus();
  });

  function syncLoanForm() {
    const m = lform.method.value;
    lform.querySelector('.l-rate').hidden = m !== 'reducing';
    lform.querySelector('.l-rate-single').hidden = planMode();
    lform.querySelector('.l-plan').hidden = !planMode();
    lform.querySelector('.l-terms').hidden = m === 'reducing';
    $('#l-balance-label').textContent = m === 'reducing' ? 'เงินต้นคงเหลือ ณ วันเริ่มบันทึก' : 'ยอดที่ยังต้องจ่าย ณ วันเริ่มบันทึก';
    $('#l-balance-hint').textContent = m === 'flat' ? 'รวมดอกเบี้ยแล้ว = ค่างวด × จำนวนงวดที่เหลือ (ใส่ 2 ช่องด้านบนแล้วคำนวณให้)' : m === 'reducing' ? 'ดูได้จากใบแจ้งยอดหรือแอปธนาคาร' : '';
    lpreview();
  }
  function lpreview() {
    const m = lform.method.value, P = Number(lform.installment.value), B = Number(lform.balance.value);
    const plan = m === 'reducing' && planMode() ? readPlan() : null;
    if (m === 'reducing' && planMode() && !plan) { $('#l-preview').textContent = ''; return; }
    const fake = { method: m, rate: Number(lform.rate.value) || 0, plan, installment: P, pays: [] };
    const pr = B > 0 ? project(fake, B, { paidNow: false }) : null;
    $('#l-preview').textContent = !pr ? '' : pr.never ? 'ค่างวดนี้ไม่พอจ่ายดอกเบี้ย ยอดหนี้จะไม่ลดลง'
      : `ถ้าจ่ายงวดละ ${money(P, 0)} จะปิดหนี้ประมาณ ${monthYear(pr.end)} (อีก ${span(pr.months)})${m === 'reducing' && pr.interest ? ` ดอกเบี้ยรวม ~${money(pr.interest, 0)}` : ''}`;
  }
  // flat / no interest: installment × installments left fills in what is owed
  function fillFromTerms() {
    if (lform.method.value === 'reducing') return;
    const P = Number(lform.installment.value), n = Number(lform.terms.value);
    if (P > 0 && n > 0) lform.balance.value = +(P * n).toFixed(2);
  }
  lform.addEventListener('input', (e) => {
    if (e.target.name === 'installment' || e.target.name === 'terms') fillFromTerms();
    lpreview();
  });
  lform.method.addEventListener('change', syncLoanForm);
  lform.querySelectorAll('[name=rate_mode]').forEach((r) => r.addEventListener('change', syncLoanForm));
  lform.plan_bank.addEventListener('change', () => { periodsNow(); lpreview(); });
  lform.plan_from.addEventListener('input', () => { periodsNow(); lpreview(); });
  lform.addEventListener('change', (e) => {
    if (e.target.name !== 'type') return;
    const k = KINDS[e.target.value];
    lform.method.value = k.method;
    if (!lform.name.value || Object.values(KINDS).some((x) => x.name === lform.name.value)) lform.name.value = k.name;
    syncLoanForm();
  });
  function openLoan(loan, kind = 'house') {
    editingLoan = loan?.id || null;
    lform.reset();
    const k = KINDS[loan?.type || kind];
    const v = loan || { type: kind, name: k.name, method: k.method, start: today() };
    lform.querySelector(`[name=type][value="${v.type}"]`).checked = true;
    for (const f of ['name', 'method', 'installment', 'rate', 'balance', 'start', 'due']) lform[f].value = v[f] ?? '';
    lform.terms.value = '';
    // interest periods: the saved plan, or year 1 fixed + years 2–3 MLR − for a new house loan
    const plan = loan?.plan;
    lform.querySelector(`[name=rate_mode][value="${plan || (!loan && v.type === 'house') ? 'plan' : 'single'}"]`).checked = true;
    periods = plan ? plan.periods.map((p) => ({ until: p.until, kind: p.kind === 'fixed' ? 'fixed' : p.value < 0 ? 'mlr-' : 'mlr+', value: String(Math.abs(p.value)) })) : defaultPeriods();
    lform.plan_from.value = plan?.from || '';
    fillBanks(plan?.bank || '');
    renderPeriods();
    $('#l-title').textContent = loan ? 'แก้ไขรายการหนี้' : 'เพิ่มรายการหนี้';
    $('#l-delete').hidden = !loan;
    $('#l-delete').textContent = 'ลบรายการ';
    showError($('#l-error'), '');
    syncLoanForm();
    ldialog.showModal();
    lform.name.focus();
  }
  lform.addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(lform));
    const err = $('#l-error');
    if (!String(f.name).trim()) return showError(err, 'กรุณาใส่ชื่อรายการ');
    if (!(Number(f.balance) > 0)) return showError(err, 'กรุณาใส่ยอดหนี้คงเหลือ');
    if (!f.start) return showError(err, 'กรุณาเลือกวันเริ่มบันทึก');
    const usePlan = f.method === 'reducing' && f.rate_mode === 'plan';
    const { plan, problem } = usePlan ? readPlan({ strict: true }) : { plan: null, problem: '' };
    if (problem) return showError(err, problem);
    if (plan && plan.from > f.start) return showError(err, 'วันเริ่มสัญญากู้ต้องไม่หลังวันเริ่มบันทึก');
    if (f.method === 'reducing' && !usePlan && !(Number(f.rate) >= 0 && f.rate !== '')) return showError(err, 'กรุณาใส่อัตราดอกเบี้ย (ใส่ 0 ถ้าไม่มี)');
    const old = state.loans.find((x) => x.id === editingLoan);
    if (old?.pays.some((p) => p.date < f.start)) return showError(err, 'มีรายการจ่ายก่อนวันเริ่มบันทึก เลือกวันที่ก่อนหน้านั้น');
    const loan = {
      id: editingLoan, type: f.type, name: String(f.name).trim(), method: f.method,
      // with periods, rate keeps today's rate as a fallback for when the MLR list cannot be loaded
      rate: f.method !== 'reducing' ? '' : plan ? +rateAt({ method: 'reducing', plan, rate: 0 }, today()).toFixed(4) : Number(f.rate),
      plan, installment: Number(f.installment) || '',
      balance: Number(f.balance), start: f.start, due: f.due ? Number(f.due) : '',
      created: old?.created || new Date().toISOString(), pays: old?.pays || [],
    };
    const btn = $('#l-submit');
    btn.disabled = true; btn.textContent = 'กำลังบันทึก…';
    try {
      const saved = editingLoan
        ? await api({ action: 'update', sheet: 'debts', id: editingLoan, row: toDebtRow(loan) })
        : await api({ action: 'add', sheet: 'debts', row: toDebtRow(loan) });
      loan.id = saved.row.id;
      loan.created = saved.row.created_at || loan.created;
      state.loans = old ? state.loans.map((x) => (x.id === loan.id ? loan : x)) : [...state.loans, loan];
      state.sel = loan.id;
      render();
      ldialog.close();
      toast(old ? `แก้ไข ${loan.name} แล้ว` : `เพิ่ม ${loan.name} แล้ว`);
    } catch (ex) {
      showError(err, ex.message);
    } finally { btn.disabled = false; btn.textContent = 'บันทึก'; }
  });
  $('#l-delete').addEventListener('click', async () => {
    const b = $('#l-delete');
    const loan = state.loans.find((x) => x.id === editingLoan);
    if (b.dataset.confirm !== '1') { b.dataset.confirm = '1'; b.textContent = `ยืนยันลบ (รวม ${loan.pays.length} รายการจ่าย)`; return; }
    b.disabled = true;
    try {
      await api({ action: 'delete', sheet: 'debts', id: loan.id }); // its payments go with it
      state.loans = state.loans.filter((x) => x.id !== loan.id);
      render();
      ldialog.close();
      toast(`ลบ ${loan.name} แล้ว`);
    } catch (ex) { showError($('#l-error'), ex.message); } finally { b.disabled = false; b.dataset.confirm = ''; }
  });
  $('#l-close').addEventListener('click', () => ldialog.close());
  ldialog.addEventListener('close', () => { $('#l-delete').dataset.confirm = ''; });

  // ---------- payment form ----------
  const pform = $('#pay-form'), pdialog = $('#p-dialog');
  let editingPay = null;
  const curLoan = () => state.loans.find((x) => x.id === pform.loan.value);
  function ppreview() {
    const l = curLoan(), out = $('#p-preview');
    const amt = Number(pform.amount.value);
    if (!l || !(amt > 0) || !pform.date.value) { out.textContent = ''; return; }
    const pays = l.pays.filter((p) => p.id !== editingPay).concat({ id: editingPay || '~', date: pform.date.value, amount: amt, extra: pform.kind.value === 'extra' });
    const rp = replay(l, pays), row = rp.rows.find((r) => r.id === (editingPay || '~'));
    const later = rp.rows.at(-1) !== row;
    out.innerHTML = `${l.method === 'reducing' ? `เป็นดอกเบี้ย ${money(row.interest)} · เงินต้น ${money(row.principal)}<br>` : ''}หลังจ่าย ${later ? 'ยอดล่าสุด' : 'คงเหลือ'} <b>${money(rp.bal)}</b>${row.over > 0.005 ? ` · จ่ายเกินยอดหนี้ ${money(row.over)}` : ''}`;
  }
  function syncPayKind() {
    const l = curLoan();
    if (!editingPay && pform.kind.value === 'regular' && l?.installment && !pform.amount.value) pform.amount.value = l.installment;
    ppreview();
  }
  pform.addEventListener('input', ppreview);
  pform.addEventListener('change', (e) => {
    if (e.target.name === 'kind') { if (!editingPay) pform.amount.value = e.target.value === 'regular' ? (curLoan()?.installment || '') : ''; ppreview(); }
    if (e.target.name === 'loan') { if (!editingPay) pform.amount.value = ''; syncPayKind(); }
  });
  function openPay(loanId, pay, kind = 'regular') {
    editingPay = pay?.id || null;
    pform.reset();
    pform.loan.innerHTML = state.loans.filter((l) => l.id === loanId || !loanView(l).done).map((l) => `<option value="${esc(l.id)}">${esc(l.name)}</option>`).join('');
    pform.loan.value = loanId;
    pform.loan.disabled = Boolean(pay);
    pform.querySelector(`[name=kind][value="${pay ? (pay.extra ? 'extra' : 'regular') : kind}"]`).checked = true;
    pform.date.value = pay?.date || today();
    pform.amount.value = pay?.amount ?? '';
    pform.note.value = pay?.note || '';
    $('#p-title').textContent = pay ? 'แก้ไขการจ่าย' : 'บันทึกการจ่าย';
    $('#p-delete').hidden = !pay;
    $('#p-delete').textContent = 'ลบรายการ';
    showError($('#p-error'), '');
    syncPayKind();
    pdialog.showModal();
    pform.amount.focus();
  }
  pform.addEventListener('submit', async (e) => {
    e.preventDefault();
    const l = curLoan(), err = $('#p-error');
    const amount = Number(pform.amount.value), date = pform.date.value;
    if (!l) return showError(err, 'กรุณาเลือกรายการหนี้');
    if (!date) return showError(err, 'กรุณาเลือกวันที่จ่าย');
    if (date < l.start) return showError(err, `วันที่จ่ายต้องไม่ก่อนวันเริ่มบันทึก (${dayMonth(isoMs(l.start))})`);
    if (date > today()) return showError(err, 'วันที่จ่ายต้องไม่เกินวันนี้');
    if (!(amount > 0)) return showError(err, 'กรุณาใส่ยอดที่จ่าย');
    const pay = { id: editingPay, date, amount, extra: pform.kind.value === 'extra', note: pform.note.value.trim() };
    const btn = $('#p-submit');
    btn.disabled = true; btn.textContent = 'กำลังบันทึก…';
    try {
      const saved = editingPay
        ? await api({ action: 'update', sheet: 'debt_payments', id: editingPay, row: toPayRow(l.id, pay) })
        : await api({ action: 'add', sheet: 'debt_payments', row: toPayRow(l.id, pay) });
      pay.id = saved.row.id;
      const next = { ...l, pays: editingPay ? l.pays.map((p) => (p.id === editingPay ? pay : p)) : [...l.pays, pay] };
      state.loans = state.loans.map((x) => (x.id === l.id ? next : x));
      state.sel = l.id; state.year = date.slice(0, 4);
      render();
      pdialog.close();
      toast(`${editingPay ? 'แก้ไข' : 'บันทึก'}${pay.extra ? 'ยอดโปะ' : 'ค่างวด'} ${money(amount, 0)} แล้ว`);
    } catch (ex) { showError(err, ex.message); } finally { btn.disabled = false; btn.textContent = 'บันทึก'; }
  });
  $('#p-delete').addEventListener('click', async () => {
    const b = $('#p-delete');
    if (b.dataset.confirm !== '1') { b.dataset.confirm = '1'; b.textContent = 'ยืนยันลบ'; return; }
    const l = curLoan();
    const next = { ...l, pays: l.pays.filter((p) => p.id !== editingPay) };
    b.disabled = true;
    try {
      await api({ action: 'delete', sheet: 'debt_payments', id: editingPay });
      state.loans = state.loans.map((x) => (x.id === l.id ? next : x));
      render();
      pdialog.close();
      toast('ลบรายการจ่ายแล้ว');
    } catch (ex) { showError($('#p-error'), ex.message); } finally { b.disabled = false; b.dataset.confirm = ''; }
  });
  $('#p-close').addEventListener('click', () => pdialog.close());
  pdialog.addEventListener('close', () => { $('#p-delete').dataset.confirm = ''; });
  for (const d of [ldialog, pdialog]) d.addEventListener('mousedown', (e) => { if (e.target === d) d.close(); });

  // ---------- clicks ----------
  document.querySelector('main.db').addEventListener('click', (e) => {
    const t = e.target;
    const nw = t.closest('[data-new]');
    if (nw) return openLoan(null, nw.dataset.new);
    const sel = t.closest('[data-sel]');
    if (sel) { state.sel = sel.dataset.sel; state.year = null; $('#wi-amount').value = ''; render(); if (matchMedia('(max-width: 900px)').matches) $('#db-detail').scrollIntoView({ behavior: 'smooth', block: 'start' }); return; }
    const pay = t.closest('[data-pay]');
    if (pay) return openPay(pay.dataset.pay);
    const yr = t.closest('[data-year]');
    if (yr) { state.year = yr.dataset.year; render(); return; }
    const ep = t.closest('[data-editpay]');
    if (ep) { const l = state.loans.find((x) => x.id === state.sel); return openPay(l.id, l.pays.find((p) => p.id === ep.dataset.editpay)); }
  });
  $('#db-add').addEventListener('click', () => openLoan(null));
  $('#d-edit').addEventListener('click', () => openLoan(state.loans.find((x) => x.id === state.sel)));
  $('#d-pay').addEventListener('click', () => openPay(state.sel));

  let toastTimer;
  function toast(msg) {
    const el = $('#inv-toast');
    el.textContent = msg; el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { el.hidden = true; }, 3500);
  }
  let rw;
  window.addEventListener('resize', () => { clearTimeout(rw); rw = setTimeout(() => { if (state.loans.length) render(); }, 150); });

  // ---------- start ----------
  // every bank's MLR history (Bank of Thailand, cached in the sheet); a failure only matters for MLR-linked periods
  async function loadMlr() {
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
    if (ldialog.open) { fillBanks(); periodsNow(); lpreview(); }
  }

  // ---------- drag the cards into the order you like ----------
  let saveOrderTimer = 0;
  function saveOrder(ids) {
    state.order = ids;
    localStorage.setItem(ORDER_KEY, JSON.stringify(ids));
    clearTimeout(saveOrderTimer);
    saveOrderTimer = setTimeout(() => api({ action: 'setSetting', name: 'debt_order', value: ids }).catch(() => {}), 600);
  }
  const listEl = $('#db-loans');
  const domOrder = () => [...listEl.children].map((li) => li.dataset.id);
  let drag = null;
  listEl.addEventListener('pointerdown', (e) => {
    const grip = e.target.closest('[data-grip]');
    if (!grip || e.button > 0) return;
    e.preventDefault();
    const li = grip.closest('li'), r = li.getBoundingClientRect();
    drag = { li, grip, id: li.dataset.id, start: domOrder(), dx: e.clientX - r.left, dy: e.clientY - r.top, moved: false, x0: e.clientX, y0: e.clientY };
    grip.setPointerCapture(e.pointerId);
  });
  listEl.addEventListener('pointermove', (e) => {
    if (!drag) return;
    if (!drag.moved) {
      if (Math.hypot(e.clientX - drag.x0, e.clientY - drag.y0) < 4) return;
      drag.moved = true;
      listEl.classList.add('dragging');
      drag.li.classList.add('db-drag');
    }
    drag.li.style.transform = '';
    // the card under the pointer: drop before it in the first half, after it in the second
    const over = [...listEl.children].find((li) => {
      if (li === drag.li) return false;
      const b = li.getBoundingClientRect();
      return e.clientX >= b.left && e.clientX <= b.right && e.clientY >= b.top && e.clientY <= b.bottom;
    });
    if (over) {
      const b = over.getBoundingClientRect();
      const oneColumn = getComputedStyle(listEl).gridTemplateColumns.trim().split(/\s+/).length === 1;
      const after = oneColumn ? e.clientY > b.top + b.height / 2 : e.clientX > b.left + b.width / 2;
      const ref = after ? over.nextSibling : over;
      if (ref !== drag.li && ref !== drag.li.nextSibling) listEl.insertBefore(drag.li, ref);
    }
    const r = drag.li.getBoundingClientRect();
    drag.li.style.transform = `translate(${e.clientX - drag.dx - r.left}px, ${e.clientY - drag.dy - r.top}px)`;
  });
  function endDrag() {
    if (!drag) return;
    const { li, moved, start } = drag;
    drag = null;
    li.style.transform = '';
    li.classList.remove('db-drag');
    listEl.classList.remove('dragging');
    if (!moved) return;
    const ids = domOrder();
    if (ids.join() !== start.join()) saveOrder(ids);
  }
  listEl.addEventListener('pointerup', endDrag);
  listEl.addEventListener('pointercancel', endDrag);
  // keyboard: arrows on the grip move the card one place
  listEl.addEventListener('keydown', (e) => {
    const grip = e.target.closest('[data-grip]');
    const step = { ArrowLeft: -1, ArrowUp: -1, ArrowRight: 1, ArrowDown: 1 }[e.key];
    if (!grip || !step) return;
    e.preventDefault();
    const ids = domOrder(), k = ids.indexOf(grip.dataset.grip), j = k + step;
    if (j < 0 || j >= ids.length) return;
    [ids[k], ids[j]] = [ids[j], ids[k]];
    saveOrder(ids);
    render();
    listEl.querySelector(`[data-grip="${CSS.escape(grip.dataset.grip)}"]`)?.focus();
  });

  async function loadOrder() {
    try {
      const v = (await api({ action: 'getSettings' })).settings?.debt_order;
      const ids = typeof v === 'string' ? JSON.parse(v) : v;
      if (Array.isArray(ids) && ids.join() !== state.order.join()) {
        state.order = ids.map(String);
        localStorage.setItem(ORDER_KEY, JSON.stringify(state.order));
        return true;
      }
    } catch { /* keep this browser's order */ }
    return false;
  }

  async function start() {
    const mlrReady = loadMlr(), orderReady = loadOrder();
    try {
      state.loans = await loadAll();
      render();
      if (state.loans.some((l) => l.plan)) mlrReady.then(render);
      orderReady.then((changed) => { if (changed && !drag) render(); });
      $('#db-updated').textContent = `อัปเดต ${new Date().toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit' })}`;
    } catch (ex) {
      $('#db-loading').hidden = true;
      showError($('#db-error'), ex.message);
    }
  }
  start();
})();
