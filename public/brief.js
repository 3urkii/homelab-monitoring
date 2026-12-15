/* Daily brief: the top of the Today page. From /api/brief it draws a summary sentence, the
 * weather with hourly rain, last night's sleep and today's agenda. Times are shown in the
 * viewer's zone; "now" / "in N min" is worked out each minute from the events' start and end.
 */
(function () {
  'use strict';

  const REFRESH_MS = 60_000;
  const TICK_MS = 60_000;
  const RAIN_PCT = 50;
  const dateEl = document.getElementById('todayDate');
  const summaryEl = document.getElementById('briefSummary');
  const cardsEl = document.getElementById('briefCards');

  function esc(s) {
    return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  }
  const hm = (ms) => new Date(ms).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  function localDay(d = new Date()) {
    const p = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
  }
  function span(min) {
    const h = Math.floor(min / 60);
    const m = Math.round(min % 60);
    if (!h) return `${m} min`;
    return m ? `${h}h ${String(m).padStart(2, '0')}m` : `${h}h`;
  }
  const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

  function greeting(now) {
    const h = now.getHours();
    return h < 5 ? 'Up late' : h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening';
  }

  function summarySentence(cal, now) {
    const g = greeting(new Date(now));
    if (!cal || cal.error) return `${g}.`;
    const events = cal.events || [];
    const left = events.filter((e) => e.end > now);
    const next = events.find((e) => e.start > now);
    if (!events.length) return `${g}. Clear day.`;
    if (!left.length) return `${g}. Nothing else today.`;
    const started = events.some((e) => e.start <= now);
    if (!started) return `${g}. ${plural(left.length, 'meeting')}, first at ${hm(next.start)}.`;
    if (!next) return `${g}. ${plural(left.length, 'meeting')} left, on now.`;
    return `${g}. ${plural(left.length, 'meeting')} left, next at ${hm(next.start)}.`;
  }

  function until(ms) {
    const min = Math.max(1, Math.round(ms / 60_000));
    return min < 60 ? `in ${min} min` : `in ${span(min).replace(' min', 'm')}`;
  }

  const unavailable = (cls, label) =>
    `<div class="brief-card ${cls}"><span class="brief-cap">${esc(label)}</span><span class="dim">unavailable</span></div>`;

  function weatherHtml(w) {
    if (!w) return '';
    if (w.error) return unavailable('brief-weather', 'Weather');
    const icon = typeof window.weatherIcon === 'function' ? window.weatherIcon(w.code, w.isDay).svg : '';
    const deg = (v) => (v == null ? '--°' : `${v}°`);
    const rain = w.rain
      ? `<div class="wx-rain wet">Rain from ${String(w.rain.fromHour).padStart(2, '0')}:00</div><div class="dim">up to ${esc(w.rain.pct)}%</div>`
      : `<div class="wx-rain">Dry for now</div>${w.hours?.length ? `<div class="dim">under ${RAIN_PCT}% rain</div>` : ''}`;
    const bars = (w.hours || []).map((x) =>
      `<i class="${x.pct >= RAIN_PCT ? 'wet' : ''}" style="height:${Math.max(6, Math.min(100, x.pct))}%" title="${String(x.h).padStart(2, '0')}:00 · ${esc(x.pct)}%"></i>`).join('');
    const labels = (w.hours || []).map((x, i) =>
      `<span>${i % 3 === 0 ? String(x.h).padStart(2, '0') : ''}</span>`).join('');
    const cols = `style="grid-template-columns:repeat(${(w.hours || []).length || 1},1fr)"`;
    return `<a class="brief-card brief-weather" href="#" data-action="weather"${w.stale ? ' data-stale="1"' : ''}>
      <div class="wx-row">
        <span class="wx-icon" aria-hidden="true">${icon}</span>
        <span class="brief-big">${esc(deg(w.temp))}</span>
        <div class="wx-meta">
          <div>${esc(w.label ? w.label[0].toUpperCase() + w.label.slice(1) : '')} <span class="dim">· feels ${esc(deg(w.feels))}</span></div>
          <div class="dim">High ${esc(deg(w.hi))} · low ${esc(deg(w.lo))}</div>
        </div>
        <div class="wx-side">${rain}</div>
      </div>
      ${bars ? `<div class="wx-bars" ${cols} aria-hidden="true">${bars}</div><div class="wx-hours" ${cols} aria-hidden="true">${labels}</div>` : ''}
    </a>`;
  }

  function sleepHtml(o) {
    if (!o) return '';
    if (o.error) return unavailable('brief-sleep', 'Last night');
    const n = o.night;
    if (!n) return `<a class="brief-card brief-sleep" href="/oura"><span class="brief-cap">Last night</span><span class="dim">No nights synced yet</span></a>`;
    if (!o.fresh) return `<a class="brief-card brief-sleep" href="/oura"><span class="brief-cap">Last night</span><span class="dim">Last synced night: ${esc(n.ymd)}</span></a>`;
    const parts = [];
    if (n.startUnix && n.endUnix) parts.push(`${hm(n.startUnix * 1000)} to ${hm(n.endUnix * 1000)}`);
    if (n.efficiency != null) parts.push(`${Math.round(n.efficiency)}% efficient`);
    if (n.hrv != null) {
      const d = o.hrvDelta;
      const delta = d == null || d === 0 ? '' : ` <span class="${d > 0 ? 'up' : 'down'}">${d > 0 ? '+' : '−'}${Math.abs(d)}</span>`;
      parts.push(`HRV ${Math.round(n.hrv)}${delta}`);
    }
    if (n.rhr != null) parts.push(`RHR ${Math.round(n.rhr)}`);
    return `<a class="brief-card brief-sleep" href="/oura">
      <span class="brief-cap">Last night</span>
      <span class="brief-big">${n.asleepMin == null ? '—' : esc(span(n.asleepMin))}</span>
      <span class="sleep-meta">${parts.join(' · ')}</span>
    </a>`;
  }

  function agendaHtml(c, now) {
    if (!c) return '';
    if (c.error) return unavailable('brief-agenda', 'Today');
    const rows = [];
    for (const e of c.allDay || []) rows.push(`<div class="ev"><span class="ev-t">all day</span><span class="ev-title">${esc(e.title)}</span><span></span></div>`);
    const events = c.events || [];
    const ongoing = events.find((e) => e.start <= now && e.end > now);
    const focus = ongoing || events.find((e) => e.start > now);
    for (const e of events) {
      const past = e.end <= now;
      const meta = [e.location, span((e.end - e.start) / 60_000)].filter(Boolean).map(esc).join(' · ');
      let tag = '';
      if (e === focus) tag = `<span class="ev-tag">${e === ongoing ? `now · until ${hm(e.end)}` : until(e.start - now)}</span>`;
      rows.push(`<div class="ev${past ? ' past' : ''}${e === focus ? ' focus' : ''}">
        <span class="ev-t">${hm(e.start)}</span>
        <span class="ev-title">${esc(e.title)}${meta ? ` <span class="dim">· ${meta}</span>` : ''}</span>${tag || '<span></span>'}
      </div>`);
    }
    if (!events.length && !(c.allDay || []).length) rows.push(`<div class="ev"><span class="ev-t"></span><span class="dim">Nothing scheduled today</span><span></span></div>`);
    if (c.tomorrow) {
      const t = c.tomorrow;
      rows.push(`<div class="ev tomorrow"><span class="ev-t">tomorrow</span><span class="dim">${t.allDay ? '' : `${hm(t.start)} `}${esc(t.title)}</span><span></span></div>`);
    }
    if (c.failed?.length) rows.push(`<div class="ev"><span class="ev-t"></span><span class="alert">${esc(c.failed.join(', '))} not updating</span><span></span></div>`);
    return `<a class="brief-card brief-agenda" href="/calendar">${rows.join('')}</a>`;
  }

  let last = null;
  function render() {
    const now = Date.now();
    dateEl.textContent = new Date(now).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' });
    if (!last) return;
    const m = last.modules || {};
    summaryEl.textContent = summarySentence(m.calendar, now);
    cardsEl.innerHTML = weatherHtml(m.weather) + sleepHtml(m.oura) + agendaHtml(m.calendar, now);
  }

  async function refresh() {
    try {
      const r = await fetch(`/api/brief?day=${localDay()}`, { cache: 'no-store' });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      last = await r.json();
      render();
    } catch (err) {
      if (!last) {
        dateEl.textContent = new Date().toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' });
        summaryEl.textContent = greeting(new Date());
        cardsEl.innerHTML = `<div class="today-error">Couldn't reach the dashboard server: ${esc(err.message)}</div>`;
      } else {
        console.warn(`[brief] refresh failed: ${err.message}`);
      }
    }
  }

  // The weather card opens the header's weather panel instead of navigating.
  cardsEl.addEventListener('click', (e) => {
    const card = e.target.closest('[data-action="weather"]');
    if (!card) return;
    e.preventDefault();
    const chip = document.getElementById('weatherChip');
    if (!chip || chip.hidden) return;
    e.stopPropagation(); // the weather panel closes on clicks outside its chip
    chip.click();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  });

  refresh();
  setInterval(refresh, REFRESH_MS);
  setInterval(render, TICK_MS);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });
}());
