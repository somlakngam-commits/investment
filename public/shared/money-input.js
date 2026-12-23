// Thousands separators in amount fields: the field shows 1,000,000 while typing,
// but the page's code (input.value and new FormData(form)) still gets 1000000.
// Mark a field with data-money; this file must load before the page's own script.
(() => {
  const native = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
  const strip = (s) => String(s ?? '').replace(/,/g, '');
  const group = (s) => {
    let t = strip(s).replace(/[^\d.]/g, '');
    const dot = t.indexOf('.');
    if (dot >= 0) t = t.slice(0, dot + 1) + t.slice(dot + 1).replace(/\./g, '');
    const [int, dec] = t.split('.');
    const g = int.replace(/^0+(?=\d)/, '').replace(/\B(?=(\d{3})+(?!\d))/g, ',');
    return dec === undefined ? g : `${g}.${dec}`;
  };

  function setup(el) {
    if (el.dataset.moneyReady) return;
    el.dataset.moneyReady = '1';
    el.type = 'text';
    el.inputMode = 'decimal';
    el.autocomplete = 'off';
    if (el.placeholder && /^\d{4,}$/.test(el.placeholder)) el.placeholder = group(el.placeholder);
    Object.defineProperty(el, 'value', {
      configurable: true,
      get() { return strip(native.get.call(this)); },
      set(v) { native.set.call(this, v === '' || v == null ? '' : group(v)); },
    });
    if (native.get.call(el)) el.value = native.get.call(el);
    el.addEventListener('input', () => {
      const raw = native.get.call(el);
      const caret = el.selectionStart ?? raw.length;
      // keep the caret after the same number of digits/dots it had before
      const kept = raw.slice(0, caret).replace(/[^\d.]/g, '').length;
      const out = group(raw);
      if (out === raw) return;
      native.set.call(el, out);
      let pos = 0, seen = 0;
      while (pos < out.length && seen < kept) { if (/[\d.]/.test(out[pos])) seen++; pos++; }
      el.setSelectionRange(pos, pos);
    });
  }

  const all = () => document.querySelectorAll('input[data-money]').forEach(setup);
  all();
  // FormData reads the shown text, so take the commas out of money fields there
  document.addEventListener('formdata', (e) => {
    for (const el of e.target.querySelectorAll('input[data-money]')) {
      if (el.name && e.formData.has(el.name)) e.formData.set(el.name, strip(native.get.call(el)));
    }
  });
  window.moneyInputs = all;
})();
