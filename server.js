// Real-time stock price server — no API key, no npm dependencies.
// Pulls public data from Yahoo Finance and pushes updates to the browser via Server-Sent Events.
// Requires Node.js 18+ (uses built-in fetch).
//
// Rate-limit strategy (Yahoo returns 429 if you call it too often):
//   * One shared poller for ALL connected browsers, no matter how many tabs are open.
//   * Prices come from the batch "spark" endpoint: up to 20 symbols in one request.
//   * Slow-changing details (name, day high/low, volume, 52-week range) are refreshed
//     one symbol at a time, every few minutes per symbol.
//   * On 429 the poller backs off (10 s → 2 min) and keeps serving the last known prices.

const http = require('http');
const fs = require('fs');
const path = require('path');

const PORT = Number(process.env.PORT) || 3000;
const PUBLIC_DIR = path.join(__dirname, 'public');
const PUSH_INTERVAL_MS = Math.max(Number(process.env.PUSH_INTERVAL_MS) || 4000, 2000);
const DETAIL_TTL_MS = 3 * 60_000;
const DETAIL_STEP_MS = 2500;
const SPARK_BATCH = 20;
const MAX_SYMBOLS = 40;
// Keep this short: Yahoo answers 429 when a full Chrome User-Agent arrives from a non-browser client.
const UA = 'Mozilla/5.0';
const SYMBOL_RE = /^[A-Za-z0-9.^=\-&]{1,24}$/;
const HOSTS = ['query1.finance.yahoo.com', 'query2.finance.yahoo.com'];

const RANGES = {
  '1d': { interval: '5m', ttl: 60_000 },
  '5d': { interval: '15m', ttl: 5 * 60_000 },
  '1mo': { interval: '1d', ttl: 30 * 60_000 },
  '6mo': { interval: '1d', ttl: 60 * 60_000 },
  '1y': { interval: '1d', ttl: 60 * 60_000 },
  '5y': { interval: '1wk', ttl: 6 * 60 * 60_000 },
};

// ---------- upstream with backoff ----------
class RateLimited extends Error {}
let hostIdx = 0;
let backoffMs = 0;
let backoffUntil = 0;

function limited() { return Date.now() < backoffUntil; }

async function yahoo(pathAndQuery) {
  if (limited()) throw new RateLimited('rate limited');
  const host = HOSTS[hostIdx++ % HOSTS.length];
  const res = await fetch(`https://${host}${pathAndQuery}`, { headers: { 'User-Agent': UA, Accept: 'application/json' } });
  if (res.status === 429) {
    backoffMs = Math.min(Math.max(backoffMs * 2, 10_000), 120_000);
    backoffUntil = Date.now() + backoffMs;
    console.warn(`Yahoo rate limit hit, pausing ${backoffMs / 1000}s`);
    throw new RateLimited('rate limited');
  }
  const text = await res.text();
  let json;
  try { json = JSON.parse(text); } catch { throw new Error(`Unexpected response (${res.status})`); }
  if (res.ok) backoffMs = 0;
  return { status: res.status, json };
}

// ---------- shared state ----------
const store = new Map();   // symbol -> live price part { price, prevClose, spark, start, end, lastTs, at }
const details = new Map(); // symbol -> { at, data } | { at, error }
const notFound = new Map(); // symbol -> timestamp when confirmed missing
const clients = new Set();  // { res, symbols: string[] }

function activeSymbols() {
  const set = new Set();
  for (const c of clients) c.symbols.forEach((s) => set.add(s));
  return [...set];
}

async function fetchSpark(symbols) {
  for (let i = 0; i < symbols.length; i += SPARK_BATCH) {
    const chunk = symbols.slice(i, i + SPARK_BATCH);
    const { status, json } = await yahoo(`/v8/finance/spark?symbols=${chunk.map(encodeURIComponent).join(',')}&range=1d&interval=5m`);
    const data = status === 404 ? {} : json;
    for (const sym of chunk) {
      const r = data[sym];
      if (!r) { notFound.set(sym, Date.now()); continue; }
      notFound.delete(sym);
      const closes = (r.close || []).filter((v) => v != null);
      const price = r.fulldayPrice ?? closes[closes.length - 1] ?? null;
      store.set(sym, {
        price,
        prevClose: r.previousClose ?? r.chartPreviousClose ?? null,
        spark: downsample(closes, 80),
        start: r.start ? r.start * 1000 : null,
        end: r.end ? r.end * 1000 : null,
        lastTs: r.timestamp?.length ? r.timestamp[r.timestamp.length - 1] * 1000 : null,
        at: Date.now(),
      });
    }
  }
}

async function fetchDetail(sym) {
  try {
    const { json } = await yahoo(`/v8/finance/chart/${encodeURIComponent(sym)}?range=1d&interval=1d`);
    const m = json?.chart?.result?.[0]?.meta;
    if (!m) throw new Error('no data');
    details.set(sym, {
      at: Date.now(),
      data: {
        name: m.longName || m.shortName || m.symbol,
        currency: m.currency,
        exchange: m.fullExchangeName || m.exchangeName,
        type: m.instrumentType,
        timezone: m.exchangeTimezoneName,
        dayHigh: m.regularMarketDayHigh ?? null,
        dayLow: m.regularMarketDayLow ?? null,
        volume: m.regularMarketVolume ?? null,
        high52: m.fiftyTwoWeekHigh ?? null,
        low52: m.fiftyTwoWeekLow ?? null,
        marketTime: m.regularMarketTime ? m.regularMarketTime * 1000 : null,
        priceHint: m.priceHint ?? 2,
        period: m.currentTradingPeriod || null,
      },
    });
  } catch (err) {
    if (!(err instanceof RateLimited)) details.set(sym, { at: Date.now(), error: err.message });
  }
}

function marketState(period, live) {
  const now = Date.now();
  if (period) {
    const inside = (s) => s && now >= s.start * 1000 && now < s.end * 1000;
    if (inside(period.regular)) return 'open';
    if (inside(period.pre)) return 'pre';
    if (inside(period.post)) return 'post';
    return 'closed';
  }
  if (live?.start && live?.end) return now >= live.start && now < live.end ? 'open' : 'closed';
  return 'unknown';
}

function buildQuote(sym) {
  const live = store.get(sym);
  if (!live) {
    if (notFound.has(sym)) return { symbol: sym, error: 'not found' };
    return { symbol: sym, pending: true };
  }
  const d = details.get(sym)?.data || {};
  const { price, prevClose } = live;
  const change = price != null && prevClose != null ? price - prevClose : null;
  const sparkMax = live.spark.length ? Math.max(...live.spark) : null;
  const sparkMin = live.spark.length ? Math.min(...live.spark) : null;
  return {
    symbol: sym,
    name: d.name || sym,
    currency: d.currency,
    exchange: d.exchange,
    type: d.type,
    timezone: d.timezone,
    price,
    prevClose,
    change,
    changePct: change != null && prevClose ? (change / prevClose) * 100 : null,
    dayHigh: maxOf(d.dayHigh, sparkMax, price),
    dayLow: minOf(d.dayLow, sparkMin, price),
    volume: d.volume ?? null,
    high52: d.high52 ?? null,
    low52: d.low52 ?? null,
    marketTime: Math.max(live.lastTs || 0, d.marketTime || 0) || null,
    state: marketState(d.period, live),
    priceHint: d.priceHint ?? 2,
    spark: live.spark,
    updatedAt: live.at,
  };
}

const maxOf = (...v) => { const f = v.filter((x) => x != null); return f.length ? Math.max(...f) : null; };
const minOf = (...v) => { const f = v.filter((x) => x != null); return f.length ? Math.min(...f) : null; };

function downsample(arr, n) {
  if (arr.length <= n) return arr;
  const step = arr.length / n;
  const out = [];
  for (let i = 0; i < n; i++) out.push(arr[Math.floor(i * step)]);
  out[out.length - 1] = arr[arr.length - 1];
  return out;
}

function statusInfo() {
  return limited() ? { limited: true, retryIn: Math.ceil((backoffUntil - Date.now()) / 1000) } : { limited: false };
}

function sendTo(client) {
  const payload = { quotes: client.symbols.map(buildQuote), at: Date.now(), status: statusInfo() };
  client.res.write(`event: quotes\ndata: ${JSON.stringify(payload)}\n\n`);
}

// Fetch prices for symbols nobody has seen yet (e.g. a just-added stock) without waiting for the next tick.
let warming = null;
async function warm(symbols) {
  const missing = symbols.filter((s) => !store.has(s) && !notFound.has(s));
  if (!missing.length || limited()) return;
  if (warming) await warming.catch(() => {});
  warming = fetchSpark(missing.filter((s) => !store.has(s))).catch(() => {});
  await warming;
  warming = null;
}

// ---------- pollers ----------
async function priceTick() {
  const syms = activeSymbols().filter((s) => !(notFound.has(s) && Date.now() - notFound.get(s) < 10 * 60_000));
  if (syms.length && !limited()) {
    try { await fetchSpark(syms); } catch (err) { if (!(err instanceof RateLimited)) console.warn('price poll failed:', err.message); }
  }
  for (const c of clients) sendTo(c);
  setTimeout(priceTick, PUSH_INTERVAL_MS);
}

async function detailTick() {
  if (!limited()) {
    const now = Date.now();
    const candidates = activeSymbols()
      .filter((s) => store.has(s))
      .map((s) => ({ s, age: now - (details.get(s)?.at || 0) }))
      .filter((x) => x.age > DETAIL_TTL_MS)
      .sort((a, b) => b.age - a.age);
    if (candidates.length) await fetchDetail(candidates[0].s);
  }
  setTimeout(detailTick, DETAIL_STEP_MS);
}

// ---------- small TTL cache for search and charts ----------
const ttlCache = new Map();
async function cached(key, ttl, fn) {
  const hit = ttlCache.get(key);
  if (hit && Date.now() - hit.at < ttl) return hit.value;
  try {
    const value = await fn();
    ttlCache.set(key, { at: Date.now(), value });
    if (ttlCache.size > 500) ttlCache.delete(ttlCache.keys().next().value);
    return value;
  } catch (err) {
    if (hit) return hit.value; // serve stale on failure
    throw err;
  }
}

// ---------- chart fallback for symbols with broken daily data ----------
const RANGE_DAYS = { '1mo': 31, '6mo': 183, '1y': 366, '5y': 5 * 366 };

async function rebuildHistory(symbol, range, tz) {
  const enc = encodeURIComponent(symbol);
  const hourly = await cached(`h2y:${symbol}`, 60 * 60_000, async () => {
    const { json } = await yahoo(`/v8/finance/chart/${enc}?interval=1h&range=2y`);
    const r = json?.chart?.result?.[0];
    const ts = r?.timestamp || [];
    const c = r?.indicators?.quote?.[0]?.close || [];
    return ts.map((t, i) => [t * 1000, c[i]]).filter((p) => p[1] != null);
  });
  const dayKey = (ms) => new Date(ms).toLocaleDateString('en-CA', { timeZone: tz || 'UTC' });
  // last close of each trading day
  const byDay = new Map();
  for (const p of hourly) byDay.set(dayKey(p[0]), p);
  let daily = [...byDay.values()];

  const from = Date.now() - RANGE_DAYS[range] * 86_400_000;
  if (range === '5y') {
    // weekly from the hourly-derived days, monthly before that
    const byWeek = new Map();
    for (const p of daily) byWeek.set(Math.floor((p[0] / 86_400_000 + 3) / 7), p);
    daily = [...byWeek.values()];
    const oldest = daily[0]?.[0] ?? Date.now();
    const monthly = await cached(`m5y:${symbol}`, 6 * 60 * 60_000, async () => {
      const { json } = await yahoo(`/v8/finance/chart/${enc}?interval=1mo&range=5y`);
      const r = json?.chart?.result?.[0];
      const ts = r?.timestamp || [];
      const c = r?.indicators?.quote?.[0]?.close || [];
      return ts.map((t, i) => [t * 1000, c[i]]).filter((p) => p[1] != null);
    }).catch(() => []);
    daily = [...monthly.filter((p) => p[0] < oldest - 7 * 86_400_000), ...daily];
  }
  return daily.filter((p) => p[0] >= from);
}

function parseSymbols(raw) {
  return [...new Set(String(raw || '').split(',').map((s) => s.trim().toUpperCase()).filter((s) => SYMBOL_RE.test(s)))].slice(0, MAX_SYMBOLS);
}

const dividends = require('./dividends').createDividends({ yahoo, cached }); // optional: remove with dividends.js

// ---------- http ----------
function sendJSON(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}

const MIME = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.png': 'image/png', '.json': 'application/json' };

function serveStatic(req, res, pathname) {
  const rel = decodeURIComponent(pathname).replace(/^\/+/, '');
  let file = path.normalize(path.join(PUBLIC_DIR, rel));
  if (!file.startsWith(PUBLIC_DIR)) return sendJSON(res, 403, { error: 'Forbidden' });
  // folders serve their index.html (same as GitHub Pages); /invest → /invest/ so relative links work
  if (fs.existsSync(file) && fs.statSync(file).isDirectory()) {
    if (!pathname.endsWith('/')) { res.writeHead(301, { Location: `${pathname}/` }); return res.end(); }
    file = path.join(file, 'index.html');
  }
  fs.readFile(file, (err, buf) => {
    if (err) return sendJSON(res, 404, { error: 'Not found' });
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
    res.end(buf);
  });
}

const server = http.createServer(async (req, res) => {
  const { pathname, searchParams } = new URL(req.url, `http://${req.headers.host}`);

  try {
    if (pathname === '/api/stream') {
      const symbols = parseSymbols(searchParams.get('symbols'));
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
      res.write('retry: 3000\n\n');
      const client = { res, symbols };
      clients.add(client);
      req.on('close', () => clients.delete(client));
      sendTo(client);
      warm(symbols).then(() => clients.has(client) && sendTo(client));
      return;
    }

    if (pathname === '/api/quotes') {
      const symbols = parseSymbols(searchParams.get('symbols'));
      const stale = symbols.filter((s) => !store.has(s) || Date.now() - store.get(s).at > PUSH_INTERVAL_MS);
      if (stale.length && !limited()) await fetchSpark(stale).catch(() => {});
      return sendJSON(res, 200, { quotes: symbols.map(buildQuote), at: Date.now(), status: statusInfo() });
    }

    if (pathname === '/api/search') {
      const q = (searchParams.get('q') || '').trim().slice(0, 40);
      if (!q) return sendJSON(res, 200, { results: [] });
      const search = (term) => cached(`s:${term.toLowerCase()}`, 10 * 60_000, async () => {
        const { json } = await yahoo(`/v1/finance/search?q=${encodeURIComponent(term)}&quotesCount=10&newsCount=0&listsCount=0`);
        return (json.quotes || [])
          .filter((x) => x.symbol && ['EQUITY', 'ETF', 'INDEX', 'CRYPTOCURRENCY', 'CURRENCY', 'FUTURE', 'MUTUALFUND'].includes(x.quoteType))
          .map((x) => ({ symbol: x.symbol, name: x.longname || x.shortname || x.symbol, exchange: x.exchDisp || x.exchange, type: x.typeDisp || x.quoteType }));
      });
      // A bare ticker like "SCC" ranks the US match first, so also look up "SCC.BK" and list Thai matches on top.
      const bareTicker = /^[A-Za-z0-9&]{1,10}$/.test(q);
      const [main, thai] = await Promise.all([search(q), bareTicker ? search(`${q}.BK`).catch(() => []) : []]);
      const seen = new Set();
      const results = [...thai.filter((r) => r.symbol.endsWith('.BK')), ...main]
        .filter((r) => !seen.has(r.symbol) && seen.add(r.symbol))
        .slice(0, 10);
      return sendJSON(res, 200, { results });
    }

    if (pathname === '/api/chart') {
      const [symbol] = parseSymbols(searchParams.get('symbol'));
      const range = RANGES[searchParams.get('range')] ? searchParams.get('range') : '1d';
      if (!symbol) return sendJSON(res, 400, { error: 'Missing symbol' });
      const body = await cached(`c:${symbol}:${range}`, RANGES[range].ttl, async () => {
        const { json } = await yahoo(`/v8/finance/chart/${encodeURIComponent(symbol)}?interval=${RANGES[range].interval}&range=${range}`);
        const r = json?.chart?.result?.[0];
        if (!r) throw new Error(json?.chart?.error?.description || 'No data');
        const ts = r.timestamp || [];
        const closes = r.indicators?.quote?.[0]?.close || [];
        let points = ts.map((t, i) => [t * 1000, closes[i]]).filter((p) => p[1] != null);
        const meta = r.meta;
        // Yahoo's daily/weekly history is broken for Thai indices (^SET.BK etc.): it returns only today.
        // Rebuild it from hourly bars (kept for ~2 years) plus monthly bars for anything older.
        let partial = false;
        if (points.length < 3 && range !== '1d' && range !== '5d') {
          points = await rebuildHistory(symbol, range, meta.exchangeTimezoneName).catch(() => points);
          // tell the page when the source simply has no older data than this
          partial = points.length > 0 && points[0][0] - (Date.now() - RANGE_DAYS[range] * 86_400_000) > 45 * 86_400_000;
        }
        return { symbol, range, points, partial, prevClose: range === '1d' ? (meta.previousClose ?? meta.chartPreviousClose) : points[0]?.[1] ?? null, timezone: meta.exchangeTimezoneName, currency: meta.currency };
      });
      return sendJSON(res, 200, body);
    }

    if (pathname === '/api/dividends') { // optional: remove with dividends.js
      const [symbol] = parseSymbols(searchParams.get('symbol'));
      if (!symbol) return sendJSON(res, 400, { error: 'Missing symbol' });
      return sendJSON(res, 200, await dividends.get(symbol));
    }

    if (req.method === 'GET') return serveStatic(req, res, pathname);
    sendJSON(res, 405, { error: 'Method not allowed' });
  } catch (err) {
    if (err instanceof RateLimited) return sendJSON(res, 503, { error: 'rate_limited', retryIn: Math.ceil((backoffUntil - Date.now()) / 1000) });
    sendJSON(res, 502, { error: err.message });
  }
});

server.listen(PORT, () => {
  console.log(`Stock board running at http://localhost:${PORT}`);
  priceTick();
  detailTick();
});
