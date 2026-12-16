const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { buildG2Widget, widgetManifest, widgetLayout, FIELDS, AGENDA_ROWS, LAYOUT, LINE_PX } = require('../lib/g2_widget.js');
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
  assert.equal(w.events, 'Birthday\nStandup\nDesign review with the...');
  assert.equal(w.eventsLong.split('\n')[2], 'Design review with the whole team and...');
  assert.equal(w.ends, '\nto 09:45\nto 15:00');
  assert.ok(!/rain|HRV|\dC\b/i.test(Object.values(w).join('\n')), 'no weather or sleep');
  for (const f of ['events', 'eventsLong', 'ends']) assert.equal(w[f].split('\n').length, w.times.split('\n').length, f);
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
  const slack = LAYOUT.card.lab[2] - font.width(w.lab);
  assert.ok(slack >= 0 && slack <= 2 * font.width(' '), `slack ${slack}px`);
  assert.equal(LAYOUT.card.lab[2], LAYOUT.expanded.lab[2], 'one string, so one box width');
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
  const titles = w.events.split('\n');
  assert.equal(titles.length, AGENDA_ROWS);
  assert.equal(titles.at(-1), '+4 more today');
  for (const f of FIELDS) assert.ok(bytes(w[f]) <= 512, `${f} exceeds the 512-byte refresh budget`);
});

test('widget: problems never read as a good day', () => {
  const m = mkModules();
  m.calendar = { allDay: [], events: [], tomorrow: null, failed: ['work'] };
  m.monitoring = { status: 'degraded', up: 3, total: 4, alerts: 2 };
  const w = build(m);
  assert.equal(w.summary, 'work not updating');
  assert.equal(w.lab.trim(), 'Homelab 3/4');
  assert.equal(w.title, '2 alerts firing');
  assert.equal(build({ monitoring: { up: 4, total: 4, alerts: 1 } }).title, '1 alert firing');
  assert.equal(build({ monitoring: { error: 'x' } }).lab.trim(), 'Homelab ?');
});

test('widget: modules that failed or are hidden', () => {
  const w = build({ calendar: { error: 'x' } });
  assert.equal(w.summary, 'Calendar unavailable');
  assert.equal(w.events, '');
  assert.equal(w.lab, '');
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
    assert.ok(bytes(m.defaultData.response[f]) <= 32, `default ${f} exceeds 32 bytes`);
  }
  for (const view of ['card', 'expanded']) {
    for (const c of layout[view].textObject) assert.ok(m.bindings[c.containerName], `${view}/${c.containerName} has no binding`);
  }
});

test('layout: both views valid and within their canvas', () => {
  for (const [view, width] of [['card', 352], ['expanded', 576]]) {
    const v = layout[view];
    assert.equal(v.containerTotalNum, v.textObject.length + v.imageObject.length, view);
    assert.ok(v.textObject.length <= 8, view);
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
  assert.equal(w.events, 'Birthday\nAnnual dentist..., tomorrow');
  assert.ok(font.width(w.events.split('\n')[1]) <= LAYOUT.card.events[2]);
  assert.equal(w.ends, '\ntomorrow');
});

test('widget: titles are trimmed so the column stays straight', () => {
  const m = mkModules();
  m.calendar.events[1] = ev('  LocalStack |  End Of Year Party ', '09:30', '09:45');
  const w = build(m);
  assert.equal(w.eventsLong.split('\n')[1], 'LocalStack | End Of Year Party');
  assert.equal(w.events.split('\n')[1], 'LocalStack | End Of Year...');
});

test('widget: a single long word is still cut to fit', () => {
  const m = mkModules();
  m.calendar.events[1] = ev('Supercalifragilisticexpialidocious-planning-session', '09:30', '09:45');
  const t = build(m).events.split('\n')[1];
  assert.ok(t.endsWith('...') && font.width(t) <= LAYOUT.card.events[2], t);
});

test('widget: the time column fits "all day" with a gap before the titles', () => {
  for (const v of Object.values(LAYOUT)) {
    const [tx, , tw] = v.times;
    const titles = v.events || v.eventsLong;
    assert.ok(font.width('all day') <= tw, 'all day fits');
    assert.ok(titles[0] - (tx + font.width('all day')) >= 12, 'gap after all day');
    assert.ok(titles[0] - (tx + font.width('00:00')) <= 24, 'no wide gap after a time');
  }
});
