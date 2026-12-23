// Day / night mode. Loaded in <head> (not deferred) so the page never flashes the wrong colors.
// With no saved choice the page follows the system setting; pressing the button saves a choice on this device.
(() => {
  const KEY = 'stockboard.theme.v1';
  const root = document.documentElement;
  const sys = matchMedia('(prefers-color-scheme: dark)');
  const saved = () => { try { return localStorage.getItem(KEY); } catch { return null; } };
  const current = () => saved() || (sys.matches ? 'dark' : 'light');

  function apply(mode) {
    root.dataset.theme = mode;
    document.querySelectorAll('meta[name="theme-color"]').forEach((m) => {
      m.removeAttribute('media');
      m.content = mode === 'dark' ? '#0e131a' : '#e9edf3';
    });
    const btn = document.getElementById('theme-btn');
    if (btn) {
      const dark = mode === 'dark';
      btn.setAttribute('aria-pressed', String(dark));
      btn.setAttribute('aria-label', dark ? 'เปลี่ยนเป็นโหมดกลางวัน' : 'เปลี่ยนเป็นโหมดกลางคืน');
      btn.title = dark ? 'โหมดกลางวัน' : 'โหมดกลางคืน';
    }
  }

  apply(current());
  sys.addEventListener('change', () => { if (!saved()) apply(current()); });
  // another tab changed the mode
  window.addEventListener('storage', (e) => { if (e.key === KEY) apply(current()); });

  const SUN = '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>';
  const MOON = '<path d="M20.5 14.5A8.5 8.5 0 0 1 9.5 3.5a8.5 8.5 0 1 0 11 11z"/>';

  function mount() {
    if (document.getElementById('theme-btn')) return;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.id = 'theme-btn';
    btn.className = 'theme-btn';
    btn.innerHTML = `<svg class="sun" viewBox="0 0 24 24" aria-hidden="true">${SUN}</svg><svg class="moon" viewBox="0 0 24 24" aria-hidden="true">${MOON}</svg>`;
    btn.addEventListener('click', () => {
      const next = root.dataset.theme === 'dark' ? 'light' : 'dark';
      try { localStorage.setItem(KEY, next); } catch { /* private mode: still switch for this visit */ }
      apply(next);
    });
    document.body.appendChild(btn);
    apply(root.dataset.theme);
  }

  if (document.body) mount();
  else document.addEventListener('DOMContentLoaded', mount);
})();
