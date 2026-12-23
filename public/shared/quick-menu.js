// Floating menu (bottom right), shared by every page.
(() => {
  const btn = document.getElementById('qa-btn');
  const menu = document.getElementById('qa-menu');
  if (!btn || !menu) return;

  function setOpen(open) {
    menu.hidden = !open;
    btn.setAttribute('aria-expanded', String(open));
    btn.setAttribute('aria-label', open ? 'ปิดเมนู' : 'เปิดเมนู');
    if (open) menu.querySelector('.qa-item')?.focus();
  }

  btn.addEventListener('click', () => setOpen(menu.hidden));
  document.addEventListener('click', (e) => { if (!menu.hidden && !e.target.closest('#qa')) setOpen(false); });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !menu.hidden) { setOpen(false); btn.focus(); }
  });
  menu.addEventListener('click', (e) => {
    const link = e.target.closest('a.qa-item');
    if (!link) return;
    // already on this page: just close the menu and go back to the top
    if (link.getAttribute('aria-current') === 'page') {
      e.preventDefault();
      setOpen(false);
      document.querySelectorAll('dialog[open]').forEach((d) => d.close());
      window.scrollTo({ top: 0, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
    }
  });
  // coming back with the browser's Back button can restore the page with the menu open
  window.addEventListener('pageshow', () => setOpen(false));
})();
