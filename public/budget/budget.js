// Salary split page: money in each month (Income tab), how it was divided (Allocations tab),
// with debt installments taken from the debts page and stock purchases from the investment page.
(() => {
  const {
    api, $, esc, money, num, TH_MONTHS, today, isoMs, dayMonth, showError, loadAll,
  } = DebtCore;

  const GROUPS = [
    { key: 'debt', name: 'หนี้', hint: 'ค่างวดที่บันทึกจ่ายในหน้าหนี้หรือ Telegram จะขึ้นที่นี่' },
    { key: 'need', name: 'จำเป็น', hint: 'อาหาร ค่าน้ำไฟ เดินทาง' },
    { key: 'save', name: 'ออมและลงทุน', hint: 'เงินสำรอง และยอดซื้อหุ้นหรือกองทุนที่บันทึกไว้' },
    { key: 'want', name: 'ใช้ส่วนตัว', hint: 'ช้อปปิ้ง เที่ยว งานอดิเรก' },
  ];
  const GROUP = Object.fromEntries(GROUPS.map((g) => [g.key, g]));
  const SOURCES = { salary: 'เงินเดือน', bonus: 'โบนัส', other: 'เงินเข้าอื่นๆ' };
  const EDIT_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 20h4L19 9l-4-4L4 16v4zM13.5 6.5l4 4" /></svg>';
  const PLUS_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg>';

  const state = { incomes: [], allocs: [], loans: [], trades: [], month: today().slice(0, 7), busy: false };

  // ---------- months ----------
  const ymOf = (iso) => String(iso || '').slice(0, 7);
  const shiftMonth = (ym, n) => { const [y, m] = ym.split('-').map(Number); const d = new Date(y, m - 1 + n, 1); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`; };
  const monthName = (ym, short = false) => { const [y, m] = ym.split('-').map(Number); return short ? TH_MONTHS[m - 1] : `${TH_MONTHS[m - 1]} ${y + 543}`; };
  const lastDay = (ym) => { const [y, m] = ym.split('-').map(Number); return new Date(y, m, 0).getDate(); };

  // ---------- rows ----------
  const fromIncome = (r) => ({ id: r.id, date: r.date, source: r.source, amount: Number(r.amount) || 0, note: r.note || '' });
  const fromAlloc = (r) => ({ id: r.id, month: String(r.month || ''), category: r.category, group: GROUP[r.group] ? r.group : 'need', amount: Number(r.amount) || 0, note: r.note || '', created: r.created_at || '' });

  // ---------- one month's numbers ----------
  // debt payments recorded that month (debts page or Telegram); installments not yet recorded are not shown
  function debtRows(ym) {
    const out = [];
    const end = `${ym}-${String(lastDay(ym)).padStart(2, '0')}`;
    for (const l of state.loans) {
      if (!l.start || l.start > end) continue;
      const paid = l.pays.filter((p) => ymOf(p.date) === ym);
      if (!paid.length) continue;
      const regular = paid.filter((p) => !p.extra).reduce((s, p) => s + p.amount, 0);
      const extra = paid.filter((p) => p.extra).reduce((s, p) => s + p.amount, 0);
      out.push({ loan: l, amount: regular + extra, extra });
    }
    return out;
  }
  // stock and fund purchases recorded that month (investment page or Telegram), in baht; the details stay on the investment page
  function boughtIn(ym) {
    const out = { stock: 0, fund: 0, unknown: 0 };
    for (const t of state.trades) {
      if (t.side !== 'BUY' || ymOf(t.date) !== ym) continue;
      const cur = t.currency || 'THB';
      const fx = cur === 'THB' ? 1 : Number(t.fx_thb) || 0;
      const cost = (Number(t.qty) || 0) * (Number(t.price) || 0) + (Number(t.fee) || 0);
      if (fx) out[t.asset === 'fund' ? 'fund' : 'stock'] += cost * fx; else out.unknown++;
    }
    return out;
  }
  function monthData(ym) {
    const incomes = state.incomes.filter((r) => ymOf(r.date) === ym).sort((a, b) => a.date.localeCompare(b.date));
    const allocs = state.allocs.filter((r) => r.month === ym).sort((a, b) => a.created.localeCompare(b.created));
    const debts = debtRows(ym);
    const bought = boughtIn(ym);
    const by = { debt: 0, need: 0, save: 0, want: 0 };
    for (const a of allocs) by[a.group] += a.amount;
    for (const d of debts) by.debt += d.amount;
    by.save += bought.stock + bought.fund;
    const income = incomes.reduce((s, r) => s + r.amount, 0);
    const split = by.debt + by.need + by.save + by.want;
    return { ym, incomes, allocs, debts, bought, by, income, split, left: income - split };
  }

  // ---------- render ----------
  const pct = (v, of) => (of > 0 ? `${Math.round((v / of) * 100)}%` : '');
  function render() {
    const d = monthData(state.month);
    const thisMonth = today().slice(0, 7);
    $('#m-title').textContent = monthName(state.month);
    $('#m-today').hidden = state.month === thisMonth;
    $('#in-title').textContent = state.month === thisMonth ? 'เงินเข้าเดือนนี้' : `เงินเข้า ${monthName(state.month)}`;

    // copy last month: only on an empty month, from the nearest earlier month that has slices
    const prev = [...new Set(state.allocs.map((a) => a.month))].filter((m) => m < state.month).sort().pop();
    $('#b-copy').hidden = !!d.allocs.length || !prev;
    $('#b-copy').dataset.from = prev || '';
    $('#b-copy-label').textContent = prev === shiftMonth(state.month, -1) ? 'แบ่งเหมือนเดือนก่อน' : `แบ่งเหมือน ${prev ? monthName(prev) : ''}`;

    // money in
    $('#in-total').textContent = money(d.income, 0);
    $('#in-empty').hidden = !!d.incomes.length;
    $('#in-list').innerHTML = d.incomes.map((r) => `<li>
      <span class="bg-in-src">${SOURCES[r.source] || 'เงินเข้า'}</span>
      <span class="muted">${dayMonth(isoMs(r.date))}${r.note ? ` · ${esc(r.note)}` : ''}</span>
      <b>${money(r.amount, 0)}</b>
      <button class="inv-act" type="button" data-edit-in="${esc(r.id)}" aria-label="แก้ไข ${SOURCES[r.source] || 'เงินเข้า'} ${dayMonth(isoMs(r.date))}">${EDIT_ICON}</button>
    </li>`).join('');

    // the bar: groups in fixed order, then what is not split yet
    const base = Math.max(d.income, d.split);
    const segs = GROUPS.filter((g) => d.by[g.key] > 0).map((g) => `<i data-g="${g.key}" style="flex:${d.by[g.key]}" title="${g.name} ${money(d.by[g.key], 0)}"></i>`);
    if (d.left > 0) segs.push(`<i data-g="left" style="flex:${d.left}" title="ยังไม่แบ่ง ${money(d.left, 0)}"></i>`);
    $('#split').innerHTML = base > 0 ? segs.join('') : '<i data-g="left" style="flex:1"></i>';
    $('#split').setAttribute('aria-label', GROUPS.map((g) => `${g.name} ${money(d.by[g.key], 0)}`).join(', ') + (d.left > 0 ? `, ยังไม่แบ่ง ${money(d.left, 0)}` : ''));
    $('#legend').innerHTML = GROUPS.filter((g) => d.by[g.key] > 0).map((g) => `<li><span class="bg-sw" data-g="${g.key}"></span>${g.name} <b>${pct(d.by[g.key], d.income) || money(d.by[g.key], 0)}</b></li>`).join('')
      + (d.income > 0 && d.left > 0.5 ? `<li><span class="bg-sw" data-g="left"></span>ยังไม่แบ่ง <b>${money(d.left, 0)}</b></li>` : '')
      + (d.left < -0.5 ? `<li class="bg-over">แบ่งเกินเงินเข้า <b>${money(-d.left, 0)}</b></li>` : '');

    renderGroups(d);
    renderYear();
    renderHistory();
  }

  function renderGroups(d) {
    $('#groups').innerHTML = GROUPS.map((g) => {
      const rows = [];
      if (g.key === 'debt') {
        for (const x of d.debts) {
          rows.push(`<li class="bg-row bg-auto">
            <span class="bg-cat">${esc(x.loan.name)}${x.extra ? `<small class="bg-tag">โปะ ${money(x.extra, 0)}</small>` : ''}</span>
            <span class="bg-amt">${money(x.amount, 0)}</span>
            <a class="inv-act" href="../debts/" aria-label="ดู ${esc(x.loan.name)} ในหน้าหนี้"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 6l6 6-6 6" /></svg></a>
          </li>`);
        }
      }
      if (g.key === 'save') {
        // only the month's totals; each trade is on the investment page
        for (const [k, name] of [['stock', 'ซื้อหุ้น'], ['fund', 'ซื้อกองทุน']]) {
          if (!(d.bought[k] > 0)) continue;
          rows.push(`<li class="bg-row bg-auto">
            <span class="bg-cat">${name}</span>
            <span class="bg-amt">${money(d.bought[k], 0)}</span>
            <a class="inv-act" href="../invest/" aria-label="ดูรายการ${name}ในหน้าการลงทุน"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 6l6 6-6 6" /></svg></a>
          </li>`);
        }
      }
      for (const a of d.allocs.filter((x) => x.group === g.key)) {
        rows.push(`<li class="bg-row">
          <span class="bg-cat">${esc(a.category)}${a.note ? `<small class="muted">${esc(a.note)}</small>` : ''}</span>
          <span class="bg-amt">${money(a.amount, 0)}</span>
          <button class="inv-act" type="button" data-edit-al="${esc(a.id)}" aria-label="แก้ไข ${esc(a.category)}">${EDIT_ICON}</button>
        </li>`);
      }
      const note = g.key === 'save' && d.bought.unknown
        ? `<p class="bg-note muted">ไม่รวม ${d.bought.unknown} รายการซื้อที่ไม่มีอัตราแลกเปลี่ยน <a href="../invest/">ดูหน้าการลงทุน</a></p>`
        : '';
      return `<div class="bg-group" data-g="${g.key}">
        <div class="bg-group-head">
          <h3><span class="bg-sw" data-g="${g.key}"></span>${g.name}</h3>
          <span class="muted small">${pct(d.by[g.key], d.income)}</span>
          <b>${money(d.by[g.key], 0)}</b>
        </div>
        ${rows.length ? `<ul class="bg-rows">${rows.join('')}</ul>` : `<p class="muted small bg-group-empty">${g.hint}</p>`}
        ${note}
        <button class="bg-add" type="button" data-add="${g.key}">${PLUS_ICON}เพิ่มรายการ${g.key === 'debt' ? 'หนี้อื่น' : ''}</button>
      </div>`;
    }).join('');
  }

  function renderYear() {
    const y = state.month.slice(0, 4);
    const months = [];
    // only months with money in count, so a month without a recorded salary doesn't skew the shares
    for (let m = `${y}-01`; m <= state.month; m = shiftMonth(m, 1)) { const d = monthData(m); if (d.income > 0) months.push(d); }
    const income = months.reduce((s, d) => s + d.income, 0);
    const by = { debt: 0, need: 0, save: 0, want: 0 };
    for (const d of months) for (const k in by) by[k] += d.by[k];
    $('#y-title').textContent = `ออมและลงทุนปี ${Number(y) + 543}`;
    $('#y-rate').textContent = income > 0 ? pct(by.save, income) : '–';
    $('#y-sub').textContent = income > 0 ? `${money(by.save, 0)} จากเงินเข้า ${money(income, 0)}` : 'บันทึกเงินเข้าก่อน แล้วจะเห็นสัดส่วนที่เก็บได้';
    $('#y-stats').innerHTML = income > 0 ? GROUPS.filter((g) => g.key !== 'save').map((g) => `<div><dt><span class="bg-sw" data-g="${g.key}"></span>${g.name}</dt><dd>${pct(by[g.key], income)}</dd></div>`).join('') : '';
  }

  function renderHistory() {
    const months = [];
    for (let i = 5; i >= 0; i--) months.push(monthData(shiftMonth(state.month, -i)));
    const top = Math.max(1, ...months.map((d) => Math.max(d.income, d.split)));
    $('#h-bars').innerHTML = months.map((d) => {
      const tip = [`${monthName(d.ym)}`, `เงินเข้า ${money(d.income, 0)}`, ...GROUPS.filter((g) => d.by[g.key] > 0).map((g) => `${g.name} ${money(d.by[g.key], 0)}`)].join('\n');
      const segs = GROUPS.filter((g) => d.by[g.key] > 0).reverse().map((g) => `<i data-g="${g.key}" style="height:${(d.by[g.key] / top) * 100}%"></i>`).join('');
      return `<button type="button" class="bg-bar${d.ym === state.month ? ' on' : ''}" data-month="${d.ym}" title="${esc(tip)}" aria-label="${esc(tip.replace(/\n/g, ', '))}">
        <span class="bg-bar-plot">${d.income > 0 ? `<span class="bg-bar-in" style="bottom:${(d.income / top) * 100}%"></span>` : ''}<span class="bg-bar-stack">${segs}</span></span>
        <span class="bg-bar-lbl">${monthName(d.ym, true)}</span>
      </button>`;
    }).join('');
  }

  // ---------- money in: add / edit ----------
  const idialog = $('#i-dialog'), iform = $('#in-form');
  let editingIn = null;
  function openIncome(row) {
    editingIn = row || null;
    iform.reset();
    showError($('#i-error'), '');
    $('#i-title').textContent = row ? 'แก้ไขเงินเข้า' : 'บันทึกเงินเข้า';
    $('#i-delete').hidden = !row;
    disarmDelete($('#i-delete'));
    const thisMonth = today().slice(0, 7);
    iform.date.value = row ? row.date : state.month === thisMonth ? today() : `${state.month}-${String(Math.min(25, lastDay(state.month))).padStart(2, '0')}`;
    iform.source.value = row ? row.source : state.incomes.some((r) => ymOf(r.date) === state.month && r.source === 'salary') ? 'other' : 'salary';
    // a new salary starts from the last one, which rarely changes
    const lastSalary = [...state.incomes].filter((r) => r.source === 'salary').sort((a, b) => a.date.localeCompare(b.date)).pop();
    iform.amount.value = row ? row.amount : iform.source.value === 'salary' && lastSalary ? lastSalary.amount : '';
    iform.note.value = row ? row.note : '';
    idialog.showModal();
    (row ? iform.amount : iform.amount.value ? iform.date : iform.amount).focus();
  }
  iform.addEventListener('submit', async (e) => {
    e.preventDefault();
    const amount = Number(iform.amount.value), date = iform.date.value;
    if (!date) return showError($('#i-error'), 'ใส่วันที่เงินเข้า');
    if (!(amount > 0)) return showError($('#i-error'), 'ใส่ยอดที่เข้าบัญชี');
    const row = { date, source: iform.source.value, amount, note: iform.note.value.trim() };
    await save($('#i-submit'), $('#i-error'), async () => {
      if (editingIn) {
        const j = await api({ action: 'update', sheet: 'income', id: editingIn.id, row });
        Object.assign(editingIn, fromIncome({ ...j.row, id: editingIn.id }));
      } else {
        const j = await api({ action: 'add', sheet: 'income', row });
        state.incomes.push(fromIncome(j.row));
      }
      state.month = ymOf(date);
      idialog.close();
      toast(`${editingIn ? 'แก้ไข' : 'บันทึก'}${SOURCES[row.source]} ${money(amount, 0)} แล้ว`);
    });
  });
  $('#i-delete').addEventListener('click', async () => {
    if (!editingIn || !armDelete($('#i-delete'))) return;
    await save($('#i-delete'), $('#i-error'), async () => {
      await api({ action: 'delete', sheet: 'income', id: editingIn.id });
      state.incomes = state.incomes.filter((r) => r !== editingIn);
      idialog.close();
      toast('ลบรายการเงินเข้าแล้ว');
    });
  });
  $('#i-close').addEventListener('click', () => idialog.close());

  // ---------- slices: add / edit ----------
  const adialog = $('#a-dialog'), aform = $('#al-form');
  let editingAl = null;
  function catsFor(group) {
    const seen = new Map();
    for (const a of state.allocs) if (a.group === group && !seen.has(a.category)) seen.set(a.category, a);
    return [...seen.keys()];
  }
  function updateLeft() {
    const d = monthData(state.month);
    const amount = Number(aform.amount.value) || 0;
    const left = d.left + (editingAl ? editingAl.amount : 0) - amount;
    $('#a-left').textContent = d.income > 0 ? (left >= 0 ? `เหลือที่ยังไม่แบ่ง ${money(left, 0)}` : `แบ่งเกินเงินเข้า ${money(-left, 0)}`) : '';
    $('#a-left').classList.toggle('warn', left < 0);
  }
  function openAlloc(row, group) {
    editingAl = row || null;
    aform.reset();
    showError($('#a-error'), '');
    $('#a-title').textContent = row ? 'แก้ไขรายการ' : `เพิ่มรายการ ${monthName(state.month)}`;
    $('#a-delete').hidden = !row;
    disarmDelete($('#a-delete'));
    aform.group.value = row ? row.group : group || 'need';
    aform.category.value = row ? row.category : '';
    aform.amount.value = row ? row.amount : '';
    aform.note.value = row ? row.note : '';
    fillCats();
    updateLeft();
    adialog.showModal();
    (row ? aform.amount : aform.category).focus();
  }
  function fillCats() { $('#a-cats').innerHTML = catsFor(aform.group.value).map((c) => `<option value="${esc(c)}"></option>`).join(''); }
  aform.addEventListener('change', (e) => { if (e.target.name === 'group') fillCats(); });
  aform.amount.addEventListener('input', updateLeft);
  // picking a name used before fills in last month's amount for it
  aform.category.addEventListener('change', () => {
    if (editingAl || aform.amount.value) return;
    const last = [...state.allocs].filter((a) => a.category === aform.category.value.trim()).sort((a, b) => a.month.localeCompare(b.month)).pop();
    if (last) { aform.amount.value = last.amount; aform.group.value = last.group; updateLeft(); }
  });
  aform.addEventListener('submit', async (e) => {
    e.preventDefault();
    const category = aform.category.value.trim(), amount = Number(aform.amount.value);
    if (!category) return showError($('#a-error'), 'ใส่ชื่อรายการ');
    if (!(amount >= 0) || aform.amount.value === '') return showError($('#a-error'), 'ใส่ยอดที่แบ่ง');
    const row = { month: editingAl ? editingAl.month : state.month, category, group: aform.group.value, amount, note: aform.note.value.trim() };
    await save($('#a-submit'), $('#a-error'), async () => {
      if (editingAl) {
        const j = await api({ action: 'update', sheet: 'allocations', id: editingAl.id, row });
        Object.assign(editingAl, fromAlloc({ ...j.row, id: editingAl.id, created_at: editingAl.created }));
      } else {
        const j = await api({ action: 'add', sheet: 'allocations', row });
        state.allocs.push(fromAlloc(j.row));
      }
      adialog.close();
      toast(`${editingAl ? 'แก้ไข' : 'เพิ่ม'} ${category} ${money(amount, 0)} แล้ว`);
    });
  });
  $('#a-delete').addEventListener('click', async () => {
    if (!editingAl || !armDelete($('#a-delete'))) return;
    await save($('#a-delete'), $('#a-error'), async () => {
      await api({ action: 'delete', sheet: 'allocations', id: editingAl.id });
      state.allocs = state.allocs.filter((a) => a !== editingAl);
      adialog.close();
      toast(`ลบ ${editingAl.category} แล้ว`);
    });
  });
  $('#a-close').addEventListener('click', () => adialog.close());

  // ---------- copy an earlier month's slices ----------
  $('#b-copy').addEventListener('click', async () => {
    const from = $('#b-copy').dataset.from;
    const src = state.allocs.filter((a) => a.month === from);
    if (!src.length || state.busy) return;
    const btn = $('#b-copy');
    btn.disabled = true; state.busy = true;
    showError($('#bg-error'), '');
    try {
      for (const a of src) {
        const j = await api({ action: 'add', sheet: 'allocations', row: { month: state.month, category: a.category, group: a.group, amount: a.amount, note: a.note } });
        state.allocs.push(fromAlloc(j.row));
      }
      toast(`คัดลอก ${src.length} รายการจาก ${monthName(from)} แล้ว แก้ยอดที่เปลี่ยนได้เลย`);
    } catch (err) {
      showError($('#bg-error'), `คัดลอกไม่ครบ: ${err.message}`);
    } finally {
      btn.disabled = false; state.busy = false;
      render();
    }
  });

  // ---------- shared ----------
  // Delete takes two taps, like the debts page: the first turns the button into "ยืนยันลบ".
  // (No confirm() box: some browsers, the app's own preview among them, never show it.)
  function armDelete(btn) {
    if (btn.dataset.confirm === '1') return true;
    btn.dataset.confirm = '1';
    btn.textContent = 'ยืนยันลบ';
    return false;
  }
  function disarmDelete(btn) { btn.dataset.confirm = ''; btn.textContent = 'ลบรายการ'; }

  async function save(btn, errEl, fn) {
    if (state.busy) return;
    state.busy = true; btn.disabled = true;
    showError(errEl, '');
    try { await fn(); render(); } catch (err) { showError(errEl, err.message); } finally { state.busy = false; btn.disabled = false; }
  }
  let toastTimer;
  function toast(msg) {
    const el = $('#inv-toast');
    el.textContent = msg; el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { el.hidden = true; }, 3500);
  }

  $('#m-prev').addEventListener('click', () => { state.month = shiftMonth(state.month, -1); render(); });
  $('#m-next').addEventListener('click', () => { state.month = shiftMonth(state.month, 1); render(); });
  $('#m-today').addEventListener('click', () => { state.month = today().slice(0, 7); render(); });
  $('#in-add').addEventListener('click', () => openIncome());
  document.addEventListener('click', (e) => {
    const t = e.target.closest('[data-edit-in],[data-edit-al],[data-add],[data-month]');
    if (!t) return;
    if (t.dataset.editIn) openIncome(state.incomes.find((r) => r.id === t.dataset.editIn));
    else if (t.dataset.editAl) openAlloc(state.allocs.find((r) => r.id === t.dataset.editAl));
    else if (t.dataset.add) openAlloc(null, t.dataset.add);
    else if (t.dataset.month) { state.month = t.dataset.month; render(); }
  });

  async function start() {
    try {
      const [inc, al, loans, tr] = await Promise.all([
        api({ action: 'list', sheet: 'income' }),
        api({ action: 'list', sheet: 'allocations' }),
        loadAll().catch(() => []),
        api({ action: 'list', sheet: 'trades' }).catch(() => ({ rows: [] })),
      ]);
      state.incomes = inc.rows.map(fromIncome);
      state.allocs = al.rows.map(fromAlloc);
      state.loans = loans;
      state.trades = tr.rows;
      $('#bg-loading').hidden = true;
      $('#bg-page').hidden = false;
      window.moneyInputs?.();
      render();
      $('#bg-updated').textContent = `อัปเดต ${new Date().toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit' })}`;
    } catch (err) {
      $('#bg-loading').hidden = true;
      showError($('#bg-error'), /run setup|unknown_sheet/.test(err.message)
        ? 'ฐานข้อมูลยังไม่มีแท็บ Income และ Allocations ต้องอัปเดต Apps Script เป็นเวอร์ชัน 13 แล้วรัน setupBudget() ก่อน'
        : err.message);
    }
  }
  start();
})();
