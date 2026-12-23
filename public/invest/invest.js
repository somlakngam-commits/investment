// Investment page: records buy/sell trades in the Google Sheet (via the Apps Script API)
// and shows what is held, valued with live prices from the stock board's own server.
(() => {
  const API = window.APP_CONFIG && window.APP_CONFIG.sheetApi;
  const KEY_NAME = 'stockboard.dbkey.v1';
  const $ = (s) => document.querySelector(s);

  const state = { key: null, allTrades: [], allRecs: [], goals: [], port: localStorage.getItem('stockboard.port.v1') || '', cal: [], quotes: new Map(), divs: new Map(), editing: null, confirmDel: null, divEditing: null, divDel: null, recYear: null };

  // ---------- formatting ----------
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const num = (v, d = 2) => (v == null || !isFinite(v) ? '–' : Number(v).toLocaleString('th-TH', { minimumFractionDigits: d, maximumFractionDigits: d }));
  const qtyText = (v) => (v == null ? '–' : Number(v).toLocaleString('th-TH', { maximumFractionDigits: 6 }));
  const SIGN = { THB: '฿', USD: '$', JPY: '¥', HKD: 'HK$', EUR: '€', GBP: '£', SGD: 'S$', CNY: '¥' };
  const money = (v, cur = 'THB', d = 2) => (v == null || !isFinite(v) ? '–' : `${v < 0 ? '−' : ''}${SIGN[cur] || cur + ' '}${num(Math.abs(v), d)}`);
  const signed = (v, cur = 'THB') => (v == null || !isFinite(v) ? '–' : `${v > 0 ? '+' : ''}${money(v, cur)}`);
  const pct = (v) => (v == null || !isFinite(v) ? '' : `${v > 0 ? '+' : v < 0 ? '−' : ''}${num(Math.abs(v), 2)}%`);
  const tone = (v) => (v > 0 ? 'up' : v < 0 ? 'down' : '');
  const thDate = (iso) => (iso ? new Date(`${iso}T00:00:00`).toLocaleDateString('th-TH', { day: 'numeric', month: 'short', year: '2-digit' }) : '');
  const today = () => new Date().toLocaleDateString('en-CA'); // yyyy-mm-dd in local time

  // ---------- portfolios: one per goal (goals live in Settings, shared with the growth page) ----------
  // A trade belongs to the goal in its goal column; with a single goal, unassigned trades belong to it too.
  // state.trades / state.recs are what the chosen portfolio shows; the full lists stay in allTrades / allRecs.
  const goalOf = (t) => (state.goals.some((g) => g.id === t.goal) ? t.goal : state.goals.length === 1 ? state.goals[0].id : '');
  const inPort = (t, port = state.port) => !port || (port === 'none' ? !goalOf(t) : goalOf(t) === port);
  Object.defineProperty(state, 'trades', {
    get() { return state.port ? state.allTrades.filter((t) => inPort(t)) : state.allTrades; },
    set(v) { state.allTrades = v; },
  });
  Object.defineProperty(state, 'recs', {
    // recorded dividends follow the stocks: a portfolio shows those of the symbols it trades
    get() { if (!state.port) return state.allRecs; const syms = new Set(state.trades.map((t) => t.symbol)); return state.allRecs.filter((r) => syms.has(r.symbol)); },
    set(v) { state.allRecs = v; },
  });
  // the code alone, without Yahoo's market suffix (PTT.BK → PTT, 7203.T → 7203)
  const shortSym = (s) => String(s ?? '').replace(/\.[A-Z]{1,3}$/, '');
  const fundSyms = new Set(); // symbols known to be Thai mutual funds (priced by NAV, not by the stock stream)
  const isFund = (h) => h.asset === 'fund' || fundSyms.has(h.symbol);
  const fundNote = (sym) => { const q = state.quotes.get(sym); return q?.navDate ? `NAV ${thDate(q.navDate)}` : q?.error ? 'ไม่มี NAV' : ''; };

  // ---------- Google Sheet API ----------
  const ERRORS = {
    unauthorized: 'รหัสผ่านไม่ถูกต้อง',
    locked: 'ใส่รหัสผิดหลายครั้ง ระบบล็อกไว้ 15 นาที',
    not_configured: 'ยังไม่ได้ตั้งรหัสผ่าน (APP_KEY) ใน Apps Script',
    bad_date: 'วันที่ไม่ถูกต้อง', bad_symbol: 'ชื่อหุ้นไม่ถูกต้อง', bad_qty: 'จำนวนหุ้นไม่ถูกต้อง', bad_price: 'ราคาไม่ถูกต้อง',
    missing_symbol: 'กรุณาใส่ชื่อหุ้น',
    sec_not_configured: 'ยังไม่ได้ใส่ SEC_API_KEY ใน Apps Script', sec_bad_key: 'คีย์ API ของ ก.ล.ต. ไม่ถูกต้องหรือถูกยกเลิก',
    sec_rate_limited: 'เรียกข้อมูลกองทุนถี่เกินไป ลองใหม่อีกสักครู่', missing_qty: 'กรุณาใส่จำนวนหุ้น', missing_price: 'กรุณาใส่ราคา', missing_date: 'กรุณาเลือกวันที่',
  };
  async function api(body) {
    if (!API) throw new Error('ยังไม่ได้ตั้งค่า sheetApi ใน config.js');
    let r;
    try {
      r = await fetch(API, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify({ key: state.key, ...body }) });
    } catch {
      throw new Error('เชื่อมต่อฐานข้อมูลไม่ได้ ตรวจสอบอินเทอร์เน็ต');
    }
    const j = await r.json().catch(() => ({ ok: false, error: 'bad_response' }));
    if (!j.ok) { const e = new Error(ERRORS[j.error] || j.error || 'เกิดข้อผิดพลาด'); e.code = j.error; throw e; }
    return j;
  }

  // ---------- password gate ----------
  const gate = $('#gate');
  const app = $('#app');
  function showError(el, msg) { el.textContent = msg; el.hidden = !msg; }

  async function unlock(key, remember) {
    state.key = key;
    const { rows } = await api({ action: 'list', sheet: 'trades' });
    if (key) (remember ? localStorage : sessionStorage).setItem(KEY_NAME, key);
    state.trades = rows;
    await Promise.all([loadDivSheets(), loadSettings()]);
    gate.hidden = true;
    app.hidden = false;

    resetForm();
    render();
    loadPrices();
  }

  $('#gate-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = $('#gate-btn');
    btn.disabled = true; btn.textContent = 'กำลังตรวจสอบ…';
    showError($('#gate-error'), '');
    try {
      await unlock($('#gate-key').value, $('#gate-remember').checked);
    } catch (err) {
      state.key = null;
      showError($('#gate-error'), err.message);
    } finally {
      btn.disabled = false; btn.textContent = 'เข้าสู่หน้าการลงทุน';
    }
  });


  // ---------- holdings (average-cost method) ----------
  function fxNow(cur) {
    if (cur === 'THB') return 1;
    return state.quotes.get(`${cur}THB=X`)?.price ?? null;
  }

  function computeHoldings(excludeId = null) {
    const sorted = state.trades.filter((t) => t.id !== excludeId).sort((a, b) => (a.date > b.date ? 1 : a.date < b.date ? -1 : String(a.created_at).localeCompare(String(b.created_at))));
    const map = new Map();
    let realizedThb = 0;
    for (const t of sorted) {
      if (t.asset === 'fund') fundSyms.add(t.symbol);
      const cur = t.currency || 'THB';
      const fx = cur === 'THB' ? 1 : Number(t.fx_thb) || fxNow(cur) || 0;
      const qty = Number(t.qty) || 0;
      const price = Number(t.price) || 0;
      const fee = Number(t.fee) || 0;
      const h = map.get(t.symbol) || { symbol: t.symbol, currency: cur, asset: t.asset === 'fund' ? 'fund' : 'stock', qty: 0, cost: 0, costThb: 0, realizedThb: 0 };
      if (t.side === 'BUY') {
        h.qty += qty;
        h.cost += qty * price + fee;
        h.costThb += (qty * price + fee) * fx;
      } else if (h.qty > 0) {
        const sold = Math.min(qty, h.qty);
        const avg = h.cost / h.qty;
        const avgThb = h.costThb / h.qty;
        const gain = (sold * price - fee) * fx - avgThb * sold;
        h.realizedThb += gain;
        realizedThb += gain;
        h.cost -= avg * sold;
        h.costThb -= avgThb * sold;
        h.qty -= sold;
      }
      map.set(t.symbol, h);
    }
    const held = [...map.values()].filter((h) => h.qty > 1e-9).map((h) => {
      const q = state.quotes.get(h.symbol);
      const fx = fxNow(h.currency);
      const last = q?.price ?? null;
      const valueThb = last != null && fx != null ? last * h.qty * fx : null;
      return { ...h, avg: h.cost / h.qty, last, changePct: q?.changePct ?? null, valueThb, plThb: valueThb != null ? valueThb - h.costThb : null };
    });
    held.sort((a, b) => (b.valueThb ?? b.costThb) - (a.valueThb ?? a.costThb));
    return { held, realizedThb };
  }

  // ---------- render ----------
  // price-driven parts only: dashboard + holdings table (safe to redraw on every live tick)
  function renderLive(changed = new Map()) {
    const { held, realizedThb } = computeHoldings();
    const cost = held.reduce((s, h) => s + h.costThb, 0);
    const priced = held.every((h) => h.valueThb != null);
    const value = priced ? held.reduce((s, h) => s + h.valueThb, 0) : null;
    const pl = value != null ? value - cost : null;

    renderDash(held, cost, value, pl, realizedThb);
    const totalValue = value;

    $('#holdings').innerHTML = held.map((h) => {
      const plPct = h.plThb != null && h.costThb ? (h.plThb / h.costThb) * 100 : null;
      const dir = changed.get(h.symbol);
      const fl = dir ? ` flash-${dir}` : '';
      return `<tr data-sym="${esc(h.symbol)}">
        <td><b>${esc(shortSym(h.symbol))}</b><small>${isFund(h) ? 'กองทุน' : h.currency === 'THB' ? 'ไทย' : esc(h.currency)}</small></td>
        <td class="r">${qtyText(h.qty)}</td>
        <td class="r">${money(h.avg, h.currency, isFund(h) ? 4 : 2)}</td>
        <td class="r live${fl}">${money(h.last, h.currency, isFund(h) ? 4 : 2)}<small class="${tone(h.changePct)}">${isFund(h) ? fundNote(h.symbol) : pct(h.changePct)}</small></td>
        <td class="r live${fl} c-value">${h.valueThb != null ? money(h.valueThb) : '–'}<small>${h.valueThb != null && totalValue ? `${num((h.valueThb / totalValue) * 100, 1)}% ของพอร์ต` : ''}</small></td>
        <td class="r live${fl} ${tone(h.plThb)}">${signed(h.plThb)}<small class="${tone(h.plThb)}">${pct(plPct)}</small></td>
      </tr>`;
    }).join('');
    $('#holdings-empty').hidden = held.length > 0;
    renderYield(held);
    if (changed.size) setTimeout(() => document.querySelectorAll('#holdings .flash-up, #holdings .flash-down').forEach((td) => td.classList.remove('flash-up', 'flash-down')), 700);
  }

  // ---------- auto-redemption (funds) ----------
  const TH_MONTHS = ['ม.ค.', 'ก.พ.', 'มี.ค.', 'เม.ย.', 'พ.ค.', 'มิ.ย.', 'ก.ค.', 'ส.ค.', 'ก.ย.', 'ต.ค.', 'พ.ย.', 'ธ.ค.'];
  function renderAuto(held) {
    const autos = state.trades.filter((t) => t.kind === 'auto');
    const heldFunds = held.filter(isFund);
    $('#auto-card').hidden = !autos.length && !heldFunds.length;
    if ($('#auto-card').hidden) return;
    const year = today().slice(0, 4);
    const amt = (t) => (Number(t.qty) || 0) * (Number(t.price) || 0);
    const thisYear = autos.filter((t) => t.date.startsWith(year));
    const yearSum = thisYear.reduce((s, t) => s + amt(t), 0);
    const allSum = autos.reduce((s, t) => s + amt(t), 0);
    const last = autos.reduce((a, t) => (!a || t.date > a.date ? t : a), null);
    $('#auto-year-label').textContent = `ปี ${Number(year) + 543} ได้รับ`;
    $('#auto-year').textContent = money(yearSum);
    $('#auto-meta').textContent = autos.length
      ? `${thisYear.length} ครั้งในปีนี้ · รวมทั้งหมด ${money(allSum)} · ล่าสุด ${thDate(last.date)}`
      : 'ยังไม่มีรายการ กดบันทึกเมื่อได้รับเงินครั้งแรก';
    const months = TH_MONTHS.map((m, i) => thisYear.filter((t) => Number(t.date.slice(5, 7)) === i + 1).reduce((s, t) => s + amt(t), 0));
    const top = Math.max(...months, 1);
    const nowM = Number(today().slice(5, 7));
    $('#auto-months').innerHTML = months.map((v, i) => `<li class="${i + 1 === nowM ? 'now' : ''}${i + 1 > nowM ? ' future' : ''}" title="${TH_MONTHS[i]} ${money(v)}">
        <span class="v">${v ? compact(v) : ''}</span>
        <span class="col"><i style="height:${v ? Math.max((v / top) * 100, 4) : 0}%"></i></span>
        <span class="m">${TH_MONTHS[i]}</span>
      </li>`).join('');
  }

  $('#auto-add').addEventListener('click', () => {
    if (state.editing) { resetForm(); render(); }
    showError($('#f-error'), '');
    const funds = computeHoldings().held.filter(isFund);
    form.asset.value = 'fund';
    if (funds.length === 1) {
      form.symbol.value = funds[0].symbol;
      form.symbol.dispatchEvent(new Event('change'));
    }
    form.querySelector('input[name=side][value=AUTO]').checked = true;
    syncForm();
    openForm();
    (funds.length === 1 ? form.qty : form.symbol).focus();
  });

  function render() {
    renderPorts();
    renderLive();
    loadDividends();
    renderAuto(computeHoldings().held);
    renderDivCard();
    const { held } = computeHoldings();

    const all = [...state.trades].sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : String(b.created_at).localeCompare(String(a.created_at))));
    const recent = all.filter(matchesFilter);
    renderFilter(all, recent);
    $('#cnt-holdings').textContent = held.length || '';
    $('#cnt-trades').textContent = state.trades.length || '';
    $('#trades').innerHTML = recent.map((t) => `<li class="${t.id === state.editing ? 'editing' : ''}${t.id === state.confirmDel ? ' confirming' : ''}">
        <span class="tag ${t.kind === 'auto' ? 'auto' : t.side === 'BUY' ? 'buy' : 'sell'}">${t.kind === 'auto' ? 'ขายคืน<span class="tag-long">อัตโนมัติ</span>' : t.side === 'BUY' ? 'ซื้อ' : 'ขาย'}</span>
        <span><b>${esc(shortSym(t.symbol))}</b> <span class="meta">${thDate(t.date)}${t.note ? ' · ' + esc(t.note) : ''}</span></span>
        <span>${qtyText(t.qty)}${t.asset === 'fund' ? ' หน่วย' : ''} × ${money(Number(t.price), t.currency || 'THB', t.asset === 'fund' ? 4 : 2)}</span>
        ${t.id === state.confirmDel ? `<span class="inv-confirm" role="group" aria-label="ยืนยันการลบ">
          <span>ลบรายการนี้?</span>
          <button class="inv-confirm-yes" type="button" data-del-yes="${esc(t.id)}">ลบ</button>
          <button class="inv-confirm-no" type="button" data-del-no>ยกเลิก</button>
        </span>` : `<span class="inv-row-acts">
          <button class="inv-act" type="button" data-edit="${esc(t.id)}" title="แก้ไข" aria-label="แก้ไขรายการ ${esc(t.symbol)} วันที่ ${esc(t.date)}">
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 20h4L19 9l-4-4L4 16v4zM13.5 6.5l4 4" /></svg>
          </button>
          <button class="inv-act del" type="button" data-del="${esc(t.id)}" title="ลบ" aria-label="ลบรายการ ${esc(t.symbol)} วันที่ ${esc(t.date)}">
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 7h14M10 7V5h4v2M7 7l1 12h8l1-12M10 11v5M14 11v5" /></svg>
          </button>
        </span>`}
      </li>`).join('');
    $('#trades-empty').hidden = recent.length > 0;
    $('#trades-empty').textContent = all.length ? 'ไม่มีรายการที่ตรงกับตัวกรอง' : 'ยังไม่มีรายการ';

    $('#inv-foot').textContent = `ข้อมูลจาก Google Sheet · ${state.trades.length} รายการ · มูลค่าคิดเป็นบาทตามอัตราแลกเปลี่ยนปัจจุบัน ต้นทุนคิดตามอัตราวันที่ซื้อ`;
  }

  // ---------- dashboard ----------
  let lastPl = null, plFlash;

  // ---------- dividends ----------
  // Worked out from the trade log and Yahoo's dividend history (per share, before tax):
  // a payment counts when shares were held before its XD date. Funds have no Yahoo data and are left out.
  const divLoading = new Set();
  async function loadDividends() {
    const syms = [...new Set(state.trades.filter((t) => t.asset !== 'fund' && !fundSyms.has(t.symbol)).map((t) => t.symbol))]
      .filter((s) => !state.divs.has(s) && !divLoading.has(s));
    if (!syms.length) return;
    syms.forEach((s) => divLoading.add(s));
    await Promise.all(syms.map(async (s) => {
      try {
        const r = await fetch(`../api/dividends?symbol=${encodeURIComponent(s)}`);
        if (!r.ok) throw new Error(String(r.status));
        const d = await r.json();
        state.divs.set(s, { history: d.history || [], ttm: d.ttm?.amount || 0 });
      } catch {
        state.divs.set(s, null);
      } finally {
        divLoading.delete(s);
      }
    }));
    renderLive();
  }

  function computeDividends(held) {
    const year = today().slice(0, 4);
    let total = 0, thisYear = 0, perYear = 0, count = 0, missing = false;
    // a payment the user recorded wins over Yahoo's figure for the same payment (paid within ~75 days of XD)
    const recorded = (sym, exDate) => state.recs.some((r) => r.symbol === sym && r.date >= exDate && daysBetween(exDate, r.date) <= 75);
    const bySym = new Map();
    for (const t of state.trades) (bySym.get(t.symbol) || bySym.set(t.symbol, []).get(t.symbol)).push(t);
    for (const [sym, trades] of bySym) {
      if (fundSyms.has(sym) || trades[0].asset === 'fund') continue;
      const d = state.divs.get(sym);
      if (d === undefined) { missing = true; continue; }
      if (!d) continue;
      const cur = trades[0].currency || 'THB';
      const fx = cur === 'THB' ? 1 : fxNow(cur);
      if (fx == null) { missing = true; continue; }
      for (const e of d.history) {
        const q = trades.filter((t) => t.date < e.exDate).reduce((n, t) => n + (t.side === 'BUY' ? 1 : -1) * (Number(t.qty) || 0), 0);
        if (q <= 1e-9 || recorded(sym, e.exDate)) continue;
        const amt = q * e.amount * fx;
        total += amt;
        count += 1;
        if (e.exDate.startsWith(year)) thisYear += amt;
      }
      const h = held.find((x) => x.symbol === sym);
      if (h) perYear += h.qty * d.ttm * fx;
    }
    for (const r of state.recs) {
      const amt = recThb(r, 'gross');
      if (amt == null) { missing = true; continue; }
      total += amt;
      count += 1;
      if (r.date.startsWith(year)) thisYear += amt;
    }
    return { total, thisYear, perYear, count, missing };
  }

  function renderDividends(held) {
    const d = computeDividends(held);
    const kd = $('#k-div');
    const loading = d.missing && !d.total && !d.perYear;
    kd.textContent = loading ? '–' : money(d.total);
    setTone(kd, d.total > 0 ? 1 : 0);
    $('#k-div-sub').textContent = loading ? 'กำลังคำนวณ…'
      : `ปีนี้ ${money(d.thisYear)} · คาดต่อปี ${money(d.perYear)}`;
    $('#k-div-sub').title = 'ก่อนหักภาษี คิดจากประวัติปันผลของ Yahoo และวันที่ถือหุ้นก่อนวัน XD; งวดที่บันทึกเองในส่วนปันผลจะใช้ยอดที่บันทึกแทน; คาดต่อปี = ปันผล 12 เดือนล่าสุด × จำนวนที่ถืออยู่';
  }
  const compact = (v) => {
    const a = Math.abs(v);
    const t = a >= 1e6 ? `${+(a / 1e6).toFixed(a >= 1e7 ? 0 : 1)}M` : a >= 1e3 ? `${+(a / 1e3).toFixed(a >= 1e4 ? 0 : 1)}K` : `${Math.round(a)}`;
    return `${v < 0 ? '−' : ''}฿${t}`;
  };
  const setTone = (el, v) => { el.classList.remove('up', 'down', 'flat'); const t = tone(v); if (t) el.classList.add(...t.split(' ')); };

  function renderDash(held, cost, value, pl, realized) {
    const fxOk = (h) => fxNow(h.currency) != null;
    // today's change in THB: price move since yesterday's close, times shares held
    let day = 0, dayBase = 0, dayOk = held.length > 0;
    for (const h of held) {
      if (h.last == null || h.changePct == null || !fxOk(h)) { dayOk = false; continue; }
      const prev = h.last / (1 + h.changePct / 100);
      day += (h.last - prev) * h.qty * fxNow(h.currency);
      dayBase += prev * h.qty * fxNow(h.currency);
    }

    $('#k-value').textContent = held.length ? money(value) : money(0);
    const kd = $('#k-day');
    kd.textContent = dayOk ? `วันนี้ ${signed(day)} (${pct((day / dayBase) * 100)})` : held.length ? 'ยังไม่มีราคาล่าสุด' : 'ยังไม่มีหุ้นในพอร์ต';
    setTone(kd, dayOk ? day : 0);

    const thai = held.filter((h) => h.currency === 'THB');
    const basisOf = (h) => (value != null ? h.valueThb : h.costThb);
    const total = held.reduce((s, h) => s + basisOf(h), 0);
    const thaiSum = thai.reduce((s, h) => s + basisOf(h), 0);
    $('#k-split').innerHTML = total > 0 ? `
      <div class="inv-split-bar" aria-hidden="true"><i style="width:${(thaiSum / total) * 100}%"></i></div>
      <div class="inv-split-legend"><span><i class="sw th"></i>หุ้นไทย ${num((thaiSum / total) * 100, 0)}%</span><span><i class="sw fx"></i>ต่างประเทศ ${num(100 - (thaiSum / total) * 100, 0)}%</span></div>` : '';

    $('#k-cost').textContent = money(cost);
    $('#k-count').textContent = held.length ? `${held.length} ตัว` : '';
    const kpl = $('#k-pl');
    kpl.textContent = held.length ? signed(pl) : money(0);
    setTone(kpl, pl);
    $('#k-plpct').textContent = pl != null && cost ? pct((pl / cost) * 100) : '';
    setTone($('#k-plpct'), pl);
    const kr = $('#k-realized');
    kr.textContent = signed(realized);
    setTone(kr, realized);
    // live P/L: brief highlight when the number moves
    if (pl != null && lastPl != null && Math.abs(pl - lastPl) >= 0.01) {
      kpl.classList.remove('flash-up', 'flash-down');
      void kpl.offsetWidth;
      kpl.classList.add(pl > lastPl ? 'flash-up' : 'flash-down');
      clearTimeout(plFlash);
      plFlash = setTimeout(() => kpl.classList.remove('flash-up', 'flash-down'), 700);
    }
    lastPl = pl;

    renderDividends(held);

    // allocation: one series, one hue; bar length = share of the portfolio
    $('#alloc-basis').textContent = value != null ? 'ตามมูลค่าตอนนี้' : 'ตามต้นทุน (ยังไม่มีราคา)';
    const alloc = [...held].sort((a, b) => basisOf(b) - basisOf(a));
    const topShare = alloc.length && total ? basisOf(alloc[0]) / total : 1;
    $('#alloc').innerHTML = alloc.length ? alloc.map((h) => {
      const w = total ? (basisOf(h) / total) * 100 : 0;
      return `<li title="${esc(shortSym(h.symbol))}: ${money(basisOf(h))} (${num(w, 1)}%)">
        <span class="n">${esc(shortSym(h.symbol))}</span>
        <span class="track"><i style="width:${Math.max(w / topShare, 1)}%"></i></span>
        <span class="v"><b>${num(w, 1)}%</b><small>${compact(basisOf(h))}</small></span>
      </li>`;
    }).join('') : '<li class="empty muted small">ยังไม่มีหุ้นในพอร์ต</li>';

  }

  function watchlist() {
    try { return JSON.parse(localStorage.getItem('stockboard.watchlist.v1')) || []; } catch { return []; }
  }

  // ---------- live prices: same stream as the stock board (server pushes new quotes) ----------
  let es = null, streamKey = '';
  function liveSymbols() {
    const { held } = computeHoldings();
    const fx = [...new Set(held.map((h) => h.currency).filter((c) => c !== 'THB'))].map((c) => `${c}THB=X`);
    return [...new Set([...held.filter((h) => !isFund(h)).map((h) => h.symbol), ...fx])].sort();
  }

  function setLive(kind, text) {
    const el = $('#k-live');
    el.className = `inv-live ${kind}`;
    el.textContent = text;
  }

  function stopStream() {
    if (es) es.close();
    es = null; streamKey = '';
  }

  // (re)subscribe whenever the set of held symbols changes; called after every data change
  // funds: latest daily NAV from the SEC, through Apps Script (the SEC key never reaches the browser)
  let navAt = 0, navKey = '';
  async function loadNavs(force) {
    const funds = computeHoldings().held.filter(isFund).map((h) => h.symbol).sort();
    const key = funds.join('|');
    if (!funds.length || (!force && key === navKey && Date.now() - navAt < 15 * 60 * 1000)) return;
    navKey = key; navAt = Date.now();
    try {
      const { navs } = await api({ action: 'fundNav', symbols: funds });
      for (const n of navs || []) {
        if (n.nav != null) state.quotes.set(n.symbol, { symbol: n.symbol, price: n.nav, changePct: n.change_pct, navDate: n.nav_date, fund: true });
        else state.quotes.set(n.symbol, { symbol: n.symbol, price: null, error: n.error });
        if (n.name) names.set(n.symbol, n.name);
      }
      renderLive();
    } catch (ex) {
      navKey = '';
      $('#inv-foot').textContent += ` · NAV กองทุน: ${ex.message}`;
    }
  }

  function loadPrices(force) {
    loadNavs(force);
    const syms = liveSymbols();
    const key = syms.join(',');
    if (!syms.length) { stopStream(); setLive('', ''); return; }
    if (es && key === streamKey && es.readyState !== EventSource.CLOSED) return;
    stopStream();
    streamKey = key;
    setLive('wait', 'กำลังเชื่อมต่อราคาสด…');
    es = new EventSource(`../api/stream?symbols=${encodeURIComponent(key)}`);
    es.addEventListener('quotes', (e) => {
      const { quotes: list, at, status } = JSON.parse(e.data);
      const changed = new Map();
      let updated = false;
      for (const q of list || []) {
        if (!q || q.pending || q.price == null) continue;
        const prev = state.quotes.get(q.symbol);
        if (prev && prev.price === q.price && prev.changePct === q.changePct) continue;
        if (prev && prev.price !== q.price) changed.set(q.symbol, q.price > prev.price ? 'up' : 'down');
        state.quotes.set(q.symbol, q);
        updated = true;
      }
      // a currency move changes the baht value of every stock priced in it
      for (const [sym, dir] of [...changed]) {
        const m = sym.match(/^([A-Z]{3})THB=X$/);
        if (m) for (const h of computeHoldings().held) if (h.currency === m[1] && !changed.has(h.symbol)) changed.set(h.symbol, dir);
      }
      if (updated) renderLive(changed);
      const time = new Date(at || Date.now()).toLocaleTimeString('th-TH', { hour12: false });
      if (status?.limited) setLive('err', `ราคาล่าช้า ลองใหม่ใน ${status.retryIn} วิ`);
      else setLive('on', `ราคาสด · ${time}`);
    });
    es.onerror = () => setLive('err', 'ราคาสดขาดการเชื่อมต่อ กำลังลองใหม่…');
  }

  // ---------- symbol picker: suggestions while typing, like the stock board search ----------
  const symInput = $('#f-symbol');
  const symList = $('#f-sym-list');
  const names = new Map(); // symbol → company name, remembered from searches
  let symResults = [], symActive = -1, symTimer = null, symSeq = 0;

  function localSymbols() {
    const held = computeHoldings(state.editing).held.map((h) => ({ symbol: h.symbol, tag: `ถืออยู่ ${qtyText(h.qty)} ${isFund(h) ? 'หน่วย' : 'หุ้น'}`, held: true, fund: isFund(h) }));
    const seen = new Set(held.map((h) => h.symbol));
    const watch = watchlist().filter((s) => !seen.has(s) && !/^\^|=X$|=F$|-USD$/.test(s)).map((s) => ({ symbol: s, tag: 'ในรายการติดตาม' }));
    return [...held, ...watch].map((r) => ({ ...r, name: names.get(r.symbol) || '' }));
  }

  function showSym(open) {
    symList.hidden = !open;
    symInput.setAttribute('aria-expanded', String(open));
    if (!open) symInput.removeAttribute('aria-activedescendant');
  }

  function drawSym(note) {
    symList.innerHTML = symResults.map((r, i) => `<li role="option" id="fs-${i}" aria-selected="${i === symActive}" data-i="${i}">
        <span class="r-sym">${esc(shortSym(r.symbol))}</span><span class="r-name">${esc(r.name || '')}</span>
        <span class="${r.held ? 'r-added' : 'r-ex'}">${esc(r.tag || r.exchange || '')}</span></li>`).join('')
      + (note ? `<li class="r-empty">${note}</li>` : '');
    if (symActive >= 0) symInput.setAttribute('aria-activedescendant', `fs-${symActive}`);
    showSym(symResults.length > 0 || Boolean(note));
  }

  function pickSym(i) {
    const r = symResults[i];
    if (!r) return;
    if (r.name) names.set(r.symbol, r.name);
    if (r.fund) fundSyms.add(r.symbol);
    symInput.value = r.symbol;
    showSym(false);
    symInput.dispatchEvent(new Event('change', { bubbles: true }));
    form.qty.focus();
  }

  let lastStock = [], lastFunds = [];
  async function searchFunds(q, seq) {
    lastFunds = [];
    let res = [];
    try { res = (await api({ action: 'fundSearch', q })).results || []; } catch { return; }
    if (seq !== symSeq || symInput.value.trim() !== q) return;
    lastFunds = res.map((f) => ({ symbol: f.symbol, name: f.name, tag: 'กองทุน', fund: true }));
    for (const f of lastFunds) { fundSyms.add(f.symbol); if (f.name) names.set(f.symbol, f.name); }
    const have = new Set(symResults.map((r) => r.symbol));
    const add = lastFunds.filter((f) => !have.has(f.symbol));
    if (!add.length) return;
    symResults = [...symResults, ...add];
    if (symActive < 0) symActive = 0;
    drawSym('');
  }

  function suggest() {
    clearTimeout(symTimer);
    const q = symInput.value.trim();
    const qU = q.toUpperCase();
    const local = localSymbols().filter((r) => !q || r.symbol.includes(qU) || r.name.toUpperCase().includes(qU));
    symResults = local; symActive = local.length ? 0 : -1;
    if (!q) { drawSym(local.length ? '' : ''); return; }
    drawSym('กำลังค้นหา…');
    symTimer = setTimeout(async () => {
      const seq = ++symSeq;
      if (q.length >= 2) searchFunds(q, seq);
      let found = [], failed = false;
      try {
        const r = await fetch(`../api/search?q=${encodeURIComponent(q)}`).then((x) => x.json());
        if (r.error) throw new Error(r.error);
        // only things you can hold as shares: stocks, ETFs and funds
        found = (r.results || []).filter((f) => /^(equity|etf|mutualfund|fund)$/i.test(String(f.type || '').replace(/\s/g, '')));
      } catch { failed = true; }
      if (seq !== symSeq || symInput.value.trim() !== q) return;
      for (const f of found) if (f.name) names.set(f.symbol, f.name);
      const have = new Set(local.map((r) => r.symbol));
      lastStock = found.filter((f) => !have.has(f.symbol));
      symResults = [...local.map((r) => ({ ...r, name: names.get(r.symbol) || r.name })), ...lastStock, ...lastFunds.filter((f) => !have.has(f.symbol))];
      symActive = symResults.length ? 0 : -1;
      drawSym(symResults.length ? '' : failed
        ? `ค้นหาไม่ได้ในตอนนี้ พิมพ์ชื่อย่อเต็มได้เลย เช่น ${esc(qU)}.BK`
        : `ไม่พบ “${esc(q)}” หุ้นไทยลองพิมพ์ ${esc(qU)}.BK`);
    }, 250);
  }

  symInput.addEventListener('input', suggest);
  symInput.addEventListener('focus', () => { if (!symInput.value.trim()) suggest(); });
  symInput.addEventListener('blur', () => setTimeout(() => showSym(false), 120));
  symInput.addEventListener('keydown', (e) => {
    const open = !symList.hidden && symResults.length;
    if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && symResults.length) {
      e.preventDefault();
      if (symList.hidden) { drawSym(''); return; }
      symActive = (symActive + (e.key === 'ArrowDown' ? 1 : -1) + symResults.length) % symResults.length;
      drawSym('');
      $(`#fs-${symActive}`)?.scrollIntoView({ block: 'nearest' });
    } else if (e.key === 'Enter' && open && symActive >= 0) {
      e.preventDefault(); // pick the suggestion instead of submitting the form
      pickSym(symActive);
    } else if (e.key === 'Escape' && !symList.hidden) {
      e.preventDefault();
      showSym(false);
    }
  });
  symList.addEventListener('mousedown', (e) => {
    const li = e.target.closest('li[data-i]');
    if (!li) return;
    e.preventDefault();
    pickSym(Number(li.dataset.i));
  });

  // ---------- form ----------
  const form = $('#trade-form');
  const SUFFIX_CUR = { BK: 'THB', T: 'JPY', HK: 'HKD', L: 'GBP', SI: 'SGD', SS: 'CNY', SZ: 'CNY', DE: 'EUR', PA: 'EUR', AS: 'EUR' };

  // prefill today's exchange rate for a foreign currency, fetching it if it is not loaded yet
  async function fillFx() {
    const cur = form.currency.value;
    if (cur === 'THB' || form.fx_thb.value) return;
    let fx = fxNow(cur);
    if (fx == null) {
      try {
        const j = await fetch(`../api/quotes?symbols=${encodeURIComponent(`${cur}THB=X`)}`).then((r) => r.json());
        const q = (j.quotes || []).find((x) => x && x.price != null);
        if (q) { state.quotes.set(q.symbol, q); fx = q.price; }
      } catch { /* no price server: the user types the rate */ }
    }
    if (fx != null && form.currency.value === cur && !form.fx_thb.value) form.fx_thb.value = fx.toFixed(4);
  }
  form.currency.addEventListener('change', fillFx);

  function resetForm() {
    state.editing = null;
    form.classList.remove('editing');
    $('#f-edit-badge').hidden = true;
    $('#f-title').textContent = 'บันทึกการซื้อขาย';
    $('#f-symbol-hint').textContent = 'หุ้นไทยลงท้ายด้วย .BK';
    document.querySelectorAll('#trades li.editing').forEach((li) => li.classList.remove('editing'));
    form.reset();
    form.date.value = today();
    form.date.max = today();
    fillGoalSelect();
    syncForm();
  }
  // which portfolio a new trade goes to: the one on screen, else the last one used, else the first goal
  function fillGoalSelect(selected) {
    const sel = form.goal, wrap = $('#f-goal-wrap');
    wrap.hidden = !state.goals.length;
    if (!state.goals.length) { sel.innerHTML = '<option value=""></option>'; return; }
    const last = localStorage.getItem('stockboard.lastGoal.v1');
    const pick = selected !== undefined ? selected
      : state.port && state.port !== 'none' ? state.port
      : state.goals.some((g) => g.id === last) ? last : state.goals[0].id;
    sel.innerHTML = state.goals.map((g) => `<option value="${esc(g.id)}"${g.id === pick ? ' selected' : ''}>${esc(g.name)}</option>`).join('')
      + (state.goals.length > 1 ? `<option value=""${!pick ? ' selected' : ''}>ยังไม่ระบุพอร์ต</option>` : '');
  }

  // ---------- portfolio switcher ----------
  $('#ports').addEventListener('click', (e) => {
    const b = e.target.closest('[data-port]');
    if (!b || b.dataset.port === state.port) return;
    state.port = b.dataset.port;
    localStorage.setItem('stockboard.port.v1', state.port);
    if (!state.editing) fillGoalSelect();
    yieldSig = "";
    render();
  });
  function portValue(port) {
    const keep = state.port;
    state.port = port;
    const { held } = computeHoldings();
    state.port = keep;
    return { n: held.length, value: held.reduce((s, h) => s + (h.valueThb ?? h.costThb), 0) };
  }
  function renderPorts() {
    const el = $('#ports');
    if (state.port && state.port !== 'none' && !state.goals.some((g) => g.id === state.port)) state.port = '';
    const unassigned = state.goals.length > 1 && state.allTrades.some((t) => !goalOf(t));
    if (state.port === 'none' && !unassigned) state.port = '';
    el.hidden = !state.goals.length;
    if (!state.goals.length) { $('#k-port').textContent = ''; return; }
    const items = [{ id: '', name: 'ทั้งหมด' }, ...state.goals.map((g) => ({ id: g.id, name: g.name })), ...(unassigned ? [{ id: 'none', name: 'ยังไม่ระบุพอร์ต' }] : [])];
    el.innerHTML = items.map((p) => {
      const v = portValue(p.id);
      return `<button type="button" role="tab" data-port="${esc(p.id)}" aria-selected="${p.id === state.port}" class="${p.id === 'none' ? 'none' : ''}">
        <span class="inv-port-name">${esc(p.name)}</span>
        <span class="inv-port-sub">${v.n ? `${compactThb(v.value)} · ${v.n} ตัว` : 'ยังไม่มีหุ้น'}</span>
      </button>`;
    }).join('');
    const cur = items.find((p) => p.id === state.port);
    $('#k-port').textContent = state.port ? `· ${cur?.name || ''}` : '';
  }
  const compactThb = (v) => (v >= 1e6 ? `฿${num(v / 1e6, 2)}M` : v >= 1e3 ? `฿${num(v / 1e3, 1)}K` : `฿${num(v, 0)}`);

  function syncForm() {
    const fund = form.asset.value === 'fund';
    // auto-redemption only exists for funds
    $('#f-auto-opt').hidden = !fund;
    if (!fund && form.side.value === 'AUTO') form.querySelector('input[name=side][value=BUY]').checked = true;
    const auto = form.side.value === 'AUTO';
    const sell = form.side.value === 'SELL' || auto;
    form.classList.toggle('sell', sell && !auto);
    form.classList.toggle('buy', !sell);
    form.classList.toggle('auto', auto);
    $('#f-submit').textContent = state.editing ? 'บันทึกการแก้ไข' : auto ? 'บันทึกขายคืนอัตโนมัติ' : sell ? 'บันทึกรายการขาย' : 'บันทึกรายการซื้อ';
    $('#f-qty-label').textContent = auto ? 'จำนวนหน่วยที่ถูกขายคืน' : fund ? 'จำนวนหน่วยลงทุน' : 'จำนวนหุ้น';
    $('#f-price-label').textContent = auto ? 'เงินที่ได้รับ (บาท)' : fund ? 'NAV ต่อหน่วย (บาท)' : 'ราคาต่อหุ้น';
    form.price.placeholder = auto ? 'ตามใบยืนยัน' : '0.00';
    form.fee.closest('label').hidden = auto;
    form.currency.disabled = fund;
    if (fund) form.currency.value = 'THB';
    const cur = form.currency.value;
    $('#f-fx-wrap').hidden = cur === 'THB';
    const qty = Number(form.qty.value) || 0;
    const price = Number(form.price.value) || 0;
    const fee = Number(form.fee.value) || 0;
    if (auto) {
      $('#f-total').textContent = qty && price ? `NAV ต่อหน่วย ≈ ${num(price / qty, 4)} บาท` : 'ใส่จำนวนหน่วยและเงินที่ได้รับตามใบยืนยัน';
      return;
    }
    const total = sell ? qty * price - fee : qty * price + fee;
    $('#f-total').textContent = qty && price ? `${sell ? 'ได้รับสุทธิ' : 'จ่ายรวม'} ${money(total, cur)}` : 'รวม –';
  }

  form.addEventListener('input', syncForm);
  form.addEventListener('change', syncForm);

  form.symbol.addEventListener('change', () => {
    const sym = form.symbol.value.trim().toUpperCase();
    form.symbol.value = sym;
    const fund = fundSyms.has(sym);
    form.asset.value = fund ? 'fund' : 'stock';
    if (fund) {
      form.currency.value = 'THB';
      form.fx_thb.value = '';
    } else {
      const suffix = sym.includes('.') ? sym.split('.').pop() : '';
      form.currency.value = SUFFIX_CUR[suffix] || (suffix ? form.currency.value : 'USD');
      fillFx();
    }
    const held = computeHoldings(state.editing).held.find((h) => h.symbol === sym);
    const nm = names.get(sym);
    const nav = fund ? state.quotes.get(sym) : null;
    $('#f-symbol-hint').textContent = [fund ? 'กองทุน' : '', nm, nav?.price ? `NAV ล่าสุด ${num(nav.price, 4)}` : '', held ? `ถืออยู่ ${qtyText(held.qty)} ${fund ? 'หน่วย' : 'หุ้น'}` : ''].filter(Boolean).join(' · ') || 'หุ้นไทยลงท้ายด้วย .BK';
    syncForm();
  });

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const err = $('#f-error');
    showError(err, '');
    const row = Object.fromEntries(new FormData(form));
    row.currency = form.currency.value;
    row.symbol = String(row.symbol || '').trim().toUpperCase();
    const isAuto = row.side === 'AUTO';
    if (!row.symbol) return showError(err, ERRORS.missing_symbol);
    if (isAuto && !(Number(row.price) > 0)) return showError(err, 'กรุณาใส่เงินที่ได้รับ');
    if (isAuto && !(Number(row.qty) > 0)) return showError(err, 'กรุณาใส่จำนวนหน่วยที่ถูกขายคืน');
    if (isAuto) {
      row.side = 'SELL';
      row.kind = 'auto';
      row.price = Number(row.price) / Number(row.qty);
      row.fee = '';
    } else {
      row.kind = '';
    }
    if (!(Number(row.qty) > 0)) return showError(err, 'จำนวนหุ้นต้องมากกว่า 0');
    if (!(Number(row.price) > 0)) return showError(err, 'ราคาต้องมากกว่า 0');
    if (row.side === 'SELL') {
      // a sale comes out of the portfolio it is filed under
      const keep = state.port, target = state.goals.length > 1 ? (row.goal || 'none') : '';
      state.port = target;
      const held = computeHoldings(state.editing).held.find((h) => h.symbol === row.symbol);
      state.port = keep;
      const pname = state.goals.find((g) => g.id === row.goal)?.name;
      if (!held) return showError(err, `ไม่มี ${shortSym(row.symbol)} ใน${pname ? `พอร์ต${pname}` : 'พอร์ต'} จึงขายไม่ได้`);
      if (Number(row.qty) > held.qty + 1e-9) return showError(err, `ขายได้ไม่เกิน ${qtyText(held.qty)} หุ้น`);
    }
    if (row.currency !== 'THB' && !(Number(row.fx_thb) > 0)) return showError(err, 'กรุณาใส่อัตราแลกเปลี่ยน (บาทต่อ 1 หน่วย)');

    const btn = $('#f-submit');
    btn.disabled = true; btn.textContent = 'กำลังบันทึก…';
    try {
      const editing = state.editing;
      const { row: saved } = editing
        ? await api({ action: 'update', sheet: 'trades', id: editing, row })
        : await api({ action: 'add', sheet: 'trades', row });
      if (editing) state.allTrades = state.allTrades.map((t) => (t.id === editing ? saved : t));
      else state.allTrades.push(saved);
      if (saved.goal) localStorage.setItem('stockboard.lastGoal.v1', saved.goal);
      resetForm();
      closeForm();
      toast(editing
        ? `แก้ไขรายการ ${shortSym(saved.symbol)} แล้ว`
        : `บันทึก${saved.kind === 'auto' ? 'ขายคืนอัตโนมัติ' : saved.side === 'BUY' ? 'ซื้อ' : 'ขาย'} ${shortSym(saved.symbol)} แล้ว`);
      render();
      loadPrices();
    } catch (ex) {
      showError(err, ex.message);
    } finally {
      btn.disabled = false;
      syncForm();
    }
  });

  // ---------- delete ----------
  function startEdit(t) {
    resetForm();
    state.editing = t.id;
    for (const name of ['symbol', 'date', 'qty', 'price', 'fee', 'note']) form[name].value = t[name] ?? '';
    fillGoalSelect(goalOf(t));
    form.querySelector(`input[name=side][value=${t.side === 'SELL' ? 'SELL' : 'BUY'}]`).checked = true;
    form.currency.value = t.currency || 'THB';
    form.asset.value = t.asset === 'fund' ? 'fund' : 'stock';
    if (t.asset === 'fund') fundSyms.add(String(t.symbol));
    form.fx_thb.value = form.currency.value === 'THB' ? '' : t.fx_thb ?? '';
    if (t.kind === 'auto') {
      form.querySelector('input[name=side][value=AUTO]').checked = true;
      form.price.value = +(Number(t.qty) * Number(t.price)).toFixed(2);
    }
    form.classList.add('editing');
    $('#f-edit-badge').hidden = false;
    $('#f-title').textContent = 'แก้ไขรายการ';
    $('#f-symbol-hint').textContent = `กำลังแก้ไข ${t.side === 'BUY' ? 'ซื้อ' : 'ขาย'} ${shortSym(t.symbol)} วันที่ ${thDate(t.date)}`;
    showError($('#f-error'), '');
    syncForm();
    document.querySelector(`#trades [data-edit="${CSS.escape(t.id)}"]`)?.closest('li').classList.add('editing');
    openForm();
    form.qty.focus();
  }

  // ---------- entry panel ----------
  const dialog = $('#f-dialog');
  function openForm() {
    if (!dialog.open) dialog.showModal();
  }
  function closeForm() { if (dialog.open) dialog.close(); }
  dialog.addEventListener('close', () => {
    if (state.editing) { resetForm(); render(); }
    showSym(false);
  });
  // a click on the dimmed backdrop lands on the dialog element itself
  dialog.addEventListener('mousedown', (e) => { if (e.target === dialog) closeForm(); });
  $('#f-open').addEventListener('click', () => {
    if (state.editing) { resetForm(); render(); }
    showError($('#f-error'), '');
    openForm();
    form.symbol.focus();
  });
  $('#f-close').addEventListener('click', closeForm);
  $('#f-cancel').addEventListener('click', closeForm);

  let toastTimer;
  function toast(msg) {
    const el = $('#inv-toast');
    el.textContent = msg;
    el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { el.hidden = true; }, 4000);
  }

  $('#trades').addEventListener('click', async (e) => {
    const ed = e.target.closest('[data-edit]');
    if (ed) {
      const t = state.trades.find((x) => x.id === ed.dataset.edit);
      if (t) startEdit(t);
      return;
    }
    const del = e.target.closest('[data-del]');
    if (del) { state.confirmDel = del.dataset.del; showListError(''); render(); $('#trades [data-del-no]')?.focus(); return; }
    if (e.target.closest('[data-del-no]')) { state.confirmDel = null; render(); return; }
    const yes = e.target.closest('[data-del-yes]');
    if (!yes) return;
    const t = state.trades.find((x) => x.id === yes.dataset.delYes);
    if (!t) return;
    yes.disabled = true; yes.textContent = 'กำลังลบ…';
    try {
      await api({ action: 'delete', sheet: 'trades', id: t.id });
      state.allTrades = state.allTrades.filter((x) => x.id !== t.id);
      state.confirmDel = null;
      if (state.editing === t.id) resetForm();
      render();
    } catch (ex) {
      state.confirmDel = null;
      render();
      showListError(`ลบไม่สำเร็จ: ${ex.message}`);
    }
  });

  function showListError(msg) { showError($('#trades-error'), msg); }

  // ---------- trade filters ----------
  const filterForm = $('#t-filter');
  const filter = () => Object.fromEntries(new FormData(filterForm));

  function periodStart(period) {
    const d = new Date(); d.setHours(0, 0, 0, 0);
    const iso = (x) => x.toLocaleDateString('en-CA');
    if (period === '30d') { d.setDate(d.getDate() - 30); return [iso(d), null]; }
    if (period === '3m') { d.setMonth(d.getMonth() - 3); return [iso(d), null]; }
    if (period === 'ytd') return [`${d.getFullYear()}-01-01`, null];
    if (period === 'lastyear') return [`${d.getFullYear() - 1}-01-01`, `${d.getFullYear() - 1}-12-31`];
    return [null, null];
  }

  function matchesFilter(t) {
    const f = filter();
    if (f.side === 'AUTO' && t.kind !== 'auto') return false;
    if (f.side === 'SELL' && (t.side !== 'SELL' || t.kind === 'auto')) return false;
    if (f.side === 'BUY' && t.side !== 'BUY') return false;
    if (f.symbol && t.symbol !== f.symbol) return false;
    const [from, to] = periodStart(f.period);
    if (from && t.date < from) return false;
    if (to && t.date > to) return false;
    const q = (f.q || '').trim().toUpperCase();
    if (q && !`${t.symbol} ${shortSym(t.symbol)} ${t.note || ''}`.toUpperCase().includes(q)) return false;
    return true;
  }

  function renderFilter(all, shown) {
    // stock list = every symbol ever traded, keeping the current choice
    const sel = $('#t-symbol');
    const cur = sel.value;
    const syms = [...new Set(all.map((t) => t.symbol))].sort();
    sel.innerHTML = '<option value="">ทุกหุ้น</option>' + syms.map((s) => `<option value="${esc(s)}">${esc(shortSym(s))}</option>`).join('');
    sel.value = syms.includes(cur) ? cur : '';

    const f = filter();
    const active = Boolean((f.q || '').trim() || f.side || f.symbol || f.period);
    $('#t-clear').hidden = !active;
    const thb = (t) => (Number(t.qty) || 0) * (Number(t.price) || 0) * ((t.currency || 'THB') === 'THB' ? 1 : Number(t.fx_thb) || 0);
    const buy = shown.filter((t) => t.side === 'BUY').reduce((s, t) => s + thb(t), 0);
    const sell = shown.filter((t) => t.side === 'SELL').reduce((s, t) => s + thb(t), 0);
    $('#t-sum').innerHTML = !all.length ? '' : `${active ? `แสดง <b>${shown.length}</b> จาก ${all.length} รายการ` : `ทั้งหมด <b>${all.length}</b> รายการ`}`
      + (buy ? ` · ซื้อรวม <b>${money(buy)}</b>` : '') + (sell ? ` · ขายรวม <b>${money(sell)}</b>` : '');
  }

  filterForm.addEventListener('input', () => render());
  filterForm.addEventListener('change', () => render());
  filterForm.addEventListener('reset', () => setTimeout(render)); // values clear after the event

  // ---------- tabs: holdings / trades ----------
  const tabs = [...document.querySelectorAll('.inv-tabs [role=tab]')];
  function selectTab(tab, focus) {
    for (const t of tabs) {
      const on = t === tab;
      t.setAttribute('aria-selected', String(on));
      t.tabIndex = on ? 0 : -1;
      document.getElementById(t.getAttribute('aria-controls')).hidden = !on;
    }
    if (focus) tab.focus();
    try { localStorage.setItem('stockboard.investTab.v1', tab.id); } catch {}
  }
  tabs.forEach((t, i) => {
    t.addEventListener('click', () => selectTab(t));
    t.addEventListener('keydown', (e) => {
      const d = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
      if (d) { e.preventDefault(); selectTab(tabs[(i + d + tabs.length) % tabs.length], true); }
    });
  });
  { const last = document.getElementById(localStorage.getItem('stockboard.investTab.v1') || ''); if (last && tabs.includes(last)) selectTab(last); }

  // ---------- dividend records and XD calendar (typed in by the user) ----------
  const DAY = 86400000;
  const daysBetween = (a, b) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / DAY);
  const addDays = (iso, n) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);
  const DIV_SHEETS = { rec: 'dividends', cal: 'calendar' };

  async function loadDivSheets() {
    const [d, c] = await Promise.all(['dividends', 'calendar'].map((sheet) => api({ action: 'list', sheet }).catch(() => null)));
    if (d) state.recs = d.rows;
    if (c) state.cal = c.rows;
    showError($('#div-error'), d && c ? '' : 'โหลดข้อมูลปันผลไม่สำเร็จ ลองกดรีเฟรช');
  }

  function symCurrency(sym) {
    const t = state.trades.find((x) => x.symbol === sym);
    if (t) return t.asset === 'fund' ? 'THB' : t.currency || 'THB';
    if (fundSyms.has(sym)) return 'THB';
    const suffix = sym.includes('.') ? sym.split('.').pop() : '';
    return SUFFIX_CUR[suffix] || (suffix ? 'THB' : /^[A-Z]{1,5}$/.test(sym) ? 'USD' : 'THB');
  }
  // shares held at the close before a date: what an XD date counts
  const qtyBefore = (sym, date) => state.trades.filter((t) => t.symbol === sym && t.date < date)
    .reduce((n, t) => n + (t.side === 'BUY' ? 1 : -1) * (Number(t.qty) || 0), 0);
  const unitWord = (sym) => (fundSyms.has(sym) ? 'หน่วย' : 'หุ้น');
  // a record in baht: gross before tax, or net after it
  function recThb(r, which) {
    const cur = r.currency || 'THB';
    const fx = cur === 'THB' ? 1 : Number(r.fx_thb) || fxNow(cur);
    if (fx == null) return null;
    const gross = Number(r.amount) || 0;
    return (which === 'net' ? gross - (Number(r.tax) || 0) : gross) * fx;
  }
  // expected payment for a calendar entry, in its own currency
  function calEstimate(c) {
    const ps = Number(c.amount);
    if (!(ps > 0)) return null;
    const q = c.xd_date ? qtyBefore(c.symbol, c.xd_date) : computeHoldings().held.find((h) => h.symbol === c.symbol)?.qty || 0;
    return q > 1e-9 ? { qty: q, amount: q * ps } : { qty: 0, amount: 0 };
  }
  const hasRecord = (c) => state.recs.some((r) => r.symbol === c.symbol && r.date >= (c.xd_date || addDays(c.pay_date, -10)));
  // last trading day before XD (weekends skipped; holidays are not known here)
  function lastBuyDay(xd) {
    let d = addDays(xd, -1);
    while ([0, 6].includes(new Date(`${d}T00:00:00Z`).getUTCDay())) d = addDays(d, -1);
    return d;
  }
  const whenText = (n) => (n === 0 ? 'วันนี้' : n === 1 ? 'พรุ่งนี้' : `อีก ${n} วัน`);

  function reminders() {
    const t = today();
    const out = [];
    for (const c of state.cal) {
      const win = Number(c.remind_days) >= 0 && c.remind_days !== '' ? Number(c.remind_days) : 3;
      const est = calEstimate(c);
      const cur = c.currency || symCurrency(c.symbol);
      const name = shortSym(c.symbol);
      if (c.xd_date) {
        const n = daysBetween(t, c.xd_date);
        if (n >= 0 && n <= win) {
          const held = qtyBefore(c.symbol, addDays(t, 1));
          out.push({ c, n, kind: 'xd', title: `${name} ขึ้น XD ${whenText(n)}`,
            text: n === 0 ? 'ซื้อวันนี้จะไม่ได้สิทธิ์ปันผลงวดนี้แล้ว'
              : `${held > 1e-9 ? `ถืออยู่ ${qtyText(held)} ${unitWord(c.symbol)} · ` : ''}ต้องถือก่อนวัน XD ซื้อได้ถึง ${thDate(lastBuyDay(c.xd_date))}${est?.amount ? ` · คาดได้ ${money(est.amount, cur)}` : ''}` });
        }
      }
      if (c.pay_date) {
        const n = daysBetween(t, c.pay_date);
        if (n >= 0 && n <= win && est?.amount !== 0) {
          out.push({ c, n, kind: 'pay', title: `${name} จ่ายปันผล ${whenText(n)}`,
            text: est?.amount ? `คาดได้ ${money(est.amount, cur)} ก่อนภาษี (${qtyText(est.qty)} ${unitWord(c.symbol)} × ${money(Number(c.amount), cur, 4)})` : 'อย่าลืมบันทึกยอดที่ได้รับเมื่อเงินเข้า' });
        } else if (n < 0 && n >= -14 && est?.amount !== 0 && !hasRecord(c)) {
          out.push({ c, n: 100 - n, kind: 'got', title: `${name} จ่ายปันผลแล้วเมื่อ ${thDate(c.pay_date)}`, text: 'ได้รับเงินแล้วหรือยัง บันทึกยอดไว้เพื่อสรุปปันผลที่ถูกต้อง', action: true });
        }
      }
    }
    return out.sort((a, b) => a.n - b.n);
  }

  const ICONS = {
    xd: '<svg viewBox="0 0 24 24"><rect x="4" y="5" width="16" height="15" rx="2" /><path d="M4 10h16M9 3v4M15 3v4" /></svg>',
    pay: '<svg viewBox="0 0 24 24"><rect x="3" y="6" width="18" height="12" rx="2" /><circle cx="12" cy="12" r="2.5" /></svg>',
    got: '<svg viewBox="0 0 24 24"><path d="M5 12l4 4 10-10" /></svg>',
  };
  const rowActs = (kind, r, label) => state.divDel === `${kind}:${r.id}` ? `<span class="inv-confirm" role="group" aria-label="ยืนยันการลบ">
      <span>ลบ?</span>
      <button class="inv-confirm-yes" type="button" data-dyes="${kind}:${esc(r.id)}">ลบ</button>
      <button class="inv-confirm-no" type="button" data-dno>ยกเลิก</button>
    </span>` : `<span class="inv-row-acts">
      <button class="inv-act" type="button" data-dedit="${kind}:${esc(r.id)}" title="แก้ไข" aria-label="แก้ไข ${esc(label)}">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 20h4L19 9l-4-4L4 16v4zM13.5 6.5l4 4" /></svg>
      </button>
      <button class="inv-act del" type="button" data-ddel="${kind}:${esc(r.id)}" title="ลบ" aria-label="ลบ ${esc(label)}">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 7h14M10 7V5h4v2M7 7l1 12h8l1-12M10 11v5M14 11v5" /></svg>
      </button>
    </span>`;

  function renderDivCard() {
    const t = today();
    // reminders banner
    const rem = reminders();
    $('#remind').hidden = !rem.length;
    $('#remind-list').innerHTML = rem.map((r) => `<li class="${r.kind}">
        <span class="ico" aria-hidden="true">${ICONS[r.kind]}</span>
        <span class="txt"><b>${esc(r.title)}</b><small>${esc(r.text)}</small></span>
        ${r.action ? `<button class="inv-cancel inv-pill" type="button" data-dgot="${esc(r.c.id)}">บันทึกยอดที่ได้รับ</button>` : ''}
      </li>`).join('');

    // upcoming and recent XD / pay dates
    const nextDate = (c) => [c.xd_date, c.pay_date].filter((d) => d && d >= t).sort()[0] || null;
    const cal = state.cal.filter((c) => (c.pay_date || c.xd_date) >= addDays(t, -14))
      .sort((a, b) => (nextDate(a) || '9') .localeCompare(nextDate(b) || '9') || String(b.pay_date || b.xd_date).localeCompare(String(a.pay_date || a.xd_date)));
    $('#cal-empty').hidden = cal.length > 0;
    $('#cal-list').innerHTML = cal.map((c) => {
      const cur = c.currency || symCurrency(c.symbol);
      const est = calEstimate(c);
      const nd = nextDate(c);
      const n = nd ? daysBetween(t, nd) : null;
      const chip = nd ? `${nd === c.xd_date ? 'XD' : 'จ่าย'} ${whenText(n)}` : hasRecord(c) ? 'บันทึกแล้ว' : 'จ่ายแล้ว';
      const d = new Date(`${c.xd_date || c.pay_date}T00:00:00`);
      return `<li class="${nd ? '' : 'past'}${n != null && n <= (Number(c.remind_days) || 3) ? ' soon' : ''}">
        <span class="inv-cal-date" aria-hidden="true"><b>${d.getDate()}</b><small>${TH_MONTHS[d.getMonth()]}</small></span>
        <span class="inv-cal-main">
          <span class="inv-cal-top"><b>${esc(shortSym(c.symbol))}</b><span class="inv-chip">${chip}</span></span>
          <small>${[c.xd_date ? `XD ${thDate(c.xd_date)}` : '', c.pay_date ? `จ่าย ${thDate(c.pay_date)}` : ''].filter(Boolean).join(' · ')}</small>
          <small>${Number(c.amount) > 0 ? `${money(Number(c.amount), cur, 4)}/${unitWord(c.symbol)}` : 'ยังไม่ทราบยอดต่อหุ้น'}${est?.amount ? ` · คาดได้ ${money(est.amount, cur)}` : est && !est.qty ? ' · ไม่ได้ถือก่อน XD' : ''}</small>
        </span>
        ${rowActs('cal', c, `วัน XD ${shortSym(c.symbol)}`)}
      </li>`;
    }).join('');

    // received, one year at a time: a chip per year with its net total in baht
    const thisYear = t.slice(0, 4);
    const all = [...state.recs].sort((a, b) => b.date.localeCompare(a.date) || String(b.created_at).localeCompare(String(a.created_at)));
    const years = [...new Set([thisYear, ...all.map((r) => r.date.slice(0, 4))])].sort().reverse();
    if (!years.includes(state.recYear)) state.recYear = thisYear;
    const sumOf = (y, which) => all.filter((r) => r.date.startsWith(y)).reduce((s, r) => s + (recThb(r, which) || 0), 0);
    const be = (y) => Number(y) + 543;
    $('#rec-years').hidden = years.length < 2;
    $('#rec-years').innerHTML = years.map((y) => `<button type="button" role="tab" data-recyear="${y}" aria-selected="${y === state.recYear}">
        <span>${be(y)}</span><small>${compact(sumOf(y, 'net'))}</small>
      </button>`).join('');
    const recs = all.filter((r) => r.date.startsWith(state.recYear));
    const net = sumOf(state.recYear, 'net');
    const gross = sumOf(state.recYear, 'gross');
    $('#rec-sum').textContent = all.length ? `· ปี ${be(state.recYear)} สุทธิ ${money(net)}${gross - net > 0.005 ? ` (ก่อนภาษี ${money(gross)})` : ''}` : '';
    $('#rec-empty').hidden = recs.length > 0;
    $('#rec-empty').textContent = all.length ? `ปี ${be(state.recYear)} ยังไม่มีปันผลที่บันทึกไว้` : 'ยังไม่มีรายการ บันทึกเมื่อเงินปันผลเข้าบัญชี';
    $('#rec-list').innerHTML = recs.map((r) => {
      const cur = r.currency || 'THB';
      const tax = Number(r.tax) || 0;
      return `<li>
        <span class="inv-rec-main"><b>${esc(shortSym(r.symbol))}</b> <span class="meta">${thDate(r.date)}${r.note ? ' · ' + esc(r.note) : ''}</span></span>
        <span class="inv-rec-amt"><b>${money(Number(r.amount) - tax, cur)}</b><small>${tax ? `ก่อนภาษี ${money(Number(r.amount), cur)}` : 'ไม่มีภาษีหัก'}</small></span>
        ${rowActs('rec', r, `ปันผล ${shortSym(r.symbol)} วันที่ ${r.date}`)}
      </li>`;
    }).join('');
  }

  // ---------- dividend yield per year vs a target ----------
  // yield of a year = dividends before tax paid in it ÷ the average cost of the shares held while it ran.
  // Funds count only once they have a recorded payout, so accumulating funds don't water the figure down.
  async function loadSettings() {
    try {
      const s = (await api({ action: 'getSettings' })).settings || {};
      const v = Number(s.div_target);
      state.divTarget = v > 0 ? v : null;
      state.goals = Array.isArray(s.goals) ? s.goals.filter((g) => g && g.id) : [];
    } catch { state.divTarget = state.divTarget ?? null; }
    syncTargetInput();
  }
  function syncTargetInput() {
    const inp = $('#yield-target');
    if (document.activeElement !== inp) inp.value = state.divTarget != null ? String(state.divTarget) : '';
    $('#yield-save').hidden = true;
  }

  function yieldYears(held) {
    const t = today(), year = t.slice(0, 4);
    const paying = new Set(state.recs.map((r) => r.symbol));
    const counts = (sym, trades) => !(fundSyms.has(sym) || trades[0].asset === 'fund') || paying.has(sym);
    const bySym = new Map();
    for (const tr of state.trades) (bySym.get(tr.symbol) || bySym.set(tr.symbol, []).get(tr.symbol)).push(tr);

    // dividends per year, by the same rules as the dashboard total
    const div = new Map();
    const add = (y, v) => div.set(y, (div.get(y) || 0) + v);
    let missing = false;
    const recorded = (sym, exDate) => state.recs.some((r) => r.symbol === sym && r.date >= exDate && daysBetween(exDate, r.date) <= 75);
    for (const [sym, trades] of bySym) {
      if (fundSyms.has(sym) || trades[0].asset === 'fund') continue;
      const d = state.divs.get(sym);
      if (d === undefined) { missing = true; continue; }
      if (!d) continue;
      const cur = trades[0].currency || 'THB';
      const fx = cur === 'THB' ? 1 : fxNow(cur);
      if (fx == null) { missing = true; continue; }
      for (const e of d.history) {
        const q = trades.filter((x) => x.date < e.exDate).reduce((n, x) => n + (x.side === 'BUY' ? 1 : -1) * (Number(x.qty) || 0), 0);
        if (q > 1e-9 && !recorded(sym, e.exDate) && e.exDate <= t) add(e.exDate.slice(0, 4), q * e.amount * fx);
      }
    }
    for (const r of state.recs) { const v = recThb(r, 'gross'); if (v == null) missing = true; else add(r.date.slice(0, 4), v); }

    // cost of what was held, as a step line through time (average cost, baht at the trade date's rate)
    const sorted = state.trades.filter((x) => counts(x.symbol, bySym.get(x.symbol)))
      .sort((a, b) => (a.date > b.date ? 1 : a.date < b.date ? -1 : String(a.created_at).localeCompare(String(b.created_at))));
    const pos = new Map(), steps = [];
    for (const tr of sorted) {
      const fx = (tr.currency || 'THB') === 'THB' ? 1 : Number(tr.fx_thb) || fxNow(tr.currency) || 0;
      const qty = Number(tr.qty) || 0, p = pos.get(tr.symbol) || { qty: 0, cost: 0 };
      if (tr.side === 'BUY') { p.qty += qty; p.cost += (qty * (Number(tr.price) || 0) + (Number(tr.fee) || 0)) * fx; }
      else if (p.qty > 0) { const sold = Math.min(qty, p.qty); p.cost -= (p.cost / p.qty) * sold; p.qty -= sold; }
      pos.set(tr.symbol, p);
      const total = [...pos.values()].reduce((s2, x) => s2 + (x.qty > 1e-9 ? x.cost : 0), 0);
      if (steps.length && steps[steps.length - 1].date === tr.date) steps[steps.length - 1].cost = total;
      else steps.push({ date: tr.date, cost: total });
    }
    if (!steps.length) return { rows: [], missing };

    const nextDay = addDays(t, 1);
    const rows = [];
    for (let y = Number(steps[0].date.slice(0, 4)); y <= Number(year); y++) {
      const from = `${y}-01-01`, to = y === Number(year) ? nextDay : `${y + 1}-01-01`;
      let sum = 0, days = 0;
      for (let i = 0; i < steps.length; i++) {
        const a = steps[i].date > from ? steps[i].date : from;
        const b = i + 1 < steps.length && steps[i + 1].date < to ? steps[i + 1].date : to;
        if (b <= a || steps[i].cost <= 0) continue;
        const n = daysBetween(a, b); sum += steps[i].cost * n; days += n;
      }
      const yr = String(y), d = div.get(yr) || 0;
      if (!days) { if (d) rows.push({ year: yr, div: d, cost: 0, pct: null }); continue; }
      const cost = sum / days, span = daysBetween(from, to);
      rows.push({ year: yr, div: d, cost, pct: (d / cost) * 100, part: days < span - 1 && yr !== year ? days : 0 });
    }
    // this year: what a full year looks like from the last 12 months of payouts on what is held now
    const cur = rows.find((r) => r.year === year);
    if (cur) {
      let run = 0, costNow = 0;
      for (const h of held) {
        if (!counts(h.symbol, bySym.get(h.symbol))) continue;
        costNow += h.costThb;
        const d = state.divs.get(h.symbol), fx = fxNow(h.currency);
        if (d && fx != null) run += h.qty * d.ttm * fx;
      }
      const recNow = state.recs.filter((r) => r.date.startsWith(year) && (fundSyms.has(r.symbol))).reduce((s2, r) => s2 + (recThb(r, 'gross') || 0), 0);
      const est = Math.max(cur.div, run + recNow);
      cur.estPct = costNow > 0 ? (est / costNow) * 100 : null;
      cur.est = est;
      cur.costNow = costNow;
      cur.current = true;
    }
    return { rows, missing };
  }

  let yieldSig = '';
  function renderYield(held) {
    const { rows, missing } = yieldYears(held);
    const target = state.divTarget;
    const sig = JSON.stringify([rows.map((r) => [r.year, Math.round(r.div), Math.round(r.cost), r.estPct && +r.estPct.toFixed(2)]), target, missing]);
    if (sig === yieldSig) return;
    yieldSig = sig;
    const el = $('#yield-chart'), verdict = $('#yield-verdict');
    const be = (y) => Number(y) + 543;
    const shown = rows.filter((r) => r.pct != null);
    if (!shown.length) {
      el.innerHTML = `<p class="muted small gr-loading">${state.trades.length ? (missing ? 'กำลังคำนวณปันผล…' : 'ยังไม่มีปันผลในช่วงที่ถือหุ้น') : 'ยังไม่มีรายการซื้อขาย'}</p>`;
      verdict.textContent = '';
      return;
    }

    // headline: did this year (or the last full one) reach the target?
    const cur = shown.find((r) => r.current);
    const done = shown.filter((r) => !r.current);
    const hit = (v) => target != null && v != null && v >= target - 1e-9;
    if (target == null) {
      verdict.innerHTML = cur ? `ปี ${be(cur.year)} ได้แล้ว <b>${num(cur.pct, 2)}%</b>${cur.estPct != null ? ` · คาดทั้งปี <b>${num(cur.estPct, 2)}%</b>` : ''} · ใส่เป้าหมายด้านขวาเพื่อเทียบ` : 'ใส่เป้าหมายด้านขวาเพื่อเทียบ';
    } else {
      const parts = [];
      if (cur) {
        const e = cur.estPct ?? cur.pct;
        parts.push(hit(cur.pct)
          ? `ปี ${be(cur.year)} <b class="up">ถึงเป้าแล้ว</b> ได้ ${num(cur.pct, 2)}%`
          : hit(e)
            ? `ปี ${be(cur.year)} ได้แล้ว ${num(cur.pct, 2)}% <b class="up">คาดว่าจะถึงเป้า</b> (${num(e, 2)}%)`
            : `ปี ${be(cur.year)} คาดได้ ${num(e, 2)}% <b class="warn">ต่ำกว่าเป้า ${num(target - e, 2)}%</b>`);
      }
      if (done.length) parts.push(`ถึงเป้า ${done.filter((r) => hit(r.pct)).length} จาก ${done.length} ปีที่ผ่านมา`);
      verdict.innerHTML = parts.join(' · ');
    }

    // bar chart: one bar per year, dashed outline for this year's estimate, dashed line at the target
    const W = Math.max(el.clientWidth || 600, 280), H = 220;
    const P = { l: 40, r: 12, t: 22, b: 26 };
    const top = Math.max(...shown.map((r) => Math.max(r.pct, r.estPct || 0)), target || 0, 1) * 1.15;
    const step = top > 12 ? 4 : top > 6 ? 2 : 1;
    const yMax = Math.ceil(top / step) * step;
    const Y = (v) => P.t + (1 - v / yMax) * (H - P.t - P.b);
    const slot = (W - P.l - P.r) / shown.length;
    const bw = Math.min(56, slot * 0.56);
    const X = (i) => P.l + slot * i + slot / 2;
    const ticks = []; for (let v = 0; v <= yMax + 1e-9; v += step) ticks.push(v);
    const bar = (x, y0, y1, cls) => { const h = Math.max(0, y1 - y0); const r = Math.min(4, h); return `<path class="${cls}" d="M${x - bw / 2},${y1}V${y0 + r}q0,-${r} ${r},-${r}h${bw - 2 * r}q${r},0 ${r},${r}V${y1}z"/>`; };
    const base = Y(0);
    const every = slot < 22 ? 3 : slot < 30 ? 2 : 1; // thin out year labels when bars get narrow
    const bars = shown.map((r, i) => {
      const x = X(i), state2 = target == null ? 'plain' : hit(r.current ? (r.estPct ?? r.pct) : r.pct) ? 'hit' : 'miss';
      const est = r.current && r.estPct != null && r.estPct > r.pct + 0.005
        ? `<rect class="yb-est" x="${x - bw / 2 + 0.75}" y="${Y(r.estPct) + 0.75}" width="${bw - 1.5}" height="${Math.max(0, base - Y(r.estPct) - 1.5)}" rx="4"/>` : '';
      const lblV = r.current && r.estPct != null ? Math.max(r.pct, r.estPct) : r.pct;
      return `<g class="yb ${state2}${r.current ? ' cur' : ''}" data-i="${i}">
        <rect class="yb-hit" x="${x - slot / 2}" y="${P.t}" width="${slot}" height="${H - P.t - P.b}"/>
        ${est}${bar(x, Y(r.pct), base, 'yb-bar')}
        ${slot >= 34 || r.current ? `<text class="yb-val" x="${x}" y="${Y(lblV) - 6}" text-anchor="middle">${num(r.pct, 1)}%</text>` : ''}
        ${i % every && !r.current ? '' : `<text x="${x}" y="${H - 8}" text-anchor="middle">${slot < 40 ? String(be(r.year)).slice(2) : be(r.year)}${r.current && slot >= 96 ? ' (ถึงวันนี้)' : ''}</text>`}
      </g>`;
    }).join('');
    el.innerHTML = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(shown.map((r) => `ปี ${be(r.year)} ${num(r.pct, 2)}%`).join(', '))}${target != null ? `, เป้าหมาย ${target}%` : ''}">
      <g class="grid">${ticks.map((v) => `<line x1="${P.l}" x2="${W - P.r}" y1="${Y(v)}" y2="${Y(v)}"/><text x="${P.l - 8}" y="${Y(v) + 4}" text-anchor="end">${v}%</text>`).join('')}</g>
      ${bars}
      ${target != null ? `<g class="yt"><line x1="${P.l}" x2="${W - P.r}" y1="${Y(target)}" y2="${Y(target)}"/><text x="${W - P.r}" y="${Y(target) - 6}" text-anchor="end">เป้า ${num(target, target % 1 ? 1 : 0)}%</text></g>` : ''}
    </svg><div class="gr-tip" hidden></div>`;

    const tip = el.querySelector('.gr-tip');
    const show = (g) => {
      const r = shown[g.dataset.i];
      const lines = [`<b>ปี ${be(r.year)}${r.current ? ' ถึงวันนี้' : ''}</b>`,
        `<span>ปันผลก่อนภาษี <b>${money(r.div, 'THB', 0)}</b></span>`,
        `<span>ต้นทุนเฉลี่ย <b>${money(r.cost, 'THB', 0)}</b></span>`,
        `<span>ผลตอบแทน <b>${num(r.pct, 2)}%</b></span>`];
      if (r.current && r.estPct != null) lines.push(`<span>คาดทั้งปี <b>${num(r.estPct, 2)}%</b> (${money(r.est, 'THB', 0)})</span>`);
      if (target != null) {
        const v = r.current ? (r.estPct ?? r.pct) : r.pct;
        lines.push(`<span>${hit(v) ? `<b class="up">${r.current ? 'คาดว่าถึงเป้า' : 'ถึงเป้า'}</b>` : `ขาดอีก <b class="warn">${num(target - v, 2)}%</b> (${money(((target - v) / 100) * (r.current && r.estPct != null ? r.costNow : r.cost), 'THB', 0)})`}</span>`);
      }
      if (r.part) lines.push(`<span>ถือหุ้นแค่ ${r.part} วันในปีนี้</span>`);
      tip.innerHTML = lines.join('');
      tip.hidden = false;
      const box = el.getBoundingClientRect(), gb = g.querySelector('.yb-hit').getBoundingClientRect();
      // beside the bar, on whichever side has room, so the bar and the target line stay visible
      const cx = gb.left - box.left + gb.width / 2, half = bw / 2 + 10;
      tip.style.left = cx < box.width / 2 ? `${cx + half}px` : `${Math.max(0, cx - half - tip.offsetWidth)}px`;
      el.querySelectorAll('.yb').forEach((x) => x.classList.toggle('on', x === g));
    };
    el.querySelectorAll('.yb').forEach((g) => {
      g.addEventListener('pointerenter', () => show(g));
      g.addEventListener('click', () => show(g));
    });
    el.querySelector('svg').addEventListener('pointerleave', () => { tip.hidden = true; el.querySelectorAll('.yb.on').forEach((x) => x.classList.remove('on')); });
  }

  const yform = $('#yield-form');
  yform.target.addEventListener('input', () => {
    const v = yform.target.value.trim();
    $('#yield-save').hidden = v === (state.divTarget != null ? String(state.divTarget) : '');
    showError($('#yield-error'), '');
  });
  yform.target.addEventListener('blur', () => setTimeout(() => { if (!yform.contains(document.activeElement) && $('#yield-save').hidden) syncTargetInput(); }, 0));
  yform.addEventListener('submit', async (e) => {
    e.preventDefault();
    const raw = yform.target.value.trim().replace(',', '.');
    const v = raw === '' ? null : Number(raw);
    if (v != null && !(v > 0 && v <= 100)) { showError($('#yield-error'), 'ใส่เป้าหมายเป็นตัวเลขระหว่าง 0 ถึง 100'); return; }
    const btn = $('#yield-save');
    btn.disabled = true; btn.textContent = 'กำลังบันทึก…';
    try {
      await api({ action: 'setSetting', name: 'div_target', value: v ?? '' });
      state.divTarget = v;
      yieldSig = '';
      syncTargetInput();
      renderYield(computeHoldings().held);
      toast(v == null ? 'ลบเป้าหมายปันผลแล้ว' : `ตั้งเป้าปันผล ${v}% ต่อปีแล้ว`);
    } catch (ex) {
      showError($('#yield-error'), `บันทึกไม่สำเร็จ: ${ex.message}`);
    } finally {
      btn.disabled = false; btn.textContent = 'บันทึก';
    }
  });
  let yieldW = 0;
  new ResizeObserver(() => { const w = $('#yield-chart').clientWidth; if (w && Math.abs(w - yieldW) > 4) { yieldW = w; yieldSig = ''; renderYield(computeHoldings().held); } }).observe($('#yield-chart'));

  // ---------- dividend form ----------
  const dform = $('#div-form');
  const ddialog = $('#d-dialog');
  const dkind = () => dform.kind.value;

  const CUR_NAME = { THB: 'บาท', USD: 'ดอลลาร์สหรัฐ', JPY: 'เยน', HKD: 'ดอลลาร์ฮ่องกง', EUR: 'ยูโร', GBP: 'ปอนด์', SGD: 'ดอลลาร์สิงคโปร์', CNY: 'หยวน' };
  // dropdown of the user's own symbols: held now first, then ones sold out; `extra` keeps an edited row's symbol listed
  function fillDivSyms(extra) {
    const held = computeHoldings().held;
    const heldSet = new Set(held.map((h) => h.symbol));
    const past = [...new Set(state.trades.map((t) => t.symbol))].filter((s) => !heldSet.has(s)).sort();
    if (extra && !heldSet.has(extra) && !past.includes(extra)) past.push(extra);
    const opt = (sym) => `<option value="${esc(sym)}">${esc(shortSym(sym))}${coName(sym) ? ` : ${esc(coName(sym))}` : ''}</option>`;
    const sel = $('#d-symbol');
    const none = !held.length && !past.length;
    sel.innerHTML = none ? '<option value="">ยังไม่มีหุ้นในพอร์ต</option>'
      : (held.length ? `<optgroup label="ถืออยู่">${held.map((h) => opt(h.symbol)).join('')}</optgroup>` : '')
      + (past.length ? `<optgroup label="ขายหมดแล้ว">${past.map((x) => opt(x)).join('')}</optgroup>` : '');
    sel.disabled = none;
    loadCoNames([...heldSet, ...past]);
  }
  // short company name for the dropdown: "Seagate Technology Holdings plc" → "Seagate"
  const CORP_TAIL = /[\s,.]+(inc|incorporated|corp|corporation|co|company|plc|pcl|ltd|limited|holdings?|group|public|technology|technologies|sa|nv|ag|se|the)\.?$/i;
  function coName(sym) {
    let n = names.get(sym) || state.quotes.get(sym)?.name || '';
    if (fundSyms.has(sym)) return n;
    for (let prev = ''; prev !== n;) { prev = n; n = n.replace(CORP_TAIL, '').trim(); }
    return n;
  }
  // names come with quotes; fetch the ones not loaded yet, then redraw the dropdown keeping the choice
  async function loadCoNames(syms) {
    const missing = syms.filter((x) => !fundSyms.has(x) && !names.get(x) && !state.quotes.get(x)?.name);
    if (!missing.length) return;
    try {
      const j = await fetch(`../api/quotes?symbols=${missing.map(encodeURIComponent).join(',')}`).then((r) => r.json());
      (j.quotes || []).forEach((q) => { if (q?.symbol && q.name) names.set(q.symbol, q.name); });
    } catch { return; }
    if (!ddialog.open) return;
    const keep = dform.symbol.value;
    [...dform.symbol.options].forEach((o) => { if (o.value) o.textContent = `${shortSym(o.value)}${coName(o.value) ? ` : ${coName(o.value)}` : ''}`; });
    dform.symbol.value = keep;
  }

  function syncDivForm() {
    const kind = dkind();
    dform.querySelectorAll('.d-cal').forEach((el) => { el.hidden = kind !== 'cal'; });
    dform.querySelectorAll('.d-rec').forEach((el) => { el.hidden = kind !== 'rec'; });
    const sym = String(dform.symbol.value || '').trim().toUpperCase();
    const cur = sym ? symCurrency(sym) : 'THB';
    // currency follows the chosen stock: Thai → baht, foreign → its own currency plus an exchange rate
    if (dform.currency.value !== cur) dform.fx_thb.value = '';
    dform.currency.value = cur;
    dform.querySelectorAll('.d-cur').forEach((el) => { el.textContent = SIGN[cur] || cur; });
    dform.querySelectorAll('.d-cur-name').forEach((el) => { el.textContent = `(${CUR_NAME[cur] || cur})`; });
    $('#d-fx-label').textContent = `อัตราแลกเปลี่ยน (บาท / 1 ${cur})`;
    $('#d-fx-wrap').hidden = kind !== 'rec' || cur === 'THB';
    if (!$('#d-fx-wrap').hidden && !dform.fx_thb.value) {
      if (fxNow(cur) != null) dform.fx_thb.value = fxNow(cur).toFixed(4);
      else fetch(`../api/quotes?symbols=${encodeURIComponent(`${cur}THB=X`)}`).then((r) => r.json()).then((j) => {
        const q = (j.quotes || []).find((x) => x && x.price != null);
        if (q) { state.quotes.set(q.symbol, q); if (dform.currency.value === cur && !dform.fx_thb.value) { dform.fx_thb.value = q.price.toFixed(4); syncDivForm(); } }
      }).catch(() => {});
    }
    $('#d-title').textContent = state.divEditing ? 'แก้ไขรายการปันผล' : kind === 'cal' ? 'บันทึกวัน XD' : 'บันทึกปันผลที่ได้รับ';
    $('#d-submit').textContent = state.divEditing ? 'บันทึกการแก้ไข' : kind === 'cal' ? 'บันทึกและเตือนฉัน' : 'บันทึกปันผล';

    $('#d-sym-hint').textContent = sym ? (cur === 'THB' ? 'หุ้นไทย ใช้เงินบาท' : `หุ้นต่างประเทศ ใช้${CUR_NAME[cur] || cur} (${cur})`) : 'บันทึกการซื้อหุ้นก่อน แล้วจึงบันทึกปันผลได้';

    let line = '';
    if (kind === 'cal') {
      const xd = dform.xd_date.value;
      const ps = Number(dform.per_share.value);
      if (sym && xd) {
        const q = qtyBefore(sym, xd);
        line = q > 1e-9
          ? `ถือ ${qtyText(q)} ${unitWord(sym)} ก่อนวัน XD${ps > 0 ? ` → คาดได้ ${money(q * ps, cur)} ก่อนภาษี` : ''}`
          : `ยังไม่ได้ถือก่อนวัน XD · ต้องซื้อภายใน ${thDate(lastBuyDay(xd))} จึงจะได้สิทธิ์`;
      }
    } else {
      const g = Number(dform.amount.value) || 0;
      const tax = Number(dform.tax.value) || 0;
      if (g) line = `สุทธิ ${money(g - tax, cur)}${cur !== 'THB' && Number(dform.fx_thb.value) ? ` ≈ ${money((g - tax) * Number(dform.fx_thb.value))}` : ''}`;
      dform.tax.placeholder = g && cur === 'THB' ? `หัก 10% = ${num(g * 0.1)}` : '0.00';
    }
    $('#d-total').textContent = line;
    $('#d-total').hidden = !line;
  }
  dform.addEventListener('input', syncDivForm);
  dform.addEventListener('change', syncDivForm);

  function openDivForm(kind, preset = {}, editingId = null) {
    state.divEditing = editingId;
    dform.reset();
    fillDivSyms(preset.symbol);
    dform.querySelector(`input[name=kind][value=${kind}]`).checked = true;
    dform.querySelectorAll('input[name=kind]').forEach((r) => { r.disabled = Boolean(editingId) && r.value !== kind; });
    dform.date.value = today();
    if (preset.symbol) dform.symbol.value = preset.symbol;
    if (dform.symbol.value) dform.currency.value = symCurrency(dform.symbol.value);
    for (const [k, v] of Object.entries(preset)) if (dform[k] && v != null) dform[k].value = v;
    $('#d-edit-badge').hidden = !editingId;
    showError($('#d-error'), '');
    syncDivForm();
    if (!ddialog.open) ddialog.showModal();
    (kind === 'cal' ? dform.xd_date : dform.amount).focus();
  }
  const closeDivForm = () => { if (ddialog.open) ddialog.close(); };
  ddialog.addEventListener('close', () => { state.divEditing = null; });
  ddialog.addEventListener('mousedown', (e) => { if (e.target === ddialog) closeDivForm(); });
  $('#d-close').addEventListener('click', closeDivForm);
  $('#d-cancel').addEventListener('click', closeDivForm);
  $('#d-open-cal').addEventListener('click', () => openDivForm('cal'));
  $('#d-open-rec').addEventListener('click', () => openDivForm('rec'));

  dform.addEventListener('submit', async (e) => {
    e.preventDefault();
    const err = $('#d-error');
    showError(err, '');
    const kind = dkind();
    const f = Object.fromEntries(new FormData(dform));
    const symbol = String(f.symbol || '').trim().toUpperCase();
    if (!symbol) return showError(err, 'กรุณาใส่ชื่อหุ้น');
    let row;
    if (kind === 'cal') {
      if (!f.xd_date && !f.pay_date) return showError(err, 'กรุณาใส่วัน XD หรือวันจ่ายปันผล อย่างน้อยหนึ่งวัน');
      if (f.xd_date && f.pay_date && f.pay_date < f.xd_date) return showError(err, 'วันจ่ายปันผลต้องอยู่หลังวัน XD');
      row = { symbol, xd_date: f.xd_date, pay_date: f.pay_date, amount: f.per_share, currency: dform.currency.value, remind_days: f.remind_days, note: f.note };
    } else {
      if (!f.date) return showError(err, 'กรุณาเลือกวันที่ได้รับ');
      if (!(Number(f.amount) > 0)) return showError(err, 'กรุณาใส่ยอดปันผล');
      if (Number(f.tax) > Number(f.amount)) return showError(err, 'ภาษีมากกว่ายอดปันผลไม่ได้');
      if (dform.currency.value !== 'THB' && !(Number(f.fx_thb) > 0)) return showError(err, 'กรุณาใส่อัตราแลกเปลี่ยน');
      row = { symbol, date: f.date, amount: f.amount, tax: f.tax, currency: dform.currency.value, fx_thb: f.fx_thb, note: f.note };
    }
    const sheet = DIV_SHEETS[kind];
    const list = kind === 'cal' ? 'cal' : 'recs';
    const btn = $('#d-submit');
    btn.disabled = true; btn.textContent = 'กำลังบันทึก…';
    try {
      const id = state.divEditing;
      const { row: saved } = id ? await api({ action: 'update', sheet, id, row }) : await api({ action: 'add', sheet, row });
      const key = list === 'recs' ? 'allRecs' : list;
      state[key] = id ? state[key].map((r) => (r.id === id ? saved : r)) : [...state[key], saved];
      closeDivForm();
      toast(id ? `แก้ไขรายการ ${shortSym(saved.symbol)} แล้ว`
        : kind === 'cal' ? `บันทึกวัน XD ${shortSym(saved.symbol)} แล้ว จะเตือนก่อน ${saved.remind_days} วัน` : `บันทึกปันผล ${shortSym(saved.symbol)} แล้ว`);
      render();
    } catch (ex) {
      showError(err, ex.message);
    } finally {
      btn.disabled = false;
      syncDivForm();
    }
  });

  function startDivEdit(kind, id) {
    const r = (kind === 'cal' ? state.cal : state.recs).find((x) => x.id === id);
    if (!r) return;
    openDivForm(kind, kind === 'cal'
      ? { symbol: r.symbol, xd_date: r.xd_date, pay_date: r.pay_date, per_share: r.amount, remind_days: String(r.remind_days || 3), note: r.note }
      : { symbol: r.symbol, date: r.date, amount: r.amount, tax: r.tax, fx_thb: r.fx_thb, note: r.note }, id);
  }

  document.querySelector('main.inv').addEventListener('click', async (e) => {
    const yr = e.target.closest('[data-recyear]');
    if (yr) { state.recYear = yr.dataset.recyear; renderDivCard(); $(`[data-recyear="${yr.dataset.recyear}"]`)?.focus(); return; }
    const got = e.target.closest('[data-dgot]');
    if (got) {
      const c = state.cal.find((x) => x.id === got.dataset.dgot);
      if (!c) return;
      const est = calEstimate(c);
      openDivForm('rec', { symbol: c.symbol, date: c.pay_date && c.pay_date <= today() ? c.pay_date : today(), amount: est?.amount ? +est.amount.toFixed(2) : null });
      return;
    }
    const ed = e.target.closest('[data-dedit]');
    if (ed) { const [k, id] = ed.dataset.dedit.split(/:(.*)/s); startDivEdit(k, id); return; }
    const del = e.target.closest('[data-ddel]');
    if (del) { state.divDel = del.dataset.ddel; renderDivCard(); $('#div-card [data-dno]')?.focus(); return; }
    if (e.target.closest('[data-dno]')) { state.divDel = null; renderDivCard(); return; }
    const yes = e.target.closest('[data-dyes]');
    if (!yes) return;
    const [k, id] = yes.dataset.dyes.split(/:(.*)/s);
    yes.disabled = true; yes.textContent = 'กำลังลบ…';
    try {
      await api({ action: 'delete', sheet: DIV_SHEETS[k], id });
      if (k === 'cal') state.cal = state.cal.filter((x) => x.id !== id); else state.allRecs = state.allRecs.filter((x) => x.id !== id);
      showError($('#div-error'), '');
    } catch (ex) {
      showError($('#div-error'), `ลบไม่สำเร็จ: ${ex.message}`);
    }
    state.divDel = null;
    render();
  });

  // ---------- refresh ----------
  $('#inv-refresh').addEventListener('click', async () => {
    const main = document.querySelector('main.inv');
    main.classList.add('busy');
    try {
      state.trades = (await api({ action: 'list', sheet: 'trades' })).rows;
      await loadDivSheets();
      render();
      loadPrices(true);
    } catch (ex) {
      showListError(`รีเฟรชไม่สำเร็จ: ${ex.message}`);
    } finally {
      main.classList.remove('busy');
    }
  });

  // ---------- start ----------
  // no password: the API is open, so go straight in. The password screen only shows if the API asks for a key again.
  gate.hidden = true;
  const saved = localStorage.getItem(KEY_NAME) || sessionStorage.getItem(KEY_NAME) || '';
  unlock(saved, true).catch((err) => {
    state.key = null;
    if (err.code === 'unauthorized') { localStorage.removeItem(KEY_NAME); sessionStorage.removeItem(KEY_NAME); }
    gate.hidden = false;
    showError($('#gate-error'), err.message);
  });
})();
