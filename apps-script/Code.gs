/**
 * Stock board database: a Google Sheet used as storage, with a small JSON API.
 *
 * Setup (once):
 *   0. Put the spreadsheet's ID (from its URL, between /d/ and /edit) in SHEET_ID below.
 *   1. Run setup() from the editor: creates the Trades, Dividends, Calendar, Debts, DebtPayments, Income, Allocations and Settings tabs.
 *      (setupBudget() adds only Income and Allocations, for a sheet made before version 13.)
 *      Safe to run again: existing tabs and data are kept, new tabs are added.
 *   2. Project Settings → Script properties → add APP_KEY = a password you choose.
 *   3. Deploy → New deployment → Web app, Execute as: Me, Who has access: Anyone.
 *   3b. For Thai mutual funds: Script properties → add SEC_API_KEY = your SEC Open Data subscription key
 *       (secopendata.sec.or.th → Profile → Subscriptions). It stays here, never in the web page.
 *   3c. For bank loan rates (MLR / MOR / MRR): Script properties → add BOT_API_KEY = your Bank of Thailand API key
 *       (portal.api.bot.or.th → subscribe to "Interest Rates"). Run mlrSelfTest() once to fill the MLR tab.
 *   3d. For the Telegram bot: see Telegram.gs (TELEGRAM_BOT_TOKEN, then run telegramSetup()).
 *   4. Copy the web app URL into public/config.js (sheetApi). After editing this code,
 *      use Deploy → Manage deployments → Edit → New version, so the URL stays the same.
 *
 * API (all data calls are POST with a text/plain JSON body, so browsers send no preflight):
 *   GET  ?action=ping                                   → { ok, version }
 *   POST { key, action: 'list',   sheet }               → { ok, rows }
 *   POST { key, action: 'add',    sheet, row }          → { ok, row }
 *   POST { key, action: 'update', sheet, id, row }      → { ok, row }
 *   POST { key, action: 'delete', sheet, id }           → { ok }
 *   POST { key, action: 'getSettings' }                 → { ok, settings }
 *   POST { key, action: 'setSetting', name, value }     → { ok }
 *   POST { key, action: 'upcoming' }                    → { ok, today, items }  XD / pay dates inside their reminder window
 *   POST { key, action: 'fundSearch', q }               → { ok, results }  Thai mutual funds (SEC Open API)
 *   POST { key, action: 'fundNav', symbols }            → { ok, navs }     latest daily NAV per fund class
 *   POST { key, action: 'mlr', bank? }                  → { ok, synced, banks, points }  loan rates per bank (BOT),
 *        only the dates a rate changed; refreshed from the BOT at most every 6 hours
 *   POST { key, action: 'market', op, ... }           → prices from Yahoo for GitHub Pages (same answers as server.js):
 *        op 'quotes' symbols | 'chart' symbol, range | 'search' q | 'dividends' symbol
 *   sheet is 'trades', 'dividends', 'calendar', 'debts', 'debt_payments', 'income' or 'allocations'.
 *   Deleting a debt also deletes its payments. A reducing-balance debt may carry rate_plan (interest by period, see ratePlan_).
 */

const VERSION = 14;
// false: no password, anyone with the web app URL can read and change the data (the owner's choice for personal use).
// Set back to true to require APP_KEY again, then deploy a new version.
const REQUIRE_KEY = false;
const SHEET_ID = 'PASTE_SHEET_ID_HERE';

function ss_() {
  return SpreadsheetApp.openById(SHEET_ID);
}

const SCHEMAS = {
  trades: {
    tab: 'Trades',
    cols: ['id', 'date', 'symbol', 'side', 'qty', 'price', 'fee', 'currency', 'fx_thb', 'note', 'created_at', 'updated_at', 'asset', 'kind', 'goal'],
    labels: ['รหัส', 'วันที่', 'หุ้น/กองทุน', 'ซื้อ/ขาย', 'จำนวนหุ้น/หน่วย', 'ราคาต่อหุ้น/NAV', 'ค่าธรรมเนียม', 'สกุลเงิน', 'อัตราแลกเปลี่ยน (บาท)', 'บันทึก', 'สร้างเมื่อ', 'แก้ไขเมื่อ', 'ประเภท (stock/fund)', 'ชนิดรายการ (auto = ขายคืนอัตโนมัติ)', 'พอร์ตเป้าหมาย (รหัสใน Settings goals)'],
    required: ['date', 'symbol', 'side', 'qty', 'price'],
  },
  dividends: {
    tab: 'Dividends',
    cols: ['id', 'date', 'symbol', 'amount', 'tax', 'currency', 'fx_thb', 'note', 'created_at', 'updated_at'],
    labels: ['รหัส', 'วันที่ได้รับ', 'หุ้น', 'ปันผลรวม (ก่อนภาษี)', 'ภาษีที่ถูกหัก', 'สกุลเงิน', 'อัตราแลกเปลี่ยน (บาท)', 'บันทึก', 'สร้างเมื่อ', 'แก้ไขเมื่อ'],
    required: ['date', 'symbol', 'amount'],
  },
  // XD and dividend payment dates the user types in; the web page warns when one is near
  calendar: {
    tab: 'Calendar',
    cols: ['id', 'symbol', 'xd_date', 'pay_date', 'amount', 'currency', 'remind_days', 'note', 'created_at', 'updated_at'],
    labels: ['รหัส', 'หุ้น', 'วันขึ้น XD', 'วันจ่ายปันผล', 'ปันผลต่อหุ้น', 'สกุลเงิน', 'แจ้งเตือนก่อน (วัน)', 'บันทึก', 'สร้างเมื่อ', 'แก้ไขเมื่อ'],
    required: ['symbol'],
  },
  // debts the user pays off monthly (house loan, house insurance, car…): the balance on the day tracking starts
  debts: {
    tab: 'Debts',
    cols: ['id', 'name', 'type', 'method', 'rate', 'installment', 'balance', 'start_date', 'due_day', 'note', 'created_at', 'updated_at', 'rate_plan'],
    labels: ['รหัส', 'ชื่อรายการ', 'ประเภท (house/insurance/car/other)', 'วิธีคิดดอกเบี้ย (reducing = ลดต้นลดดอก, flat = คงที่, none = ไม่มี)', 'ดอกเบี้ย (% ต่อปี)', 'ค่างวดต่อเดือน', 'ยอดคงเหลือ ณ วันเริ่มบันทึก', 'วันเริ่มบันทึก', 'ครบกำหนดทุกวันที่', 'บันทึก', 'สร้างเมื่อ', 'แก้ไขเมื่อ', 'ดอกเบี้ยเป็นช่วง (JSON: ธนาคาร, วันเริ่มสัญญา, ช่วงปี)'],
    required: ['name', 'type', 'method', 'balance', 'start_date'],
  },
  // each payment on a debt: the regular installment, or an extra one (โปะ)
  debt_payments: {
    tab: 'DebtPayments',
    cols: ['id', 'debt_id', 'date', 'amount', 'kind', 'note', 'created_at', 'updated_at'],
    labels: ['รหัส', 'รหัสรายการหนี้', 'วันที่จ่าย', 'ยอดที่จ่าย', 'ชนิด (regular = ค่างวด, extra = โปะ)', 'บันทึก', 'สร้างเมื่อ', 'แก้ไขเมื่อ'],
    required: ['debt_id', 'date', 'amount', 'kind'],
  },
  // money coming in: each salary, bonus or other income, net of tax and social security
  income: {
    tab: 'Income',
    cols: ['id', 'date', 'source', 'amount', 'note', 'created_at', 'updated_at'],
    labels: ['รหัส', 'วันที่เงินเข้า', 'ที่มา (salary = เงินเดือน, bonus = โบนัส, other = อื่นๆ)', 'ยอดที่ได้รับจริง', 'บันทึก', 'สร้างเมื่อ', 'แก้ไขเมื่อ'],
    required: ['date', 'source', 'amount'],
  },
  // how a month's income was split: one row per category (debt installments come from DebtPayments, not here)
  allocations: {
    tab: 'Allocations',
    cols: ['id', 'month', 'category', 'group', 'amount', 'note', 'created_at', 'updated_at'],
    labels: ['รหัส', 'เดือน (ปปปป-ดด)', 'รายการ', 'กลุ่ม (need = จำเป็น, save = ออมและลงทุน, want = ใช้ส่วนตัว, debt = หนี้อื่น)', 'ยอดที่แบ่ง', 'บันทึก', 'สร้างเมื่อ', 'แก้ไขเมื่อ'],
    required: ['month', 'category', 'group', 'amount'],
  },
};
const INCOME_SOURCES = ['salary', 'bonus', 'other'];
const ALLOC_GROUPS = ['need', 'save', 'want', 'debt'];
const DEBT_TYPES = ['house', 'insurance', 'car', 'other'];
const DEBT_METHODS = ['reducing', 'flat', 'none'];
const DEFAULT_REMIND_DAYS = 3;
const DATE_COLS = ['date', 'xd_date', 'pay_date', 'start_date'];
const SETTINGS_TAB = 'Settings';
const NUMBER_COLS = ['qty', 'price', 'fee', 'fx_thb', 'amount', 'tax', 'remind_days', 'rate', 'installment', 'balance', 'due_day'];
const MAX_FAILS = 10; // wrong keys allowed per 15 minutes before the API locks itself

// ---------------------------------------------------------------- setup

function setup() {
  const ss = ss_();
  Object.values(SCHEMAS).forEach((s) => buildTab_(ss, s.tab, s.cols, s.labels));
  buildTab_(ss, SETTINGS_TAB, ['name', 'value', 'updated_at'], ['ชื่อค่า', 'ค่า (JSON)', 'แก้ไขเมื่อ']);
  buildTab_(ss, MLR_TAB, MLR_COLS, MLR_LABELS);

  const trades = ss.getSheetByName(SCHEMAS.trades.tab);
  trades.getRange('D3:D').setDataValidation(
    SpreadsheetApp.newDataValidation().requireValueInList(['BUY', 'SELL'], true).setAllowInvalid(false).build());

  // remove the empty default tab if it is still there
  ['Sheet1', 'ชีต1'].forEach((n) => {
    const sh = ss.getSheetByName(n);
    if (sh && sh.getLastRow() === 0 && ss.getSheets().length > 1) ss.deleteSheet(sh);
  });
  ss.setActiveSheet(trades);
  return 'setup done';
}

/** Adds the Income and Allocations tabs only; leaves every other tab as it is. */
function setupBudget() {
  const ss = ss_();
  [SCHEMAS.income, SCHEMAS.allocations].forEach((s) => buildTab_(ss, s.tab, s.cols, s.labels));
  return 'budget tabs ready';
}

/** Row 1: machine names (used by the API, keep as is). Row 2: Thai labels for people. Data from row 3. */
function buildTab_(ss, name, cols, labels) {
  const sh = ss.getSheetByName(name) || ss.insertSheet(name);
  if (sh.getLastRow() === 0) {
    sh.getRange(1, 1, 2, cols.length).setValues([cols, labels]);
  } else {
    // a newer version added columns at the end: write their headers, keep the data
    const have = sh.getRange(1, 1, 1, Math.max(sh.getLastColumn(), 1)).getValues()[0].filter(String).length;
    if (have < cols.length) {
      sh.getRange(1, have + 1, 2, cols.length - have).setValues([cols.slice(have), labels.slice(have)]);
    }
  }
  sh.setFrozenRows(2);
  sh.getRange(1, 1, 1, cols.length).setFontColor('#8a94a6').setFontSize(9);
  sh.getRange(2, 1, 1, cols.length).setFontWeight('bold').setBackground('#e8f5ee');
  cols.forEach((c, i) => {
    const col = sh.getRange(3, i + 1, sh.getMaxRows() - 2, 1);
    if (c === 'remind_days' || c === 'due_day') col.setNumberFormat('0');
    else if (NUMBER_COLS.includes(c)) col.setNumberFormat('#,##0.00######');
    else col.setNumberFormat('@'); // plain text, so dates and codes are never converted
  });
  sh.autoResizeColumns(1, cols.length);
  return sh;
}

// ---------------------------------------------------------------- web entry points

function doGet(e) {
  const action = (e && e.parameter && e.parameter.action) || 'ping';
  if (action === 'ping') return json_({ ok: true, version: VERSION });
  return json_({ ok: false, error: 'use POST for data' });
}

function doPost(e) {
  // Telegram's webhook (the bot, see Telegram.gs) calls with ?tg=<secret>
  if (e && e.parameter && e.parameter.tg !== undefined) return telegramWebhook_(e);
  let req;
  try {
    req = JSON.parse((e && e.postData && e.postData.contents) || '{}');
  } catch (err) {
    return json_({ ok: false, error: 'bad_json' });
  }
  const auth = checkKey_(req.key);
  if (auth) return json_({ ok: false, error: auth });
  try {
    return json_(Object.assign({ ok: true }, handle_(req)));
  } catch (err) {
    return json_({ ok: false, error: String(err.message || err) });
  }
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

function checkKey_(key) {
  if (!REQUIRE_KEY) return null;
  const expected = PropertiesService.getScriptProperties().getProperty('APP_KEY');
  if (!expected) return 'not_configured';
  const cache = CacheService.getScriptCache();
  const fails = Number(cache.get('fails') || 0);
  if (fails >= MAX_FAILS) return 'locked';
  if (typeof key !== 'string' || key !== expected) {
    cache.put('fails', String(fails + 1), 15 * 60);
    return 'unauthorized';
  }
  return null;
}

// ---------------------------------------------------------------- actions

function handle_(req) {
  switch (req.action) {
    case 'list': return { rows: listRows_(schema_(req.sheet)) };
    case 'add': return withLock_(() => ({ row: addRow_(schema_(req.sheet), req.row) }));
    case 'update': return withLock_(() => ({ row: updateRow_(schema_(req.sheet), req.id, req.row) }));
    case 'delete': return withLock_(() => { deleteRow_(schema_(req.sheet), req.id); return {}; });
    case 'getSettings': return { settings: getSettings_() };
    case 'setSetting': return withLock_(() => { setSetting_(req.name, req.value); return {}; });
    case 'upcoming': return upcoming_();
    case 'fundSearch': return { results: fundSearch_(req.q) };
    case 'fundNav': return { navs: fundNav_(req.symbols) };
    case 'mlr': return mlr_(req.bank);
    case 'market': return market_(req);
    default: throw new Error('unknown_action');
  }
}

function schema_(name) {
  const s = SCHEMAS[name];
  if (!s) throw new Error('unknown_sheet');
  return s;
}

function withLock_(fn) {
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try { return fn(); } finally { lock.releaseLock(); }
}

function sheet_(tab) {
  const sh = ss_().getSheetByName(tab);
  if (!sh) throw new Error('run setup() first');
  return sh;
}

function listRows_(s) {
  const sh = sheet_(s.tab);
  const n = sh.getLastRow() - 2;
  if (n <= 0) return [];
  const tz = Session.getScriptTimeZone();
  return sh.getRange(3, 1, n, s.cols.length).getValues()
    .map((vals, i) => {
      const row = { _row: i + 3 };
      s.cols.forEach((c, j) => {
        let v = vals[j];
        if (v instanceof Date) v = Utilities.formatDate(v, tz, DATE_COLS.includes(c) ? 'yyyy-MM-dd' : "yyyy-MM-dd'T'HH:mm:ss");
        row[c] = v === '' ? null : v;
      });
      return row;
    })
    .filter((r) => r.id || r.symbol); // skip blank lines
}

function addRow_(s, input) {
  const row = clean_(s, input);
  const now = new Date().toISOString();
  row.id = Utilities.getUuid().slice(0, 8);
  row.created_at = now;
  row.updated_at = now;
  sheet_(s.tab).appendRow(s.cols.map((c) => cell_(row[c])));
  return row;
}

function updateRow_(s, id, input) {
  const sh = sheet_(s.tab);
  const r = findRow_(sh, id);
  const old = sh.getRange(r, 1, 1, s.cols.length).getValues()[0];
  const row = clean_(s, input);
  row.id = id;
  row.created_at = old[s.cols.indexOf('created_at')];
  row.updated_at = new Date().toISOString();
  sh.getRange(r, 1, 1, s.cols.length).setValues([s.cols.map((c) => cell_(row[c]))]);
  return row;
}

function deleteRow_(s, id) {
  const sh = sheet_(s.tab);
  sh.deleteRow(findRow_(sh, id));
  if (s === SCHEMAS.debts) deleteDebtPayments_(id);
}

/** A debt's payments go with it: delete from the bottom so row numbers stay valid. */
function deleteDebtPayments_(debtId) {
  const sh = sheet_(SCHEMAS.debt_payments.tab);
  const n = sh.getLastRow() - 2;
  if (n <= 0) return;
  const ids = sh.getRange(3, 2, n, 1).getValues();
  for (let i = n - 1; i >= 0; i--) if (String(ids[i][0]) === debtId) sh.deleteRow(i + 3);
}

function findRow_(sh, id) {
  if (typeof id !== 'string' || !id) throw new Error('missing_id');
  const n = sh.getLastRow() - 2;
  if (n > 0) {
    const ids = sh.getRange(3, 1, n, 1).getValues();
    for (let i = 0; i < n; i++) if (String(ids[i][0]) === id) return i + 3;
  }
  throw new Error('not_found');
}

/** Validates and normalises one record. Throws a readable error code on bad input. */
function clean_(s, input) {
  if (!input || typeof input !== 'object') throw new Error('missing_row');
  const out = {};
  s.required.forEach((c) => {
    if (input[c] === undefined || input[c] === null || input[c] === '') throw new Error('missing_' + c);
  });
  if (s === SCHEMAS.debts) return cleanDebt_(input);
  if (s === SCHEMAS.debt_payments) return cleanDebtPayment_(input);
  if (s === SCHEMAS.income) return cleanIncome_(input);
  if (s === SCHEMAS.allocations) return cleanAllocation_(input);
  const sym = String(input.symbol).trim().toUpperCase();
  const fund = s === SCHEMAS.trades && String(input.asset || '').toLowerCase() === 'fund';
  // fund classes look like K-GINCOME-A(R) or SCBS&P500-SSF: allow brackets and a longer name
  // dividends and calendar rows may name a stock or a fund
  const re = fund ? /^[A-Z0-9][A-Z0-9().&\-\/+ ]{0,39}$/
    : s === SCHEMAS.trades ? /^[A-Z0-9^.=\-&]{1,20}$/ : /^[A-Z0-9^][A-Z0-9^.=()&\-\/+ ]{0,39}$/;
  if (!re.test(sym)) throw new Error('bad_symbol');
  out.symbol = sym;
  if (s === SCHEMAS.trades) out.asset = fund ? 'fund' : 'stock';

  if (s === SCHEMAS.calendar) {
    out.xd_date = date_(input.xd_date, 'xd_date', false);
    out.pay_date = date_(input.pay_date, 'pay_date', false);
    if (!out.xd_date && !out.pay_date) throw new Error('missing_xd_or_pay_date');
    out.amount = num_(input.amount, 'amount', false);
    const days = num_(input.remind_days, 'remind_days', false);
    out.remind_days = days === '' ? DEFAULT_REMIND_DAYS : Math.min(60, Math.round(days));
  } else {
    out.date = date_(input.date, 'date', true);
    if (s === SCHEMAS.trades) {
      const side = String(input.side).toUpperCase();
      if (side !== 'BUY' && side !== 'SELL') throw new Error('bad_side');
      out.side = side;
      out.qty = num_(input.qty, 'qty', true);
      out.price = num_(input.price, 'price', true);
      out.fee = num_(input.fee, 'fee', false);
      // a fund's monthly auto-redemption is stored as a sell, marked so it can be summed on its own
      out.kind = fund && side === 'SELL' && String(input.kind || '').toLowerCase() === 'auto' ? 'auto' : '';
      // which goal's portfolio this trade belongs to (a goal id from Settings 'goals'); empty = not assigned yet
      out.goal = String(input.goal == null ? '' : input.goal).trim();
      if (!/^[a-z0-9]{0,24}$/i.test(out.goal)) throw new Error('bad_goal');
    } else {
      out.amount = num_(input.amount, 'amount', true);
      out.tax = num_(input.tax, 'tax', false);
    }
  }
  const cur = out.asset === 'fund' ? 'THB' : String(input.currency || 'THB').trim().toUpperCase();
  if (!/^[A-Z]{3}$/.test(cur)) throw new Error('bad_currency');
  out.currency = cur;
  if (s !== SCHEMAS.calendar) out.fx_thb = cur === 'THB' ? 1 : num_(input.fx_thb, 'fx_thb', false);
  out.note = input.note == null ? '' : String(input.note).slice(0, 500);
  return out;
}

function cleanIncome_(input) {
  const out = { date: date_(input.date, 'date', true) };
  out.source = String(input.source).toLowerCase();
  if (!INCOME_SOURCES.includes(out.source)) throw new Error('bad_source');
  out.amount = num_(input.amount, 'amount', true);
  out.note = input.note == null ? '' : String(input.note).slice(0, 500);
  return out;
}

function cleanAllocation_(input) {
  const out = {};
  out.month = String(input.month);
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(out.month)) throw new Error('bad_month');
  out.category = String(input.category).trim().slice(0, 60);
  if (!out.category) throw new Error('missing_category');
  out.group = String(input.group).toLowerCase();
  if (!ALLOC_GROUPS.includes(out.group)) throw new Error('bad_group');
  out.amount = num_(input.amount, 'amount', true);
  out.note = input.note == null ? '' : String(input.note).slice(0, 500);
  return out;
}

function cleanDebt_(input) {
  const out = {};
  out.name = String(input.name).trim().slice(0, 60);
  if (!out.name) throw new Error('missing_name');
  out.type = String(input.type).toLowerCase();
  if (!DEBT_TYPES.includes(out.type)) throw new Error('bad_type');
  out.method = String(input.method).toLowerCase();
  if (!DEBT_METHODS.includes(out.method)) throw new Error('bad_method');
  out.rate_plan = out.method === 'reducing' ? ratePlan_(input.rate_plan) : '';
  out.rate = out.method === 'reducing' ? num_(input.rate, 'rate', !out.rate_plan) : '';
  if (out.rate !== '' && out.rate > 100) throw new Error('bad_rate');
  out.installment = num_(input.installment, 'installment', false);
  out.balance = num_(input.balance, 'balance', true);
  out.start_date = date_(input.start_date, 'start_date', true);
  const due = num_(input.due_day, 'due_day', false);
  if (due !== '' && (due < 1 || due > 31)) throw new Error('bad_due_day');
  out.due_day = due === '' ? '' : Math.round(due);
  out.note = input.note == null ? '' : String(input.note).slice(0, 500);
  return out;
}

/** Interest by period: { bank, from: contract start, periods: [{ until: last year of the period, kind: fixed|mlr, value, pay? }] }.
 *  fixed: value is the rate; mlr: value is added to the bank's MLR (−3.7 for "MLR − 3.7%"). Stored as JSON text. */
function ratePlan_(v) {
  if (v == null || v === '') return '';
  let p = v;
  if (typeof p === 'string') { try { p = JSON.parse(p); } catch (err) { throw new Error('bad_rate_plan'); } }
  if (!p || typeof p !== 'object' || !Array.isArray(p.periods) || !p.periods.length || p.periods.length > 12) throw new Error('bad_rate_plan');
  const out = { bank: String(p.bank || '').trim().slice(0, 80), from: date_(p.from, 'rate_plan.from', true), periods: [] };
  let prev = 0;
  p.periods.forEach((x) => {
    const until = Math.round(Number(x.until)), kind = String(x.kind), value = Number(x.value);
    if (!(until > prev && until <= 50) || !['fixed', 'mlr'].includes(kind) || !isFinite(value)) throw new Error('bad_rate_plan');
    if (kind === 'fixed' && (value < 0 || value > 40)) throw new Error('bad_rate_plan');
    if (kind === 'mlr' && (value < -20 || value > 20)) throw new Error('bad_rate_plan');
    const item = { until, kind, value };
    // the installment the bank sets for this period (it steps up when the rate changes); optional
    const pay = Number(x.pay);
    if (x.pay != null && x.pay !== '' && pay !== 0) {
      if (!(pay > 0 && pay <= 10000000)) throw new Error('bad_rate_plan');
      item.pay = Math.round(pay * 100) / 100;
    }
    out.periods.push(item);
    prev = until;
  });
  if (out.periods.some((x) => x.kind === 'mlr') && !out.bank) throw new Error('bad_rate_plan');
  return JSON.stringify(out);
}

function cleanDebtPayment_(input) {
  const out = {};
  out.debt_id = String(input.debt_id);
  findRow_(sheet_(SCHEMAS.debts.tab), out.debt_id); // the debt must exist
  out.date = date_(input.date, 'date', true);
  out.amount = num_(input.amount, 'amount', true);
  if (!(out.amount > 0)) throw new Error('bad_amount');
  out.kind = String(input.kind).toLowerCase();
  if (out.kind !== 'regular' && out.kind !== 'extra') throw new Error('bad_kind');
  out.note = input.note == null ? '' : String(input.note).slice(0, 500);
  return out;
}

function date_(v, name, required) {
  if (v === undefined || v === null || v === '') {
    if (required) throw new Error('missing_' + name);
    return '';
  }
  const t = String(v);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(t) || isNaN(new Date(t + 'T00:00:00Z'))) throw new Error('bad_' + name);
  return t;
}

function num_(v, name, required) {
  if (v === undefined || v === null || v === '') {
    if (required) throw new Error('missing_' + name);
    return '';
  }
  const n = Number(v);
  if (!isFinite(n) || n < 0) throw new Error('bad_' + name);
  return n;
}

/** Text that starts with = + - @ would run as a formula in Sheets: store it as plain text. */
function cell_(v) {
  if (typeof v === 'string' && /^[=+\-@]/.test(v)) return "'" + v;
  return v === undefined ? '' : v;
}

// ---------------------------------------------------------------- reminders

/** XD and payment dates from today up to each row's remind_days ahead (default 3), soonest first. */
function upcoming_() {
  const tz = Session.getScriptTimeZone();
  const today = Utilities.formatDate(new Date(), tz, 'yyyy-MM-dd');
  const dayMs = 86400000;
  const t0 = Date.parse(today + 'T00:00:00Z');
  const items = [];
  listRows_(SCHEMAS.calendar).forEach((r) => {
    const window = r.remind_days === null || r.remind_days === '' ? DEFAULT_REMIND_DAYS : Number(r.remind_days);
    [['xd', r.xd_date], ['pay', r.pay_date]].forEach(([kind, d]) => {
      if (!d) return;
      const daysLeft = Math.round((Date.parse(String(d) + 'T00:00:00Z') - t0) / dayMs);
      if (daysLeft >= 0 && daysLeft <= window) {
        items.push({ id: r.id, symbol: r.symbol, kind: kind, date: String(d), days_left: daysLeft, amount: r.amount, currency: r.currency, note: r.note });
      }
    });
  });
  items.sort((a, b) => a.days_left - b.days_left || a.symbol.localeCompare(b.symbol));
  return { today: today, items: items };
}

// ---------------------------------------------------------------- Thai mutual funds (SEC Open API)

const SEC_API = 'https://api.sec.or.th/v2/fund';

function secGet_(path, params) {
  const key = PropertiesService.getScriptProperties().getProperty('SEC_API_KEY');
  if (!key) throw new Error('sec_not_configured');
  const qs = Object.keys(params || {}).filter((k) => params[k] !== '' && params[k] != null)
    .map((k) => encodeURIComponent(k) + '=' + encodeURIComponent(params[k])).join('&');
  const res = UrlFetchApp.fetch(SEC_API + path + (qs ? '?' + qs : ''), {
    headers: { 'Ocp-Apim-Subscription-Key': key, 'Cache-Control': 'no-cache' },
    muteHttpExceptions: true,
  });
  const code = res.getResponseCode();
  if (code === 401 || code === 403) throw new Error('sec_bad_key');
  if (code === 429) throw new Error('sec_rate_limited');
  if (code === 404) return [];
  if (code >= 300) throw new Error('sec_error_' + code);
  const body = JSON.parse(res.getContentText() || '{}');
  return body.items || [];
}

const LIVE_FUND = ['Registered', 'IPO'];

/** One fund class → what the web page shows and stores. A fund without classes is called by its abbreviation. */
function fundRow_(f) {
  const cls = f.fund_class_name && f.fund_class_name !== 'main' ? f.fund_class_name : '';
  return {
    symbol: String(cls || f.proj_abbr_name || '').toUpperCase(),
    proj_id: f.proj_id,
    cls: cls || 'main',
    name: f.proj_name_th || f.proj_name_en || '',
    name_en: f.proj_name_en || '',
    amc: f.comp_name_th || f.comp_name_en || '',
    tax: f.fund_class_tax_incentive_type || '',
  };
}

function fundSearch_(q) {
  q = String(q || '').trim();
  if (q.length < 2 || q.length > 60) return [];
  const cache = CacheService.getScriptCache();
  const ck = 'fs:' + q.toUpperCase();
  const hit = cache.get(ck);
  if (hit) return JSON.parse(hit);
  // exact class name first (K-GINCOME-A(R)), then partial match on project names / abbreviation
  const items = secGet_('/general-info/profiles', { fund_class_name: q.toUpperCase(), page_size: 20 })
    .concat(secGet_('/general-info/profiles', { project_info: q, page_size: 100 }));
  const seen = {};
  const out = [];
  items.forEach((f) => {
    if (LIVE_FUND.indexOf(f.fund_status) < 0) return;
    const r = fundRow_(f);
    if (!r.symbol || seen[r.symbol]) return;
    seen[r.symbol] = true;
    out.push(r);
    cache.put('fm:' + r.symbol, JSON.stringify({ proj_id: r.proj_id, cls: r.cls, name: r.name }), 21600);
  });
  const Q = q.toUpperCase();
  out.sort((a, b) => (b.symbol === Q) - (a.symbol === Q) || (b.symbol.indexOf(Q) === 0) - (a.symbol.indexOf(Q) === 0) || a.symbol.localeCompare(b.symbol));
  const top = out.slice(0, 25);
  cache.put(ck, JSON.stringify(top), 21600);
  return top;
}

/** proj_id + class for a stored fund symbol, remembered for 6 hours. */
function fundLookup_(sym) {
  const cache = CacheService.getScriptCache();
  const hit = cache.get('fm:' + sym);
  if (hit) return JSON.parse(hit);
  let items = secGet_('/general-info/profiles', { fund_class_name: sym, page_size: 20 });
  if (!items.length) items = secGet_('/general-info/profiles', { project_info: sym, page_size: 100 })
    .filter((f) => String(f.proj_abbr_name || '').toUpperCase() === sym && (!f.fund_class_name || f.fund_class_name === 'main'));
  const live = items.filter((f) => LIVE_FUND.indexOf(f.fund_status) >= 0);
  const f = (live.length ? live : items)[0];
  if (!f) return null;
  const r = fundRow_(f);
  const m = { proj_id: r.proj_id, cls: r.cls, name: r.name };
  cache.put('fm:' + sym, JSON.stringify(m), 21600);
  return m;
}

/** Latest NAV (and the one before, for the daily change) of each fund symbol. Cached 30 minutes. */
function fundNav_(symbols) {
  if (!Array.isArray(symbols)) throw new Error('missing_symbols');
  const cache = CacheService.getScriptCache();
  const tz = Session.getScriptTimeZone();
  const end = Utilities.formatDate(new Date(), tz, 'yyyy-MM-dd');
  const start = Utilities.formatDate(new Date(Date.now() - 14 * 86400000), tz, 'yyyy-MM-dd');
  return symbols.slice(0, 30).map((raw) => {
    const sym = String(raw || '').trim().toUpperCase();
    const ck = 'nav:' + sym;
    const hit = cache.get(ck);
    if (hit) return JSON.parse(hit);
    let out;
    try {
      const m = fundLookup_(sym);
      if (!m) {
        out = { symbol: sym, error: 'not_found' };
      } else {
        const rows = secGet_('/daily-info/nav', {
          proj_id: m.proj_id, fund_class_name: m.cls === 'main' ? '' : m.cls,
          start_nav_date: start, end_nav_date: end, page_size: 100,
        }).filter((r) => (m.cls === 'main' ? !r.fund_class_name || r.fund_class_name === 'main' : String(r.fund_class_name).toUpperCase() === m.cls.toUpperCase()))
          .filter((r) => r.last_val != null)
          .sort((a, b) => String(b.nav_date).localeCompare(String(a.nav_date)));
        if (!rows.length) out = { symbol: sym, name: m.name, error: 'no_nav' };
        else {
          const now = rows[0], prev = rows[1];
          out = {
            symbol: sym, name: m.name, nav: Number(now.last_val), nav_date: now.nav_date,
            prev_nav: prev ? Number(prev.last_val) : null,
            change_pct: prev && prev.last_val ? (Number(now.last_val) / Number(prev.last_val) - 1) * 100 : null,
            buy_price: now.buy_price, sell_price: now.sell_price,
          };
        }
      }
    } catch (err) {
      if (/^sec_(not_configured|bad_key)$/.test(err.message)) throw err;
      return { symbol: sym, error: err.message };
    }
    cache.put(ck, JSON.stringify(out), out.error ? 600 : 1800);
    return out;
  });
}

/** Run from the editor after adding SEC_API_KEY: searches a fund and reads its NAV. */
function fundSelfTest() {
  const found = fundSearch_('K-GINCOME');
  if (!found.length) throw new Error('fund search returned nothing');
  const want = found.find((f) => f.symbol === 'K-GINCOME-A(R)') || found[0];
  CacheService.getScriptCache().remove('nav:' + want.symbol);
  const nav = fundNav_([want.symbol])[0];
  const log = ['search: ' + found.slice(0, 6).map((f) => f.symbol).join(', '), 'nav: ' + JSON.stringify(nav)];
  if (nav.error) throw new Error(log.join('\n'));
  const bad = clean_(SCHEMAS.trades, { date: '2026-12-18', symbol: want.symbol, side: 'BUY', qty: 10, price: nav.nav, asset: 'fund' });
  if (bad.asset !== 'fund' || bad.currency !== 'THB') throw new Error('fund trade not cleaned as fund');
  const auto = clean_(SCHEMAS.trades, { date: '2026-12-18', symbol: want.symbol, side: 'SELL', qty: 10, price: nav.nav, asset: 'fund', kind: 'auto' });
  if (auto.kind !== 'auto') throw new Error('auto-redemption not kept');
  if (clean_(SCHEMAS.trades, { date: '2026-12-18', symbol: 'PTT.BK', side: 'SELL', qty: 1, price: 1, kind: 'auto' }).kind !== '') throw new Error('stock marked as auto-redemption');
  if (clean_(SCHEMAS.calendar, { symbol: want.symbol, pay_date: '2026-12-20', amount: 0.2 }).symbol !== want.symbol) throw new Error('fund calendar row rejected');
  if (clean_(SCHEMAS.dividends, { symbol: want.symbol, date: '2026-12-20', amount: 100 }).symbol !== want.symbol) throw new Error('fund dividend row rejected');
  log.push('fund trade validation ok');
  Logger.log(log.join('\n'));
  return log;
}

// ---------------------------------------------------------------- bank loan rates (Bank of Thailand)
// The BOT publishes every bank's MOR / MLR / MRR each business day. The MLR tab keeps only the days
// a bank's rates changed (a few rows per bank per year); Settings 'mlr_synced' is the last day fetched.
const BOT_LOAN_RATE = 'https://gateway.api.bot.or.th/LoanRate/v2/loan_rate/';
const MLR_TAB = 'MLR';
const MLR_COLS = ['date', 'bank', 'bank_en', 'mlr', 'mor', 'mrr', 'updated_at'];
const MLR_LABELS = ['มีผลตั้งแต่', 'ธนาคาร', 'Bank', 'MLR %', 'MOR %', 'MRR %', 'บันทึกเมื่อ'];
const MLR_FROM = '2020-01-01';   // how far back the first fetch goes
const MLR_CHUNK_DAYS = 31;       // the BOT allows at most 31 days per request
const MLR_BUDGET_MS = 240000;    // stop well inside Apps Script's 6-minute limit; the next call carries on
const MLR_REFRESH_HOURS = 6;

function botGet_(start, end) {
  const key = PropertiesService.getScriptProperties().getProperty('BOT_API_KEY');
  if (!key) throw new Error('bot_not_configured');
  const url = BOT_LOAN_RATE + '?start_period=' + start + '&end_period=' + end;
  const res = UrlFetchApp.fetch(url, { headers: { Authorization: key, Accept: 'application/json' }, muteHttpExceptions: true });
  const code = res.getResponseCode();
  if (code === 401 || code === 403) throw new Error('bot_bad_key');
  if (code === 429) throw new Error('bot_rate_limited');
  if (code >= 300) throw new Error('bot_error_' + code + ': ' + res.getContentText().slice(0, 200));
  const body = JSON.parse(res.getContentText() || '{}');
  return (body.result && body.result.data && body.result.data.data_detail) || [];
}

const isoDay_ = (d) => Utilities.formatDate(d, 'Asia/Bangkok', 'yyyy-MM-dd');
const plusDays_ = (iso, n) => isoDay_(new Date(Date.parse(iso + 'T00:00:00+07:00') + n * 86400000));
const rate_ = (v) => (v === '' || v == null || isNaN(Number(v)) ? '' : Number(v));

function mlrSheet_() {
  const ss = ss_();
  return ss.getSheetByName(MLR_TAB) || (buildTab_(ss, MLR_TAB, MLR_COLS, MLR_LABELS), ss.getSheetByName(MLR_TAB));
}

function mlrRows_() {
  const sh = mlrSheet_(), n = sh.getLastRow() - 2;
  if (n <= 0) return [];
  return sh.getRange(3, 1, n, MLR_COLS.length).getValues().map((r) => ({
    date: r[0] instanceof Date ? isoDay_(r[0]) : String(r[0]), bank: String(r[1]), bank_en: String(r[2]),
    mlr: rate_(r[3]), mor: rate_(r[4]), mrr: rate_(r[5]),
  }));
}

/** Fetch days not yet fetched (as many as fit in the time budget), keep only the change points.
 *  Each 31-day chunk is saved before the next, so a run that stops early loses nothing. Returns rows added. */
function mlrSync_() {
  const started = Date.now();
  const settings = getSettings_();
  const today = isoDay_(new Date());
  let from = settings.mlr_synced ? plusDays_(settings.mlr_synced, 1) : MLR_FROM;
  if (from > today) return 0;
  const last = {};
  mlrRows_().forEach((r) => { if (!last[r.bank] || r.date >= last[r.bank].date) last[r.bank] = r; });
  const now = new Date().toISOString(), sh = mlrSheet_();
  let added = 0;
  while (from <= today && Date.now() - started < MLR_BUDGET_MS) {
    const add = [];
    const to = plusDays_(from, MLR_CHUNK_DAYS - 1) < today ? plusDays_(from, MLR_CHUNK_DAYS - 1) : today;
    const rows = botGet_(from, to).slice().sort((a, b) => String(a.period).localeCompare(String(b.period)));
    rows.forEach((d) => {
      const bank = String(d.bank_name_th || '').trim();
      if (!bank || !d.period) return;
      const r = { date: String(d.period).slice(0, 10), bank, bank_en: String(d.bank_name_eng || '').trim(), mlr: rate_(d.mlr), mor: rate_(d.mor), mrr: rate_(d.mrr) };
      const p = last[bank];
      if (p && p.mlr === r.mlr && p.mor === r.mor && p.mrr === r.mrr) return;
      last[bank] = r;
      add.push([r.date, r.bank, r.bank_en, r.mlr, r.mor, r.mrr, now]);
    });
    if (add.length) sh.getRange(sh.getLastRow() + 1, 1, add.length, MLR_COLS.length).setValues(add);
    added += add.length;
    setSetting_('mlr_synced', to);
    from = plusDays_(to, 1);
  }
  return added;
}

function mlr_(bank, noSync) {
  const cache = CacheService.getScriptCache();
  let warning = '';
  if (!noSync && !cache.get('mlr:fresh')) {
    try {
      withLock_(() => mlrSync_());
      if ((getSettings_().mlr_synced || '') >= isoDay_(new Date())) cache.put('mlr:fresh', '1', MLR_REFRESH_HOURS * 3600);
    } catch (err) {
      const msg = String(err && err.message || err);
      if (msg === 'bot_not_configured' || msg === 'bot_bad_key') throw err;
      warning = msg; // serve what is stored; try the BOT again next time
    }
  }
  const rows = mlrRows_().sort((a, b) => a.bank.localeCompare(b.bank) || a.date.localeCompare(b.date));
  const banks = [...new Set(rows.map((r) => r.bank))].map((b) => ({ bank: b, bank_en: (rows.find((r) => r.bank === b) || {}).bank_en || '' }));
  const want = bank ? String(bank).trim() : '';
  return { synced: getSettings_().mlr_synced || '', banks, points: want ? rows.filter((r) => r.bank === want || r.bank_en === want) : rows, warning };
}

/** Run from the editor after adding BOT_API_KEY: one small request, then the full first fetch. */
function mlrSelfTest() {
  const sample = botGet_(plusDays_(isoDay_(new Date()), -10), isoDay_(new Date()));
  const log = ['sample rows: ' + sample.length, 'first: ' + JSON.stringify(sample[0] || null)];
  if (!sample.length) throw new Error(log.join('\n'));
  const added = withLock_(() => mlrSync_());
  const res = mlr_('', true);
  log.push('rows added: ' + added, 'synced to: ' + res.synced + (res.synced < isoDay_(new Date()) ? '  (not finished: run mlrSelfTest again)' : ''), 'banks: ' + res.banks.length);
  res.banks.slice(0, 20).forEach((b) => {
    const pts = res.points.filter((p) => p.bank === b.bank);
    const cur = pts[pts.length - 1];
    log.push(b.bank + ' (' + b.bank_en + '): MLR ' + cur.mlr + '% since ' + cur.date + ', ' + pts.length + ' changes');
  });
  Logger.log(log.join('\n'));
  return log;
}

// ---------------------------------------------------------------- settings

function getSettings_() {
  const sh = sheet_(SETTINGS_TAB);
  const n = sh.getLastRow() - 2;
  const out = {};
  if (n <= 0) return out;
  sh.getRange(3, 1, n, 2).getValues().forEach(([k, v]) => {
    if (!k) return;
    try { out[k] = JSON.parse(v); } catch (err) { out[k] = v; }
  });
  return out;
}

function setSetting_(name, value) {
  if (!/^[a-z][a-z0-9_.]{0,40}$/i.test(String(name))) throw new Error('bad_name');
  const text = JSON.stringify(value);
  if (text.length > 20000) throw new Error('too_large');
  const sh = sheet_(SETTINGS_TAB);
  const n = sh.getLastRow() - 2;
  const now = new Date().toISOString();
  if (n > 0) {
    const names = sh.getRange(3, 1, n, 1).getValues();
    for (let i = 0; i < n; i++) {
      if (names[i][0] === name) { sh.getRange(i + 3, 2, 1, 2).setValues([[text, now]]); return; }
    }
  }
  sh.appendRow([name, text, now]);
}

// ---------------------------------------------------------------- self test (run from the editor)

/** Adds, edits, reads and deletes one test record in each tab, then leaves the sheet as it was. */
function selfTest() {
  const log = [];
  const t = addRow_(SCHEMAS.trades, { date: '2026-12-18', symbol: 'ptt.bk', side: 'buy', qty: 100, price: 37.25, fee: 5.96, note: '=TEST' });
  log.push('add trade ' + t.id);
  updateRow_(SCHEMAS.trades, t.id, Object.assign({}, t, { qty: 200 }));
  const got = listRows_(SCHEMAS.trades).find((r) => r.id === t.id);
  if (!got || got.qty !== 200 || got.symbol !== 'PTT.BK' || got.side !== 'BUY' || got.date !== '2026-12-18' || got.note !== '=TEST') {
    throw new Error('trade round-trip failed: ' + JSON.stringify(got));
  }
  if (clean_(SCHEMAS.trades, { date: '2026-12-18', symbol: 'PTT.BK', side: 'BUY', qty: 1, price: 1, goal: 'mxyl2b7s' }).goal !== 'mxyl2b7s') throw new Error('trade goal not kept');
  deleteRow_(SCHEMAS.trades, t.id);
  log.push('trade add/update/list/delete ok');

  const d = addRow_(SCHEMAS.dividends, { date: '2026-12-18', symbol: 'AAPL', amount: 1.07, tax: 0.16, currency: 'usd', fx_thb: 34.1 });
  if (!listRows_(SCHEMAS.dividends).some((r) => r.id === d.id)) throw new Error('dividend not listed');
  deleteRow_(SCHEMAS.dividends, d.id);
  log.push('dividend add/list/delete ok');

  const tz = Session.getScriptTimeZone();
  const inDays = (n) => Utilities.formatDate(new Date(Date.now() + n * 86400000), tz, 'yyyy-MM-dd');
  const near = addRow_(SCHEMAS.calendar, { symbol: 'kbank.bk', xd_date: inDays(2), pay_date: inDays(20), amount: 8.5 });
  const far = addRow_(SCHEMAS.calendar, { symbol: 'PTT.BK', xd_date: inDays(10) });
  const custom = addRow_(SCHEMAS.calendar, { symbol: 'AAPL', pay_date: inDays(6), remind_days: 7, currency: 'USD' });
  const up = upcoming_().items;
  const ids = up.map((i) => i.id + ':' + i.kind);
  if (near.remind_days !== 3) throw new Error('default remind_days not 3');
  if (!ids.includes(near.id + ':xd')) throw new Error('near XD missing from upcoming');
  if (ids.includes(near.id + ':pay')) throw new Error('far pay date should not be upcoming');
  if (ids.includes(far.id + ':xd')) throw new Error('10-day XD should not be upcoming');
  if (!ids.includes(custom.id + ':pay')) throw new Error('7-day reminder missing');
  let noDate = false;
  try { clean_(SCHEMAS.calendar, { symbol: 'PTT.BK' }); } catch (err) { noDate = true; }
  if (!noDate) throw new Error('calendar row without dates was accepted');
  [near, far, custom].forEach((r) => deleteRow_(SCHEMAS.calendar, r.id));
  log.push('calendar add/upcoming/delete ok');

  let rejected = false;
  try { clean_(SCHEMAS.trades, { date: '18/12/2026', symbol: 'PTT', side: 'BUY', qty: 1, price: 1 }); } catch (err) { rejected = true; }
  if (!rejected) throw new Error('bad date was accepted');
  log.push('validation ok');

  const debt = addRow_(SCHEMAS.debts, { name: 'TEST บ้าน', type: 'house', method: 'reducing', rate: 3.5, installment: 15000, balance: 2500000, start_date: '2025-01-01', due_day: 5 });
  const p1 = addRow_(SCHEMAS.debt_payments, { debt_id: debt.id, date: '2025-01-05', amount: 15000, kind: 'regular' });
  addRow_(SCHEMAS.debt_payments, { debt_id: debt.id, date: '2025-02-01', amount: 100000, kind: 'extra', note: 'โบนัส' });
  updateRow_(SCHEMAS.debt_payments, p1.id, Object.assign({}, p1, { amount: 16000 }));
  const mine = listRows_(SCHEMAS.debt_payments).filter((r) => r.debt_id === debt.id);
  if (mine.length !== 2 || !mine.some((r) => r.amount === 16000) || !mine.some((r) => r.kind === 'extra')) throw new Error('debt payments round-trip failed: ' + JSON.stringify(mine));
  const back = listRows_(SCHEMAS.debts).find((r) => r.id === debt.id);
  if (!back || back.start_date !== '2025-01-01' || back.rate !== 3.5 || back.due_day !== 5) throw new Error('debt round-trip failed: ' + JSON.stringify(back));
  let orphan = false;
  try { clean_(SCHEMAS.debt_payments, { debt_id: 'nope', date: '2025-01-01', amount: 1, kind: 'regular' }); } catch (err) { orphan = true; }
  if (!orphan) throw new Error('payment for a missing debt was accepted');
  deleteRow_(SCHEMAS.debts, debt.id);
  if (listRows_(SCHEMAS.debt_payments).some((r) => r.debt_id === debt.id)) throw new Error('payments left after deleting the debt');
  log.push('debts add/update/list/delete with payments ok');
  const plan = { bank: 'กสิกรไทย', from: '2025-06-01', periods: [{ until: 1, kind: 'fixed', value: 1.8 }, { until: 3, kind: 'mlr', value: -3.7 }] };
  const withPlan = clean_(SCHEMAS.debts, { name: 'บ้าน', type: 'house', method: 'reducing', balance: 1000000, start_date: '2026-01-01', rate_plan: plan });
  if (JSON.parse(withPlan.rate_plan).periods[1].value !== -3.7 || withPlan.rate !== '') throw new Error('rate plan not kept');
  const paid = clean_(SCHEMAS.debts, { name: 'บ้าน', type: 'house', method: 'reducing', balance: 1000000, start_date: '2026-01-01', rate_plan: { bank: 'กรุงไทย', from: '2025-06-01', periods: [{ until: 1, kind: 'fixed', value: 1.8, pay: 13700 }, { until: 3, kind: 'mlr', value: -3.7 }] } });
  if (JSON.parse(paid.rate_plan).periods[0].pay !== 13700 || 'pay' in JSON.parse(paid.rate_plan).periods[1]) throw new Error('period installment not kept');
  // income and allocations: validation only, nothing written
  if (clean_(SCHEMAS.income, { date: '2026-12-25', source: 'SALARY', amount: 60000 }).source !== 'salary') throw new Error('income not cleaned');
  if (clean_(SCHEMAS.allocations, { month: '2026-12', category: ' อาหาร ', group: 'need', amount: 9000 }).category !== 'อาหาร') throw new Error('allocation not cleaned');
  [{ month: '2026-13', category: 'x', group: 'need', amount: 1 }, { month: '2026-12', category: 'x', group: 'food', amount: 1 }].forEach((bad) => {
    let no = false; try { clean_(SCHEMAS.allocations, bad); } catch (err) { no = true; }
    if (!no) throw new Error('bad allocation accepted: ' + JSON.stringify(bad));
  });
  if (clean_(SCHEMAS.debts, { name: 'รถ', type: 'car', method: 'flat', balance: 1000, start_date: '2026-01-01', rate_plan: plan }).rate_plan !== '') throw new Error('rate plan kept on a flat debt');
  [{ ...plan, bank: '' }, { ...plan, periods: [{ until: 3, kind: 'fixed', value: 1 }, { until: 2, kind: 'fixed', value: 1 }] }, { ...plan, periods: [{ until: 1, kind: 'prime', value: 1 }] }].forEach((bad) => {
    let threw = false;
    try { clean_(SCHEMAS.debts, { name: 'x', type: 'house', method: 'reducing', balance: 1, start_date: '2026-01-01', rate_plan: bad }); } catch (err) { threw = true; }
    if (!threw) throw new Error('bad rate plan accepted: ' + JSON.stringify(bad));
  });
  log.push('debt rate plan ok');

  log.push('APP_KEY set: ' + Boolean(PropertiesService.getScriptProperties().getProperty('APP_KEY')));
  Logger.log(log.join('\n'));
  return log;
}

// ---------------------------------------------------------------- market data (Yahoo Finance)
// Stands in for server.js when the pages run on GitHub Pages, which can't run a server.
// Same answers as server.js's /api/quotes, /api/chart, /api/search and /api/dividends.
// Results are cached (CacheService) so many page polls cost few calls to Yahoo:
// UrlFetchApp allows about 20,000 calls a day on a personal account.

const MK_UA = 'Mozilla/5.0';
const MK_HOSTS = ['query1.finance.yahoo.com', 'query2.finance.yahoo.com'];
const MK_SYM = /^[A-Za-z0-9.^=\-&]{1,24}$/;
const MK_LIVE_S = 20;        // seconds a price is reused
const MK_DETAIL_S = 10 * 60; // name, day high/low, volume, trading hours
const MK_RANGES = { '1d': ['5m', 60], '5d': ['15m', 300], '1mo': ['1d', 1800], '6mo': ['1d', 3600], '1y': ['1d', 3600], '5y': ['1wk', 21600] };
const MK_RANGE_DAYS = { '1mo': 31, '6mo': 183, '1y': 366, '5y': 5 * 366 };
const MK_FREQ = { 1: 'ปีละครั้ง', 2: 'ปีละ 2 ครั้ง', 4: 'รายไตรมาส', 12: 'รายเดือน' };

function market_(req) {
  switch (String(req.op || '')) {
    case 'quotes': return mkQuotes_(req.symbols);
    case 'chart': return mkChart_(req.symbol, req.range);
    case 'search': return mkSearch_(req.q);
    case 'dividends': return mkDividends_(req.symbol);
    default: throw new Error('unknown_op');
  }
}

function mkSyms_(raw, max) {
  const list = Array.isArray(raw) ? raw : String(raw || '').split(',');
  const out = [];
  list.forEach((s) => { s = String(s).trim().toUpperCase(); if (MK_SYM.test(s) && out.indexOf(s) < 0) out.push(s); });
  return out.slice(0, max);
}

function mkUrl_(path) {
  const n = Number(CacheService.getScriptCache().get('mk_host') || 0);
  return 'https://' + MK_HOSTS[n % MK_HOSTS.length] + path;
}

function mkRequest_(path) {
  return { url: mkUrl_(path), headers: { 'User-Agent': MK_UA, Accept: 'application/json' }, muteHttpExceptions: true };
}

// Reads one Yahoo answer: null for "no such symbol", throws rate_limited on 429.
function mkRead_(res) {
  const code = res.getResponseCode();
  if (code === 429) {
    const c = CacheService.getScriptCache();
    c.put('mk_host', String(Number(c.get('mk_host') || 0) + 1), 3600); // try the other host next time
    c.put('mk_limited', String(Date.now() + 30000), 30);
    throw new Error('rate_limited');
  }
  if (code === 404) return null;
  try { return JSON.parse(res.getContentText()); } catch (e) { throw new Error('Unexpected response (' + code + ')'); }
}

function mkGet_(path) {
  const limitedUntil = Number(CacheService.getScriptCache().get('mk_limited') || 0);
  if (limitedUntil > Date.now()) throw new Error('rate_limited');
  const r = mkRequest_(path);
  return mkRead_(UrlFetchApp.fetch(r.url, r));
}

function mkCached_(key, seconds, fn) {
  const cache = CacheService.getScriptCache();
  const hit = cache.get(key);
  if (hit) return JSON.parse(hit);
  const value = fn();
  const text = JSON.stringify(value);
  if (text.length < 95000) cache.put(key, text, seconds);
  return value;
}

function mkDownsample_(arr, n) {
  if (arr.length <= n) return arr;
  const step = arr.length / n, out = [];
  for (let i = 0; i < n; i++) out.push(arr[Math.floor(i * step)]);
  out[out.length - 1] = arr[arr.length - 1];
  return out;
}

function mkState_(period, live) {
  const now = Date.now();
  const inside = (s) => s && now >= s.start * 1000 && now < s.end * 1000;
  if (period) {
    if (inside(period.regular)) return 'open';
    if (inside(period.pre)) return 'pre';
    if (inside(period.post)) return 'post';
    return 'closed';
  }
  if (live && live.start && live.end) return now >= live.start && now < live.end ? 'open' : 'closed';
  return 'unknown';
}

function mkQuotes_(raw) {
  const syms = mkSyms_(raw, 40);
  const cache = CacheService.getScriptCache();
  const live = cache.getAll(syms.map((s) => 'mq:' + s));
  const det = cache.getAll(syms.map((s) => 'md:' + s));
  let limited = false;

  // prices: Yahoo's "spark" answers up to 20 symbols in one call
  const needLive = syms.filter((s) => !live['mq:' + s]);
  try {
    for (let i = 0; i < needLive.length; i += 20) {
      const chunk = needLive.slice(i, i + 20);
      const data = mkGet_('/v8/finance/spark?symbols=' + chunk.map(encodeURIComponent).join(',') + '&range=1d&interval=5m') || {};
      const put = {};
      chunk.forEach((s) => {
        const r = data[s];
        let v;
        if (!r) v = { nf: 1 };
        else {
          const closes = (r.close || []).filter((x) => x != null);
          const ts = r.timestamp || [];
          v = {
            price: r.fulldayPrice != null ? r.fulldayPrice : closes.length ? closes[closes.length - 1] : null,
            prevClose: r.previousClose != null ? r.previousClose : r.chartPreviousClose != null ? r.chartPreviousClose : null,
            spark: mkDownsample_(closes, 80),
            start: r.start ? r.start * 1000 : null,
            end: r.end ? r.end * 1000 : null,
            lastTs: ts.length ? ts[ts.length - 1] * 1000 : null,
            at: Date.now(),
          };
        }
        put['mq:' + s] = live['mq:' + s] = JSON.stringify(v);
      });
      cache.putAll(put, MK_LIVE_S);
    }
  } catch (err) {
    if (err.message !== 'rate_limited') throw err;
    limited = true;
  }

  // details: one call per symbol, all at once, kept for 10 minutes
  const needDet = syms.filter((s) => live['mq:' + s] && !JSON.parse(live['mq:' + s]).nf && !det['md:' + s]);
  if (needDet.length && !limited) {
    const reqs = needDet.map((s) => mkRequest_('/v8/finance/chart/' + encodeURIComponent(s) + '?range=1d&interval=1d'));
    const res = UrlFetchApp.fetchAll(reqs);
    const put = {};
    needDet.forEach((s, i) => {
      let d = {};
      try {
        const j = mkRead_(res[i]);
        const m = j && j.chart && j.chart.result && j.chart.result[0] && j.chart.result[0].meta;
        if (m) d = {
          name: m.longName || m.shortName || m.symbol, currency: m.currency,
          exchange: m.fullExchangeName || m.exchangeName, type: m.instrumentType, timezone: m.exchangeTimezoneName,
          dayHigh: m.regularMarketDayHigh != null ? m.regularMarketDayHigh : null,
          dayLow: m.regularMarketDayLow != null ? m.regularMarketDayLow : null,
          volume: m.regularMarketVolume != null ? m.regularMarketVolume : null,
          high52: m.fiftyTwoWeekHigh != null ? m.fiftyTwoWeekHigh : null,
          low52: m.fiftyTwoWeekLow != null ? m.fiftyTwoWeekLow : null,
          marketTime: m.regularMarketTime ? m.regularMarketTime * 1000 : null,
          priceHint: m.priceHint != null ? m.priceHint : 2,
          period: m.currentTradingPeriod || null,
        };
      } catch (err) { if (err.message === 'rate_limited') limited = true; }
      put['md:' + s] = det['md:' + s] = JSON.stringify(d);
    });
    cache.putAll(put, Object.keys(put).length ? MK_DETAIL_S : 1);
  }

  const maxOf = (a) => { const f = a.filter((x) => x != null); return f.length ? Math.max.apply(null, f) : null; };
  const minOf = (a) => { const f = a.filter((x) => x != null); return f.length ? Math.min.apply(null, f) : null; };
  const quotes = syms.map((sym) => {
    const lv = live['mq:' + sym] ? JSON.parse(live['mq:' + sym]) : null;
    if (!lv) return { symbol: sym, pending: true };
    if (lv.nf) return { symbol: sym, error: 'not found' };
    const d = det['md:' + sym] ? JSON.parse(det['md:' + sym]) : {};
    const change = lv.price != null && lv.prevClose != null ? lv.price - lv.prevClose : null;
    const sMax = lv.spark.length ? Math.max.apply(null, lv.spark) : null;
    const sMin = lv.spark.length ? Math.min.apply(null, lv.spark) : null;
    return {
      symbol: sym, name: d.name || sym, currency: d.currency, exchange: d.exchange, type: d.type, timezone: d.timezone,
      price: lv.price, prevClose: lv.prevClose, change,
      changePct: change != null && lv.prevClose ? (change / lv.prevClose) * 100 : null,
      dayHigh: maxOf([d.dayHigh, sMax, lv.price]), dayLow: minOf([d.dayLow, sMin, lv.price]),
      volume: d.volume != null ? d.volume : null, high52: d.high52 != null ? d.high52 : null, low52: d.low52 != null ? d.low52 : null,
      marketTime: Math.max(lv.lastTs || 0, d.marketTime || 0) || null,
      state: mkState_(d.period, lv), priceHint: d.priceHint != null ? d.priceHint : 2,
      spark: lv.spark, updatedAt: lv.at,
    };
  });
  return { quotes, at: Date.now(), status: limited ? { limited: true, retryIn: 30 } : { limited: false } };
}

function mkSeries_(json) {
  const r = json && json.chart && json.chart.result && json.chart.result[0];
  const ts = (r && r.timestamp) || [];
  const c = (r && r.indicators && r.indicators.quote && r.indicators.quote[0] && r.indicators.quote[0].close) || [];
  return ts.map((t, i) => [t * 1000, c[i]]).filter((p) => p[1] != null);
}

// Yahoo's daily history is broken for Thai indices (^SET.BK etc.): rebuild it from hourly bars (+ monthly for 5y).
function mkRebuild_(symbol, range, tz) {
  const enc = encodeURIComponent(symbol);
  const hourly = mkSeries_(mkGet_('/v8/finance/chart/' + enc + '?interval=1h&range=2y'));
  const dayKey = (ms) => Utilities.formatDate(new Date(ms), tz || 'UTC', 'yyyy-MM-dd');
  const byDay = {};
  hourly.forEach((p) => { byDay[dayKey(p[0])] = p; });
  let daily = Object.keys(byDay).sort().map((k) => byDay[k]);
  const from = Date.now() - MK_RANGE_DAYS[range] * 86400000;
  if (range === '5y') {
    const byWeek = {};
    daily.forEach((p) => { byWeek[Math.floor((p[0] / 86400000 + 3) / 7)] = p; });
    daily = Object.keys(byWeek).map(Number).sort((a, b) => a - b).map((k) => byWeek[k]);
    const oldest = daily.length ? daily[0][0] : Date.now();
    let monthly = [];
    try { monthly = mkSeries_(mkGet_('/v8/finance/chart/' + enc + '?interval=1mo&range=5y')); } catch (e) {}
    daily = monthly.filter((p) => p[0] < oldest - 7 * 86400000).concat(daily);
  }
  return daily.filter((p) => p[0] >= from);
}

function mkChart_(rawSymbol, rawRange) {
  const symbol = mkSyms_(rawSymbol, 1)[0];
  if (!symbol) throw new Error('Missing symbol');
  const range = MK_RANGES[rawRange] ? rawRange : '1d';
  return mkCached_('mc:' + symbol + ':' + range, MK_RANGES[range][1], () => {
    const json = mkGet_('/v8/finance/chart/' + encodeURIComponent(symbol) + '?interval=' + MK_RANGES[range][0] + '&range=' + range);
    const r = json && json.chart && json.chart.result && json.chart.result[0];
    if (!r) throw new Error((json && json.chart && json.chart.error && json.chart.error.description) || 'No data');
    const meta = r.meta || {};
    let points = mkSeries_(json);
    let partial = false;
    if (points.length < 3 && range !== '1d' && range !== '5d') {
      try { points = mkRebuild_(symbol, range, meta.exchangeTimezoneName); } catch (e) {}
      partial = points.length > 0 && points[0][0] - (Date.now() - MK_RANGE_DAYS[range] * 86400000) > 45 * 86400000;
    }
    const prev = range === '1d' ? (meta.previousClose != null ? meta.previousClose : meta.chartPreviousClose) : points.length ? points[0][1] : null;
    return { symbol, range, points, partial, prevClose: prev != null ? prev : null, timezone: meta.exchangeTimezoneName, currency: meta.currency };
  });
}

function mkSearch_(rawQ) {
  const q = String(rawQ || '').trim().slice(0, 40);
  if (!q) return { results: [] };
  const types = ['EQUITY', 'ETF', 'INDEX', 'CRYPTOCURRENCY', 'CURRENCY', 'FUTURE', 'MUTUALFUND'];
  const search = (term) => mkCached_('ms:' + term.toLowerCase(), 600, () => {
    const j = mkGet_('/v1/finance/search?q=' + encodeURIComponent(term) + '&quotesCount=10&newsCount=0&listsCount=0') || {};
    return (j.quotes || []).filter((x) => x.symbol && types.indexOf(x.quoteType) >= 0)
      .map((x) => ({ symbol: x.symbol, name: x.longname || x.shortname || x.symbol, exchange: x.exchDisp || x.exchange, type: x.typeDisp || x.quoteType }));
  });
  // a bare ticker like "SCC" ranks the US match first, so also look up "SCC.BK" and list Thai matches on top
  let thai = [];
  if (/^[A-Za-z0-9&]{1,10}$/.test(q)) { try { thai = search(q + '.BK'); } catch (e) {} }
  const seen = {};
  const results = thai.filter((r) => /\.BK$/.test(r.symbol)).concat(search(q))
    .filter((r) => !seen[r.symbol] && (seen[r.symbol] = true)).slice(0, 10);
  return { results };
}

function mkDividends_(rawSymbol) {
  const symbol = mkSyms_(rawSymbol, 1)[0];
  if (!symbol) throw new Error('Missing symbol');
  const round = (v, d) => (v == null ? null : Math.round(v * Math.pow(10, d)) / Math.pow(10, d));
  return mkCached_('mv:' + symbol, 12 * 3600, () => {
    const json = mkGet_('/v8/finance/chart/' + encodeURIComponent(symbol) + '?range=max&interval=1mo&events=div');
    const r = json && json.chart && json.chart.result && json.chart.result[0];
    if (!r) throw new Error((json && json.chart && json.chart.error && json.chart.error.description) || 'No data');
    const m = r.meta || {};
    const tz = m.exchangeTimezoneName || 'UTC';
    const divs = (r.events && r.events.dividends) || {};
    const events = Object.keys(divs).map((k) => divs[k]).filter((d) => d.amount > 0)
      .sort((a, b) => b.date - a.date)
      .map((d) => ({ exDate: Utilities.formatDate(new Date(d.date * 1000), tz, 'yyyy-MM-dd'), amount: round(d.amount, 6), t: d.date * 1000 }));
    const price = m.regularMarketPrice != null ? m.regularMarketPrice : null;
    const now = Date.now(), DAY = 86400000;
    const lastYear = events.filter((e) => e.t >= now - 365 * DAY);
    const ttm = round(lastYear.reduce((s, e) => s + e.amount, 0), 6);
    const last3 = events.filter((e) => e.t >= now - 3 * 365 * DAY).length;
    const perYear = events.length ? Math.max(1, Math.round(last3 / 3)) : 0;
    const byYear = {};
    events.forEach((e) => { const y = e.exDate.slice(0, 4); byYear[y] = round((byYear[y] || 0) + e.amount, 6); });
    return {
      symbol, currency: m.currency || null, paysDividend: events.length > 0, price,
      ttm: { amount: ttm, count: lastYear.length, yield: price && ttm ? round((ttm / price) * 100, 2) : null },
      frequency: { perYear, label: MK_FREQ[perYear] || (perYear ? perYear + ' ครั้ง/ปี' : null) },
      last: events[0] ? { exDate: events[0].exDate, amount: events[0].amount } : null,
      byYear, summary: null,
      history: events.slice(0, 40).map((e) => ({ exDate: e.exDate, amount: e.amount })),
      totalPayments: events.length, source: 'Yahoo Finance',
      notes: 'exDate = วันขึ้นเครื่องหมาย XD; จำนวนเงินต่อหุ้นก่อนหักภาษี; ปันผลพิเศษรวมอยู่ด้วย',
      updatedAt: Date.now(),
    };
  });
}

// Run from the editor: checks Yahoo answers through Apps Script (reads only, writes nothing).
function marketSelfTest() {
  const log = [];
  const q = mkQuotes_('PTT.BK,AAPL,THB=X,NOPE.XX');
  const by = {};
  q.quotes.forEach((x) => { by[x.symbol] = x; });
  if (!(by['PTT.BK'].price > 0) || by['PTT.BK'].currency !== 'THB') throw new Error('PTT quote bad: ' + JSON.stringify(by['PTT.BK']));
  if (!(by.AAPL.price > 0) || by.AAPL.currency !== 'USD') throw new Error('AAPL quote bad');
  if (!by['NOPE.XX'].error) throw new Error('unknown symbol not reported');
  log.push('quotes ok: PTT ' + by['PTT.BK'].price + ', AAPL ' + by.AAPL.price + ', USD/THB ' + by['THB=X'].price);
  const c = mkChart_('AAPL', '1mo');
  if (c.points.length < 10) throw new Error('chart too short');
  log.push('chart ok: ' + c.points.length + ' points');
  const s = mkSearch_('kbank');
  if (!s.results.some((r) => r.symbol === 'KBANK.BK')) throw new Error('search missing KBANK.BK');
  log.push('search ok: ' + s.results.length + ' results');
  const d = mkDividends_('PTT.BK');
  if (!d.paysDividend || !d.history.length) throw new Error('dividends missing');
  log.push('dividends ok: last ' + JSON.stringify(d.last));
  Logger.log(log.join('\n'));
  return log;
}
