// Refinance page: when the house loan's promotional rate ends, stay, take the bank's retention offer, or refinance elsewhere?
// Reads the loans and payments from the Sheet (same as the debts page); the offers typed here are kept in Settings (refi_plans).
(() => {
  const { installmentAt, installmentNow, API, $, esc, num, money, today, DAY, isoMs, monthYear, dayMonth, addMonths, span, showError, api, loadAll, isoOf, periodEnd, periodIndex, mlrAt, rateNow, ruleText, replay, ym, project, loanView, lineChart, legend, DEL_ICON, fetchMlr } = DebtCore;
  // one object with DebtCore's MLR state (mlr, banks, mlrError), so the shared interest math sees what this page loads
  const state = Object.assign(DebtCore.state, { loans: [], sel: null });
  /** A loan this page can compare: interest on the reducing balance, an installment, and something still owed. */
  const eligible = (l) => l.method === 'reducing' && installmentNow(l) > 0 && replay(l).bal > 0.005;

  // ---------- house loan: when the promotional rate ends, stay, retention or refinance? ----------
  // Each choice is a set of rates (years 1–3 after the switch, then afterwards), a monthly installment and one-off costs.
  // Cost of a choice over the chosen span = interest + one-off costs − tax deduction back. Every choice starts from the same debt,
  // so this compares fairly even when installments differ (what is paid beyond interest only lowers your own debt).
  const RF_KEY = 'stockboard.refi.v1';
  const RF_COLORS = ['var(--flat)', 'var(--accent)', 'var(--rf-c3)', 'var(--rf-c4)', 'var(--rf-c5)'];
  const RF_KIND = { stay: 'อยู่ต่อ', retention: 'รีไทม์', refinance: 'รีไฟแนนซ์' };
  const RF_YEARS = ['ปีที่ 1', 'ปีที่ 2', 'ปีที่ 3', 'หลังจากนั้น'];
  const RF_MAX = 5;
  const TAX_CAP = 100000; // home-loan interest deduction, baht per year
  let refiAll = {};
  try { refiAll = JSON.parse(localStorage.getItem(RF_KEY) || '{}') || {}; } catch { refiAll = {}; }
  const rule = (k, v) => ({ k, v });
  const fee = (label, t, v) => ({ label, t, v });
  const refiFees = () => [fee('ค่าประเมินราคา', 'baht', 3000), fee('ค่าจดจำนอง', 'pct', 1), fee('อากรแสตมป์', 'pct', 0.05),
    fee('ประกันอัคคีภัย / MRTA ใหม่', 'baht', 0), fee('ค่าปรับปิดสัญญาเดิม', 'pct', 0)];
  const otherBank = (bank) => state.banks.map((b) => b.bank).find((b) => b !== bank) || '';
  /**
   * The contract's rate after the promotional periods: a last period that runs for years (e.g. years 4–39 at MLR − 1.20%)
   * is the rate you get by doing nothing. Its start is when the promotion ends; its end is the end of the contract.
   */
  function afterPromo(loan) {
    const ps = loan.plan?.periods || [];
    if (ps.length < 2) return null;
    const last = ps.at(-1), prev = ps.at(-2);
    return last.until - prev.until > 5 ? { period: last, fromYear: prev.until, k: ps.length - 1 } : null;
  }
  const defaultTerm = (loan) => { const a = afterPromo(loan); return a ? a.period.until - a.fromYear : 30; };
  function refiDefaults(loan) {
    const bank = loan.plan?.bank || '', other = otherBank(bank), a = afterPromo(loan);
    const stayRule = a ? (a.period.kind === 'fixed' ? rule('fixed', a.period.value) : rule('mlr', a.period.value)) : rule('mlr', -1);
    return {
      date: '', bal: '', horizon: 36, shift: 0, tax: 0, term: defaultTerm(loan),
      opts: [
        { kind: 'stay', name: a ? 'อยู่ต่อตามสัญญา' : 'อยู่ต่อ ไม่ทำอะไร', bank, pay: a?.period.pay ? String(a.period.pay) : '', rates: [stayRule, stayRule, stayRule, stayRule], fees: [], financed: false },
        { kind: 'retention', name: `รีไทม์กับ${bank || 'ธนาคารเดิม'}`, bank, pay: '', rates: [rule('fixed', 2.9), rule('mlr', -3.3), rule('mlr', -3.3), rule('mlr', -1)], fees: [fee('ค่าธรรมเนียมรีไทม์', 'pct', 1)], financed: false },
        { kind: 'refinance', name: `รีไฟแนนซ์ไป${other || 'ธนาคารใหม่'}`, bank: other, pay: '', rates: [rule('fixed', 2.7), rule('mlr', -3.5), rule('mlr', -3.5), rule('mlr', -1)], fees: refiFees(), financed: false },
      ],
    };
  }
  // the loan's saved setup, or the example one (not saved until something is changed)
  const refiCfg = (loan) => refiAll[loan.id] || (refiAll[`~${loan.id}:${state.banks.length}`] ||= refiDefaults(loan));
  let refiTimer = 0;
  function refiSave(loan) {
    const cfg = refiCfg(loan);
    refiAll[loan.id] = cfg;
    for (const k of Object.keys(refiAll)) if (k.startsWith(`~${loan.id}:`)) delete refiAll[k];
    const saved = Object.fromEntries(Object.entries(refiAll).filter(([k]) => !k.startsWith('~')));
    localStorage.setItem(RF_KEY, JSON.stringify(saved));
    clearTimeout(refiTimer);
    refiTimer = setTimeout(() => api({ action: 'setSetting', name: 'refi_plans', value: saved }).catch(() => {}), 900);
  }

  // when the current deal's rate periods end (3 years for most), and the day to compare from
  function refiDates(loan, cfg) {
    const plan = loan.plan;
    const a = afterPromo(loan);
    const lockEnd = plan ? periodEnd(plan, a ? a.k - 1 : plan.periods.length - 1) : isoOf(addMonths(isoMs(loan.start), 36));
    const auto = lockEnd > today() ? lockEnd : isoOf(addMonths(isoMs(`${ym(today())}-01`), 1));
    return { lockEnd, auto, iso: cfg.date || auto };
  }
  /** What is still owed on that day if the installment is paid every month until then (no extra payments). */
  function refiBalanceAt(loan, iso) {
    const rp = replay(loan);
    if (iso <= today()) return rp.bal;
    const pr = project(loan, rp.bal);
    if (!pr || pr.never) return rp.bal;
    if (pr.done) return 0;
    let b = rp.bal;
    for (const [t, v] of pr.points.slice(1)) { if (t <= isoMs(iso)) b = v; else break; }
    return b;
  }
  const latestMlr = (bank) => mlrAt(bank, today());
  /** One rule's rate: a fixed rate, or the bank's MLR today, moved by the "MLR in future" choice, plus or minus the margin. */
  function refiRate(opt, r, shift) {
    if (r.k === 'fixed') return Number(r.v) || 0;
    const m = latestMlr(opt.bank);
    return m == null ? null : Math.max(0, m + shift + (Number(r.v) || 0));
  }
  const feeBaht = (f, bal) => (f.t === 'pct' ? bal * (Number(f.v) || 0) / 100 : Number(f.v) || 0);

  /** Month by month from the switch day: interest, tax back, what is owed, and the running cost. */
  // the installment that pays bal off in n months at rate r (% a year)
  const annuity = (bal, r, n) => (r > 0 ? bal * (r / 1200) / (1 - (1 + r / 1200) ** -n) : bal / n);
  function refiSim(opt, bal0, P0, { horizon, shift, tax, term }, startMs) {
    const fees = opt.fees.reduce((s, f) => s + feeBaht(f, bal0), 0);
    const own = Number(opt.pay) > 0;
    let P = own ? Number(opt.pay) : P0, raised = null;
    const termN = Math.max(12, Math.round((Number(term) || 30) * 12));
    let b = bal0 + (opt.financed ? fees : 0), interest = 0, taxBack = 0, yearInt = 0, n = 0, rateSum = 0, missing = false, rate1 = null;
    const N = horizon || 600, cum = [fees], points = [[startMs, fees]];
    while (n < N && b > 0.005) {
      let r = refiRate(opt, opt.rates[Math.min(Math.floor(n / 12), 3)], shift);
      if (r == null) { missing = true; r = 0; }
      if (rate1 == null) rate1 = r;
      if (n < 36) rateSum += r;
      const int = b * r / 1200;
      // installment left as is: when the rate rises so far that it no longer pays the loan off within the contract,
      // the bank raises it (that is what banks do), to what closes the loan by the end of the contract
      if (!own && n < termN) {
        const need = annuity(b, r, termN - n);
        if (need > P + 0.5) { P = Math.ceil(need / 100) * 100; raised ||= { P, n }; if (raised.P < P) raised.P = P; }
      }
      if (P <= int) return { never: true, fees, P, missing };
      if (n % 12 === 0) yearInt = 0;
      taxBack += Math.min(int, Math.max(0, TAX_CAP - yearInt)) * tax / 100;
      yearInt += int;
      interest += int;
      b = Math.max(0, b + int - Math.min(P, b + int));
      n++;
      cum.push(fees + interest - taxBack);
      points.push([addMonths(startMs, n), fees + interest - taxBack]);
    }
    return { fees, interest, taxBack, cost: fees + interest - taxBack, bal: b, months: n, P, P0: own ? P : P0, raised, rate1: rate1 ?? 0,
      avg3: rateSum / Math.min(36, Math.max(n, 1)), cum, points, missing, paidOff: b <= 0.005, end: addMonths(startMs, n) };
  }
  /** First month from which this choice stays cheaper than the base one (null: not within the span). */
  function breakEven(a, base) {
    const len = Math.max(a.length, base.length), at = (c, k) => c[Math.min(k, c.length - 1)];
    let m = null;
    for (let k = len - 1; k >= 0; k--) { if (at(a, k) <= at(base, k) + 0.5) m = k; else break; }
    return m;
  }
  function refiRun(loan, cfg, shift = Number(cfg.shift) || 0) {
    const d = refiDates(loan, cfg);
    const bal0 = Number(cfg.bal) > 0 ? Number(cfg.bal) : refiBalanceAt(loan, d.iso);
    const P0 = installmentAt(loan, d.iso), startMs = isoMs(d.iso);
    const opts = { horizon: Number(cfg.horizon) || 0, shift, tax: Number(cfg.tax) || 0, term: cfg.term ?? defaultTerm(loan) };
    const sims = cfg.opts.map((o) => refiSim(o, bal0, P0, opts, startMs));
    return { d, bal0, P0, sims };
  }
  const bestOf = (sims) => sims.reduce((best, s, k) => (s.never ? best : best < 0 || s.cost < sims[best].cost ? k : best), -1);

  // ----- drawing -----
  let refiBuilt = '';
  const spanName = (h) => (h ? `ในช่วง ${h / 12} ปี` : 'ตลอดจนปิดหนี้');
  function ruleRow(o, r, k) {
    const sel = r.k === 'fixed' ? 'fixed' : (Number(r.v) || 0) < 0 ? 'mlr-' : 'mlr+';
    return `<div class="rf-rate"><span>${RF_YEARS[k]}</span>
      <select data-rk="${k}" aria-label="${RF_YEARS[k]}: รูปแบบ"><option value="fixed"${sel === 'fixed' ? ' selected' : ''}>คงที่</option><option value="mlr-"${sel === 'mlr-' ? ' selected' : ''}>MLR −</option><option value="mlr+"${sel === 'mlr+' ? ' selected' : ''}>MLR +</option></select>
      <span class="db-period-val"><input data-rv="${k}" type="number" inputmode="decimal" min="0" max="30" step="0.01" value="${Math.abs(Number(r.v) || 0)}" aria-label="${RF_YEARS[k]}: %" /><i>%</i></span>
      <output data-ro="${k}"></output></div>`;
  }
  function feeRow(f, j) {
    return `<div class="rf-fee"><input data-fl="${j}" maxlength="40" value="${esc(f.label)}" aria-label="ชื่อค่าใช้จ่าย" />
      <input data-fv="${j}" type="number" inputmode="decimal" min="0" step="any" value="${Number(f.v) || 0}" aria-label="จำนวน" />
      <select data-ft="${j}" aria-label="หน่วย"><option value="pct"${f.t === 'pct' ? ' selected' : ''}>%</option><option value="baht"${f.t === 'baht' ? ' selected' : ''}>บาท</option></select>
      <output data-fo="${j}"></output>
      <button type="button" class="db-period-del" data-fdel="${j}" aria-label="ลบ ${esc(f.label)}">${DEL_ICON}</button></div>`;
  }
  function optCard(o, i, loan) {
    const banks = state.banks.length ? state.banks : (o.bank ? [{ bank: o.bank }] : []);
    return `<li class="rf-opt" data-i="${i}" style="--c:${RF_COLORS[i % RF_COLORS.length]}">
      <div class="rf-opt-head"><i class="rf-sw" aria-hidden="true"></i>
        <input class="rf-name" data-f="name" maxlength="40" value="${esc(o.name)}" aria-label="ชื่อทางเลือก" />
        <span class="rf-kind">${RF_KIND[o.kind] || ''}</span>
        ${i ? `<button type="button" class="db-period-del" data-del="${i}" aria-label="ลบ ${esc(o.name)}">${DEL_ICON}</button>` : ''}
      </div>
      <div class="rf-res" data-res></div>
      <details class="rf-edit"${o.kind === 'stay' ? '' : ' open'}>
        <summary>${o.kind === 'stay' ? 'ดอกเบี้ยตามสัญญาเดิม หลังหมดโปร' : 'เงื่อนไขข้อเสนอ'}</summary>
        <div class="rf-edit-body">
          <div class="rf-two">
            <label class="inv-field"><span>ธนาคาร (ใช้ MLR)</span>
              <select data-f="bank">${banks.map((b) => `<option${b.bank === o.bank ? ' selected' : ''}>${esc(b.bank)}</option>`).join('') || '<option value="">กำลังโหลด…</option>'}</select></label>
            <label class="inv-field"><span>ค่างวดต่อเดือน</span>
              <span class="inv-money"><i class="d-cur" aria-hidden="true">฿</i><input data-f="pay" data-money type="number" inputmode="decimal" min="0" step="any" value="${esc(o.pay)}" placeholder="${installmentAt(loan, refiDates(loan, refiCfg(loan)).iso) || ''}" /></span></label>
          </div>
          <div class="rf-rates">${o.rates.map((r, k) => ruleRow(o, r, k)).join('')}</div>
          ${o.kind === 'stay' ? `<small class="muted">${afterPromo(loan) ? 'ค่าเริ่มต้นมาจากช่วงดอกเบี้ยสุดท้ายในสัญญา (หน้าหนี้)' : 'ดูอัตราหลังหมดโปรในสัญญา แล้วเพิ่มเป็นช่วงสุดท้ายในหน้าหนี้'}</small>` : `
          <div class="rf-fees"><b>ค่าใช้จ่ายตอนเปลี่ยน</b>${o.fees.map(feeRow).join('')}
            <button type="button" class="inv-cancel inv-pill rf-fee-add" data-fadd="1"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg>ค่าใช้จ่าย</button>
            <label class="rf-check"><input type="checkbox" data-f="financed"${o.financed ? ' checked' : ''} /> รวมค่าใช้จ่ายเข้าไปในยอดกู้ (ไม่จ่ายเงินสด)</label>
          </div>`}
        </div>
      </details>
    </li>`;
  }

  function renderRefi(v) {
    const sec = $('#db-refi');
    const l = v?.loan;
    const show = !!l && eligible(l);
    sec.hidden = !show;
    if (!show) return;
    const cfg = refiCfg(l);
    const key = `${l.id}|${state.banks.length}|${cfg.opts.length}`;
    if (refiBuilt !== key) {
      refiBuilt = key;
      $('#rf-opts').innerHTML = cfg.opts.map((o, i) => optCard(o, i, l)).join('');
      window.moneyInputs?.();
      $('#rf-bal').value = cfg.bal || '';
      $('#rf-shift').value = String(cfg.shift || 0);
      $('#rf-tax').value = String(cfg.tax || 0);
      $('#rf-term').value = cfg.term ?? defaultTerm(l);
      const h = document.querySelector(`[name=rf_h][value="${Number(cfg.horizon) || 0}"]`);
      if (h) h.checked = true;
      $('#rf-add').hidden = cfg.opts.length >= RF_MAX;
    }
    refiUpdate(l);
  }

  /** Numbers only: the fields keep focus while typing. */
  function refiUpdate(l) {
    const cfg = refiCfg(l);
    const run = refiRun(l, cfg), { d, bal0, P0, sims } = run;
    const months = Math.round((isoMs(d.lockEnd) - Date.now()) / (DAY * 30.44));
    // MLR-linked rates (and the balance on the switch day) need the banks' MLR: wait for it rather than show a wrong answer
    if (!state.mlr.size && !state.mlrError) {
      $('#rf-verdict').innerHTML = '<p class="muted">กำลังโหลด MLR ของธนาคาร…</p>';
      document.querySelectorAll('#rf-opts [data-res]').forEach((el) => { el.innerHTML = ''; });
      $('#rf-chart').innerHTML = ''; $('#rf-legend').innerHTML = '';
      return;
    }
    $('#rf-date').value = cfg.date || d.auto;
    $('#rf-date-hint').textContent = !cfg.date ? '' : cfg.date < d.lockEnd ? 'ก่อนครบสัญญา' : 'ตั้งเอง';
    $('#rf-date-hint').className = cfg.date && cfg.date < d.lockEnd ? 'warn' : '';
    $('#rf-bal').placeholder = num(Math.round(bal0), 0);
    $('#rf-bal-hint').textContent = Number(cfg.bal) > 0 ? 'ตั้งเอง' : '';

    const base = sims[0], best = bestOf(sims), hLabel = spanName(Number(cfg.horizon) || 0);
    const missing = sims.some((s) => s.missing);
    // each card's numbers
    document.querySelectorAll('#rf-opts .rf-opt').forEach((li) => {
      const i = Number(li.dataset.i), o = cfg.opts[i], s = sims[i];
      li.classList.toggle('best', i === best && sims.length > 1);
      o.rates.forEach((r, k) => { const out = li.querySelector(`[data-ro="${k}"]`); const x = refiRate(o, r, Number(cfg.shift) || 0); if (out) out.textContent = x == null ? '–' : `${num(x, 2)}%`; });
      o.fees.forEach((f, j) => { const out = li.querySelector(`[data-fo="${j}"]`); if (out) out.textContent = f.t === 'pct' ? money(feeBaht(f, bal0), 0) : ''; });
      const res = li.querySelector('[data-res]');
      if (s.never) { res.innerHTML = `<p class="rf-bad">ค่างวด ${money(s.P, 0)} ไม่พอจ่ายดอกเบี้ย เพิ่มค่างวด</p>`; return; }
      const diff = i ? base.never ? null : base.cost - s.cost : null;
      const be = i && !base.never && s.fees > 0 ? breakEven(s.cum, base.cum) : null;
      res.innerHTML = `
        <div class="rf-cost"><small>${Number(cfg.horizon) ? `ต้นทุน ${Number(cfg.horizon) / 12} ปี` : 'ต้นทุนรวมจนปิดหนี้'}</small><b>${money(s.cost, 0)}</b>
          ${i === best && sims.length > 1 ? '<span class="rf-tag">คุ้มที่สุด</span>' : ''}
          ${diff == null ? (i ? '' : '<span class="rf-vs">ใช้เป็นตัวเทียบ</span>') : `<span class="rf-vs ${diff > 0 ? 'up' : 'down'}">${diff > 0 ? 'ถูกกว่า' : 'แพงกว่า'}อยู่ต่อ ${money(Math.abs(diff), 0)}</span>`}</div>
        <dl class="rf-rows">
          <div><dt>ดอกเบี้ย ปีแรก / เฉลี่ย 3 ปี</dt><dd>${num(s.rate1, 2)}% / ${num(s.avg3, 2)}%</dd></div>
          <div><dt>ดอกเบี้ยที่จ่าย</dt><dd>${money(s.interest, 0)}</dd></div>
          ${s.fees || i ? `<div><dt>ค่าใช้จ่ายตอนเปลี่ยน${o.financed && s.fees ? ' (รวมในยอดกู้)' : ''}</dt><dd>${money(s.fees, 0)}</dd></div>` : ''}
          ${Number(cfg.tax) ? `<div><dt>ภาษีที่ได้คืน</dt><dd class="up">−${money(s.taxBack, 0)}</dd></div>` : ''}
          <div><dt>ค่างวด</dt><dd>${s.raised ? `${money(s.P0, 0)} → ${money(s.P, 0)}` : money(s.P, 0)}</dd></div>
          ${s.raised ? `<div class="rf-raise"><dd>ค่างวดเดิมผ่อนไม่หมดในสัญญา ธนาคารจะขึ้นค่างวด ${monthYear(addMonths(isoMs(d.iso), s.raised.n))}</dd></div>` : ''}
          <div><dt>${s.paidOff ? 'ปิดหนี้' : `หนี้เหลือ ${monthYear(s.end)}`}</dt><dd>${s.paidOff ? `${monthYear(s.end)} (${span(s.months)})` : money(s.bal, 0)}</dd></div>
          ${i && s.fees > 0 && !base.never ? `<div><dt>คุ้มค่าใช้จ่าย</dt><dd>${be == null ? '<span class="down">ไม่คุ้มในช่วงนี้</span>' : be <= 1 ? 'ตั้งแต่เดือนแรก' : `เดือนที่ ${be} (${monthYear(addMonths(isoMs(d.iso), be))})`}</dd></div>` : ''}
        </dl>`;
    });

    // the answer
    const vEl = $('#rf-verdict');
    if (best < 0) { vEl.innerHTML = '<p class="rf-bad">ทุกทางเลือกค่างวดไม่พอจ่ายดอกเบี้ย ลองเพิ่มค่างวด</p>'; }
    else {
      const ranked = sims.map((s, k) => ({ s, k })).filter((x) => !x.s.never).sort((a, b) => a.s.cost - b.s.cost);
      const second = ranked[1];
      const gap2 = second ? second.s.cost - sims[best].cost : 0;
      const vsBase = !base.never && best ? base.cost - sims[best].cost : 0;
      const perMonth = vsBase / Math.max(1, sims[best].months);
      const bits = [];
      if (best === 0) bits.push(`ข้อเสนอที่ใส่ไว้ยังไม่คุ้มค่าใช้จ่าย ลองต่อรองดอกเบี้ยให้ต่ำลง หรือขอให้ธนาคารช่วยออกค่าใช้จ่าย`);
      else if (!base.never) bits.push(`ถูกกว่าอยู่ต่อเฉยๆ <b>${money(vsBase, 0)}</b> ${hLabel} หรือราวเดือนละ ${money(perMonth, 0)}`);
      if (second && best !== 0 && second.k !== 0) bits.push(gap2 < 10000
        ? `ต่างจาก${esc(cfg.opts[second.k].name)}แค่ ${money(gap2, 0)} ${cfg.opts[second.k].kind === 'retention' || cfg.opts[best].kind === 'retention' ? 'รีไทม์สะดวกกว่า เพราะไม่ต้องจดจำนองใหม่และไม่ต้องย้ายธนาคาร' : 'เลือกทางที่สะดวกกว่าได้'}`
        : `ถูกกว่าอันดับสอง (${esc(cfg.opts[second.k].name)}) ${money(gap2, 0)}`);
      // does the answer hold if MLR moves?
      const usesMlr = cfg.opts.some((o) => o.rates.some((r) => r.k !== 'fixed'));
      let sens = '';
      if (usesMlr && !missing) {
        const cur = Number(cfg.shift) || 0;
        const tests = [cur - 1, cur + 1].map((sh) => ({ sh, b: bestOf(refiRun(l, cfg, sh).sims) }));
        const same = tests.every((t) => t.b === best);
        sens = same ? `ถ้า MLR ลดลงหรือขึ้นอีก 1% ก็ยังเป็นทางเลือกนี้`
          : tests.filter((t) => t.b !== best && t.b >= 0).map((t) => `ถ้า MLR ${t.sh < cur ? 'ลดลง' : 'ขึ้น'}อีก 1% ${esc(cfg.opts[t.b].name)}จะคุ้มกว่า`).join(' · ');
      }
      const early = d.iso < d.lockEnd && cfg.opts.some((o) => o.kind === 'refinance');
      vEl.innerHTML = `<div class="rf-v-main" style="--c:${RF_COLORS[best % RF_COLORS.length]}"><i class="rf-sw" aria-hidden="true"></i><div>
          <small>${hLabel} นับจาก ${dayMonth(isoMs(d.iso))} ทางเลือกที่ถูกที่สุดคือ</small>
          <b>${esc(cfg.opts[best].name)}</b></div></div>
        <div class="rf-v-why">${bits.map((b) => `<p>${b}</p>`).join('')}${sens ? `<p class="muted">${sens}</p>` : ''}
          ${early ? '<p class="warn">วันที่เลือกอยู่ก่อนครบสัญญา ถ้ารีไฟแนนซ์ก่อนครบ ธนาคารเดิมมักคิดค่าปรับ 2–3% ของยอดหนี้ ให้ใส่ในช่อง "ค่าปรับปิดสัญญาเดิม"</p>' : ''}
          ${missing ? '<p class="muted">กำลังโหลด MLR ของธนาคาร ตัวเลขที่อิง MLR ยังไม่ครบ</p>' : ''}</div>`;
    }

    // running cost chart
    const series = sims.map((s, i) => (s.never ? null : { name: cfg.opts[i].name, color: RF_COLORS[i % RF_COLORS.length], points: s.points, dash: i === 0, step: false })).filter(Boolean);
    legend($('#rf-legend'), series);
    if (series.length) lineChart($('#rf-chart'), { series, height: 220, yMin: 0, xLabel: (t, long) => (long ? dayMonth(t) : monthYear(t)) });

    // what to do, and when
    const D = isoMs(d.iso), bank = l.plan?.bank || 'ธนาคารเดิม';
    const steps = [
      [addMonths(D, -4), 'ขอข้อเสนอ', `ถาม${esc(bank)}ว่ารีไทม์ได้ดอกเบี้ยเท่าไร ค่าธรรมเนียมเท่าไร แล้วขอข้อเสนอรีไฟแนนซ์จากธนาคารอื่น 2–3 แห่ง จากนั้นแก้ตัวเลขด้านบน`],
      [addMonths(D, -3), 'ต่อรอง', `เอาข้อเสนอรีไฟแนนซ์ที่ดีที่สุดไปให้${esc(bank)}ดู ธนาคารเดิมมักลดดอกเบี้ยรีไทม์ลงมาให้ใกล้เคียง`],
      [addMonths(D, -2), 'ถ้าจะรีไฟแนนซ์', 'ยื่นกู้กับธนาคารใหม่ การประเมินราคาและอนุมัติใช้เวลาราว 1–2 เดือน นัดวันจดจำนองให้หลังวันครบสัญญา จะได้ไม่โดนค่าปรับ'],
      [D, 'วันครบสัญญา', 'เซ็นรีไทม์กับธนาคารเดิม หรือไปจดจำนองที่กรมที่ดินกับธนาคารใหม่ แล้วกลับมาแก้ดอกเบี้ยของสินเชื่อนี้ที่ปุ่ม "แก้ไข"'],
    ];
    const now = Date.now();
    $('#rf-steps').innerHTML = steps.map(([t, h, body]) => `<li class="${t < now ? 'past' : ''}"><span class="rf-step-when">${monthYear(t)}</span><b>${h}</b><p>${body}</p></li>`).join('')
      + '<li class="rf-step-note"><b>เช็กในสัญญาเดิม</b><p>อัตราดอกเบี้ยหลังปีที่ 3, ค่าปรับไถ่ถอนก่อนกำหนด, และประกัน MRTA เดิมขอคืนเบี้ยส่วนที่เหลือได้ไหม</p></li>';
  }

  // ----- editing -----
  const refiLoan = () => state.loans.find((x) => x.id === state.sel);
  function refiEdit(fn, { rebuild = false } = {}) {
    const l = refiLoan();
    if (!l) return;
    fn(refiCfg(l));
    refiSave(l);
    if (rebuild) refiBuilt = '';
    if (rebuild) renderRefi(loanView(l)); else refiUpdate(l);
  }
  $('#rf-date').addEventListener('change', (e) => refiEdit((c) => { const l = refiLoan(); c.date = e.target.value && e.target.value !== refiDates(l, { ...c, date: '' }).auto ? e.target.value : ''; }));
  $('#rf-bal').addEventListener('input', (e) => refiEdit((c) => { c.bal = e.target.value; }));
  $('#rf-shift').addEventListener('change', (e) => refiEdit((c) => { c.shift = Number(e.target.value); }));
  $('#rf-tax').addEventListener('change', (e) => refiEdit((c) => { c.tax = Number(e.target.value); }));
  $('#rf-term').addEventListener('input', (e) => { const y = Number(e.target.value); if (y >= 1 && y <= 40) refiEdit((c) => { c.term = y; }); });
  document.querySelectorAll('[name=rf_h]').forEach((r) => r.addEventListener('change', () => refiEdit((c) => { c.horizon = Number(r.value); })));
  $('#rf-reset').addEventListener('click', () => {
    const l = refiLoan();
    if (!l || !confirm('ล้างตัวเลขที่แก้ไว้ แล้วกลับไปใช้ตัวเลขตัวอย่าง?')) return;
    refiAll[l.id] = refiDefaults(l);
    refiSave(l);
    refiBuilt = '';
    renderRefi(loanView(l));
  });
  $('#rf-add').addEventListener('click', () => refiEdit((c) => {
    if (c.opts.length >= RF_MAX) return;
    const used = new Set(c.opts.map((o) => o.bank));
    const bank = state.banks.map((b) => b.bank).find((b) => !used.has(b)) || '';
    c.opts.push({ kind: 'refinance', name: `รีไฟแนนซ์ไป${bank || 'ธนาคารใหม่'}`, bank, pay: '', rates: [rule('fixed', 2.7), rule('mlr', -3.5), rule('mlr', -3.5), rule('mlr', -1)], fees: refiFees(), financed: false });
  }, { rebuild: true }));
  const optsEl = $('#rf-opts');
  function onOptField(e) {
    const t = e.target, li = t.closest('.rf-opt');
    if (!li) return;
    const i = Number(li.dataset.i);
    const ds = t.dataset;
    refiEdit((c) => {
      const o = c.opts[i];
      if (ds.f === 'name') o.name = t.value;
      else if (ds.f === 'bank') {
        const was = o.name.endsWith(o.bank) && o.bank;
        o.bank = t.value;
        if (was) { o.name = o.name.slice(0, -was.length) + t.value; li.querySelector('.rf-name').value = o.name; }
      } else if (ds.f === 'pay') o.pay = t.value;
      else if (ds.f === 'financed') o.financed = t.checked;
      else if (ds.rk != null || ds.rv != null) {
        const k = Number(ds.rk ?? ds.rv), kind = li.querySelector(`[data-rk="${k}"]`).value, val = Math.abs(Number(li.querySelector(`[data-rv="${k}"]`).value) || 0);
        o.rates[k] = kind === 'fixed' ? rule('fixed', val) : rule('mlr', kind === 'mlr-' ? -val : val);
      } else if (ds.fl != null) o.fees[Number(ds.fl)].label = t.value;
      else if (ds.fv != null) o.fees[Number(ds.fv)].v = Number(t.value) || 0;
      else if (ds.ft != null) o.fees[Number(ds.ft)].t = t.value;
    });
  }
  optsEl.addEventListener('input', onOptField);
  optsEl.addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    const i = Number(b.closest('.rf-opt').dataset.i);
    if (b.dataset.del) refiEdit((c) => { c.opts.splice(i, 1); }, { rebuild: true });
    else if (b.dataset.fdel != null) refiEdit((c) => { c.opts[i].fees.splice(Number(b.dataset.fdel), 1); }, { rebuild: true });
    else if (b.dataset.fadd) refiEdit((c) => { c.opts[i].fees.push(fee('ค่าใช้จ่ายอื่น', 'baht', 0)); }, { rebuild: true });
  });

  // ---------- the loan being compared ----------
  function render() {
    $('#rf-loading').hidden = true;
    // house loans only (house insurance is paid off with the house loan, not refinanced); other reducing loans when there is no house loan
    const ok = state.loans.filter(eligible), houses = ok.filter((l) => l.type === 'house');
    const loans = houses.length ? houses : ok.filter((l) => l.type !== 'insurance');
    $('#rf-empty').hidden = loans.length > 0;
    $('#rf-loan').hidden = !loans.length;
    if (!loans.length) { $('#db-refi').hidden = true; return; }
    if (!loans.some((l) => l.id === state.sel)) state.sel = loans[0].id;
    const l = loans.find((x) => x.id === state.sel), v = loanView(l);

    $('#rf-pick-wrap').hidden = loans.length < 2;
    $('#rf-pick').innerHTML = loans.map((x) => `<option value="${esc(x.id)}"${x.id === l.id ? ' selected' : ''}>${esc(x.name)}</option>`).join('');
    $('#rf-to-debts').href = '../debts/';
    $('#rf-loan-name').textContent = l.name;
    $('#rf-loan-meta').textContent = [l.plan?.bank ? `ธนาคาร${l.plan.bank}` : '', l.plan ? `เริ่มสัญญา ${dayMonth(isoMs(l.plan.from))}` : `เริ่มบันทึก ${dayMonth(isoMs(l.start))}`].filter(Boolean).join(' · ');
    $('#rl-bal').textContent = money(v.rp.bal, 0);
    $('#rl-rate').textContent = `${num(rateNow(l), 2)}%`;
    $('#rl-rate-sub').textContent = l.plan ? ruleText(l.plan, l.plan.periods[periodIndex(l.plan, today())], today()) : 'อัตราเดียวตลอด';
    $('#rl-pay').textContent = money(installmentNow(l), 0);
    // the next step-up in the bank's schedule, if any
    const nextPay = l.plan?.periods.map((p, k) => ({ p, from: k ? periodEnd(l.plan, k - 1) : l.plan.from }))
      .find((x) => x.from > today() && Number(x.p.pay) > 0 && Number(x.p.pay) !== installmentNow(l));
    $('#rl-pay-sub').textContent = nextPay ? `${monthYear(isoMs(nextPay.from))} ขึ้นเป็น ${money(Number(nextPay.p.pay), 0)}` : '';
    const d = refiDates(l, refiCfg(l));
    $('#rl-end').textContent = dayMonth(isoMs(d.lockEnd));
    const left = Math.round((isoMs(d.lockEnd) - Date.now()) / (DAY * 30.44));
    $('#rl-end-sub').textContent = left > 0 ? `อีก ${span(left)}` : 'หมดแล้ว';

    renderRefi(v);
  }
  $('#rf-pick').addEventListener('change', (e) => {
    state.sel = e.target.value;
    history.replaceState(null, '', `?loan=${encodeURIComponent(state.sel)}`);
    refiBuilt = '';
    render();
  });
  let rw;
  window.addEventListener('resize', () => { clearTimeout(rw); rw = setTimeout(() => { const l = refiLoan(); if (l && !$('#db-refi').hidden) refiUpdate(l); }, 150); });

  // offers saved from another device win over this browser's copy
  async function loadPlans() {
    try {
      const v = (await api({ action: 'getSettings' })).settings?.refi_plans;
      const rp = typeof v === 'string' ? JSON.parse(v) : v;
      if (!rp || typeof rp !== 'object' || JSON.stringify(rp) === localStorage.getItem(RF_KEY)) return false;
      for (const k of Object.keys(rp)) refiAll[k] = rp[k];
      localStorage.setItem(RF_KEY, JSON.stringify(rp));
      return true;
    } catch { return false; }
  }

  async function start() {
    state.sel = new URLSearchParams(location.search).get('loan');
    const mlrReady = fetchMlr(), plansReady = loadPlans();
    try {
      state.loans = await loadAll();
      render();
      mlrReady.then(() => { refiBuilt = ''; render(); });
      plansReady.then((changed) => { if (changed) { refiBuilt = ''; render(); } });
      $('#rf-updated').textContent = `อัปเดต ${new Date().toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit' })}`;
    } catch (ex) {
      $('#rf-loading').hidden = true;
      showError($('#rf-error'), ex.message);
    }
  }
  start();
})();
