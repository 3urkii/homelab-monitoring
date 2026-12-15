// Even Hub Dashboard widget for the G2 glasses (public/g2/widget/): today's meetings and a
// small homelab status badge. Weather is left to the stock Dashboard.
//
// The Even app reads widget/manifest.json and widget/layout.json from the plugin's URL,
// then fetches /api/g2/widget itself (native request, no CORS) every data.interval
// seconds. Each response field is bound to the text container of the same name in both
// views. Text in the widget is a fixed 20 px font on 28 px lines (about 12 px a
// character); each line is cut to its container's width rather than wrapped.
//
// Layout (drawn with container borders, see layout.json):
//
//   Good evening             ( Homelab 3/3 )  <- rounded badge: machines up / total
//
// While alerts are firing, the greeting gives way to "2 alerts firing". The badge stays
// one fixed size (containers can't grow to fit their text), sized for "Homelab 3/3".
//   +--------------------------------------+
//   | 3 left, next in 24m                  |  <- dim summary
//   | all day  Mom's birthday              |
//   | 17:40    Team standup                |
//   | tmrw     09:00 Dentist               |
//   +--------------------------------------+
//
// Times and titles are one container each, one line per row, so rows line up whatever
// the font. Expanded adds longer titles and an end time column. The Even app sends no
// time zone, so times are the server's.

const { ascii, validZone, agendaRows, tomorrowRow, hm } = require('./g2_brief.js');
const { greeting } = require('../public/brief-text.js');
const { trunc } = require('./g2_pages.js');

const FIELDS = ['title', 'lab', 'frame', 'summary', 'times', 'events', 'eventsLong', 'ends'];
const AGENDA_ROWS = 6;
const SUMMARY_MAX = 26;       // 312 px card summary
const EVENT_MAX = 19;         // 236 px card titles
const EVENT_LONG_MAX = 29;    // 352 px expanded titles
const INTERVAL_SECONDS = 60;  // the minimum the Even app allows

function span(min) {
  const h = Math.floor(min / 60);
  const m = Math.round(min % 60);
  if (!h) return `${m}m`;
  return m ? `${h}h ${String(m).padStart(2, '0')}m` : `${h}h`;
}

// The badge: machines up out of all of them.
// Firing alerts take the greeting's place, so they are the first thing read.
function alertLine(l) {
  const n = l && !l.error ? l.alerts : 0;
  return n ? `${n} alert${n === 1 ? '' : 's'} firing` : '';
}

function labBadge(l) {
  if (!l) return '';
  if (l.error) return 'Homelab ?';
  return `Homelab ${l.up ?? 0}/${l.total ?? 0}`;
}

// One line over the list: what's on now or next, or why there is nothing.
function summaryLine(c, now, zone) {
  if (!c) return '';
  if (c.error) return 'Calendar unavailable';
  if (c.failed?.length) return `${ascii(c.failed.join(', '))} not updating`;
  const events = c.events || [];
  const left = events.filter((e) => e.end > now);
  const ongoing = left.find((e) => e.start <= now);
  const next = left.find((e) => e.start > now);
  if (!events.length) return 'No meetings today';
  if (!left.length) return 'No more meetings today';
  if (ongoing) {
    const more = left.length - 1;
    return `On now till ${hm(ongoing.end, zone)}${more ? `, ${more} more` : ''}`;
  }
  return `${left.length} left, next in ${span(Math.max(1, Math.round((next.start - now) / 60_000)))}`;
}

// Rows as { time, title, end }: all-day, now and upcoming, then tomorrow's first if there
// is room. Over AGENDA_ROWS, the last row says how many more.
function agenda(c, now, zone) {
  if (!c || c.error) return [];
  const { rows } = agendaRows(c, now, zone);
  const out = rows.map((r) => ({ time: r.ongoing ? 'now' : r.start, title: ascii(r.title), end: r.end ? `to ${r.end}` : '' }));
  if (out.length > AGENDA_ROWS) {
    return [...out.slice(0, AGENDA_ROWS - 1), { time: '', title: `+${out.length - (AGENDA_ROWS - 1)} more today`, end: '' }];
  }
  if (c.tomorrow && out.length < AGENDA_ROWS) {
    const t = tomorrowRow(c.tomorrow, zone);
    out.push({ time: 'tmrw', title: t.start === 'all day' ? ascii(t.title) : `${t.start} ${ascii(t.title)}`, end: '' });
  }
  return out;
}

function buildG2Widget(modules = {}, { now = Date.now(), zone } = {}) {
  const z = validZone(zone);
  const rows = agenda(modules.calendar, now, z);
  const col = (f) => rows.map(f).join('\n');
  return {
    title: alertLine(modules.monitoring) || greeting(now, z),
    lab: labBadge(modules.monitoring),
    frame: ' ',
    summary: trunc(summaryLine(modules.calendar, now, z), SUMMARY_MAX),
    times: col((r) => r.time),
    events: col((r) => trunc(r.title, EVENT_MAX)),
    eventsLong: col((r) => trunc(r.title, EVENT_LONG_MAX)),
    ends: col((r) => r.end),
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
      response: { title: 'Hello', lab: 'Homelab', frame: ' ', summary: 'loading...', times: ' ', events: ' ', eventsLong: ' ', ends: ' ' },
    },
    bindings: Object.fromEntries(FIELDS.map((f) => [f, { from: `data.${f}` }])),
  };
}

module.exports = { buildG2Widget, widgetManifest, FIELDS, AGENDA_ROWS, SUMMARY_MAX, EVENT_MAX, EVENT_LONG_MAX };
