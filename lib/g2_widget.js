// Even Hub Dashboard widget for the G2 glasses (public/g2/widget/): today's meetings and a
// homelab status. Weather is left to the stock Dashboard.
//
// The Even app reads widget/manifest.json and widget/layout.json from the plugin's URL,
// then fetches /api/g2/widget itself (native request, no CORS) every data.interval
// seconds. Each response field is bound to the text container of the same name in both
// views.
//
// Card (352 x 288): the next meeting by a ring, the rest of today below, then a "tasks" row
// with the open, overdue and due-today counts from the Air when any task is open.
//
//   Good evening                  [icon] 3/3
//   [ring]   Team standup
//   [23m ]   21:05 to 21:20                    <- dim
//   [    ]   then 23:05 1:1 with Sam           <- dim
//   all day  Mom's birthday
//   23:50    Design review
//
// The ring (lib/g2_widget_art.js) counts down the last hour before a meeting, shows the
// start time when it is further off, the share elapsed during one, and a check once the
// day is done. The icon is a server stack, or a bell with the count while alerts fire.
//
// Expanded (576 x 288): greeting and "Homelab 3/3", a dim summary line, then every row
// with its end time. Tomorrow's first event is shown only once nothing is left today, so
// the times always run in order.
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
const { ringSvg, labIconSvg, png64 } = require('./g2_widget_art.js');
// Widgets: fixed size 20 text, 28 px lines (hub.evenrealities.com/docs/build/widgets).
const LINE_PX = 28;

const FIELDS = [
  'title', 'lab', 'labCount', 'labIcon', 'ring', 'next', 'nextTime', 'nextAfter', 'cardTimes', 'cardEvents',
  'summary', 'times', 'eventsLong', 'ends',
];
const IMAGE_FIELDS = ['labIcon', 'ring'];
const AGENDA_ROWS = 6;
const CARD_ROWS = 4;
const COUNTDOWN_MIN = 60;  // the ring counts down this last stretch before a meeting
const INTERVAL_SECONDS = 60;  // the minimum the Even app allows

// [x, y, width, lines, extra] per container; heights are lines * 28 px. The time column
// fits "all day" (57 px in the glasses' font) and a 16 px gap.
const LAYOUT = {
  card: {
    title: [12, 8, 256, 1], labCount: [302, 8, 46, 1],
    next: [126, 50, 214, 1], nextTime: [126, 80, 214, 1, { textColor: 2 }],
    nextAfter: [126, 110, 214, 1, { textColor: 2 }],
    cardTimes: [12, 156, 72, CARD_ROWS], cardEvents: [86, 156, 254, CARD_ROWS],
  },
  expanded: {
    title: [16, 8, 380, 1], lab: [436, 8, 124, 1],
    summary: [16, 42, 544, 1, { textColor: 2 }],
    times: [16, 78, 72, AGENDA_ROWS], eventsLong: [90, 78, 378, AGENDA_ROWS],
    ends: [476, 78, 84, AGENDA_ROWS, { textColor: 2 }],
  },
};

// Rough stand-in when the font isn't loaded (about 9 px a character).
// [x, y, width, height] per image container (at most 100 x 100, at least 20 a side).
const IMAGES = {
  card: { labIcon: [274, 10, 24, 24], ring: [12, 44, 100, 100] },
  expanded: {},
};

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

// Over `max` rows, the last one kept says how many more.
function cap(rows, max) {
  if (rows.length <= max) return rows;
  return [...rows.slice(0, max - 1), { time: '', title: `+${rows.length - (max - 1)} more today`, end: '' }];
}

// Rows as { time, title, end }: all-day, now and upcoming. Tomorrow's first only once no
// timed event is left today, so the times always run in order. Over `max`, the last row
// says how many more.
function agenda(c, now, zone, max = AGENDA_ROWS) {
  if (!c || c.error) return [];
  const { rows } = agendaRows(c, now, zone);
  const out = rows.map((r) => ({ time: r.ongoing ? 'now' : r.start, title: clean(r.title), end: r.end ? `to ${r.end}` : '' }));
  if (out.length > max) return cap(out, max);
  if (c.tomorrow && out.length < max && !rows.some((r) => r.start !== 'all day')) {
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
// Minutes as "45m" or "1h20" (fits the ring).
const short = (min) => (min < 60 ? `${min}m` : `${Math.floor(min / 60)}h${String(min % 60).padStart(2, '0')}`);
const minutes = (ms) => Math.max(1, Math.ceil(ms / 60_000));

// Card: the ring and the three lines beside it, then the rest of today (at most `max` rows).
function card(c, now, zone, fit, max = CARD_ROWS) {
  const W = LAYOUT.card.next[2];
  const none = { ring: { kind: 'none' }, next: '', nextTime: '', nextAfter: '', rows: [] };
  if (!c) return none;
  if (c.error) return { ...none, next: 'Calendar unavailable' };
  const failed = c.failed?.length ? `${ascii(c.failed.join(', '))} not updating` : '';
  const allDay = (c.allDay || []).map((e) => ({ time: 'all day', title: clean(e.title) }));
  const events = c.events || [];
  const left = events.filter((e) => e.end > now);
  const hero = left.find((e) => e.start <= now) || left[0];

  if (!hero) {
    const t = c.tomorrow && tomorrowRow(c.tomorrow, zone);
    return {
      ring: failed ? { kind: 'none' } : { kind: 'done' },
      next: failed || (events.length ? 'Done for today' : 'No meetings today'),
      nextTime: t ? 'next tomorrow' : '',
      nextAfter: t ? fit(`${t.start} ${clean(t.title)}`, W) : '',
      rows: cap(allDay, max),
    };
  }

  let ring;
  let nextTime;
  if (hero.start <= now) {
    ring = { kind: 'meeting', frac: (now - hero.start) / (hero.end - hero.start), label: short(minutes(hero.end - now)) };
    nextTime = `till ${hm(hero.end, zone)}`;
  } else {
    const min = minutes(hero.start - now);
    ring = min <= COUNTDOWN_MIN
      ? { kind: 'countdown', frac: min / COUNTDOWN_MIN, label: `${min}m` }
      : { kind: 'later', label: hm(hero.start, zone) };
    nextTime = `${hm(hero.start, zone)} to ${hm(hero.end, zone)}`;
  }
  const rest = left.filter((e) => e !== hero);
  const after = rest.find((e) => e.start > now) || rest[0];
  const nextAfter = failed || (after ? `then ${hm(after.start, zone)} ${clean(after.title)}` : 'last one today');
  // the list skips what is already named beside the ring
  const rows = [...allDay, ...rest.filter((e) => e !== after).map((e) => ({ time: e.start <= now ? 'now' : hm(e.start, zone), title: clean(e.title) }))];
  return {
    ring,
    next: fit(clean(hero.title), W),
    nextTime,
    nextAfter: fit(nextAfter, W),
    rows: cap(rows, max),
  };
}

// Tasks from the Air (lib/tasks.js tasksBrief): one row labelled "tasks" under the meetings,
// or null when none are open or the list is unavailable. The card gives the counts; the
// expanded view names the most urgent task and keeps the count in the end column. An old
// list (not fetched for 10 min) is marked so it never reads as current.
function taskRow(t) {
  if (!t || t.error || !t.open) return null;
  const overdue = t.overdue?.length || 0;
  const today = t.dueToday?.length || 0;
  const old = t.stale ? ' (old)' : '';
  const counts = [`${t.open} open`, overdue && `${overdue} overdue`, today && `${today} today`].filter(Boolean).join(', ');
  const urgent = t.overdue?.[0] || t.dueToday?.[0];
  const title = urgent && clean(urgent.title);
  return {
    card: { time: 'tasks', title: `${counts}${old}` },
    expanded: title
      ? { time: 'tasks', title, end: t.stale ? 'old' : `${t.open} open` }
      : { time: 'tasks', title: `${t.open} open${old}`, end: '' },
  };
}

function labIcon(l) {
  if (!l || l.error) return { kind: 'unknown' };
  return l.alerts ? { kind: 'alerts', count: l.alerts } : { kind: 'up' };
}

function labCount(l) {
  if (!l) return '';
  return l.error ? '?' : `${l.up ?? 0}/${l.total ?? 0}`;
}

// font: { width, truncate } from lib/g2_font.js loadFont(); without it widths are rough.
function buildG2Widget(modules = {}, { now = Date.now(), zone, font = ROUGH } = {}) {
  const z = validZone(zone);
  const fit = (s, px) => fitWords(s, px, font);
  const task = taskRow(modules.tasks);
  const reserve = task ? 1 : 0;
  const rows = agenda(modules.calendar, now, z, AGENDA_ROWS - reserve);
  const col = (list, f) => list.map(f).join('\n');
  const k = card(modules.calendar, now, z, fit, CARD_ROWS - reserve);
  if (task) {
    rows.push(task.expanded);
    k.rows = [...k.rows, task.card];
  }
  return {
    title: fit(alertLine(modules.monitoring) || greeting(now, z), LAYOUT.card.title[2]),
    lab: rightAlign(labStatus(modules.monitoring), LAYOUT.expanded.lab[2], font),
    labCount: labCount(modules.monitoring),
    labIcon: png64(labIconSvg(labIcon(modules.monitoring))),
    ring: png64(ringSvg(k.ring)),
    next: k.next,
    nextTime: k.nextTime,
    nextAfter: k.nextAfter,
    cardTimes: col(k.rows, (r) => r.time),
    cardEvents: col(k.rows, (r) => fit(r.title, LAYOUT.card.cardEvents[2])),
    summary: fit(summaryLine(modules.calendar, now, z), LAYOUT.expanded.summary[2]),
    times: col(rows, (r) => r.time),
    eventsLong: col(rows, (r) => fit(r.title, LAYOUT.expanded.eventsLong[2])),
    ends: col(rows, (r) => r.end),
  };
}

// layout.json from LAYOUT and IMAGES: plain text containers (no borders or padding) and images.
function widgetLayout() {
  const view = (boxes, images) => {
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
    const imageObject = Object.entries(images).map(([name, [x, y, w, h]], i) => ({
      containerID: textObject.length + i + 1,
      containerName: name,
      xPosition: x,
      yPosition: y,
      width: w,
      height: h,
    }));
    return { containerTotalNum: textObject.length + imageObject.length, textObject, imageObject };
  };
  return { card: view(LAYOUT.card, IMAGES.card), expanded: view(LAYOUT.expanded, IMAGES.expanded) };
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
      // text at most 32 UTF-8 bytes per field; images must be decodable sample PNGs
      response: {
        ...Object.fromEntries(FIELDS.map((f) => [f, ' '])),
        title: 'Hello',
        summary: 'loading...',
        next: 'loading...',
        labIcon: png64(labIconSvg({ kind: 'unknown' })),
        ring: png64(ringSvg({ kind: 'none' })),
      },
    },
    bindings: Object.fromEntries(FIELDS.map((f) => [f, { from: `data.${f}` }])),
  };
}

module.exports = { buildG2Widget, widgetManifest, widgetLayout, FIELDS, IMAGE_FIELDS, AGENDA_ROWS, CARD_ROWS, LAYOUT, IMAGES, LINE_PX };
