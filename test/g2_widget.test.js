const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { buildG2Widget, widgetManifest, FIELDS, AGENDA_ROWS, SUMMARY_MAX, EVENT_MAX, EVENT_LONG_MAX } = require('../lib/g2_widget.js');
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

test('widget: meetings and a lab badge, nothing else', () => {
  const w = buildG2Widget(mkModules(), { now: NOW, zone: Z });
  assert.deepEqual(Object.keys(w).sort(), [...FIELDS].sort());
  assert.equal(w.title, 'Good morning');
  assert.equal(w.lab, 'Homelab 4/4');
  assert.equal(w.summary, 'On now till 09:45, 1 more');
  // past events left out, the ongoing one as "now", tomorrow's first at the end
  assert.equal(w.times, 'all day\nnow\n14:00\ntmrw');
  assert.equal(w.events, 'Birthday\nStandup\nDesign review with~\n09:00 Dentist');
  assert.equal(w.eventsLong.split('\n')[2], 'Design review with the whole~');
  assert.equal(w.ends, '\nto 09:45\nto 15:00\n');
  // no weather or sleep on the widget
  assert.ok(!/rain|HRV|\dC\b/i.test(Object.values(w).join('\n')));
  for (const f of ['events', 'eventsLong', 'ends']) assert.equal(w[f].split('\n').length, w.times.split('\n').length, f);
  assert.ok(w.summary.length <= SUMMARY_MAX);
  for (const t of w.events.split('\n')) assert.ok(t.length <= EVENT_MAX, t);
  for (const t of w.eventsLong.split('\n')) assert.ok(t.length <= EVENT_LONG_MAX, t);
});

test('widget: greeting follows the hour in the zone', () => {
  const g = (iso) => buildG2Widget({}, { now: at(iso), zone: Z }).title;
  assert.equal(g('2026-12-15T13:00:00Z'), 'Good afternoon');
  assert.equal(g('2026-12-15T19:00:00Z'), 'Good evening');
  assert.equal(buildG2Widget({}, { now: NOW, zone: 'America/New_York' }).title, 'Up late');
});

test('widget: summary says what is next, or that the day is done', () => {
  const m = mkModules();
  assert.equal(buildG2Widget(m, { now: at('2026-12-15T07:00:00Z'), zone: Z }).summary, '3 left, next in 1h');
  assert.equal(buildG2Widget(m, { now: at('2026-12-15T16:00:00Z'), zone: Z }).summary, 'No more meetings today');
  m.calendar.events = [];
  assert.equal(buildG2Widget(m, { now: NOW, zone: Z }).summary, 'No meetings today');
});

test('widget: a busy day is capped with "+N more"', () => {
  const m = mkModules();
  m.calendar.events = Array.from({ length: 8 }, (_, i) => ev(`Call ${i}`, `1${i}:00`, `1${i}:30`));
  const w = buildG2Widget(m, { now: NOW, zone: Z });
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
  const w = buildG2Widget(m, { now: NOW, zone: Z });
  assert.equal(w.summary, 'work not updating');
  assert.equal(w.lab, 'Homelab 3/4');
  assert.equal(w.title, '2 alerts firing');
  assert.equal(buildG2Widget({ monitoring: { up: 4, total: 4, alerts: 1 } }, { now: NOW, zone: Z }).title, '1 alert firing');
  assert.equal(buildG2Widget({ monitoring: { error: 'x' } }, { now: NOW, zone: Z }).lab, 'Homelab ?');
});

test('widget: modules that failed or are hidden', () => {
  const w = buildG2Widget({ calendar: { error: 'x' } }, { now: NOW, zone: Z });
  assert.equal(w.summary, 'Calendar unavailable');
  assert.equal(w.events, '');
  assert.equal(w.lab, '');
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
