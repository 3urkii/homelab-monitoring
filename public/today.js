/* Today: below the daily brief (brief.js), everything else from /api/today. Problems are
 * always shown as their own red line; the rest is one summary line with a "More" toggle
 * that opens the cards, grouped by area (me · home · learn · lab). Inside, the lab folds
 * into a single line while nothing there needs attention.
 */
(function () {
  'use strict';

  const REFRESH_MS = 60_000;
  const LAB_OPEN_KEY = 'today.labOpen';
  const MORE_OPEN_KEY = 'today.moreOpen';
  const IN_BRIEF = new Set(['calendar', 'oura', 'weather']); // drawn by brief.js
  const MAX_REST_PARTS = 4;
  const root = document.getElementById('today');
  const attentionEl = document.getElementById('attention');
  const restEl = document.getElementById('rest');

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

  const hasAlert = (l) => (Array.isArray(l) ? l : [l]).some((p) => p && typeof p === 'object' && 'alert' in p);

  // Glanceable card: a big number (hero) or the first line as a headline, then one more line.
  // A line with an alert is always shown. The rest is on the page behind the card.
  function cardInner(c) {
    const lines = c.lines || [];
    const top = c.hero
      ? `<div class="tile-hero"><span class="tile-hero-value glow-text">${esc(c.hero.value)}</span>${c.hero.label ? `<span class="tile-hero-label">${esc(c.hero.label)}</span>` : ''}</div>`
      : lines.length ? `<div class="tile-headline">${line(lines[0])}</div>` : '';
    const rest = lines.slice(1);
    const subs = rest.filter((l, i) => i === 0 || hasAlert(l));
    return `
      <div class="tile-head">
        <span class="tile-status-dot" aria-hidden="true"></span>
        <span class="tile-title">${esc(c.title)}</span>
        <span class="tile-arrow" aria-hidden="true">${c.external ? '↗' : '→'}</span>
      </div>
      ${top}
      ${subs.map((l) => `<div class="tile-sub">${line(l)}</div>`).join('')}`;
  }

  function cardHtml(c) {
    const href = c.href || '#';
    const attrs = [
      `class="tile card-edge"`,
      `href="${esc(href)}"`,
      `data-id="${esc(c.id)}"`,
      `data-area="${esc(c.area)}"`,
      `data-status="${esc(c.status)}"`,
      c.action ? `data-action="${esc(c.action)}"` : '',
      c.external && !c.action ? `target="_blank" rel="noopener"` : '',
    ].filter(Boolean).join(' ');
    return `<a ${attrs}>${cardInner(c)}</a>`;
  }

  const plain = (parts) => (Array.isArray(parts) ? parts : [parts])
    .map((p) => (p == null ? '' : typeof p === 'object' ? Object.values(p)[0] : p)).join('');

  function morePref() {
    try { return localStorage.getItem(MORE_OPEN_KEY) === '1'; } catch { return false; }
  }
  function setMorePref(open) {
    try { localStorage.setItem(MORE_OPEN_KEY, open ? '1' : '0'); } catch { /* private mode */ }
  }

  // Every card that is down or degraded gets its own line, whether or not More is open.
  function attentionHtml(cards) {
    return cards.filter((c) => c.status === 'down' || c.status === 'degraded').map((c) => {
      const first = (c.lines || []).find(hasAlert) || (c.lines || [])[0];
      const detail = first ? plain(first) : c.status;
      const target = c.external ? ' target="_blank" rel="noopener"' : '';
      return `<a class="attention-line" href="${esc(c.href || '#')}"${target}><span class="tile-status-dot" aria-hidden="true"></span>${esc(c.title)} · ${esc(detail)}</a>`;
    }).join('');
  }

  function restHtml(cards, open) {
    const lab = cards.filter((c) => c.area === 'lab');
    const parts = [];
    if (lab.length && !needsAttention(lab)) parts.push('All systems up');
    for (const c of cards) {
      if (c.area === 'lab' || parts.length > MAX_REST_PARTS) continue;
      const text = c.summary || (c.hero ? `${c.title} ${c.hero.value} ${c.hero.label || ''}`.trim() : null);
      if (text) parts.push(text);
    }
    return `<span class="rest-summary">${parts.map(esc).join(' · ')}</span>
      <button class="rest-more" type="button" data-more-toggle aria-expanded="${open}" aria-controls="today">${open ? 'Less' : 'More'}</button>`;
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
    let title = `<h2 class="section-title" data-area="${esc(area.id)}"><span class="accent">&gt;</span><span class="label">${esc(area.label)}</span>`;
    if (attention) title += `<span class="attention">· needs attention</span>`;
    if (isLab && !attention && !folded) title += `<button class="lab-hide" type="button" data-lab-toggle>Fold</button>`;
    title += `</h2>`;
    if (folded) {
      const summary = area.cards.map((c) => c.summary).filter(Boolean);
      return `<section class="area" data-area="lab">${title}
        <button class="lab-line" type="button" data-lab-toggle aria-expanded="false">
          <span class="tile-status-dot" aria-hidden="true"></span>
          <span class="lab-summary"><strong>All systems up</strong>${summary.map(esc).join(' · ')}</span>
          <span class="lab-toggle">Show lab</span>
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
  function render(raw) {
    lastData = raw;
    const data = {
      ...raw,
      areas: raw.areas
        .map((a) => ({ ...a, cards: a.cards.filter((c) => !IN_BRIEF.has(c.id)) }))
        .filter((a) => a.cards.length),
    };
    const all = data.areas.flatMap((a) => a.cards);
    const open = morePref();
    attentionEl.innerHTML = attentionHtml(all);
    restEl.innerHTML = all.length ? restHtml(all, open) : '';
    root.hidden = !open;
    if (!data.areas.length) {
      root.innerHTML = `<div class="today-empty">Nothing configured yet. Add a block to config.js (see config.example.js).</div>`;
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
        if (summary) summary.innerHTML = `<strong>All systems up</strong>${parts.map(esc).join(' · ')}`;
      }
    }
  }

  let errorShown = false;
  async function refresh() {
    try {
      const r = await fetch(`/api/today?day=${localDay()}`, { cache: 'no-store' });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const data = await r.json();
      render(data);
      // The shell's tree shows the same glance values; hand them over instead of fetching twice.
      document.dispatchEvent(new CustomEvent('homelab:today', { detail: data }));
      errorShown = false;
    } catch (err) {
      if (!lastData) {
        root.innerHTML = `<div class="today-error">Couldn't reach the dashboard server: ${esc(err.message)}</div>`;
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
  restEl.addEventListener('click', (e) => {
    if (!e.target.closest('[data-more-toggle]')) return;
    setMorePref(!morePref());
    if (lastData) render(lastData);
  });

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
