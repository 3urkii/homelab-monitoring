// The daily brief (the Today page's weather, sleep and agenda) as text for the Even
// Realities G2 glasses. buildG2BriefPages gives table pages for the plugin (public/g2/), in
// the same { title, subtitle, columns, rows } shape as lib/g2_pages.js, so the plugin shows
// them ahead of the homelab pages. The widget (lib/g2_widget.js) uses the same helpers.
//
// Input is buildBrief()'s `modules`: calendar, oura, weather and monitoring briefs, each
// missing when the module is off or the viewer may not see it, or { error } when it failed.
// Times are shown in `zone` (the phone's, sent by the plugin; else the server's). "now" and
// "in 20m" are worked out at request time; the plugin refreshes every 15 s, the widget 60 s.
// Text is plain ASCII, as on the homelab pages.

const BriefText = require('../public/brief-text.js');
const { paginate, trunc } = require('./g2_pages.js');

const TITLE_MAX = 18;

function ascii(s) {
  return String(s ?? '')
    .normalize('NFKD').replace(/[̀-ͯ]/g, '')
    .replace(/[‘’]/g, "'").replace(/[“”]/g, '"')
    .replace(/[–—]/g, '-').replace(/…/g, '...')
    .replace(/[^\x20-\x7e]/g, '');
}

function validZone(tz) {
  if (typeof tz !== 'string' || !tz) return undefined;
  try { new Intl.DateTimeFormat('en-GB', { timeZone: tz }); return tz; } catch { return undefined; }
}

const hm = (ms, zone) => BriefText.hm(ms, zone);
const dateLabel = (now, zone) =>
  new Date(now).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: zone });

// "2026-12-11" -> "11 Dec"
const shortDate = (ymd) => new Date(`${ymd}T12:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });

function span(min) {
  const h = Math.floor(min / 60);
  const m = Math.round(min % 60);
  if (!h) return `${m}m`;
  return m ? `${h}h ${String(m).padStart(2, '0')}m` : `${h}h`;
}

const until = (ms) => `in ${span(Math.max(1, Math.round(ms / 60_000)))}`;
const cap = (s) => (s ? s[0].toUpperCase() + s.slice(1) : '');
const deg = (v, w) => (v == null ? '--' : `${v}${w?.unit || 'C'}`);
const hour = (h) => `${String(h).padStart(2, '0')}:00`;

// "+4" / "-3" against the 7-night median, nothing when unknown or equal.
const hrvDelta = (d) => (d == null || d === 0 ? '' : ` ${d > 0 ? '+' : '-'}${Math.abs(d)}`);

// Short sleep text: { main, times } or { main } for a missing / old night.
function sleepText(o, zone) {
  if (!o) return null;
  if (o.error) return { main: 'Sleep unavailable' };
  const n = o.night;
  if (!n) return { main: 'No nights synced yet' };
  if (!o.fresh) return { main: `Last synced night ${shortDate(n.ymd)}` };
  return {
    main: `Slept ${n.asleepMin == null ? '--' : span(n.asleepMin)}`,
    times: n.startUnix && n.endUnix ? `${hm(n.startUnix * 1000, zone)} to ${hm(n.endUnix * 1000, zone)}` : '',
    hrv: n.hrv == null ? '' : `HRV ${Math.round(n.hrv)}${hrvDelta(o.hrvDelta)}`,
    rhr: n.rhr == null ? '' : `RHR ${Math.round(n.rhr)}`,
    eff: n.efficiency == null ? '' : `eff ${Math.round(n.efficiency)}%`,
  };
}

// "rain from 15:00" with its chance, or "dry for now" when hourly data says so.
function rainText(w) {
  if (w.rain) return { what: `rain from ${hour(w.rain.fromHour)}`, pct: `${w.rain.pct}%` };
  return { what: w.hours?.length ? 'dry for now' : '', pct: '' };
}

// Agenda rows from the calendar brief: all-day events, then what's ongoing or still to
// come, each with [title, start, end, when]. Past events are counted, not listed.
function agendaRows(c, now, zone) {
  const events = c.events || [];
  const ongoing = events.find((e) => e.start <= now && e.end > now);
  const next = events.find((e) => e.start > now);
  const rows = (c.allDay || []).map((e) => ({ title: e.title, start: 'all day', end: '', when: '' }));
  for (const e of events) {
    if (e.end <= now) continue;
    let when = '';
    if (e === ongoing) when = 'now';
    else if (e === next) when = until(e.start - now);
    rows.push({ title: e.title, start: hm(e.start, zone), end: hm(e.end, zone), when, ongoing: e === ongoing });
  }
  return { rows, done: events.filter((e) => e.end <= now).length, left: events.length - events.filter((e) => e.end <= now).length };
}

const tomorrowRow = (t, zone) => ({
  title: t.title,
  start: t.allDay ? 'all day' : hm(t.start, zone),
  end: t.allDay ? '' : hm(t.end, zone),
  when: 'tmrw',
});

function todayPage(m, now, zone) {
  const rows = [];
  const w = m.weather;
  if (w?.error) rows.push(['Weather unavailable', '', '', '']);
  else if (w) {
    const r = rainText(w);
    rows.push([trunc(ascii(cap(w.label)) || 'Weather', TITLE_MAX), deg(w.temp, w), `hi ${deg(w.hi, w)}`, `lo ${deg(w.lo, w)}`]);
    if (r.what || w.stale) rows.push([r.what, r.pct, '', w.stale ? 'cached' : '']);
  }
  const s = sleepText(m.oura, zone);
  if (s) {
    if (rows.length) rows.push(['', '', '', '']);
    if (s.times == null) rows.push([s.main, '', '', '']);
    else {
      rows.push([s.main, s.hrv, s.rhr, s.eff]);
      if (s.times) rows.push([s.times, '', '', '']);
    }
  }
  return {
    title: dateLabel(now, zone),
    subtitle: ascii(BriefText.summarySentence(m.calendar, now, zone)),
    columns: [],
    rows,
  };
}

function agendaPages(c, now, zone) {
  if (c.error) return [{ title: 'Agenda', subtitle: 'calendar unavailable', columns: [], rows: [] }];
  const { rows, done, left } = agendaRows(c, now, zone);
  if (c.tomorrow) rows.push(tomorrowRow(c.tomorrow, zone));
  const failed = c.failed?.length ? `${c.failed.join(', ')} not updating` : '';
  const counts = left || done ? `${done} done, ${left} left` : 'nothing scheduled today';
  if (!rows.length) return [{ title: 'Agenda', subtitle: ascii([counts, failed].filter(Boolean).join(' | ')), columns: [], rows: [] }];
  return paginate({
    title: 'Agenda',
    subtitle: ascii([counts, failed].filter(Boolean).join(' | ')),
    columns: ['EVENT', 'START', 'END', 'WHEN'],
    rows: rows.map((r) => [trunc(ascii(r.title), TITLE_MAX), r.start, r.end, r.when]),
  });
}

// Tasks due today or overdue (overdue first). Nothing due → no page.
function tasksPages(t) {
  const rows = [
    ...(t.overdue || []).map((x) => [trunc(ascii(x.title), TITLE_MAX), 'late']),
    ...(t.dueToday || []).map((x) => [trunc(ascii(x.title), TITLE_MAX), 'today']),
  ];
  if (!rows.length) return [];
  return paginate({ title: 'Tasks', subtitle: t.stale ? 'list may be out of date' : '', columns: ['TASK', 'DUE'], rows });
}

// Pages for the plugin: today (weather, sleep), then the agenda, then tasks. Modules the viewer can't
// see are left out; the first page always has the date and the summary sentence.
function buildG2BriefPages(modules = {}, { now = Date.now(), zone } = {}) {
  const z = validZone(zone);
  const pages = [todayPage(modules, now, z)];
  if (modules.calendar) pages.push(...agendaPages(modules.calendar, now, z));
  if (modules.tasks) pages.push(...tasksPages(modules.tasks));
  return pages;
}

module.exports = {
  buildG2BriefPages, ascii, validZone, dateLabel, sleepText, rainText, agendaRows, tomorrowRow, deg, cap, span, hm,
};
