const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { buildG2Widget, widgetManifest, widgetLayout, FIELDS, IMAGE_FIELDS, AGENDA_ROWS, CARD_ROWS, LAYOUT, IMAGES, LINE_PX } = require('../lib/g2_widget.js');
const { ringSvg } = require('../lib/g2_widget_art.js');
const { loadFont } = require('../lib/g2_font.js');
const layout = require(path.join(__dirname, '..', 'public', 'g2', 'widget', 'layout.json'));

const bytes = (s) => Buffer.byteLength(s, 'utf8');
const Z = 'UTC';
const at = (iso) => Date.parse(iso);
const ev = (title, s, e) => ({ title, start: at(`2026-12-15T${s}:00Z`), end: at(`2026-12-15T${e}:00Z`), location: null });
const NOW = at('2026-12-15T09:40:00Z');

function mkModules() {
  return {
    weather: { temp: 7, hi: 9, lo: 3, label: 'light rain', unit: 'C', rain: { fromHour: 15, pct: 70 }, hours: [{ h: 9, pct: 10 }], stale: false },
    oura: { night: { ymd: '2026-12-15', startUnix: at('2026-12-14T23:40:00Z') / 1000, endUnix: at('2026-12-15T07:05:00Z') / 1000, asleepMin: 432, efficiency: 88, hrv: 45.4, rhr: 52 }, fresh: true, hrvDelta: 4 },
    calendar: {
      allDay: [{ title: 'Birthday' }],
      events: [ev('Gym', '08:00', '09:00'), ev('Standup', '09:30', '09:45'), ev('Design review with the whole team', '14:00', '15:00')],
      tomorrow: { title: 'Dentist', start: at('2026-12-16T09:00:00Z'), end: at('2026-12-16T10:00:00Z'), allDay: false },
      failed: [],
    },
    monitoring: { status: 'up', up: 4, total: 4, alerts: 0, lastPoll: null },
  };
}

// Widths are measured in the glasses' own font.
let font;
test.before(async () => { font = await loadFont(); });
const { png64: png } = require('../lib/g2_widget_art.js');
const build = (m, opts = {}) => buildG2Widget(m, { now: NOW, zone: Z, font, ...opts });

test('widget: meetings and a homelab status, nothing else', () => {
  const m = mkModules();
  m.calendar.events[2] = ev('Design review with the whole team and the extended crew', '14:00', '15:00');
  const w = build(m);
  assert.deepEqual(Object.keys(w).sort(), [...FIELDS].sort());
  assert.equal(w.title, 'Good morning');
  assert.equal(w.lab.trim(), 'Homelab 4/4');
  assert.equal(w.summary, 'On now till 09:45, 1 more');
  // past events left out, the ongoing one as "now"; tomorrow waits until today is done
  assert.equal(w.times, 'all day\nnow\n14:00');
  // long titles end at a word
  assert.equal(w.eventsLong.split('\n')[2], 'Design review with the whole team and...');
  assert.equal(w.ends, '\nto 09:45\nto 15:00');
  const text = Object.entries(w).filter(([k]) => !IMAGE_FIELDS.includes(k)).map(([, v]) => v).join('\n');
  assert.ok(!/rain|HRV|\dC\b/i.test(text), 'no weather or sleep');
  for (const f of ['eventsLong', 'ends']) assert.equal(w[f].split('\n').length, w.times.split('\n').length, f);
  assert.equal(w.cardEvents.split('\n').length, w.cardTimes.split('\n').length);
});

test('widget: every line fits its box in the glasses font', () => {
  const m = mkModules();
  m.calendar.events = Array.from({ length: 8 }, (_, i) => ev(`Quarterly planning and budget review ${i}`, `1${i}:00`, `1${i}:30`));
  const w = build(m);
  for (const [view, boxes] of Object.entries(LAYOUT)) {
    for (const [name, [, , width, lines]] of Object.entries(boxes)) {
      const text = w[name].split('\n');
      assert.ok(text.length <= lines, `${view}/${name}: ${text.length} lines in a ${lines}-line box`);
      for (const t of text) assert.ok(font.width(t) <= width, `${view}/${name}: "${t}" is ${font.width(t)} px in ${width}`);
    }
  }
});

test('widget: the status ends near the right edge of its box', () => {
  const w = build(mkModules());
  const slack = LAYOUT.expanded.lab[2] - font.width(w.lab);
  assert.ok(slack >= 0 && slack <= 2 * font.width(' '), `slack ${slack}px`);
});

test('widget: summary says what is next, or that the day is done', () => {
  const m = mkModules();
  // a countdown under an hour, the clock time beyond it
  assert.equal(build(m, { now: at('2026-12-15T07:30:00Z') }).summary, '3 left, next in 30m');
  assert.equal(build(m, { now: at('2026-12-15T07:00:00Z') }).summary, '3 left, next at 08:00');
  assert.equal(build(m, { now: at('2026-12-15T16:00:00Z') }).summary, 'No more meetings today');
  m.calendar.events = [];
  assert.equal(build(m).summary, 'No meetings today');
});

test('widget: greeting follows the hour in the zone', () => {
  assert.equal(build({}, { now: at('2026-12-15T13:00:00Z') }).title, 'Good afternoon');
  assert.equal(build({}, { now: at('2026-12-15T19:00:00Z') }).title, 'Good evening');
  assert.equal(build({}, { zone: 'America/New_York' }).title, 'Up late');
});

test('widget: a busy day is capped with "+N more"', () => {
  const m = mkModules();
  m.calendar.events = Array.from({ length: 8 }, (_, i) => ev(`Call ${i}`, `1${i}:00`, `1${i}:30`));
  const w = build(m);
  assert.equal(w.summary, '8 left, next in 20m');
  const titles = w.eventsLong.split('\n');
  assert.equal(titles.length, AGENDA_ROWS);
  assert.equal(titles.at(-1), '+4 more today');
  // the card: Call 0 by the ring, Call 1 beside it, then 3 rows and the rest counted
  assert.equal(w.next, 'Call 0');
  assert.equal(w.nextAfter, 'then 11:00 Call 1');
  assert.equal(w.cardEvents, 'Birthday\nCall 2\nCall 3\n+4 more today');
  assert.equal(w.cardEvents.split('\n').length, CARD_ROWS);
  for (const f of FIELDS) if (!IMAGE_FIELDS.includes(f)) assert.ok(bytes(w[f]) <= 512, `${f} exceeds the 512-byte refresh budget`);
  assert.ok(Buffer.byteLength(JSON.stringify(w)) < 256 * 1024, 'response over 256 KB');
});

test('widget: problems never read as a good day', () => {
  const m = mkModules();
  m.calendar = { allDay: [], events: [], tomorrow: null, failed: ['work'] };
  m.monitoring = { status: 'degraded', up: 3, total: 4, alerts: 2 };
  const w = build(m);
  assert.equal(w.summary, 'work not updating');
  assert.equal(w.next, 'work not updating');
  assert.equal(w.ring, build({ calendar: { error: 'x' } }).ring, 'no check mark while a calendar is stale');
  assert.equal(w.labCount, '3/4');
  assert.equal(w.lab.trim(), 'Homelab 3/4');
  assert.equal(w.title, '2 alerts firing');
  assert.equal(build({ monitoring: { up: 4, total: 4, alerts: 1 } }).title, '1 alert firing');
  assert.equal(build({ monitoring: { error: 'x' } }).lab.trim(), 'Homelab ?');
  assert.equal(build({ monitoring: { error: 'x' } }).labCount, '?');
  assert.notEqual(w.labIcon, build({ monitoring: { up: 4, total: 4, alerts: 0 } }).labIcon, 'alerts change the icon');
});

test('widget: modules that failed or are hidden', () => {
  const w = build({ calendar: { error: 'x' } });
  assert.equal(w.summary, 'Calendar unavailable');
  assert.equal(w.next, 'Calendar unavailable');
  assert.equal(w.eventsLong, '');
  assert.equal(w.cardEvents, '');
  assert.equal(w.lab, '');
  assert.equal(w.labCount, '');
});

test('widget: without the font it still works, with rough widths', () => {
  assert.equal(buildG2Widget(mkModules(), { now: NOW, zone: Z }).summary, 'On now till 09:45, 1 more');
});

test('layout.json is generated from LAYOUT, in whole 28 px lines', () => {
  assert.deepEqual(layout, widgetLayout());
  for (const v of Object.values(layout)) for (const c of v.textObject) assert.equal(c.height % LINE_PX, 0, c.containerName);
});

test('manifest: endpoint, interval and bindings for every layout container', () => {
  const m = widgetManifest('http://192.168.1.10:3000/api/g2/widget');
  assert.equal(m.layout, 'layout.json');
  assert.equal(m.data.endpoint, 'http://192.168.1.10:3000/api/g2/widget');
  assert.equal(m.data.request.url, m.data.endpoint);
  assert.ok(Number.isInteger(m.data.interval) && m.data.interval >= 60);
  assert.equal(m.interval.seconds, m.data.interval);
  for (const f of FIELDS) {
    assert.equal(m.data.responseMap[f], `$.${f}`);
    assert.deepEqual(m.bindings[f], { from: `data.${f}` });
    if (!IMAGE_FIELDS.includes(f)) assert.ok(bytes(m.defaultData.response[f]) <= 32, `default ${f} exceeds 32 bytes`);
  }
  for (const view of ['card', 'expanded']) {
    for (const c of [...layout[view].textObject, ...layout[view].imageObject]) assert.ok(m.bindings[c.containerName], `${view}/${c.containerName} has no binding`);
  }
  // sample images must decode, or Even Hub treats the widget as invalid
  for (const f of IMAGE_FIELDS) assert.equal(Buffer.from(m.defaultData.response[f], 'base64').subarray(1, 4).toString(), 'PNG', f);
});

test('layout: both views valid and within their canvas', () => {
  for (const [view, width] of [['card', 352], ['expanded', 576]]) {
    const v = layout[view];
    assert.equal(v.containerTotalNum, v.textObject.length + v.imageObject.length, view);
    assert.ok(v.textObject.length <= 8, view);
    assert.ok(v.imageObject.length <= 4, view);
    for (const c of v.imageObject) {
      assert.ok(c.width >= 20 && c.width <= 100 && c.height >= 20 && c.height <= 100, `${view}/${c.containerName} size`);
      assert.ok(c.xPosition + c.width <= width && c.yPosition + c.height <= 288, `${view}/${c.containerName} out of bounds`);
    }
    const all = [...v.textObject, ...v.imageObject];
    assert.equal(new Set(all.map((c) => c.containerID)).size, all.length, `${view}: duplicate IDs across text and images`);
    assert.equal(new Set(all.map((c) => c.containerName)).size, all.length, `${view}: duplicate names across text and images`);
    const ids = new Set(v.textObject.map((c) => c.containerID));
    const names = new Set(v.textObject.map((c) => c.containerName));
    assert.equal(ids.size, v.textObject.length, `${view}: duplicate IDs`);
    assert.equal(names.size, v.textObject.length, `${view}: duplicate names`);
    for (const c of v.textObject) {
      assert.ok(c.xPosition + c.width <= width && c.yPosition + c.height <= 288, `${view}/${c.containerName} out of bounds`);
    }
    // Even Hub refuses an upload unless zOrderIndex is set on all containers or on none,
    const z = v.textObject.filter((c) => c.zOrderIndex != null).length;
    assert.ok(z === 0 || z === v.textObject.length, `${view}: zOrderIndex on ${z} of ${v.textObject.length} containers`);
    // ...and each one different on the same page.
    assert.equal(new Set(v.textObject.map((c) => c.zOrderIndex)).size, z || 1, `${view}: duplicate zOrderIndex`);
  }
});

test('widget: tomorrow shows once today is done, in the time column, label kept', () => {
  const m = mkModules();
  m.calendar.tomorrow = { ...m.calendar.tomorrow, title: 'Annual dentist appointment downtown with parking' };
  assert.ok(!build(m).ends.includes('tomorrow'), 'not while meetings are left today');
  const w = build(m, { now: at('2026-12-15T16:00:00Z') });
  assert.equal(w.times, 'all day\n09:00');
  assert.equal(w.eventsLong, 'Birthday\nAnnual dentist appointment downtown...');
  assert.equal(w.ends, '\ntomorrow');
  // the card says the day is done, with tomorrow's first beside the check
  assert.equal(w.next, 'Done for today');
  assert.equal(w.nextTime, 'next tomorrow');
  assert.ok(w.nextAfter.startsWith('09:00 Annual'), w.nextAfter);
  assert.equal(w.cardEvents, 'Birthday');
});

test('widget: titles are trimmed so the column stays straight', () => {
  const m = mkModules();
  m.calendar.events[1] = ev('  LocalStack |  End Of Year Party ', '09:30', '09:45');
  const w = build(m);
  assert.equal(w.eventsLong.split('\n')[1], 'LocalStack | End Of Year Party');
  assert.equal(w.next, 'LocalStack | End Of...');
});

test('widget: a single long word is still cut to fit', () => {
  const m = mkModules();
  m.calendar.events[1] = ev('Supercalifragilisticexpialidocious-planning-session', '09:30', '09:45');
  const t = build(m).next;
  assert.ok(t.endsWith('...') && font.width(t) <= LAYOUT.card.next[2], t);
});

test('widget: the time column fits "all day" with a gap before the titles', () => {
  for (const [times, titles] of [[LAYOUT.card.cardTimes, LAYOUT.card.cardEvents], [LAYOUT.expanded.times, LAYOUT.expanded.eventsLong]]) {
    const [tx, , tw] = times;
    assert.ok(font.width('all day') <= tw, 'all day fits');
    assert.ok(titles[0] - (tx + font.width('all day')) >= 12, 'gap after all day');
    assert.ok(titles[0] - (tx + font.width('00:00')) <= 24, 'no wide gap after a time');
  }
});

test('widget card: the ring and three lines follow the next meeting', () => {
  const m = mkModules();
  // in Standup (09:30 to 09:45) at 09:40
  let w = build(m);
  assert.deepEqual([w.next, w.nextTime, w.nextAfter], ['Standup', 'till 09:45', 'then 14:00 Design...']);
  assert.equal(w.ring, png(ringSvg({ kind: 'meeting', frac: 10 / 15, label: '5m' })));
  assert.equal(w.cardTimes, 'all day', 'Design review is named beside the ring, not repeated');
  // 23 minutes before Design review: the countdown, and it is the last one
  w = build(m, { now: at('2026-12-15T13:37:00Z') });
  assert.deepEqual([w.next, w.nextTime, w.nextAfter], ['Design review with the...', '14:00 to 15:00', 'last one today']);
  assert.equal(w.ring, png(ringSvg({ kind: 'countdown', frac: 23 / 60, label: '23m' })));
  // over an hour off: the start time in a dim ring
  w = build(m, { now: at('2026-12-15T10:00:00Z') });
  assert.equal(w.ring, png(ringSvg({ kind: 'later', label: '14:00' })));
  // a long meeting shows hours left
  m.calendar.events = [ev('Offsite', '09:00', '11:00')];
  assert.equal(build(m).ring, png(ringSvg({ kind: 'meeting', frac: 40 / 120, label: '1h20' })));
});

test('widget card: every image is a PNG of its container size', () => {
  const w = build(mkModules());
  for (const [name, [, , width, height]] of Object.entries(IMAGES.card)) {
    const b = Buffer.from(w[name], 'base64');
    assert.equal(b.subarray(1, 4).toString(), 'PNG', name);
    assert.deepEqual([b.readUInt32BE(16), b.readUInt32BE(20)], [width, height], name);
  }
});

// Tasks from the Air: one row at the bottom of the list in both views, labelled "tasks".
const task = (title) => ({ id: 'abc123', title, notes: null, due: null, createdAt: 1, doneAt: null });
const withTasks = (m, t) => ({ ...m, tasks: { open: 0, overdue: [], dueToday: [], fetchedAt: NOW, stale: false, ...t } });

test('widget tasks: count on the card, most urgent title in the expanded view', () => {
  const w = build(withTasks(mkModules(), { open: 3, overdue: [task('Renew passport')], dueToday: [task('Call mum')] }));
  assert.equal(w.cardTimes.split('\n').at(-1), 'tasks');
  assert.equal(w.cardEvents.split('\n').at(-1), '3 open, 1 overdue, 1 today');
  assert.equal(w.times.split('\n').at(-1), 'tasks');
  assert.equal(w.eventsLong.split('\n').at(-1), 'Renew passport');
  assert.equal(w.ends.split('\n').at(-1), '3 open');
});

test('widget tasks: nothing due shows the count only; none open shows no row', () => {
  const w = build(withTasks(mkModules(), { open: 2 }));
  assert.equal(w.cardEvents.split('\n').at(-1), '2 open');
  assert.equal(w.eventsLong.split('\n').at(-1), '2 open');
  assert.equal(w.ends.split('\n').at(-1), '');
  const none = build(withTasks(mkModules(), { open: 0 }));
  assert.ok(!none.cardTimes.split('\n').includes('tasks'));
  assert.ok(!none.times.split('\n').includes('tasks'));
  assert.deepEqual(build(mkModules()).times, none.times);
});

test('widget tasks: the row takes a slot from a busy day, never pushed off', () => {
  const m = mkModules();
  m.calendar.events = Array.from({ length: 9 }, (_, i) => ev(`Meeting ${i}`, `1${i}:00`, `1${i}:30`));
  const w = build(withTasks(m, { open: 1 }));
  const card = w.cardTimes.split('\n');
  const exp = w.times.split('\n');
  assert.equal(card.length, CARD_ROWS);
  assert.equal(exp.length, AGENDA_ROWS);
  assert.equal(card.at(-1), 'tasks');
  assert.equal(exp.at(-1), 'tasks');
  assert.match(w.cardEvents.split('\n').at(-2), /^\+\d+ more today$/);
  assert.match(w.eventsLong.split('\n').at(-2), /^\+\d+ more today$/);
});

test('widget tasks: stale list is marked, titles are ASCII and fit', () => {
  const long = 'Café — sort out the renewal paperwork for the passport office before the trip';
  const w = build(withTasks(mkModules(), { open: 1, overdue: [task(long)], stale: true }));
  assert.equal(w.cardEvents.split('\n').at(-1), '1 open, 1 overdue (old)');
  assert.equal(w.ends.split('\n').at(-1), 'old');
  const t = w.eventsLong.split('\n').at(-1);
  assert.ok(/^[\x20-\x7e]+$/.test(t), t);
  assert.ok(font.width(t) <= LAYOUT.expanded.eventsLong[2], t);
  assert.ok(t.startsWith('Cafe'));
});
