/**
 * Telegram bot: record money in, splits and debt payments from a chat, into the same Sheet as the web app.
 *
 * Setup (once):
 *   1. In Telegram, talk to @BotFather → /newbot → copy the token it gives you.
 *   2. Project Settings → Script properties → add TELEGRAM_BOT_TOKEN = that token. It stays here, never in the web page.
 *   3. Deploy a new version (Code.gs routes Telegram's calls here), then run telegramSetup() from the editor.
 *   4. The log shows a 6-digit code: open your bot in Telegram and send  /start <code>.
 *      From then on the bot answers only that chat (TELEGRAM_CHAT_ID). Run telegramSetup() again for a new code.
 *   telegramStatus() logs what Telegram says about the webhook (pending updates, last error).
 *
 * Every entry is shown first with a Save button; nothing is written until it is pressed. /undo removes the last save.
 * Records money in, splits, debt payments, and (since v17) stock and fund buys, sells and dividends.
 */

const TG_WEBAPP_URL = 'https://script.google.com/macros/s/AKfycbxPh62fKquQdKEtpH-k-vOhROtGP_2tpK9sFkHL90t8uedZ9jeBqKkMFZbHxW9pna0DgA/exec';
const TG_SITE = 'https://somlakngam-commits.github.io/investment/';
const TG_TZ = 'Asia/Bangkok';
const TG_MENU = { income: 'เงินเข้า', alloc: 'แบ่งเงิน / รายจ่าย', debt: 'จ่ายหนี้', invest: 'การลงทุน', summary: 'สรุปเดือนนี้' };
const TG_GROUPS = { need: 'จำเป็น', save: 'ออมและลงทุน', want: 'ใช้ส่วนตัว', debt: 'หนี้อื่น' };
const TG_SOURCES = { salary: 'เงินเดือน', bonus: 'โบนัส', other: 'เงินเข้าอื่นๆ' };
const TG_MONTHS = ['ม.ค.', 'ก.พ.', 'มี.ค.', 'เม.ย.', 'พ.ค.', 'มิ.ย.', 'ก.ค.', 'ส.ค.', 'ก.ย.', 'ต.ค.', 'พ.ย.', 'ธ.ค.'];
const TG_EDIT_HINT = '<i>พิมพ์ยอดใหม่ หรือวันที่ เช่น 25/12 เพื่อแก้ก่อนบันทึก</i>';

// ---------------------------------------------------------------- setup (run from the editor)

function telegramSetup() {
  const p = PropertiesService.getScriptProperties();
  if (!p.getProperty('TELEGRAM_BOT_TOKEN')) throw new Error('Add TELEGRAM_BOT_TOKEN in Project Settings → Script properties first.');
  let secret = p.getProperty('TELEGRAM_SECRET');
  if (!secret) { secret = Utilities.getUuid().replace(/-/g, ''); p.setProperty('TELEGRAM_SECRET', secret); }
  const code = String(Math.floor(100000 + Math.random() * 900000));
  p.setProperty('TELEGRAM_PAIR_CODE', code);
  CacheService.getScriptCache().remove('tgpairfails');
  tgApi_('setWebhook', { url: TG_WEBAPP_URL + '?tg=' + secret, allowed_updates: ['message', 'callback_query'], drop_pending_updates: true });
  tgApi_('setMyCommands', { commands: [
    { command: 'menu', description: 'เปิดเมนูบันทึก' },
    { command: 'summary', description: 'สรุปเดือนนี้' },
    { command: 'undo', description: 'ลบรายการล่าสุดที่บันทึก' },
    { command: 'cancel', description: 'ยกเลิกสิ่งที่ทำค้างอยู่' },
  ] });
  const me = tgApi_('getMe', {}).result;
  const paired = p.getProperty('TELEGRAM_CHAT_ID');
  const msg = 'Bot @' + me.username + ' is ready. In Telegram open the bot and send:  /start ' + code
    + (paired ? '   (it is paired with a chat now; sending the code moves it to your current chat)' : '');
  Logger.log(msg);
  return msg;
}

function telegramStatus() {
  const info = tgApi_('getWebhookInfo', {}).result;
  info.url = info.url ? info.url.replace(/tg=.*/, 'tg=…') : ''; // keep the secret out of the log
  Logger.log(JSON.stringify(info, null, 2));
  return info;
}

// ---------------------------------------------------------------- webhook (Code.gs doPost sends ?tg= calls here)

function telegramWebhook_(e) {
  const ok = HtmlService.createHtmlOutput('ok'); // HtmlService answers 200 directly; ContentService answers with a 302 redirect, which Telegram counts as a failure and resends
  let chatId = null;
  try {
    const p = PropertiesService.getScriptProperties();
    const secret = p.getProperty('TELEGRAM_SECRET');
    if (!secret || e.parameter.tg !== secret) return ok;
    const u = JSON.parse((e.postData && e.postData.contents) || '{}');
    // Telegram can deliver the same update more than once: handle each update id only once
    const cache = CacheService.getScriptCache();
    if (!u.update_id || cache.get('tgu:' + u.update_id)) return ok;
    cache.put('tgu:' + u.update_id, '1', 21600);

    const cq = u.callback_query;
    const msg = u.message;
    const chat = msg ? msg.chat : cq && cq.message ? cq.message.chat : null;
    if (!chat) return ok;
    chatId = String(chat.id);
    const owner = p.getProperty('TELEGRAM_CHAT_ID');
    const text = msg && typeof msg.text === 'string' ? msg.text.trim() : '';

    const pair = /^\/start\s+(\d{6})$/.exec(text);
    if (pair && p.getProperty('TELEGRAM_PAIR_CODE')) return tgPair_(chatId, pair[1]), ok;
    if (!owner) {
      if (msg) tgSend_(chatId, 'บอทนี้ยังไม่ได้จับคู่กับแชตไหน ให้เจ้าของรัน telegramSetup() ใน Apps Script แล้วส่ง /start ตามด้วยรหัส 6 หลัก');
      return ok;
    }
    if (chatId !== owner) return ok; // someone else found the bot: stay silent
    if (cq) tgCallback_(chatId, cq);
    else if (text) tgText_(chatId, text);
  } catch (err) {
    console.error(err && err.stack || err);
    if (chatId) { try { tgSend_(chatId, 'บันทึกไม่ได้: ' + tgEsc_(tgErrorText_(err))); } catch (e2) { /* nothing more to do */ } }
  }
  return ok;
}

function tgPair_(chatId, code) {
  const p = PropertiesService.getScriptProperties();
  const cache = CacheService.getScriptCache();
  if (code !== p.getProperty('TELEGRAM_PAIR_CODE')) {
    const fails = Number(cache.get('tgpairfails') || 0) + 1;
    cache.put('tgpairfails', String(fails), 3600);
    if (fails >= 5) p.deleteProperty('TELEGRAM_PAIR_CODE'); // too many guesses: a new code is needed
    tgSend_(chatId, 'รหัสไม่ถูกต้อง');
    return;
  }
  p.setProperty('TELEGRAM_CHAT_ID', chatId);
  p.deleteProperty('TELEGRAM_PAIR_CODE');
  tgSend_(chatId, 'จับคู่เรียบร้อย ต่อไปบอทจะรับคำสั่งจากแชตนี้เท่านั้น', tgKeyboard_());
  tgWelcome_(chatId);
}

// ---------------------------------------------------------------- messages

function tgText_(chat, text) {
  const t = text.replace(/@\w+$/, '');
  const st = tgState_(chat);
  if (/^\/(start|menu)$/.test(t) || t === 'เมนู') { tgClear_(chat); return tgWelcome_(chat); }
  if (t === '/cancel' || t === 'ยกเลิก') { tgClear_(chat); return tgSend_(chat, 'ยกเลิกแล้ว', tgKeyboard_()); }
  if (t === '/summary' || t === TG_MENU.summary || t === 'สรุป') { tgClear_(chat); return tgSummary_(chat); }
  if (t === '/undo' || t === 'ย้อน') return tgUndoAsk_(chat);
  if (t === TG_MENU.income) return tgIncomeStart_(chat);
  if (t === TG_MENU.alloc) return tgAllocStart_(chat);
  if (t === TG_MENU.debt) return tgDebtStart_(chat);
  if (t === TG_MENU.invest) return tgInvestStart_(chat);
  if (/^(ซื้อ|ขาย|ปันผล)(\s|$)/.test(t) && tgInvestShortcut_(chat, t)) return;

  // waiting for something the last question asked
  if (st && (st.k === 'trade' || st.k === 'div')) {
    if (tgInvestText_(chat, st, t)) return;
  } else if (st) {
    if (st.step === 'confirm') {
      const d = tgParseDate_(t);
      if (d) { st.date = d; return tgConfirm_(chat, st); }
      const a = tgParseAmount_(t);
      if (a) { st.amount = a; return tgConfirm_(chat, st); }
    }
    if (st.step === 'amount') {
      const a = tgParseAmount_(t);
      if (a) { st.amount = a; return tgConfirm_(chat, st); }
      return tgSend_(chat, 'ใส่เป็นตัวเลข เช่น 9000 หรือ 9,000');
    }
    if ((st.step === 'pick' || st.step === 'newcat') && !/\d/.test(t)) return tgAllocName_(chat, st, t);
  }

  // short forms: "เงินเดือน 60000", "จ่ายบ้าน", "โปะบ้าน 100000", "อาหาร 9000"
  if (tgShortcut_(chat, t)) return;
  tgSend_(chat, 'ไม่เข้าใจ ลองกดเมนูด้านล่าง หรือพิมพ์สั้นๆ เช่น <b>อาหาร 9000</b> หรือ <b>เงินเดือน 60000</b>', tgKeyboard_());
}

function tgWelcome_(chat) {
  tgSend_(chat, 'เลือกเรื่องที่จะบันทึกจากปุ่มด้านล่าง หรือพิมพ์สั้นๆ ได้เลย เช่น\n'
    + '<b>เงินเดือน 60000</b>  ·  <b>อาหาร 9000</b>  ·  <b>จ่ายบ้าน</b>  ·  <b>โปะบ้าน 100000</b>\n'
    + '<b>ซื้อ PTT 100 34.5</b>  ·  <b>ขาย PTT 50 36</b>  ·  <b>ปันผล PTT 700</b>\n'
    + 'ทุกรายการจะให้กดบันทึกก่อน และพิมพ์ /undo เพื่อลบรายการล่าสุดได้', tgKeyboard_());
}

function tgShortcut_(chat, t) {
  let m = /^(เงินเดือน|โบนัส|เงินเข้า|รายได้)\s*([\d.,]+\s*[kK]?)(?:\s+(.+))?$/.exec(t);
  if (m) {
    const amount = tgParseAmount_(m[2]);
    if (!amount) return false;
    const st = { k: 'income', source: m[1] === 'เงินเดือน' ? 'salary' : m[1] === 'โบนัส' ? 'bonus' : 'other', amount: amount, date: tgParseDate_(m[3] || '') || tgToday_() };
    tgConfirm_(chat, st);
    return true;
  }
  m = /^(จ่าย|โปะ)\s*([^\d]+?)\s*([\d.,]+\s*[kK]?)?$/.exec(t);
  if (m) {
    const loans = tgLoans_();
    const word = m[2].trim();
    const exact = loans.filter((l) => l.name === word);
    const hits = exact.length ? exact : loans.filter((l) => l.name.indexOf(word) >= 0);
    if (!hits.length) return false;
    const extra = m[1] === 'โปะ';
    const amount = m[3] ? tgParseAmount_(m[3]) : 0;
    if (hits.length > 1) {
      tgSave_(chat, { k: 'debt', step: 'loan', kind: extra ? 'extra' : 'regular', amount: amount, date: tgToday_() });
      tgSend_(chat, 'จ่ายรายการไหน?', tgInline_(hits.map((l) => ({ text: l.name, data: 'loan:' + l.id }))));
      return true;
    }
    tgDebtKind_(chat, { k: 'debt', id: hits[0].id, name: hits[0].name, date: tgToday_() }, extra ? 'extra' : 'regular', amount);
    return true;
  }
  m = /^(.+?)\s+([\d.,]+\s*[kK]?)$/.exec(t);
  if (m && !/^\//.test(m[1])) {
    const amount = tgParseAmount_(m[2]);
    if (!amount) return false;
    const st = { k: 'alloc', date: tgToday_(), amount: amount };
    tgAllocName_(chat, st, m[1].trim());
    return true;
  }
  return false;
}

// ---------------------------------------------------------------- money in

function tgIncomeStart_(chat) {
  tgSave_(chat, { k: 'income', step: 'source', date: tgToday_() });
  tgSend_(chat, 'เงินเข้าจากอะไร?', tgInline_(Object.keys(TG_SOURCES).map((s) => ({ text: TG_SOURCES[s], data: 'src:' + s }))));
}

function tgIncomeSource_(chat, st, source) {
  st.source = source;
  st.step = 'amount';
  tgSave_(chat, st);
  const last = listRows_(SCHEMAS.income).filter((r) => r.source === source).sort((a, b) => String(a.date).localeCompare(String(b.date))).pop();
  const btn = last ? tgInline_([{ text: tgMoney_(last.amount) + ' (เท่าครั้งก่อน)', data: 'amt:' + Number(last.amount) }]) : null;
  tgSend_(chat, TG_SOURCES[source] + ' เข้าบัญชีเท่าไร? <i>(ยอดหลังหักภาษีและประกันสังคม)</i>', btn);
}

// ---------------------------------------------------------------- splitting the month's money

/** Names used before, newest month first, each with its group and last amount. */
function tgCats_() {
  const rows = listRows_(SCHEMAS.allocations).sort((a, b) => (String(b.month) + String(b.created_at)).localeCompare(String(a.month) + String(a.created_at)));
  const seen = {};
  const out = [];
  rows.forEach((r) => { if (!seen[r.category]) { seen[r.category] = 1; out.push({ c: r.category, g: r.group, a: Number(r.amount) || 0 }); } });
  return out;
}

function tgAllocStart_(chat) {
  const cats = tgCats_().slice(0, 12);
  tgSave_(chat, { k: 'alloc', step: 'pick', date: tgToday_(), cats: cats });
  const btns = cats.map((c, i) => ({ text: c.c, data: 'cat:' + i }));
  btns.push({ text: '+ รายการใหม่', data: 'cat:new' });
  tgSend_(chat, 'แบ่งเงิน ' + tgMonthName_(tgToday_()) + ' ไปที่รายการไหน?' + (cats.length ? '' : '\nยังไม่มีรายการเดิม กด "รายการใหม่" หรือพิมพ์ชื่อเลย'), tgInline_(btns));
}

function tgAllocName_(chat, st, name) {
  name = String(name).trim().slice(0, 60);
  if (!name) return tgSend_(chat, 'พิมพ์ชื่อรายการ เช่น อาหาร');
  st.k = 'alloc';
  st.category = name;
  const known = tgCats_().filter((c) => c.c === name)[0];
  if (known) {
    st.group = known.g;
    if (st.amount) return tgConfirm_(chat, st);
    st.step = 'amount';
    tgSave_(chat, st);
    return tgSend_(chat, name + ' เท่าไร?', known.a ? tgInline_([{ text: tgMoney_(known.a) + ' (เท่าครั้งก่อน)', data: 'amt:' + known.a }]) : null);
  }
  st.step = 'group';
  tgSave_(chat, st);
  tgSend_(chat, '"' + tgEsc_(name) + '" เป็นรายการใหม่ อยู่กลุ่มไหน?', tgInline_(Object.keys(TG_GROUPS).map((g) => ({ text: TG_GROUPS[g], data: 'grp:' + g })), 2));
}

// ---------------------------------------------------------------- debt payments

function tgLoans_() {
  return listRows_(SCHEMAS.debts).map((r) => ({ id: String(r.id), name: String(r.name), row: r }));
}

/** The installment due on a date: the rate period's own installment if set, else the debt's installment. */
function tgInstallment_(d, iso) {
  let plan = null;
  try { plan = d.rate_plan ? JSON.parse(d.rate_plan) : null; } catch (err) { plan = null; }
  if (plan && plan.from && plan.periods && plan.periods.length) {
    const t = new Date(iso + 'T00:00:00Z');
    let k = -1;
    for (let i = 0; i < plan.periods.length; i++) {
      const end = new Date(plan.from + 'T00:00:00Z');
      end.setUTCMonth(end.getUTCMonth() + plan.periods[i].until * 12);
      if (t < end) { k = i; break; }
    }
    if (k < 0) k = plan.periods.length - 1;
    if (Number(plan.periods[k].pay) > 0) return Number(plan.periods[k].pay);
  }
  return Number(d.installment) || 0;
}

function tgDebtStart_(chat) {
  const loans = tgLoans_();
  if (!loans.length) { tgClear_(chat); return tgSend_(chat, 'ยังไม่มีรายการหนี้ เพิ่มได้ที่ ' + TG_SITE + 'debts/'); }
  tgSave_(chat, { k: 'debt', step: 'loan', date: tgToday_() });
  tgSend_(chat, 'จ่ายรายการไหน?', tgInline_(loans.map((l) => ({ text: l.name, data: 'loan:' + l.id }))));
}

function tgDebtLoan_(chat, st, id) {
  const loan = tgLoans_().filter((l) => l.id === id)[0];
  if (!loan) return tgSend_(chat, 'ไม่พบรายการหนี้นี้แล้ว');
  st.id = loan.id;
  st.name = loan.name;
  if (st.kind) return tgDebtKind_(chat, st, st.kind, st.amount);
  st.step = 'kind';
  tgSave_(chat, st);
  const due = tgInstallment_(loan.row, st.date);
  tgSend_(chat, tgEsc_(loan.name) + ' จ่ายแบบไหน?', tgInline_([
    { text: due ? 'ค่างวด ' + tgMoney_(due) : 'ค่างวด', data: 'dk:regular' },
    { text: 'โปะ (จ่ายเพิ่ม)', data: 'dk:extra' },
  ]));
}

function tgDebtKind_(chat, st, kind, amount) {
  st.kind = kind;
  if (!amount && kind === 'regular') {
    const loan = tgLoans_().filter((l) => l.id === st.id)[0];
    amount = loan ? tgInstallment_(loan.row, st.date) : 0;
  }
  if (amount) { st.amount = amount; return tgConfirm_(chat, st); }
  st.step = 'amount';
  tgSave_(chat, st);
  tgSend_(chat, kind === 'extra' ? 'โปะ ' + tgEsc_(st.name) + ' เท่าไร?' : 'ค่างวด ' + tgEsc_(st.name) + ' เท่าไร?');
}

// ---------------------------------------------------------------- confirm, save, undo

function tgDescribe_(st) {
  if (st.k === 'trade' || st.k === 'div') return tgInvestDescribe_(st);
  if (st.k === 'income') return { title: 'บันทึกเงินเข้า?', main: TG_SOURCES[st.source] + ' ' + tgMoney_(st.amount), sub: 'วันที่ ' + tgDay_(st.date) };
  if (st.k === 'alloc') return { title: 'แบ่งเงิน ' + tgMonthName_(st.date) + '?', main: tgEsc_(st.category) + ' ' + tgMoney_(st.amount), sub: 'กลุ่ม ' + TG_GROUPS[st.group] };
  return { title: 'บันทึกจ่ายหนี้?', main: tgEsc_(st.name) + (st.kind === 'extra' ? ' โปะ ' : ' ค่างวด ') + tgMoney_(st.amount), sub: 'วันที่ ' + tgDay_(st.date) };
}

function tgConfirm_(chat, st) {
  st.step = 'confirm';
  tgSave_(chat, st);
  const d = tgDescribe_(st);
  const inv = st.k === 'trade' || st.k === 'div';
  const hint = inv ? '<i>พิมพ์วันที่ เช่น 25/12 เพื่อแก้วันก่อนบันทึก' + (st.k === 'div' ? ' หรือ ภาษี 50 เพื่อแก้ภาษี' : '') + '</i>' : TG_EDIT_HINT;
  const btns = [{ text: 'บันทึก', data: 'ok' }, { text: 'ยกเลิก', data: 'no' }];
  if (st.k === 'div') btns.splice(1, 0, st.tax ? { text: 'ไม่มีภาษีหัก', data: 'tx:0' } : { text: 'หักภาษี 10%', data: 'tx:10' });
  tgSend_(chat, d.title + '\n<b>' + d.main + '</b>\n' + d.sub + '\n' + hint, tgInline_(btns));
}

function tgWrite_(st) {
  return withLock_(() => {
    if (st.k === 'income') {
      const r = addRow_(SCHEMAS.income, { date: st.date, source: st.source, amount: st.amount, note: '' });
      return { sheet: 'income', id: r.id };
    }
    if (st.k === 'alloc') {
      const r = addRow_(SCHEMAS.allocations, { month: st.date.slice(0, 7), category: st.category, group: st.group, amount: st.amount, note: '' });
      return { sheet: 'allocations', id: r.id };
    }
    if (st.k === 'trade') {
      const r = addRow_(SCHEMAS.trades, {
        date: st.date, symbol: st.sym, side: st.side, qty: st.qty, price: st.price, fee: st.fee || '',
        currency: st.cur, fx_thb: st.cur === 'THB' ? 1 : st.fx, asset: st.asset, goal: st.goal || '', note: '',
      });
      return { sheet: 'trades', id: r.id };
    }
    if (st.k === 'div') {
      const r = addRow_(SCHEMAS.dividends, { date: st.date, symbol: st.sym, amount: st.amount, tax: st.tax || '', currency: st.cur, fx_thb: st.cur === 'THB' ? 1 : st.fx, note: '' });
      return { sheet: 'dividends', id: r.id };
    }
    const r = addRow_(SCHEMAS.debt_payments, { debt_id: st.id, date: st.date, amount: st.amount, kind: st.kind, note: '' });
    return { sheet: 'debt_payments', id: r.id };
  });
}

function tgUndoAsk_(chat) {
  const last = tgGet_('tgl:' + chat);
  if (!last) return tgSend_(chat, 'ไม่มีรายการที่เพิ่งบันทึกให้ลบ (ลบได้ภายใน 6 ชั่วโมงหลังบันทึก)');
  tgSend_(chat, 'ลบรายการนี้?\n<b>' + last.label + '</b>', tgInline_([{ text: 'ลบ', data: 'undo:yes' }, { text: 'ไม่ลบ', data: 'undo:no' }]));
}

// ---------------------------------------------------------------- button presses

function tgCallback_(chat, cq) {
  const data = String(cq.data || '');
  const msgId = cq.message && cq.message.message_id;
  const st = tgState_(chat);
  const done = (text) => { tgApi_('answerCallbackQuery', { callback_query_id: cq.id }); if (msgId) tgEdit_(chat, msgId, text); };
  const stale = () => { tgApi_('answerCallbackQuery', { callback_query_id: cq.id, text: 'ปุ่มนี้หมดอายุแล้ว กดเมนูใหม่อีกครั้ง' }); if (msgId) tgEdit_(chat, msgId, cq.message.text || 'หมดอายุแล้ว'); };

  if (data === 'undo:yes' || data === 'undo:no') {
    const last = tgGet_('tgl:' + chat);
    if (data === 'undo:no' || !last) return done(data === 'undo:no' ? 'ไม่ลบ' : 'ไม่มีรายการให้ลบแล้ว');
    withLock_(() => deleteRow_(SCHEMAS[last.sheet], last.id));
    CacheService.getScriptCache().remove('tgl:' + chat);
    return done('ลบแล้ว: ' + last.label);
  }
  if (!st) return stale();

  const [kind, val] = data.split(':');
  if (data === 'no') { tgClear_(chat); return done('ยกเลิกแล้ว'); }
  if (data === 'ok' && st.step === 'confirm') {
    const saved = tgWrite_(st);
    const label = tgDescribe_(st).main;
    tgPut_('tgl:' + chat, { sheet: saved.sheet, id: saved.id, label: label });
    tgClear_(chat);
    let tail = '';
    if (st.k === 'trade' || st.k === 'div') tail = tgInvestAfter_(st);
    else if (st.k !== 'debt' || ymOf_(st.date) === ymOf_(tgToday_())) {
      const m = tgMonth_(ymOf_(st.date));
      if (m.income > 0) tail = '\n' + tgMonthName_(st.date) + (m.left >= 0 ? ' ยังไม่แบ่ง ' + tgMoney_(m.left) : ' แบ่งเกินเงินเข้า ' + tgMoney_(-m.left));
    }
    return done('บันทึกแล้ว ✓ <b>' + label + '</b>' + tail);
  }
  if (tgInvestCallback_(chat, st, kind, val, done)) return;
  if (kind === 'src' && st.k === 'income' && TG_SOURCES[val]) { done('เงินเข้า: ' + TG_SOURCES[val]); return tgIncomeSource_(chat, st, val); }
  if (kind === 'amt' && st.step === 'amount') { st.amount = Number(val); done(tgMoney_(st.amount)); return tgConfirm_(chat, st); }
  if (kind === 'cat' && st.k === 'alloc') {
    if (val === 'new') { st.step = 'newcat'; tgSave_(chat, st); done('รายการใหม่'); return tgSend_(chat, 'พิมพ์ชื่อรายการ เช่น ค่าเทอม'); }
    const c = (st.cats || [])[Number(val)];
    if (!c) return stale();
    done('แบ่งเงิน: ' + tgEsc_(c.c));
    return tgAllocName_(chat, st, c.c);
  }
  if (kind === 'grp' && st.step === 'group' && TG_GROUPS[val]) {
    st.group = val;
    done(tgEsc_(st.category) + ': ' + TG_GROUPS[val]);
    if (st.amount) return tgConfirm_(chat, st);
    st.step = 'amount';
    tgSave_(chat, st);
    return tgSend_(chat, tgEsc_(st.category) + ' เท่าไร?');
  }
  if (kind === 'loan' && st.k === 'debt') { const l = tgLoans_().filter((x) => x.id === val)[0]; done('จ่าย: ' + tgEsc_(l ? l.name : '')); return tgDebtLoan_(chat, st, val); }
  if (kind === 'dk' && st.k === 'debt' && st.step === 'kind') { done(val === 'extra' ? 'โปะ' : 'ค่างวด'); return tgDebtKind_(chat, st, val, 0); }
  return stale();
}

// ---------------------------------------------------------------- investing: buy, sell, dividends

const TG_SUFFIX_CUR = { BK: 'THB', T: 'JPY', HK: 'HKD', L: 'GBP', SI: 'SGD', SS: 'CNY', SZ: 'CNY', DE: 'EUR', PA: 'EUR', AS: 'EUR' };

/** Portfolios = goals in Settings (shared with the web pages). */
function tgGoals_() {
  const g = getSettings_().goals;
  return Array.isArray(g) ? g.filter((x) => x && x.id).map((x) => ({ id: String(x.id), name: String(x.name || x.id) })) : [];
}

/** Same rule as the invest page: a trade's goal if it is a known one; with a single goal, everything is in it. */
function tgGoalOf_(t, goals) {
  if (goals.some((g) => g.id === String(t.goal))) return String(t.goal);
  return goals.length === 1 ? goals[0].id : '';
}

/** Holdings by symbol (average cost, in the trade's currency), within one portfolio when there are several. */
function tgHoldings_(goal) {
  const goals = tgGoals_();
  const rows = listRows_(SCHEMAS.trades)
    .filter((t) => goals.length < 2 || tgGoalOf_(t, goals) === (goal || ''))
    .sort((a, b) => String(a.date).localeCompare(String(b.date)) || String(a.created_at).localeCompare(String(b.created_at)));
  const map = {};
  rows.forEach((t) => {
    const s = String(t.symbol);
    const h = map[s] || (map[s] = { symbol: s, qty: 0, cost: 0, asset: t.asset === 'fund' ? 'fund' : 'stock', cur: t.currency || 'THB' });
    const qty = Number(t.qty) || 0, price = Number(t.price) || 0, fee = Number(t.fee) || 0;
    if (t.side === 'BUY') { h.qty += qty; h.cost += qty * price + fee; }
    else if (h.qty > 0) { const sold = Math.min(qty, h.qty); h.cost -= (h.cost / h.qty) * sold; h.qty -= sold; }
  });
  Object.keys(map).forEach((s) => { if (map[s].qty <= 1e-9) delete map[s]; });
  return map;
}

/** Every symbol used before (trades and dividends), newest first, with its asset type and currency. */
function tgKnownSyms_() {
  const seen = {};
  const out = [];
  listRows_(SCHEMAS.trades).sort((a, b) => String(b.date).localeCompare(String(a.date))).forEach((t) => {
    const s = String(t.symbol);
    if (!seen[s]) { seen[s] = 1; out.push({ symbol: s, asset: t.asset === 'fund' ? 'fund' : 'stock', cur: t.currency || 'THB' }); }
  });
  listRows_(SCHEMAS.dividends).forEach((d) => {
    const s = String(d.symbol);
    if (!seen[s]) { seen[s] = 1; out.push({ symbol: s, asset: 'stock', cur: d.currency || 'THB' }); }
  });
  return out;
}

function tgShort_(sym) { return String(sym).replace(/\.BK$/, ''); }
function tgUnit_(st) { return st.asset === 'fund' ? 'หน่วย' : 'หุ้น'; }
function tgCurMoney_(n, cur, dp) {
  const s = Number(n).toLocaleString('en-US', { minimumFractionDigits: dp == null ? 2 : Math.min(2, dp), maximumFractionDigits: dp == null ? 2 : dp });
  return cur === 'THB' ? '฿' + s : cur === 'USD' ? '$' + s : s + ' ' + cur;
}
function tgQty_(n) { return Number(n).toLocaleString('en-US', { maximumFractionDigits: 6 }); }

/** Latest price (stock) or NAV (fund), or null if it can't be read. Kept on the state so it is fetched once. */
function tgRefPrice_(st) {
  if (st.ref !== undefined) return st.ref;
  st.ref = null;
  try {
    if (st.asset === 'fund') {
      const n = fundNav_([st.sym])[0];
      if (n && n.nav) st.ref = Number(n.nav);
    } else {
      const q = mkQuotes_([st.sym]).quotes[0];
      if (q && q.price != null) st.ref = Number(q.price);
    }
  } catch (err) { st.ref = null; }
  return st.ref;
}

function tgFxNow_(cur) {
  try { const q = mkQuotes_([cur + 'THB=X']).quotes[0]; return q && q.price ? Math.round(q.price * 10000) / 10000 : null; } catch (err) { return null; }
}

function tgInvestStart_(chat) {
  tgSave_(chat, { k: 'inv', step: 'iside', date: tgToday_() });
  tgSend_(chat, 'บันทึกการลงทุนแบบไหน?', tgInline_([{ text: 'ซื้อ', data: 'ts:BUY' }, { text: 'ขาย', data: 'ts:SELL' }, { text: 'ปันผล', data: 'ts:DIV' }]));
}

function tgInvestSide_(chat, side, extra) {
  const st = { k: side === 'DIV' ? 'div' : 'trade', date: tgToday_() };
  if (side !== 'DIV') st.side = side;
  Object.keys(extra || {}).forEach((key) => { st[key] = extra[key]; });
  return tgInvestNext_(chat, st);
}

/** Ask for the first thing still missing, or show the entry to confirm. */
function tgInvestNext_(chat, st) {
  if (st.k === 'trade' && st.goal === undefined) {
    const goals = tgGoals_();
    if (goals.length === 1) st.goal = goals[0].id;
    else if (!goals.length) st.goal = '';
    else {
      st.step = 'iport';
      tgSave_(chat, st);
      return tgSend_(chat, 'พอร์ตไหน?', tgInline_(goals.map((g, i) => ({ text: g.name, data: 'pt:' + i })).concat([{ text: 'ยังไม่ระบุพอร์ต', data: 'pt:n' }])));
    }
  }
  if (!st.sym) {
    if (st.text) { const t = st.text; delete st.text; return tgInvestSym_(chat, st, t); }
    let list;
    if (st.side === 'SELL') {
      const held = tgHoldings_(st.goal);
      list = Object.keys(held).map((s) => ({ symbol: s, asset: held[s].asset, cur: held[s].cur, label: tgShort_(s) + ' (' + tgQty_(held[s].qty) + ')' }));
      if (!list.length) { tgClear_(chat); return tgSend_(chat, 'พอร์ตนี้ยังไม่มีหุ้นหรือกองทุนให้ขาย'); }
    } else {
      list = tgKnownSyms_().slice(0, 12).map((x) => ({ symbol: x.symbol, asset: x.asset, cur: x.cur, label: tgShort_(x.symbol) }));
    }
    st.step = 'isym';
    st.syms = list.map((x) => ({ s: x.symbol, a: x.asset, c: x.cur }));
    tgSave_(chat, st);
    const ask = st.k === 'div' ? 'ปันผลจากหุ้นหรือกองทุนไหน?' : st.side === 'SELL' ? 'ขายตัวไหน?' : 'ซื้อตัวไหน?';
    const hint = st.side === 'SELL' ? '' : list.length ? '\n<i>หรือพิมพ์ชื่อตัวใหม่ เช่น PTT, AAPL หรือชื่อกองทุน</i>' : '\nพิมพ์ชื่อหุ้นหรือกองทุน เช่น PTT, AAPL, K-GINCOME-A(R)';
    return tgSend_(chat, ask + hint, list.length ? tgInline_(list.map((x, i) => ({ text: x.label, data: 'sy:' + i }))) : null);
  }
  if (st.k === 'trade' && st.side === 'SELL') {
    const h = tgHoldings_(st.goal)[st.sym];
    if (!h) { tgClear_(chat); return tgSend_(chat, 'ไม่มี ' + tgEsc_(tgShort_(st.sym)) + ' ในพอร์ตนี้ จึงขายไม่ได้'); }
    st.held = h.qty;
    if (st.qty && st.qty > h.qty + 1e-9) { const q = st.qty; delete st.qty; tgSend_(chat, 'ขายได้ไม่เกิน ' + tgQty_(h.qty) + ' ' + tgUnit_(st) + ' (พิมพ์มา ' + tgQty_(q) + ')'); }
  }
  if (st.k === 'trade') {
    if (!st.qty) {
      st.step = 'iqty';
      tgSave_(chat, st);
      return tgSend_(chat, (st.side === 'SELL' ? 'ขาย ' : 'ซื้อ ') + tgEsc_(tgShort_(st.sym)) + ' กี่' + tgUnit_(st) + '?',
        st.side === 'SELL' ? tgInline_([{ text: 'ทั้งหมด ' + tgQty_(st.held), data: 'q:all' }]) : null);
    }
    if (!st.price) {
      const ref = tgRefPrice_(st);
      st.step = 'iprice';
      tgSave_(chat, st);
      return tgSend_(chat, (st.asset === 'fund' ? 'NAV ต่อหน่วยเท่าไร?' : 'ราคาต่อหุ้นเท่าไร?') + (st.cur !== 'THB' ? ' (' + st.cur + ')' : ''),
        ref ? tgInline_([{ text: (st.asset === 'fund' ? 'NAV ล่าสุด ' : 'ราคาล่าสุด ') + tgCurMoney_(ref, st.cur, 4), data: 'pr:ref' }]) : null);
    }
    if (st.fee === undefined) {
      st.step = 'ifee';
      tgSave_(chat, st);
      return tgSend_(chat, 'ค่าธรรมเนียมเท่าไร?' + (st.cur !== 'THB' ? ' (' + st.cur + ')' : ''), tgInline_([{ text: 'ไม่มี', data: 'fe:0' }]));
    }
  } else if (!st.amount) {
    st.step = 'iamount';
    tgSave_(chat, st);
    return tgSend_(chat, 'ปันผล ' + tgEsc_(tgShort_(st.sym)) + ' ได้เท่าไร? <i>(ยอดก่อนหักภาษี' + (st.cur !== 'THB' ? ', ' + st.cur : '') + ')</i>');
  }
  if (st.cur !== 'THB' && !st.fx) {
    const fx = tgFxNow_(st.cur);
    st.step = 'ifx';
    tgSave_(chat, st);
    return tgSend_(chat, 'อัตราแลกเปลี่ยน 1 ' + st.cur + ' = กี่บาท?', fx ? tgInline_([{ text: 'อัตราล่าสุด ' + fx, data: 'fx:' + fx }]) : null);
  }
  if (st.k === 'div' && st.tax === undefined) st.tax = st.cur === 'THB' ? Math.round(st.amount * 10) / 100 : 0;
  if (st.k === 'trade') tgRefPrice_(st); // for the warning when the price is far from the market's
  return tgConfirm_(chat, st);
}

/** A typed symbol: one used before, else ask what it is (Thai stock, foreign stock or fund) and check it exists. */
function tgInvestSym_(chat, st, text) {
  const t = String(text).trim().toUpperCase().replace(/\s+/g, '');
  if (!/^[A-Z0-9][A-Z0-9().&\-\/+^=]{0,39}$/.test(t)) return tgSend_(chat, 'ชื่อนี้ใช้ไม่ได้ ลองพิมพ์ใหม่ เช่น PTT หรือ AAPL');
  const known = tgKnownSyms_();
  const hit = known.filter((x) => x.symbol === t)[0] || known.filter((x) => tgShort_(x.symbol) === t)[0];
  if (hit) { st.sym = hit.symbol; st.asset = hit.asset; st.cur = hit.cur; return tgInvestNext_(chat, st); }
  if (st.side === 'SELL') { tgSend_(chat, 'ไม่มี ' + tgEsc_(t) + ' ในพอร์ตนี้'); return tgInvestNext_(chat, st); }
  if (t.indexOf('.') > 0 && !/[()]/.test(t)) {
    const suf = t.split('.').pop();
    return tgInvestCheckStock_(chat, st, t, TG_SUFFIX_CUR[suf] || 'USD');
  }
  st.step = 'itype';
  st.raw = t;
  tgSave_(chat, st);
  tgSend_(chat, tgEsc_(t) + ' เป็นแบบไหน?', tgInline_([
    { text: 'หุ้นไทย', data: 'ty:th' }, { text: 'หุ้นต่างประเทศ', data: 'ty:us' }, { text: 'กองทุน', data: 'ty:fund' },
  ]));
}

function tgInvestCheckStock_(chat, st, sym, cur) {
  let q = null;
  try { q = mkQuotes_([sym]).quotes[0]; } catch (err) { q = null; }
  if (q && q.error) return tgSend_(chat, 'ไม่พบหุ้น ' + tgEsc_(sym) + ' ลองพิมพ์ชื่อใหม่');
  st.sym = sym; st.asset = 'stock'; st.cur = (q && q.currency) || cur;
  if (q && q.price != null) st.ref = Number(q.price);
  delete st.raw;
  return tgInvestNext_(chat, st);
}

function tgInvestType_(chat, st, type) {
  const raw = st.raw;
  if (type === 'th') return tgInvestCheckStock_(chat, st, raw + '.BK', 'THB');
  if (type === 'us') return tgInvestCheckStock_(chat, st, raw, 'USD');
  let found = [];
  try { found = fundSearch_(raw); } catch (err) { found = []; }
  const exact = found.filter((f) => f.symbol === raw)[0];
  if (exact) found = [exact];
  if (found.length === 1) { st.sym = found[0].symbol; st.asset = 'fund'; st.cur = 'THB'; delete st.raw; return tgInvestNext_(chat, st); }
  if (!found.length) {
    // no SEC data to check against: keep the name as typed
    st.sym = raw; st.asset = 'fund'; st.cur = 'THB'; delete st.raw;
    tgSend_(chat, 'ไม่พบกองทุน ' + tgEsc_(raw) + ' ในข้อมูล ก.ล.ต. จะใช้ชื่อตามที่พิมพ์');
    return tgInvestNext_(chat, st);
  }
  st.step = 'ifund';
  st.cands = found.slice(0, 8).map((f) => f.symbol);
  tgSave_(chat, st);
  tgSend_(chat, 'กองทุนไหน?', tgInline_(st.cands.map((s, i) => ({ text: s, data: 'fd:' + i })), 2));
}

/** Text typed while an investing entry is open. Returns true if it was handled. */
function tgInvestText_(chat, st, t) {
  if (st.step === 'isym' || st.step === 'itype' || st.step === 'ifund') { if (st.step !== 'isym') { delete st.raw; delete st.cands; } tgInvestSym_(chat, st, t); return true; }
  if (st.step === 'iqty') {
    const n = tgParseAmount_(t, 6);
    if (!n) { tgSend_(chat, 'ใส่จำนวนเป็นตัวเลข เช่น 100'); return true; }
    st.qty = n; tgInvestNext_(chat, st); return true;
  }
  if (st.step === 'iprice') {
    const n = tgParseAmount_(t, 4);
    if (!n) { tgSend_(chat, 'ใส่ราคาเป็นตัวเลข เช่น 34.5'); return true; }
    st.price = n; tgInvestNext_(chat, st); return true;
  }
  if (st.step === 'ifee') {
    const n = /^(0|ไม่มี)$/.test(t) ? 0 : tgParseAmount_(t, 2);
    if (n === 0 && !/^(0|ไม่มี)$/.test(t)) { tgSend_(chat, 'ใส่ค่าธรรมเนียมเป็นตัวเลข หรือกด "ไม่มี"'); return true; }
    st.fee = n; tgInvestNext_(chat, st); return true;
  }
  if (st.step === 'iamount') {
    const n = tgParseAmount_(t, 2);
    if (!n) { tgSend_(chat, 'ใส่ยอดเป็นตัวเลข เช่น 700'); return true; }
    st.amount = n; tgInvestNext_(chat, st); return true;
  }
  if (st.step === 'ifx') {
    const n = tgParseAmount_(t, 4);
    if (!n) { tgSend_(chat, 'ใส่อัตราเป็นตัวเลข เช่น 33.25'); return true; }
    st.fx = n; tgInvestNext_(chat, st); return true;
  }
  if (st.step === 'confirm') {
    const d = tgParseDate_(t);
    if (d) { st.date = d; tgConfirm_(chat, st); return true; }
    const tax = /^ภาษี\s*([\d.,]+)$/.exec(t);
    if (st.k === 'div' && tax) {
      const n = /^0+$/.test(tax[1]) ? 0 : tgParseAmount_(tax[1], 2);
      if (n > st.amount) { tgSend_(chat, 'ภาษีมากกว่ายอดปันผลไม่ได้'); return true; }
      st.tax = n; tgConfirm_(chat, st); return true;
    }
  }
  return false;
}

/** "ซื้อ PTT 100 34.5", "ขาย SCB 50 120", "ปันผล PTT 700", or just "ซื้อ PTT". */
function tgInvestShortcut_(chat, t) {
  let m = /^(ซื้อ|ขาย)\s+(\S+)(?:\s+([\d.,]+\s*[kK]?))?(?:\s+([\d.,]+))?$/.exec(t);
  if (m) {
    const extra = { text: m[2] };
    if (m[3]) extra.qty = tgParseAmount_(m[3], 6) || undefined;
    if (m[4]) extra.price = tgParseAmount_(m[4], 4) || undefined;
    tgInvestSide_(chat, m[1] === 'ซื้อ' ? 'BUY' : 'SELL', extra);
    return true;
  }
  m = /^ปันผล\s+(\S+)(?:\s+([\d.,]+))?$/.exec(t);
  if (m) {
    const extra = { text: m[1] };
    if (m[2]) extra.amount = tgParseAmount_(m[2], 2) || undefined;
    tgInvestSide_(chat, 'DIV', extra);
    return true;
  }
  if (t === 'ซื้อ' || t === 'ขาย' || t === 'ปันผล') { tgInvestSide_(chat, t === 'ซื้อ' ? 'BUY' : t === 'ขาย' ? 'SELL' : 'DIV'); return true; }
  return false;
}

/** Button presses for investing entries. Returns true if handled. */
function tgInvestCallback_(chat, st, kind, val, done) {
  if (kind === 'ts' && st.k === 'inv') { done(val === 'DIV' ? 'ปันผล' : val === 'BUY' ? 'ซื้อ' : 'ขาย'); tgInvestSide_(chat, val); return true; }
  if (st.k !== 'trade' && st.k !== 'div') return false;
  if (kind === 'pt' && st.step === 'iport') {
    const goals = tgGoals_();
    const g = val === 'n' ? null : goals[Number(val)];
    if (val !== 'n' && !g) return false;
    st.goal = g ? g.id : '';
    st.goalName = g ? g.name : 'ยังไม่ระบุพอร์ต';
    done('พอร์ต: ' + tgEsc_(st.goalName));
    tgInvestNext_(chat, st); return true;
  }
  if (kind === 'sy' && st.step === 'isym') {
    const x = (st.syms || [])[Number(val)];
    if (!x) return false;
    st.sym = x.s; st.asset = x.a; st.cur = x.c; delete st.syms;
    done(tgEsc_(tgShort_(x.s)));
    tgInvestNext_(chat, st); return true;
  }
  if (kind === 'ty' && st.step === 'itype') { done(val === 'th' ? 'หุ้นไทย' : val === 'us' ? 'หุ้นต่างประเทศ' : 'กองทุน'); tgInvestType_(chat, st, val); return true; }
  if (kind === 'fd' && st.step === 'ifund') {
    const s = (st.cands || [])[Number(val)];
    if (!s) return false;
    st.sym = s; st.asset = 'fund'; st.cur = 'THB'; delete st.cands; delete st.raw;
    done(tgEsc_(s));
    tgInvestNext_(chat, st); return true;
  }
  if (kind === 'q' && st.step === 'iqty' && st.held) { st.qty = st.held; done('ทั้งหมด ' + tgQty_(st.held)); tgInvestNext_(chat, st); return true; }
  if (kind === 'pr' && st.step === 'iprice' && st.ref) { st.price = st.ref; done(tgCurMoney_(st.ref, st.cur, 4)); tgInvestNext_(chat, st); return true; }
  if (kind === 'fe' && st.step === 'ifee') { st.fee = 0; done('ไม่มีค่าธรรมเนียม'); tgInvestNext_(chat, st); return true; }
  if (kind === 'fx' && st.step === 'ifx' && Number(val) > 0) { st.fx = Number(val); done('1 ' + st.cur + ' = ' + st.fx + ' บาท'); tgInvestNext_(chat, st); return true; }
  if (kind === 'tx' && st.step === 'confirm' && st.k === 'div') {
    st.tax = val === '10' ? Math.round(st.amount * 10) / 100 : 0;
    done(val === '10' ? 'หักภาษี 10%' : 'ไม่มีภาษีหัก');
    tgConfirm_(chat, st); return true;
  }
  return false;
}

function tgInvestDescribe_(st) {
  const sym = tgEsc_(tgShort_(st.sym));
  const fx = st.cur !== 'THB' ? 'อัตรา 1 ' + st.cur + ' = ' + st.fx + ' บาท' : '';
  if (st.k === 'div') {
    const net = st.amount - (st.tax || 0);
    return {
      title: 'บันทึกปันผล?',
      main: 'ปันผล ' + sym + ' ' + tgCurMoney_(st.amount, st.cur),
      sub: [st.tax ? 'หักภาษี ' + tgCurMoney_(st.tax, st.cur) + ' · สุทธิ ' + tgCurMoney_(net, st.cur) : 'ไม่มีภาษีหัก', fx, 'วันที่ ' + tgDay_(st.date)].filter(Boolean).join('\n'),
    };
  }
  const total = st.side === 'SELL' ? st.qty * st.price - st.fee : st.qty * st.price + st.fee;
  const lines = [
    st.fee ? 'ค่าธรรมเนียม ' + tgCurMoney_(st.fee, st.cur) : 'ไม่มีค่าธรรมเนียม',
    (st.side === 'SELL' ? 'ได้รับ ' : 'จ่ายรวม ') + tgCurMoney_(total, st.cur) + (st.cur !== 'THB' ? ' ≈ ' + tgMoney_(Math.round(total * st.fx)) : ''),
    fx,
  ];
  if (st.goalName) lines.push('พอร์ต ' + tgEsc_(st.goalName));
  lines.push('วันที่ ' + tgDay_(st.date));
  if (st.ref && Math.abs(st.price / st.ref - 1) > 0.25) lines.push('⚠️ ต่างจาก' + (st.asset === 'fund' ? ' NAV ' : 'ราคา') + 'ล่าสุด ' + tgCurMoney_(st.ref, st.cur, 4) + ' มาก ตรวจตัวเลขอีกครั้ง');
  return {
    title: st.side === 'SELL' ? 'บันทึกขาย?' : 'บันทึกซื้อ?',
    main: (st.side === 'SELL' ? 'ขาย ' : 'ซื้อ ') + sym + ' ' + tgQty_(st.qty) + ' ' + tgUnit_(st) + ' × ' + tgCurMoney_(st.price, st.cur, 4),
    sub: lines.filter(Boolean).join('\n'),
  };
}

/** What is held now after a trade, for the reply. */
function tgInvestAfter_(st) {
  if (st.k !== 'trade') return '';
  const h = tgHoldings_(st.goal)[st.sym];
  if (!h) return '\nขาย ' + tgEsc_(tgShort_(st.sym)) + ' หมดแล้ว';
  return '\nตอนนี้ถือ ' + tgEsc_(tgShort_(st.sym)) + ' ' + tgQty_(h.qty) + ' ' + tgUnit_(st) + ' ต้นทุนเฉลี่ย ' + tgCurMoney_(h.cost / h.qty, st.cur, 4);
}

// ---------------------------------------------------------------- this month in one message

function ymOf_(iso) { return String(iso || '').slice(0, 7); }

/** The same numbers as the budget page: debt = payments recorded that month; savings include stock and fund buys that month. */
function tgMonth_(ym) {
  const incomes = listRows_(SCHEMAS.income).filter((r) => ymOf_(r.date) === ym);
  const allocs = listRows_(SCHEMAS.allocations).filter((r) => String(r.month) === ym);
  const pays = listRows_(SCHEMAS.debt_payments).filter((r) => ymOf_(r.date) === ym);
  const by = { debt: 0, need: 0, save: 0, want: 0 };
  allocs.forEach((a) => { by[TG_GROUPS[a.group] ? a.group : 'need'] += Number(a.amount) || 0; });
  const ids = {};
  tgLoans_().forEach((l) => { ids[l.id] = 1; });
  pays.forEach((p) => { if (ids[String(p.debt_id)]) by.debt += Number(p.amount) || 0; });
  const bought = { stock: 0, fund: 0 };
  listRows_(SCHEMAS.trades).forEach((t) => {
    if (t.side !== 'BUY' || ymOf_(t.date) !== ym) return;
    const fx = (t.currency || 'THB') === 'THB' ? 1 : Number(t.fx_thb) || 0;
    bought[t.asset === 'fund' ? 'fund' : 'stock'] += ((Number(t.qty) || 0) * (Number(t.price) || 0) + (Number(t.fee) || 0)) * fx;
  });
  by.save += bought.stock + bought.fund;
  const income = incomes.reduce((s, r) => s + (Number(r.amount) || 0), 0);
  const split = by.debt + by.need + by.save + by.want;
  return { income: income, by: by, bought: bought, left: income - split };
}

function tgSummary_(chat) {
  const today = tgToday_();
  const m = tgMonth_(ymOf_(today));
  const pct = (v) => (m.income > 0 ? '  ·  ' + Math.round((v / m.income) * 100) + '%' : '');
  const lines = ['<b>สรุป ' + tgMonthName_(today) + '</b>', '', 'เงินเข้า  <b>' + tgMoney_(Math.round(m.income)) + '</b>', ''];
  // every group, ฿0 included; the dot colours match the budget page
  [['debt', '🟣', 'หนี้'], ['need', '🟢', 'จำเป็น'], ['save', '🔵', 'ออมและลงทุน'], ['want', '🔴', 'ใช้ส่วนตัว']].forEach(([k, dot, name]) => {
    lines.push(dot + ' ' + name + '  ' + tgMoney_(Math.round(m.by[k])) + (m.by[k] > 0 ? pct(m.by[k]) : ''));
    if (k === 'save' && (m.bought.stock > 0 || m.bought.fund > 0)) {
      const sub = [];
      if (m.bought.stock > 0) sub.push('ซื้อหุ้น ' + tgMoney_(Math.round(m.bought.stock)));
      if (m.bought.fund > 0) sub.push('ซื้อกองทุน ' + tgMoney_(Math.round(m.bought.fund)));
      lines.push('      <i>' + sub.join('  ·  ') + '</i>');
    }
  });
  lines.push('');
  if (m.income > 0) lines.push(m.left >= 0 ? '<b>ยังไม่แบ่ง ' + tgMoney_(Math.round(m.left)) + '</b>' + pct(m.left) : '<b>แบ่งเกินเงินเข้า ' + tgMoney_(Math.round(-m.left)) + '</b>');
  else lines.push('<i>ยังไม่ได้บันทึกเงินเข้าเดือนนี้</i>');
  lines.push('', 'ดูรายละเอียด ' + TG_SITE + 'budget/');
  tgSend_(chat, lines.join('\n'), tgKeyboard_());
}

// ---------------------------------------------------------------- reading what was typed

/** 9000, 9,000, 9k, 1.5k, ฿9,000, 9000 บาท → number; anything else → 0 */
function tgParseAmount_(s, dp) {
  const t = String(s || '').replace(/[,\s฿$]|บาท/g, '');
  const m = /^(\d+(?:\.\d+)?)([kK])?$/.exec(t);
  if (!m) return 0;
  const n = Number(m[1]) * (m[2] ? 1000 : 1);
  const f = Math.pow(10, dp == null ? 2 : dp);
  return isFinite(n) && n > 0 && n <= 100000000 ? Math.round(n * f) / f : 0;
}

/** วันนี้, เมื่อวาน, 25/12, 25/12/69, 25/12/2569, 25/12/2026 → yyyy-mm-dd; anything else → '' */
function tgParseDate_(s) {
  const t = String(s || '').trim();
  if (t === 'วันนี้') return tgToday_();
  if (t === 'เมื่อวาน') return Utilities.formatDate(new Date(Date.now() - 86400000), TG_TZ, 'yyyy-MM-dd');
  const m = /^(\d{1,2})\/(\d{1,2})(?:\/(\d{2}|\d{4}))?$/.exec(t);
  if (!m) return '';
  let y = m[3] ? Number(m[3]) : Number(tgToday_().slice(0, 4));
  if (m[3] && m[3].length === 2) y += 2500; // 69 → 2569
  if (y > 2400) y -= 543;                   // Buddhist year → Christian year
  const d = Number(m[1]), mo = Number(m[2]);
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return '';
  return y + '-' + ('0' + mo).slice(-2) + '-' + ('0' + d).slice(-2);
}

// ---------------------------------------------------------------- formatting

function tgToday_() { return Utilities.formatDate(new Date(), TG_TZ, 'yyyy-MM-dd'); }
function tgMoney_(n) { return '฿' + Number(n).toLocaleString('en-US', { maximumFractionDigits: 2 }); }
function tgDay_(iso) { const [y, m, d] = iso.split('-').map(Number); return d + ' ' + TG_MONTHS[m - 1] + ' ' + String(y + 543).slice(2); }
function tgMonthName_(iso) { const [y, m] = iso.split('-').map(Number); return TG_MONTHS[m - 1] + ' ' + String(y + 543).slice(2); }
function tgEsc_(s) { return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); }
function tgErrorText_(err) {
  const m = String(err && err.message || err);
  const known = { missing_amount: 'ไม่มียอดเงิน', bad_amount: 'ยอดเงินไม่ถูกต้อง', not_found: 'ไม่พบรายการนี้แล้ว', bad_month: 'เดือนไม่ถูกต้อง', bad_date: 'วันที่ไม่ถูกต้อง' };
  return known[m] || m;
}

// ---------------------------------------------------------------- Telegram and the per-chat state

function tgKeyboard_() {
  return {
    keyboard: [[{ text: TG_MENU.income }, { text: TG_MENU.alloc }], [{ text: TG_MENU.debt }, { text: TG_MENU.invest }], [{ text: TG_MENU.summary }]],
    resize_keyboard: true, is_persistent: true, input_field_placeholder: 'เลือกเมนู หรือพิมพ์ เช่น อาหาร 9000',
  };
}

function tgInline_(btns, perRow) {
  const n = perRow || (btns.length <= 2 ? 2 : 3);
  const rows = [];
  for (let i = 0; i < btns.length; i += n) rows.push(btns.slice(i, i + n).map((b) => ({ text: b.text, callback_data: b.data })));
  return { inline_keyboard: rows };
}

function tgApi_(method, payload) {
  const token = PropertiesService.getScriptProperties().getProperty('TELEGRAM_BOT_TOKEN');
  if (!token) throw new Error('missing TELEGRAM_BOT_TOKEN');
  const r = UrlFetchApp.fetch('https://api.telegram.org/bot' + token + '/' + method, {
    method: 'post', contentType: 'application/json', payload: JSON.stringify(payload), muteHttpExceptions: true,
  });
  let j = {};
  try { j = JSON.parse(r.getContentText() || '{}'); } catch (err) { j = {}; }
  if (!j.ok) throw new Error('telegram ' + method + ': ' + (j.description || r.getResponseCode()));
  return j;
}

function tgSend_(chat, text, markup) {
  const body = { chat_id: chat, text: text, parse_mode: 'HTML', disable_web_page_preview: true };
  if (markup) body.reply_markup = markup;
  return tgApi_('sendMessage', body);
}

function tgEdit_(chat, msgId, text) {
  try { tgApi_('editMessageText', { chat_id: chat, message_id: msgId, text: text, parse_mode: 'HTML', disable_web_page_preview: true }); } catch (err) { /* the message may be too old to edit */ }
}

function tgGet_(key) { const v = CacheService.getScriptCache().get(key); return v ? JSON.parse(v) : null; }
function tgPut_(key, obj) { CacheService.getScriptCache().put(key, JSON.stringify(obj), 21600); }
function tgState_(chat) { return tgGet_('tgs:' + chat); }
function tgSave_(chat, st) { tgPut_('tgs:' + chat, st); }
function tgClear_(chat) { CacheService.getScriptCache().remove('tgs:' + chat); }
