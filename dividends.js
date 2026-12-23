// Dividend data — Thai and foreign stocks, free, from Yahoo Finance.
// Kept in its own file so it can be removed without touching the rest of the app:
// delete this file and the two lines that mention `dividends` in server.js.
//
// Two sources:
//   1. History (main): /v8/finance/chart?events=div — every past ex-dividend date and amount.
//      No login needed; same endpoint the app already uses for charts.
//   2. Summary (extra, optional): /v10/finance/quoteSummary — payout ratio, 5-year average yield,
//      and for many foreign stocks the next payment date. Needs a Yahoo session cookie + "crumb".
//      If that ever breaks, the summary is simply null and the history still works.

const UA = 'Mozilla/5.0';
const DAY = 86_400_000;
const CACHE_MS = 12 * 60 * 60_000; // dividends change rarely: refresh twice a day at most
const CRUMB_MS = 60 * 60_000;

function createDividends({ yahoo, cached }) {
  // ---------- session for the summary endpoint ----------
  let session = null; // { cookie, crumb, at }

  async function getSession(force = false) {
    if (!force && session && Date.now() - session.at < CRUMB_MS) return session;
    const r1 = await fetch('https://fc.yahoo.com/', { headers: { 'User-Agent': UA }, redirect: 'manual' });
    const cookie = (r1.headers.getSetCookie?.() || []).map((c) => c.split(';')[0]).join('; ');
    if (!cookie) throw new Error('no cookie');
    const r2 = await fetch('https://query1.finance.yahoo.com/v1/test/getcrumb', { headers: { 'User-Agent': UA, Cookie: cookie } });
    const crumb = (await r2.text()).trim();
    if (!r2.ok || !crumb || crumb.length > 40 || /[<{ ]/.test(crumb)) throw new Error('no crumb');
    session = { cookie, crumb, at: Date.now() };
    return session;
  }

  async function fetchSummary(symbol, retried = false) {
    const s = await getSession(retried);
    const url = `https://query2.finance.yahoo.com/v10/finance/quoteSummary/${encodeURIComponent(symbol)}?modules=summaryDetail,calendarEvents&crumb=${encodeURIComponent(s.crumb)}`;
    const res = await fetch(url, { headers: { 'User-Agent': UA, Cookie: s.cookie, Accept: 'application/json' } });
    if ((res.status === 401 || res.status === 403) && !retried) return fetchSummary(symbol, true);
    if (!res.ok) throw new Error(`summary ${res.status}`);
    const json = await res.json();
    const r = json?.quoteSummary?.result?.[0];
    if (!r) return null;
    const sd = r.summaryDetail || {};
    const ce = r.calendarEvents || {};
    const raw = (o, k) => (o?.[k] && typeof o[k] === 'object' ? o[k].raw ?? null : o?.[k] ?? null);
    const pct = (v) => (v == null ? null : round(v * 100, 2));
    const date = (v) => (v ? new Date(v * 1000).toISOString().slice(0, 10) : null);
    return {
      dividendRate: raw(sd, 'dividendRate'),            // expected per year (per share)
      dividendYield: pct(raw(sd, 'dividendYield')),     // %
      trailingRate: raw(sd, 'trailingAnnualDividendRate'),
      trailingYield: pct(raw(sd, 'trailingAnnualDividendYield')),
      payoutRatio: pct(raw(sd, 'payoutRatio')),         // % of earnings paid out
      fiveYearAvgYield: raw(sd, 'fiveYearAvgDividendYield'), // already in %
      exDividendDate: date(raw(ce, 'exDividendDate') ?? raw(sd, 'exDividendDate')),
      paymentDate: date(raw(ce, 'dividendDate')),
    };
  }

  // ---------- history (main source) ----------
  async function fetchHistory(symbol) {
    const { json } = await yahoo(`/v8/finance/chart/${encodeURIComponent(symbol)}?range=max&interval=1mo&events=div`);
    const r = json?.chart?.result?.[0];
    if (!r) throw new Error(json?.chart?.error?.description || 'No data');
    const m = r.meta || {};
    const tz = m.exchangeTimezoneName || 'UTC';
    const toDate = (t) => new Date(t * 1000).toLocaleDateString('en-CA', { timeZone: tz }); // YYYY-MM-DD
    const events = Object.values(r.events?.dividends || {})
      .filter((d) => d.amount > 0)
      .sort((a, b) => b.date - a.date)
      .map((d) => ({ exDate: toDate(d.date), amount: round(d.amount, 6), t: d.date * 1000 }));
    return { meta: m, events };
  }

  function analyse(meta, events) {
    const price = meta.regularMarketPrice ?? null;
    const now = Date.now();
    const lastYear = events.filter((e) => e.t >= now - 365 * DAY);
    const ttmAmount = round(lastYear.reduce((s, e) => s + e.amount, 0), 6);
    // payments per year, averaged over the last 3 years so one odd year doesn't skew it
    const last3 = events.filter((e) => e.t >= now - 3 * 365 * DAY).length;
    const perYear = events.length ? Math.max(1, Math.round(last3 / 3)) : 0;
    // per calendar year totals (handy for a bar chart later)
    const byYear = {};
    for (const e of events) {
      const y = e.exDate.slice(0, 4);
      byYear[y] = round((byYear[y] || 0) + e.amount, 6);
    }
    return {
      price,
      ttm: {
        amount: ttmAmount,
        count: lastYear.length,
        yield: price && ttmAmount ? round((ttmAmount / price) * 100, 2) : null, // %
      },
      frequency: { perYear, label: FREQ[perYear] || (perYear ? `${perYear} ครั้ง/ปี` : null) },
      last: events[0] ? { exDate: events[0].exDate, amount: events[0].amount } : null,
      byYear,
    };
  }

  // ---------- public ----------
  async function get(symbol, { history = 40 } = {}) {
    return cached(`div:${symbol}`, CACHE_MS, async () => {
      const { meta, events } = await fetchHistory(symbol);
      const summary = events.length ? await fetchSummary(symbol).catch(() => null) : null;
      return {
        symbol,
        currency: meta.currency || null,
        paysDividend: events.length > 0,
        ...analyse(meta, events),
        summary,
        history: events.slice(0, history).map(({ exDate, amount }) => ({ exDate, amount })),
        totalPayments: events.length,
        source: 'Yahoo Finance',
        notes: 'exDate = วันขึ้นเครื่องหมาย XD; จำนวนเงินต่อหุ้นก่อนหักภาษี; ปันผลพิเศษรวมอยู่ด้วย',
        updatedAt: Date.now(),
      };
    });
  }

  return { get };
}

const FREQ = { 1: 'ปีละครั้ง', 2: 'ปีละ 2 ครั้ง', 4: 'รายไตรมาส', 12: 'รายเดือน' };
const round = (v, d) => (v == null ? null : Math.round(v * 10 ** d) / 10 ** d);

module.exports = { createDividends };
