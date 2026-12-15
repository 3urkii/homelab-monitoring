// Even Hub Dashboard widget for the G2 glasses (public/g2/widget/): the daily brief.
//
// The Even app reads widget/manifest.json and widget/layout.json from the plugin's URL,
// then fetches /api/g2/widget itself (native request, no CORS) every data.interval
// seconds. Each response field is bound to the text container of the same name in both
// views. Text in the widget is a fixed 20 px font on 28 px lines (about 12 px a
// character), so the agenda's times and titles are separate containers, each string
// "row1\nrow2...", and each line is cut to its container's width rather than wrapped.
//
// Card: date and temperature, weather, sleep, the agenda (5 rows), lab status.
// Expanded: the same, with longer event titles and the time each event ends.
// The Even app sends no time zone, so times are the server's.

const { ascii, validZone, dateLabel, sleepText, rainText, agendaRows, tomorrowRow, deg, cap } = require('./g2_brief.js');
const { trunc } = require('./g2_pages.js');

const FIELDS = ['title', 'weather', 'sleep', 'times', 'events', 'eventsLong', 'ends', 'lab'];
const AGENDA_ROWS = 5;
const LINE_MAX = 27;          // 328 px card lines
const EVENT_MAX = 19;         // 240 px card titles
const EVENT_LONG_MAX = 28;    // 356 px expanded titles
const INTERVAL_SECONDS = 60;  // the minimum the Even app allows

const hourOf = (h) => `${String(h).padStart(2, '0')}:00`;

function weatherLine(w) {
  if (!w) return '';
  if (w.error) return 'Weather unavailable';
  // Rain matters most, then whether the forecast is old, then the sky: each part is kept
  // whole or left out, never cut mid-word.
  // Shown as sky, rain, "cached"; kept in the order rain, cached, sky, dry.
  const r = rainText(w);
  const parts = [
    { order: 1, keep: 0, text: w.rain ? `rain from ${hourOf(w.rain.fromHour)} ${r.pct}` : '' },
    { order: 2, keep: 1, text: w.stale ? '(cached)' : '' },
    { order: 0, keep: 2, text: ascii(w.label) },
    { order: 1, keep: 3, text: w.rain ? '' : r.what },
  ].filter((p) => p.text);
  const join = (ps) => cap([...ps].sort((a, b) => a.order - b.order).map((p) => p.text).join(', ').replace(', (', ' ('));
  const kept = [];
  for (const p of parts) if (join([...kept, p]).length <= LINE_MAX) kept.push(p);
  return join(kept);
}

function sleepLine(o, zone) {
  const s = sleepText(o, zone);
  if (!s) return '';
  return trunc([s.main, s.hrv].filter(Boolean).join('  '), LINE_MAX);
}

function labLine(l) {
  if (!l) return '';
  if (l.error) return 'Lab unavailable';
  const alerts = l.alerts ? `${l.alerts} alert${l.alerts === 1 ? '' : 's'}` : 'no alerts';
  return trunc(`Lab ${String(l.status).toUpperCase()} ${l.up}/${l.total}  ${alerts}`, LINE_MAX);
}

// Agenda rows: all-day, ongoing and upcoming, then tomorrow's first if there is room.
// Over AGENDA_ROWS, the last row says how many more.
function agenda(c, now, zone) {
  if (!c) return [];
  if (c.error) return [{ start: '', title: 'Calendar error', end: '' }];
  const { rows } = agendaRows(c, now, zone);
  const out = rows.map((r) => ({ start: r.ongoing ? 'now' : r.start, title: r.title, end: r.end }));
  if (c.failed?.length) out.unshift({ start: '', title: `${c.failed.join(', ')} not updating`, end: '' });
  if (!rows.length) out.push({ start: '', title: c.events?.length ? 'Nothing else today' : 'Nothing today', end: '' });
  if (out.length > AGENDA_ROWS) {
    const more = out.length - (AGENDA_ROWS - 1);
    return [...out.slice(0, AGENDA_ROWS - 1), { start: '', title: `+${more} more today`, end: '' }];
  }
  if (c.tomorrow && out.length < AGENDA_ROWS) {
    const t = tomorrowRow(c.tomorrow, zone);
    out.push({ start: 'tmrw', title: t.start === 'all day' ? t.title : `${t.start} ${t.title}`, end: '' });
  }
  return out;
}

function buildG2Widget(modules = {}, { now = Date.now(), zone } = {}) {
  const z = validZone(zone);
  const w = modules.weather;
  const temp = w && !w.error && w.temp != null ? `  ${deg(w.temp, w)} ${deg(w.hi, w)}/${deg(w.lo, w)}` : '';
  const rows = agenda(modules.calendar, now, z);
  return {
    title: trunc(`${dateLabel(now, z)}${temp}`, LINE_MAX),
    weather: weatherLine(w),
    sleep: sleepLine(modules.oura, z),
    times: rows.map((r) => r.start).join('\n'),
    events: rows.map((r) => trunc(ascii(r.title), EVENT_MAX)).join('\n'),
    eventsLong: rows.map((r) => trunc(ascii(r.title), EVENT_LONG_MAX)).join('\n'),
    ends: rows.map((r) => (r.end ? `to ${r.end}` : '')).join('\n'),
    lab: labLine(modules.monitoring),
  };
}

// widget/manifest.json, pointing the Even app at this dashboard's endpoint.
function widgetManifest(endpoint) {
  return {
    layout: 'layout.json',
    config: {},
    interval: { seconds: INTERVAL_SECONDS },
    data: {
      interval: INTERVAL_SECONDS,
      endpoint,
      request: { method: 'GET', url: endpoint },
      responseMap: Object.fromEntries(FIELDS.map((f) => [f, `$.${f}`])),
    },
    // Initial content while live data loads: at most 32 UTF-8 bytes per field.
    defaultData: {
      config: {},
      response: { title: 'Today', weather: 'loading...', sleep: ' ', times: ' ', events: ' ', eventsLong: ' ', ends: ' ', lab: ' ' },
    },
    bindings: Object.fromEntries(FIELDS.map((f) => [f, { from: `data.${f}` }])),
  };
}

module.exports = { buildG2Widget, widgetManifest, FIELDS, AGENDA_ROWS, LINE_MAX, EVENT_MAX, EVENT_LONG_MAX };
