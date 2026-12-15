/* Shared navigation for every page.
 * Adds a menu button to the page header that opens a sheet listing every area
 * (me · home · learn · lab) and its pages, as /api/modules reports them for
 * this visitor (personal pages are left out where the visitor may not see them).
 * Needs only a .page-header .header-chrome on the page; styles live in theme.css.
 */
(function () {
  'use strict';

  const MENU_ICON = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M4 7h16M4 12h16M4 17h16"/></svg>';

  function esc(s) {
    return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  }

  function isCurrent(href) {
    if (/^https?:/.test(href)) return false;
    const here = location.pathname.replace(/\/+$/, '') || '/';
    const target = href.replace(/\/+$/, '') || '/';
    return here === target;
  }

  function render(nav) {
    const today = `<a class="nav-item${isCurrent('/') ? ' is-current' : ''}" href="/"${isCurrent('/') ? ' aria-current="page"' : ''}>today</a>`;
    const areas = (nav.areas || []).map((a) => `
      <div class="nav-area" data-area="${esc(a.id)}">
        <div class="nav-area-label"><span class="accent">&gt;</span>${esc(a.label)}</div>
        <div class="nav-items">${a.items.map((i) => {
          const cur = isCurrent(i.href);
          const ext = i.external ? ' target="_blank" rel="noopener"' : '';
          return `<a class="nav-item${cur ? ' is-current' : ''}" href="${esc(i.href)}"${ext}${cur ? ' aria-current="page"' : ''}>${esc(i.title)}${i.external ? '<span class="nav-ext" aria-hidden="true">↗</span>' : ''}</a>`;
        }).join('')}</div>
      </div>`).join('');
    return `<div class="nav-area"><div class="nav-items">${today}</div></div>${areas}`;
  }

  function mount() {
    const chrome = document.querySelector('.page-header .header-chrome');
    if (!chrome || document.getElementById('navButton')) return;

    const button = document.createElement('button');
    button.type = 'button';
    button.id = 'navButton';
    button.className = 'tv-chip nav-chip';
    button.setAttribute('aria-haspopup', 'dialog');
    button.setAttribute('aria-expanded', 'false');
    button.setAttribute('aria-controls', 'navSheet');
    button.setAttribute('aria-label', 'menu');
    button.innerHTML = `<span class="tv-icon" aria-hidden="true">${MENU_ICON}</span>`;
    chrome.appendChild(button);

    const sheet = document.createElement('dialog');
    sheet.id = 'navSheet';
    sheet.className = 'tv-remote-sheet nav-sheet';
    sheet.setAttribute('aria-label', 'navigation');
    sheet.innerHTML = `
      <div class="sheet-glow" aria-hidden="true"></div>
      <div class="sheet-inner">
        <div class="sheet-head">
          <span class="sheet-section-label"><span class="accent">&gt;</span>go to</span>
          <button class="sheet-close" type="button" aria-label="close">×</button>
        </div>
        <nav class="nav-list" data-nav-list><div class="nav-loading">loading…</div></nav>
      </div>`;
    document.body.appendChild(sheet);

    let loaded = false;
    async function load() {
      const list = sheet.querySelector('[data-nav-list]');
      try {
        const r = await fetch('/api/modules', { cache: 'no-store' });
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        list.innerHTML = render(await r.json());
        loaded = true;
      } catch (err) {
        list.innerHTML = `<div class="nav-loading">couldn't load the menu: ${esc(err.message)}</div>`;
      }
    }

    function close() {
      if (sheet.open) sheet.close();
    }
    button.addEventListener('click', () => {
      if (!loaded) load();
      if (typeof sheet.showModal === 'function') sheet.showModal();
      else sheet.setAttribute('open', '');
      button.setAttribute('aria-expanded', 'true');
    });
    sheet.addEventListener('close', () => button.setAttribute('aria-expanded', 'false'));
    sheet.querySelector('.sheet-close').addEventListener('click', close);
    // Click on the backdrop (outside the sheet's box) closes it.
    sheet.addEventListener('click', (e) => {
      if (e.target === sheet) close();
      if (e.target.closest('a.nav-item')) close();
    });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mount);
  else mount();
}());
