// Prices without server.js. On GitHub Pages there is no server, so the pages' /api/... requests
// (quotes, chart, search, dividends) and the live price stream go to the Apps Script web app instead,
// which asks Yahoo Finance and answers in the same format. On localhost server.js answers as before.
// To try the Apps Script route on localhost: localStorage.setItem('stockboard.priceSource', 'sheet').
(() => {
  const API = window.APP_CONFIG && window.APP_CONFIG.sheetApi;
  const local = /^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname);
  if (!API || (local && localStorage.getItem('stockboard.priceSource') !== 'sheet')) return;

  const POLL_MS = 20000; // Apps Script reuses a price for 20 s, so polling faster gains nothing
  const KEY_NAME = 'stockboard.dbkey.v1';
  const realFetch = window.fetch.bind(window);
  const RealEventSource = window.EventSource;

  async function call(body) {
    const key = localStorage.getItem(KEY_NAME) || sessionStorage.getItem(KEY_NAME) || '';
    const r = await realFetch(API, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({ key, action: 'market', ...body }),
    });
    return r.json();
  }

  function marketRequest(url) {
    const u = new URL(url, location.href);
    const m = u.pathname.match(/\/api\/(quotes|chart|search|dividends)$/);
    return m ? { op: m[1], ...Object.fromEntries(u.searchParams) } : null;
  }

  const reply = (body, status) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

  window.fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input && input.url;
    const req = url && marketRequest(url);
    if (!req) return realFetch(input, init);
    let j;
    try { j = await call(req); } catch { return reply({ error: 'network' }, 502); }
    if (!j || !j.ok) return reply({ error: (j && j.error) || 'error' }, j && j.error === 'rate_limited' ? 503 : 502);
    delete j.ok;
    return reply(j, 200);
  };

  // The live stream becomes a poll: same 'quotes' events, every 20 s (slower while the tab is hidden).
  class PollingSource extends EventTarget {
    constructor(url) {
      super();
      this.url = url;
      this.readyState = 0;
      this.onopen = this.onerror = this.onmessage = null;
      this.symbols = new URL(url, location.href).searchParams.get('symbols') || '';
      this.timer = null;
      this.onVisible = () => { if (!document.hidden && this.readyState !== 2) { clearTimeout(this.timer); this.tick(); } };
      document.addEventListener('visibilitychange', this.onVisible);
      setTimeout(() => this.tick(), 0);
    }
    emit(type, event) {
      this.dispatchEvent(event);
      if (typeof this['on' + type] === 'function') this['on' + type](event);
    }
    async tick() {
      if (this.readyState === 2) return;
      try {
        const j = await call({ op: 'quotes', symbols: this.symbols });
        if (this.readyState === 2) return;
        if (!j || !j.ok) throw new Error((j && j.error) || 'error');
        delete j.ok;
        if (this.readyState === 0) { this.readyState = 1; this.emit('open', new Event('open')); }
        this.dispatchEvent(new MessageEvent('quotes', { data: JSON.stringify(j) }));
      } catch {
        if (this.readyState !== 2) this.emit('error', new Event('error'));
      }
      if (this.readyState !== 2) this.timer = setTimeout(() => this.tick(), document.hidden ? POLL_MS * 3 : POLL_MS);
    }
    close() {
      this.readyState = 2;
      clearTimeout(this.timer);
      document.removeEventListener('visibilitychange', this.onVisible);
    }
  }

  function EventSourceShim(url, opts) {
    return /\/api\/stream(\?|$)/.test(new URL(url, location.href).pathname + '?') ? new PollingSource(url) : new RealEventSource(url, opts);
  }
  Object.assign(EventSourceShim, { CONNECTING: 0, OPEN: 1, CLOSED: 2 });
  PollingSource.CONNECTING = 0; PollingSource.OPEN = 1; PollingSource.CLOSED = 2;
  window.EventSource = EventSourceShim;
})();
