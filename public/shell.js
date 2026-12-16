/* Shared navigation for every page.
 *
 *   Sidebar      wide windows (≥ 1000px): a terminal-style tree (├─ me/ │ └─ sleep …) under a
 *                prompt line showing where you are (~/home/lights$), search, and a status
 *                line (theme, clock) at the bottom. Each module's first row carries its
 *                Today glance value (hero value; a dot for problems, and "up" in lab).
 *   Tab bar      narrower windows: Today and one tab per area; every tab is a link, an area's
 *                to its first page that isn't external.
 *   Strip        narrower windows, under the header: the current area's pages as tabs, with
 *                the same values. Left out on Today and in single-page areas.
 *   Command bar  ⌘K / Ctrl+K, the sidebar's search, or the search chip in the header:
 *                jump to a page, switch theme, open the TV/camera/weather sheets, and
 *                control lights, scenes and the TV.
 *
 * Areas and pages come from /api/modules (personal pages are left out where the
 * visitor may not see them). The last answer is kept in localStorage so the sidebar
 * draws at once on the next page; values come from one /api/today fetch and fill in place.
 * The tree logic is in nav-tree.js (window.NavTree). Styles are in theme.css ("App shell").
 */
(function () {
  'use strict';

  const NAV_CACHE_KEY = 'homelab.nav';
  const ICONS = {
    search: '<path d="m20 20-3.5-3.5"/><circle cx="11" cy="11" r="7"/>',
    today: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
    me: '<circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/>',
    home: '<path d="M3 10.5 12 3l9 7.5V21H3z"/><path d="M9 21v-6h6v6"/>',
    learn: '<path d="M4 19.5V5a2 2 0 0 1 2-2h14v16H6a2 2 0 0 0-2 2"/><path d="M20 19v3H6"/>',
    lab: '<rect x="3" y="4" width="18" height="7" rx="2"/><rect x="3" y="13" width="18" height="7" rx="2"/><path d="M7 7.5h.01M7 16.5h.01"/>',
  };
  const icon = (name, size = 20) =>
    `<svg aria-hidden="true" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round">${ICONS[name] || ''}</svg>`;
  const isMac = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);

  function esc(s) {
    return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  }
  const cap = (s) => String(s).charAt(0).toUpperCase() + String(s).slice(1);

  const NT = window.NavTree;
  const isCurrent = (href) => NT.isCurrent(href, location.pathname);
  const currentAttr = (href) => (isCurrent(href) ? ' aria-current="page"' : '');
  const extAttr = (item) => (item.external ? ' target="_blank" rel="noopener"' : '');
  const extMark = (item) => (item.external ? '<span class="app-ext" aria-hidden="true">↗</span>' : '');

  function readCache() {
    try { return JSON.parse(localStorage.getItem(NAV_CACHE_KEY)) || null; } catch { return null; }
  }
  function writeCache(nav) {
    try { localStorage.setItem(NAV_CACHE_KEY, JSON.stringify(nav)); } catch { /* private mode */ }
  }

  /* ---------------- Sidebar ---------------- */

  // A value slot for the module's glance (filled by fillValues), on its first row only.
  const valueSlot = (moduleId) => `<span class="app-tree-val" data-value-for="${esc(moduleId)}"></span>`;

  function treeRowHtml(r) {
    const pre = `<span class="app-tree-pre" aria-hidden="true">${esc(r.prefix)}</span>`;
    if (r.kind === 'area') {
      return `<div class="app-tree-row app-tree-area" data-area="${esc(r.areaId)}">${pre}<span class="app-tree-title">${esc(r.title)}/</span></div>`;
    }
    if (r.kind === 'today') {
      return `<a class="app-tree-row app-tree-today" href="/"${r.current ? ' aria-current="page"' : ''}><span class="app-tree-star" aria-hidden="true">*</span><span class="app-tree-title">today</span></a>`;
    }
    const mark = r.current ? '<span class="app-tree-mark" aria-hidden="true">▸ </span>' : '';
    const item = { external: r.external };
    return `<a class="app-tree-row" data-area="${esc(r.areaId)}" href="${esc(r.href)}"${extAttr(item)}${r.current ? ' aria-current="page"' : ''}>${pre}${mark}<span class="app-tree-title">${esc(r.title)}</span>${extMark(item)}${r.firstOfModule ? valueSlot(r.moduleId) : ''}</a>`;
  }

  function sidebarHtml(nav) {
    const path = NT.promptPath(nav, location.pathname);
    const at = NT.locate(nav, location.pathname);
    return `
      <a class="app-nav-brand" href="/" aria-label="burkii.home"><span aria-hidden="true"><span class="bracket">[</span><span class="domain">burkii</span><span class="tld">.home</span><span class="bracket">]</span></span></a>
      <div class="app-nav-prompt"${at ? ` data-area="${esc(at.area.id)}"` : ''} aria-hidden="true"><span class="app-prompt-home">~</span><span class="app-prompt-path">${esc(path.slice(1))}</span><span class="app-prompt-sign">$</span> <span class="brand-cursor"></span></div>
      <button class="app-nav-search" type="button" data-cmdk-open>
        <span class="app-search-slash" aria-hidden="true">/</span><span>search pages, lights, scenes</span><kbd>${isMac ? '⌘' : 'Ctrl '}K</kbd>
      </button>
      <div class="app-tree">${NT.treeRows(nav, location.pathname).map(treeRowHtml).join('')}</div>
      <div class="app-nav-status" aria-hidden="true"><span class="app-status-theme"></span><span class="app-status-clock"></span></div>`;
  }

  /* ---------------- Tab bar ---------------- */

  function tabbarHtml(nav) {
    const today = `<a class="app-tab" href="/"${currentAttr('/')}>${icon('today')}<span>Today</span></a>`;
    const at = NT.locate(nav, location.pathname);
    const tabs = (nav?.areas || []).map((a) => {
      const href = NT.tabHref(a);
      if (!href) return '';
      const cur = at?.area.id === a.id ? ' aria-current="page"' : '';
      return `<a class="app-tab" data-area="${esc(a.id)}" href="${esc(href)}"${cur}>${icon(a.id)}<span>${esc(cap(a.label))}</span></a>`;
    }).join('');
    return today + tabs;
  }

  /* ---------------- Sibling strip (narrow windows) ---------------- */

  // The current area's pages as a row of tabs under the header; empty when the area has one page.
  function stripHtml(nav) {
    const sib = NT.siblings(nav, location.pathname);
    if (!sib) return '';
    const seen = new Set();
    return sib.items.map((i) => {
      const cur = isCurrent(i.href);
      const first = !seen.has(i.id);
      seen.add(i.id);
      return `<a class="app-strip-tab" href="${esc(i.href)}"${extAttr(i)}${cur ? ' aria-current="page"' : ''}>${cur ? '<span class="app-tree-mark" aria-hidden="true">▸ </span>' : ''}<span>${esc(i.title)}</span>${extMark(i)}${first ? valueSlot(i.id) : ''}</a>`;
    }).join('');
  }

  /* ---------------- Command bar ---------------- */

  // Each command: { group, title, hint, area, run() } or { …, href, external }.
  async function lightCommands() {
    try {
      const r = await fetch('/api/lights', { cache: 'no-store' });
      if (!r.ok) return [];
      const snap = await r.json();
      const rooms = snap.rooms || [];
      const lights = [...rooms.flatMap((room) => (room.lights || []).map((l) => ({ ...l, room: room.name }))),
        ...(snap.unassigned?.lights || [])].filter((l) => l.reachable !== false);
      const scenes = [...rooms.flatMap((room) => room.scenes || []), ...(snap.unassigned?.scenes || [])];
      const post = (url, body) => fetch(url, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}),
      }).then((res) => { if (!res.ok) throw new Error(`HTTP ${res.status}`); });
      const on = lights.filter((l) => l.on);
      const out = [];
      if (on.length) {
        out.push({
          group: 'Actions', area: 'home', title: 'Turn off all lights', hint: `${on.length} on`,
          run: () => Promise.all(on.map((l) => post(`/api/lights/${encodeURIComponent(l.entity_id)}`, { on: false }))),
        });
      }
      for (const l of lights) {
        out.push({
          group: 'Lights', area: 'home', title: `${l.on ? 'Turn off' : 'Turn on'} ${l.name}`,
          hint: [l.room, l.on ? 'on' : 'off'].filter(Boolean).join(' · ').toLowerCase(),
          run: () => post(`/api/lights/${encodeURIComponent(l.entity_id)}`, { on: !l.on }),
        });
      }
      for (const s of scenes) {
        out.push({
          group: 'Lights', area: 'home', title: `Scene: ${s.name}`, hint: 'scene',
          run: () => post(`/api/scenes/${encodeURIComponent(s.entity_id)}/activate`),
        });
      }
      return out;
    } catch { return []; }
  }

  async function tvCommands() {
    try {
      const r = await fetch('/api/tv', { cache: 'no-store' });
      if (!r.ok) return [];
      const snap = await r.json();
      const on = !!snap.power?.on;
      return [{
        group: 'Actions', area: 'home', title: on ? 'Turn TV off' : 'Turn TV on', hint: 'tv',
        run: () => fetch('/api/tv/power', {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ on: !on }),
        }).then((res) => { if (!res.ok) throw new Error(`HTTP ${res.status}`); }),
      }];
    } catch { return []; }
  }

  function chipCommands() {
    const chips = [
      { id: 'tvChip', title: 'Open TV remote', area: 'home' },
      { id: 'camChip', title: 'Open camera', area: 'home' },
      { id: 'weatherChip', title: 'Show weather', area: 'home' },
    ];
    return chips.filter((c) => {
      const el = document.getElementById(c.id);
      return el && !el.hidden;
    }).map((c) => ({
      group: 'Actions', area: c.area, title: c.title, hint: 'this page', keepOpen: false,
      run: () => { const el = document.getElementById(c.id); setTimeout(() => el?.click(), 0); },
    }));
  }

  function themeCommands() {
    const t = window.homelabTheme;
    if (!t) return [];
    const cur = t.current();
    return t.list().map((th) => ({
      group: 'Theme', title: `Theme: ${th.label}`, hint: th.id === cur ? 'current' : '',
      run: () => t.apply(th.id),
    }));
  }

  function pageCommands(nav) {
    const pages = [{ group: 'Pages', title: 'Today', hint: '', href: '/' }];
    for (const a of nav?.areas || []) {
      for (const i of a.items) pages.push({ group: 'Pages', area: a.id, title: i.title, hint: a.label, href: i.href, external: i.external });
    }
    return pages;
  }

  // Ranks a command against the query: every word must appear; earlier and
  // word-start matches rank higher. Returns -1 for no match.
  function score(cmd, words) {
    if (!words.length) return 0;
    const hay = `${cmd.title} ${cmd.hint || ''}`.toLowerCase();
    let total = 0;
    for (const w of words) {
      const at = hay.indexOf(w);
      if (at < 0) return -1;
      total += at + (at === 0 || hay[at - 1] === ' ' ? 0 : 20);
    }
    return total;
  }

  const GROUP_ORDER = ['Actions', 'Pages', 'Lights', 'Theme'];

  function mountCommandBar(getNav) {
    const dlg = document.createElement('dialog');
    dlg.id = 'cmdk';
    dlg.className = 'cmdk';
    dlg.setAttribute('aria-label', 'search');
    dlg.innerHTML = `
      <div class="cmdk-input-row">
        ${icon('search', 18)}
        <input class="cmdk-input" type="text" role="combobox" aria-expanded="true" aria-controls="cmdkList"
          aria-autocomplete="list" autocomplete="off" spellcheck="false" placeholder="Search pages and actions" aria-label="Search pages and actions">
        <kbd>esc</kbd>
      </div>
      <div class="cmdk-list" id="cmdkList" role="listbox"></div>
      <div class="cmdk-foot"><span>↑ ↓ to move</span><span>↵ to run</span><span class="cmdk-status" role="status"></span></div>`;
    document.body.appendChild(dlg);

    const input = dlg.querySelector('.cmdk-input');
    const list = dlg.querySelector('.cmdk-list');
    const status = dlg.querySelector('.cmdk-status');
    let commands = [];
    let shown = [];
    let active = 0;
    let opener = null;

    function render() {
      const words = input.value.toLowerCase().split(/\s+/).filter(Boolean);
      shown = commands
        .map((c, i) => ({ c, s: score(c, words), i }))
        .filter((x) => x.s >= 0)
        .sort((a, b) => (words.length ? a.s - b.s : 0)
          || GROUP_ORDER.indexOf(a.c.group) - GROUP_ORDER.indexOf(b.c.group) || a.i - b.i)
        .map((x) => x.c);
      // Group in first-appearance order, keeping the ranking inside each group.
      const groups = [];
      for (const c of shown) {
        let g = groups.find((x) => x.name === c.group);
        if (!g) groups.push(g = { name: c.group, items: [] });
        g.items.push(c);
      }
      shown = groups.flatMap((g) => g.items);
      if (active >= shown.length) active = Math.max(0, shown.length - 1);
      let n = 0;
      list.innerHTML = shown.length ? groups.map((g) => `
        <div class="cmdk-group" role="presentation">${esc(g.name)}</div>
        ${g.items.map((c) => {
          const i = n++;
          return `<div class="cmdk-item" role="option" id="cmdk-${i}" data-i="${i}"${c.area ? ` data-area="${esc(c.area)}"` : ''} aria-selected="${i === active}">
            <span class="app-dot" aria-hidden="true"></span>
            <span class="cmdk-title">${esc(c.title)}${c.external ? ' ↗' : ''}</span>
            ${c.hint ? `<span class="cmdk-hint">${esc(c.hint)}</span>` : ''}
          </div>`;
        }).join('')}`).join('')
        : `<div class="cmdk-empty">Nothing matches “${esc(input.value)}”</div>`;
      input.setAttribute('aria-activedescendant', shown.length ? `cmdk-${active}` : '');
    }

    function move(delta) {
      if (!shown.length) return;
      active = (active + delta + shown.length) % shown.length;
      list.querySelectorAll('.cmdk-item').forEach((el) => el.setAttribute('aria-selected', String(Number(el.dataset.i) === active)));
      list.querySelector(`#cmdk-${active}`)?.scrollIntoView({ block: 'nearest' });
      input.setAttribute('aria-activedescendant', `cmdk-${active}`);
    }

    async function runCommand(c) {
      if (!c) return;
      if (c.href) {
        dlg.close();
        if (c.external) window.open(c.href, '_blank', 'noopener');
        else location.href = c.href;
        return;
      }
      status.textContent = 'working…';
      try {
        await c.run();
        dlg.close();
      } catch (err) {
        status.textContent = `failed: ${err.message}`;
      }
    }

    async function open() {
      if (dlg.open) return;
      opener = document.activeElement;
      input.value = '';
      active = 0;
      status.textContent = '';
      commands = [...chipCommands(), ...pageCommands(getNav()), ...themeCommands()];
      render();
      if (typeof dlg.showModal === 'function') dlg.showModal(); else dlg.setAttribute('open', '');
      input.focus();
      const extra = (await Promise.all([lightCommands(), tvCommands()])).flat();
      if (!dlg.open || !extra.length) return;
      commands = [...extra.filter((c) => c.group === 'Actions'), ...commands, ...extra.filter((c) => c.group !== 'Actions')];
      render();
    }

    input.addEventListener('input', () => { active = 0; render(); });
    input.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown') { e.preventDefault(); move(1); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); move(-1); }
      else if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); runCommand(shown[active]); }
    });
    list.addEventListener('click', (e) => {
      const item = e.target.closest('.cmdk-item');
      if (item) runCommand(shown[Number(item.dataset.i)]);
    });
    list.addEventListener('mousemove', (e) => {
      const item = e.target.closest('.cmdk-item');
      if (item && Number(item.dataset.i) !== active) move(Number(item.dataset.i) - active);
    });
    dlg.addEventListener('click', (e) => { if (e.target === dlg) dlg.close(); });
    dlg.addEventListener('close', () => opener?.focus?.());

    document.addEventListener('keydown', (e) => {
      if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        if (dlg.open) dlg.close(); else open();
      }
    });
    document.addEventListener('click', (e) => {
      if (e.target.closest('[data-cmdk-open]')) open();
    });
  }

  /* ---------------- Values and status line ---------------- */

  function localDay(d = new Date()) {
    const p = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
  }

  const DOT_STATUS = new Set(['up', 'degraded', 'down']);

  // values: NavTree.glanceValues(). A slot whose module has no value stays empty.
  function fillValues(values) {
    document.querySelectorAll('#appNav [data-value-for], #appStrip [data-value-for]').forEach((slot) => {
      const v = values[slot.dataset.valueFor];
      // A dot only where it says something: any problem, and "up" for lab machines and servers.
      const area = slot.closest('[data-area]')?.dataset.area;
      const showDot = v && DOT_STATUS.has(v.status) && (v.status !== 'up' || area === 'lab');
      const dot = showDot ? `<span class="app-tree-dot" data-status="${v.status}" aria-hidden="true"></span>` : '';
      slot.innerHTML = v ? dot + esc(v.value ?? '') : '';
    });
  }

  function showStatus() {
    const theme = document.querySelector('#appNav .app-status-theme');
    const clock = document.querySelector('#appNav .app-status-clock');
    if (theme) theme.textContent = window.homelabTheme?.current() || '';
    if (clock) clock.textContent = new Date().toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  }

  /* ---------------- Mount ---------------- */

  function mount() {
    if (document.getElementById('appNav')) return;
    if (!NT) { console.warn('[shell] nav-tree.js is not loaded; no navigation on this page'); return; }
    let nav = readCache();

    const side = document.createElement('nav');
    side.id = 'appNav';
    side.className = 'app-nav';
    side.setAttribute('aria-label', 'areas');

    const tabs = document.createElement('nav');
    tabs.id = 'appTabs';
    tabs.className = 'app-tabbar';
    tabs.setAttribute('aria-label', 'areas');

    const strip = document.createElement('nav');
    strip.id = 'appStrip';
    strip.className = 'app-strip';

    let values = {};
    function draw() {
      side.innerHTML = sidebarHtml(nav);
      tabs.innerHTML = tabbarHtml(nav);
      const html = stripHtml(nav);
      const at = NT.locate(nav, location.pathname);
      strip.innerHTML = html;
      strip.hidden = !html;
      if (at) {
        strip.dataset.area = at.area.id;
        strip.setAttribute('aria-label', `${at.area.label} pages`);
      }
      fillValues(values);
      showStatus();
    }
    draw();
    document.body.prepend(side);
    document.body.appendChild(tabs);
    const header = document.querySelector('.page-header');
    if (header) header.after(strip); else document.body.prepend(strip);
    showStatus();
    document.documentElement.classList.add('has-shell');

    // Search chip in the header, for windows without the sidebar.
    const chrome = document.querySelector('.page-header .header-chrome');
    if (chrome && !document.getElementById('navButton')) {
      const button = document.createElement('button');
      button.type = 'button';
      button.id = 'navButton';
      button.className = 'tv-chip nav-chip';
      button.setAttribute('data-cmdk-open', '');
      button.setAttribute('aria-label', 'search');
      button.innerHTML = `<span class="tv-icon" aria-hidden="true">${icon('search', 16)}</span>`;
      chrome.appendChild(button);
    }

    mountCommandBar(() => nav);

    // Glance values for the tree and the strip: drawn without them, filled in when they come.
    // On Today, today.js already polls /api/today and hands each answer over (homelab:today),
    // so the gutter follows the cards there without a second request.
    const useToday = (today) => { values = NT.glanceValues(today); fillValues(values); };
    document.addEventListener('homelab:today', (e) => useToday(e.detail));
    if (!NT.isCurrent('/', location.pathname)) {
      fetch(`/api/today?day=${localDay()}`, { cache: 'no-store' })
        .then((r) => { if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.json(); })
        .then(useToday)
        .catch((err) => console.warn(`[shell] couldn't load values: ${err.message}`));
    }

    document.addEventListener('homelab:themechange', showStatus);
    setInterval(showStatus, 30_000);

    fetch('/api/modules', { cache: 'no-store' })
      .then((r) => { if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.json(); })
      .then((fresh) => {
        if (JSON.stringify(fresh) === JSON.stringify(nav)) return;
        nav = fresh;
        writeCache(fresh);
        draw();
      })
      .catch((err) => console.warn(`[shell] couldn't load the menu: ${err.message}`));
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mount);
  else mount();
}());
