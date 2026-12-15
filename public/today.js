/* Today: the landing page. Renders one card per module from /api/today, grouped by
 * area (me · home · learn · lab). The lab folds into a single line while nothing there
 * needs attention; it opens by itself when a machine is down or an alert fires.
 */
(function () {
  'use strict';

  const REFRESH_MS = 10_000;
  const LAB_OPEN_KEY = 'today.labOpen';
  const root = document.getElementById('today');

  function esc(s) {
    return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  }

  // A line is a list of parts: plain strings, or { strong } / { dim } / { alert }.
  function part(p) {
    if (p == null) return '';
    if (typeof p !== 'object') return esc(p);
    if ('strong' in p) return `<strong>${esc(p.strong)}</strong>`;
    if ('alert' in p) return `<span class="alert">${esc(p.alert)}</span>`;
    if ('dim' in p) return `<span class="dim">${esc(p.dim)}</span>`;
    return '';
  }
  const line = (parts) => (Array.isArray(parts) ? parts : [parts]).map(part).join('');

  function localDay(d = new Date()) {
    const p = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
  }

  function renderHero() {
    const now = new Date();
    const h = now.getHours();
    const greeting = h < 5 ? 'up late' : h < 12 ? 'good morning' : h < 18 ? 'good afternoon' : 'good evening';
    document.getElementById('greeting').textContent = greeting;
    const date = now.toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' }).toLowerCase();
    const [weekday, ...rest] = date.split(' ');
    document.getElementById('todayDate').innerHTML = `<span class="accent">${esc(weekday)}</span> ${esc(rest.join(' '))}`;
  }

  function cardInner(c) {
    return `
      <div class="tile-head">
        <span class="tile-status-dot"></span>
        <span class="tile-title">${esc(c.title)}</span>
        <span class="tile-arrow">${c.external ? '↗' : '→'}</span>
      </div>
      <div class="tile-body">${(c.lines || []).map((l) =>
        `<div class="tile-stat-line"><span class="bullet">▸</span><span class="value">${line(l)}</span></div>`).join('')}
      </div>
      ${c.foot ? `<div class="tile-foot"><span class="prompt">$</span><span>${esc(c.foot)}</span></div>` : ''}`;
  }

  function cardHtml(c) {
    const href = c.href || '#';
    const attrs = [
      `class="tile"`,
      `href="${esc(href)}"`,
      `data-id="${esc(c.id)}"`,
      `data-area="${esc(c.area)}"`,
      `data-status="${esc(c.status)}"`,
      c.action ? `data-action="${esc(c.action)}"` : '',
      c.external && !c.action ? `target="_blank" rel="noopener"` : '',
    ].filter(Boolean).join(' ');
    return `<a ${attrs}>${cardInner(c)}</a>`;
  }

  const needsAttention = (cards) => cards.some((c) => c.status === 'down' || c.status === 'degraded');

  function labOpenPref() {
    try { return localStorage.getItem(LAB_OPEN_KEY) === '1'; } catch { return false; }
  }
  function setLabOpenPref(open) {
    try { localStorage.setItem(LAB_OPEN_KEY, open ? '1' : '0'); } catch { /* private mode */ }
  }

  function areaHtml(area) {
    const isLab = area.id === 'lab';
    const attention = isLab && needsAttention(area.cards);
    const folded = isLab && !attention && !labOpenPref();
    let title = `<div class="section-title" data-area="${esc(area.id)}"><span class="accent">&gt;</span>${esc(area.label)}`;
    if (attention) title += `<span class="attention">· needs attention</span>`;
    if (isLab && !attention && !folded) title += `<button class="lab-hide" type="button" data-lab-toggle>fold</button>`;
    title += `</div>`;
    if (folded) {
      const summary = area.cards.map((c) => c.summary).filter(Boolean);
      return `<section class="area" data-area="lab">${title}
        <button class="lab-line" type="button" data-lab-toggle aria-expanded="false">
          <span class="tile-status-dot"></span>
          <span class="lab-summary"><strong>all systems up</strong>${summary.length ? ' · ' + summary.map(esc).join(' · ') : ''}</span>
          <span class="lab-toggle">show ▾</span>
        </button>
      </section>`;
    }
    return `<section class="area" data-area="${esc(area.id)}">${title}
      <div class="tile-grid">${area.cards.map(cardHtml).join('')}</div>
    </section>`;
  }

  // Shape of the page: which areas, which cards, and whether the lab is folded. When it is
  // unchanged, cards are updated in place so the entry animation doesn't replay every refresh.
  let lastShape = null;
  function shapeOf(data) {
    return JSON.stringify(data.areas.map((a) => [
      a.id,
      a.id === 'lab' ? [needsAttention(a.cards), labOpenPref()] : null,
      a.cards.map((c) => c.id),
    ]));
  }

  let lastData = null;
  function render(data) {
    lastData = data;
    if (!data.areas.length) {
      root.innerHTML = `<div class="today-empty">nothing configured yet. add a block to config.js (see config.example.js).</div>`;
      lastShape = null;
      return;
    }
    const shape = shapeOf(data);
    if (shape !== lastShape) {
      root.innerHTML = data.areas.map(areaHtml).join('');
      lastShape = shape;
      return;
    }
    for (const area of data.areas) {
      for (const c of area.cards) {
        const el = root.querySelector(`.tile[data-id="${CSS.escape(c.id)}"]`);
        if (!el) continue;
        el.dataset.status = c.status;
        el.innerHTML = cardInner(c);
      }
      if (area.id === 'lab') {
        const summary = root.querySelector('.lab-line .lab-summary');
        const parts = area.cards.map((c) => c.summary).filter(Boolean);
        if (summary) summary.innerHTML = `<strong>all systems up</strong>${parts.length ? ' · ' + parts.map(esc).join(' · ') : ''}`;
      }
    }
  }

  let errorShown = false;
  async function refresh() {
    renderHero();
    try {
      const r = await fetch(`/api/today?day=${localDay()}`, { cache: 'no-store' });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      render(await r.json());
      errorShown = false;
    } catch (err) {
      if (!lastData) {
        root.innerHTML = `<div class="today-error">couldn't reach the dashboard server: ${esc(err.message)}</div>`;
      } else if (!errorShown) {
        console.warn(`[today] refresh failed: ${err.message}`);
      }
      errorShown = true;
    }
  }

  // UniFi: on phones, open the app instead of the controller's web page.
  function openUnifi(e) {
    const ua = navigator.userAgent;
    const isIOS = /iPad|iPhone|iPod/.test(ua) || (/Macintosh/.test(ua) && 'ontouchend' in document);
    const isAndroid = /Android/.test(ua);
    if (!isIOS && !isAndroid) return; // desktop: follow the link
    e.preventDefault();
    window.location.href = isAndroid
      ? 'intent://#Intent;scheme=unifi-network;package=com.ubnt.easyunifi;end'
      : 'unifi-network://';
  }

  // Cards with an action open something on this page (a header sheet) instead of navigating.
  const CHIP_FOR_ACTION = { tv: 'tvChip', camera: 'camChip', weather: 'weatherChip' };
  root.addEventListener('click', (e) => {
    const toggle = e.target.closest('[data-lab-toggle]');
    if (toggle) {
      setLabOpenPref(!labOpenPref());
      lastShape = null;
      if (lastData) render(lastData);
      return;
    }
    const tile = e.target.closest('.tile[data-action]');
    if (!tile) return;
    const action = tile.dataset.action;
    if (action === 'unifi') return openUnifi(e);
    const chip = document.getElementById(CHIP_FOR_ACTION[action]);
    e.preventDefault();
    if (!chip || chip.hidden) return;
    e.stopPropagation(); // the weather panel closes on clicks outside its chip
    chip.click();
    if (action === 'weather') window.scrollTo({ top: 0, behavior: 'smooth' });
  });

  refresh();
  setInterval(refresh, REFRESH_MS);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });
}());
