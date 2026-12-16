// Even Hub Dashboard widget for the G2 glasses (public/g2/widget/): today's meetings and a
// homelab status. Weather is left to the stock Dashboard.
//
// The Even app reads widget/manifest.json and widget/layout.json from the plugin's URL,
// then fetches /api/g2/widget itself (native request, no CORS) every data.interval
// seconds. Each response field is bound to the text container of the same name in both
// views.
//
//   Good evening                Homelab 3/3
//   3 left, next in 21m                        <- dim
//   all day  Mom's birthday
//   19:05    Team standup
//
// Tomorrow's first event is shown only once nothing is left today ("09:00  Dentist,
// tomorrow"), so the times always run in order.
//
// Plain text only: the Dashboard draws no container borders. Text is measured in the
// glasses' font (lib/g2_font.js): titles are cut at their column's real pixel width, and
// the status is right-aligned with spaces. Every box is a whole number of 28 px lines (the
// Dashboard's widget line height, per the Even Hub widget docs), so nothing is clipped.
// Titles are cut at a word boundary where one fits. Firing alerts take the greeting's place ("2 alerts firing").
// LAYOUT below is the geometry; public/g2/widget/layout.json is generated from it (tested).
// The Even app sends no time zone, so times are the server's.

const { ascii, validZone, agendaRows, tomorrowRow, hm } = require('./g2_brief.js');
const { greeting } = require('../public/brief-text.js');
// Widgets: fixed size 20 text, 28 px lines (hub.evenrealities.com/docs/build/widgets).
const LINE_PX = 28;

const FIELDS = ['title', 'lab', 'summary', 'times', 'events', 'eventsLong', 'ends'];
const AGENDA_ROWS = 6;
const INTERVAL_SECONDS = 60;  // the minimum the Even app allows

// [x, y, width, lines, extra] per container; heights are lines * 28 px. The time column
// fits "all day" (57 px in the glasses' font) and a 16 px gap.
const LAYOUT = {
  card: {
    title: [12, 8, 200, 1], lab: [216, 8, 124, 1],
    summary: [12, 42, 328, 1, { textColor: 2 }],
    times: [12, 78, 72, AGENDA_ROWS], events: [86, 78, 254, AGENDA_ROWS],
  },
  expanded: {
    title: [16, 8, 380, 1], lab: [436, 8, 124, 1],
    summary: [16, 42, 544, 1, { textColor: 2 }],
    times: [16, 78, 72, AGENDA_ROWS], eventsLong: [90, 78, 378, AGENDA_ROWS],
    ends: [476, 78, 84, AGENDA_ROWS, { textColor: 2 }],
  },
};

// Rough stand-in when the font isn't loaded (about 9 px a character).
const ROUGH = {
  width: (s) => String(s).length * 9,
  truncate: (s, px) => (s.length * 9 <= px ? s : `${s.slice(0, Math.max(0, Math.floor(px / 9) - 3))}...`),
};

function span(min) {
  const h = Math.floor(min / 60);
  const m = Math.round(min % 60);
  if (!h) return `${m}m`;
  return m ? `${h}h ${String(m).padStart(2, '0')}m` : `${h}h`;
}

// Firing alerts take the greeting's place, so they are the first thing read.
function alertLine(l) {
  const n = l && !l.error ? l.alerts : 0;
  return n ? `${n} alert${n === 1 ? '' : 's'} firing` : '';
}

// Machines up out of all of them.
function labStatus(l) {
  if (!l) return '';
  if (l.error) return 'Homelab ?';
  return `Homelab ${l.up ?? 0}/${l.total ?? 0}`;
}

// Right-aligns text in a box `px` wide with leading spaces. One string serves both views,
// so the status box is the same width in both.
function rightAlign(text, px, font) {
  if (!text) return '';
  // Measured whole: kerning makes the padded string differ from the sum of its parts.
  let spaces = Math.max(0, Math.floor((px - font.width(text)) / font.width(' ')));
  while (spaces > 0 && font.width(' '.repeat(spaces) + text) > px) spaces--;
  return ' '.repeat(spaces) + text;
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
  // a countdown only while it is close; further off, the clock time reads better
  const min = Math.max(1, Math.round((next.start - now) / 60_000));
  return `${left.length} left, next ${min < 60 ? `in ${span(min)}` : `at ${hm(next.start, zone)}`}`;
}

// Calendar titles as shown: ASCII, single spaces, no leading or trailing space.
const clean = (t) => ascii(t).replace(/\s+/g, ' ').trim();

// Rows as { time, title, end }: all-day, now and upcoming. Tomorrow's first only once no
// timed event is left today, so the times always run in order. Over AGENDA_ROWS, the
// last row says how many more.
function agenda(c, now, zone) {
  if (!c || c.error) return [];
  const { rows } = agendaRows(c, now, zone);
  const out = rows.map((r) => ({ time: r.ongoing ? 'now' : r.start, title: clean(r.title), end: r.end ? `to ${r.end}` : '' }));
  if (out.length > AGENDA_ROWS) {
    return [...out.slice(0, AGENDA_ROWS - 1), { time: '', title: `+${out.length - (AGENDA_ROWS - 1)} more today`, end: '' }];
  }
  if (c.tomorrow && !rows.some((r) => r.start !== 'all day')) {
    const t = tomorrowRow(c.tomorrow, zone);
    out.push({ time: t.start, title: clean(t.title), end: 'tomorrow', tomorrow: true });
  }
  return out;
}

// Cuts at the last word boundary that fits with "...", or mid-word when no break fits
// (a single long word, or a first word over half the width).
function fitWords(s, px, font) {
  if (font.width(s) <= px) return s;
  const words = s.split(' ');
  for (let n = words.length - 1; n > 0; n--) {
    const t = `${words.slice(0, n).join(' ').replace(/[\s,;:|&-]+$/, '')}...`;
    if (font.width(t) <= px) return font.width(t) >= px / 2 ? t : font.truncate(s, px);
  }
  return font.truncate(s, px);
}

// font: { width, truncate } from lib/g2_font.js loadFont(); without it widths are rough.
const TMRW = ', tomorrow';
function buildG2Widget(modules = {}, { now = Date.now(), zone, font = ROUGH } = {}) {
  const z = validZone(zone);
  const rows = agenda(modules.calendar, now, z);
  const col = (f) => rows.map(f).join('\n');
  const fit = (s, px) => fitWords(s, px, font);
  return {
    title: fit(alertLine(modules.monitoring) || greeting(now, z), LAYOUT.card.title[2]),
    lab: rightAlign(labStatus(modules.monitoring), LAYOUT.card.lab[2], font),
    summary: fit(summaryLine(modules.calendar, now, z), LAYOUT.card.summary[2]),
    times: col((r) => r.time),
    // the card has no end column, so tomorrow's row says so after its title, never cut off
    events: col((r) => (r.tomorrow ? fit(r.title, LAYOUT.card.events[2] - font.width(TMRW)) + TMRW : fit(r.title, LAYOUT.card.events[2]))),
    eventsLong: col((r) => fit(r.title, LAYOUT.expanded.eventsLong[2])),
    ends: col((r) => r.end),
  };
}

// layout.json from LAYOUT: plain text containers, no borders or padding.
function widgetLayout() {
  const view = (boxes) => {
    const textObject = Object.entries(boxes).map(([name, [x, y, w, lines, extra]], i) => ({
      containerID: i + 1,
      containerName: name,
      xPosition: x,
      yPosition: y,
      width: w,
      height: lines * LINE_PX,
      paddingLength: 0,
      content: '',
      ...extra,
    }));
    return { containerTotalNum: textObject.length, textObject, imageObject: [] };
  };
  return { card: view(LAYOUT.card), expanded: view(LAYOUT.expanded) };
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
      response: { title: 'Hello', lab: ' ', summary: 'loading...', times: ' ', events: ' ', eventsLong: ' ', ends: ' ' },
    },
    bindings: Object.fromEntries(FIELDS.map((f) => [f, { from: `data.${f}` }])),
  };
}

module.exports = { buildG2Widget, widgetManifest, widgetLayout, FIELDS, AGENDA_ROWS, LAYOUT, LINE_PX };
