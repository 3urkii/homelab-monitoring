const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { buildDay, dayKey, DaySync, startDaySync } = require('../lib/hermes_day.js');
const calendarModule = require('../lib/modules/calendar.js');

const ev = (o = {}) => ({
  title: 'Dentist', location: 'Main St', url: null, allDay: false, start: 1, end: 2, date: undefined, endDate: undefined,
  busy: true, calendar: 'Work', color: 'cyan', uid: 'u1', secret: 'x', ...o,
});
const opts = { zone: 'Europe/London', briefs: {}, calendarUpdatedAt: 5, now: 100 };

test('buildDay whitelists event fields and briefs', () => {
  const day = buildDay({ events: [ev()], failed: ['Bad'] }, {
    ...opts, briefs: { weather: { t: 1 }, oura: { error: 'unavailable' }, monitoring: { a: 1 }, tasks: { b: 2 } },
  });
  assert.deepStrictEqual(Object.keys(day.events[0]).sort(),
    ['allDay', 'busy', 'calendar', 'date', 'end', 'endDate', 'location', 'start', 'title', 'url']);
  assert.strictEqual(day.events[0].busy, true);
  assert.deepStrictEqual(day.failedCalendars, ['Bad']);
  assert.deepStrictEqual(Object.keys(day.brief).sort(), ['oura', 'weather']);
  assert.strictEqual(day.version, 1);
  assert.strictEqual(day.calendarUpdatedAt, 5);
  assert.strictEqual(day.windowStart, null);
  const w = buildDay({ events: [] }, { ...opts, windowStart: 10, windowEnd: 20 });
  assert.deepStrictEqual([w.windowStart, w.windowEnd], [10, 20]);
});

test('dayKey ignores generatedAt but not content', () => {
  const a = buildDay({ events: [ev()] }, opts);
  const b = buildDay({ events: [ev()] }, { ...opts, now: 999 });
  const c = buildDay({ events: [ev({ title: 'Other' })] }, opts);
  assert.strictEqual(dayKey(a), dayKey(b));
  assert.notStrictEqual(dayKey(a), dayKey(c));
});

function harness(t, extra = {}) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const sent = [];
  const logs = [];
  const st = { day: buildDay({ events: [ev()] }, opts), release: null, fail: false };
  const sync = new DaySync({
    collect: async () => st.day,
    send: (json) => {
      sent.push(json);
      if (st.fail) return Promise.reject(new Error('ssh exit 255'));
      return st.release ? new Promise((r) => { st.release.push(r); }) : Promise.resolve();
    },
    now: () => Date.now(),
    log: (m) => logs.push(m),
    host: 'air.example',
    ...extra,
  });
  return { sync, sent, logs, st };
}
const flush = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };

test('DaySync debounces trigger calls into one collect and send', async (t) => {
  let collects = 0;
  const { sync, sent } = harness(t, { collect: async () => { collects++; return buildDay({ events: [ev()] }, opts); } });
  for (let i = 0; i < 5; i++) { sync.trigger(); t.mock.timers.tick(200); }
  t.mock.timers.tick(1799); // 1999 ms after the last trigger
  await flush();
  assert.strictEqual(collects, 0);
  assert.strictEqual(sent.length, 0);
  t.mock.timers.tick(1);
  await flush();
  assert.strictEqual(collects, 1);
  assert.strictEqual(sent.length, 1);
  sync.stop();
});

test('DaySync sends exactly one more after a pending request', async (t) => {
  let n = 0;
  const { sync, sent, st } = harness(t, { collect: async () => buildDay({ events: [ev({ title: `T${++n}` })] }, opts) });
  st.release = [];
  const first = sync.tick();
  await flush();
  assert.strictEqual(sent.length, 1);
  sync.trigger(); t.mock.timers.tick(2000);
  sync.tick(); sync.tick();
  await flush();
  assert.strictEqual(sent.length, 1);
  st.release.shift()();
  await flush();
  assert.strictEqual(sent.length, 2);
  st.release.shift()();
  await first;
  await flush();
  assert.strictEqual(sent.length, 2);
  assert.strictEqual(n, 2);
  sync.stop();
});

test('DaySync tick skips unchanged key until the heartbeat is due', async (t) => {
  const { sync, sent } = harness(t, { heartbeatMs: 60_000 });
  await sync.tick();
  await sync.tick();
  assert.strictEqual(sent.length, 1);
  t.mock.timers.tick(60_000);
  await sync.tick();
  assert.strictEqual(sent.length, 2);
  sync.stop();
});

test('DaySync heartbeat is not delayed by a slow send', async (t) => {
  const { sync, sent, st } = harness(t, { heartbeatMs: 30 * 60_000 });
  st.release = [];
  const p = sync.tick();
  await flush();
  t.mock.timers.tick(40_000); // send takes 40 s
  st.release.shift()();
  await p;
  assert.strictEqual(sent.length, 1);
  t.mock.timers.tick(30 * 60_000 - 40_000); // 30 min after the send started
  st.release = null;
  await sync.tick();
  assert.strictEqual(sent.length, 2);
  sync.stop();
});

test('DaySync never logs a collect error message', async (t) => {
  const { sync, sent, logs } = harness(t, { collect: async () => { throw new Error('Dentist at Main St'); } });
  await sync.tick();
  assert.strictEqual(sent.length, 0);
  assert.deepStrictEqual(logs, ['[hermes] building the day failed']);
  sync.stop();
});

test('DaySync logs a failure once without content, then retries', async (t) => {
  const { sync, sent, logs, st } = harness(t);
  st.fail = true;
  await sync.tick();
  await sync.tick();
  assert.strictEqual(sent.length, 2);
  assert.strictEqual(logs.length, 1);
  assert.match(logs[0], /^\[hermes\] send to air\.example failed: ssh exit 255$/);
  assert.ok(!logs[0].includes('Dentist'));
  st.fail = false;
  sync.trigger(); t.mock.timers.tick(2000);
  await flush();
  assert.strictEqual(sent.length, 3);
  assert.match(logs[1], /sent day \(1 events\)/);
  sync.stop();
});

test('calendar module publishes services.calendar without hidden calendars', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hday-'));
  const exp = path.join(dir, 'events.json');
  const now = Date.now();
  fs.writeFileSync(exp, JSON.stringify({
    calendars: [{ name: 'Work' }, { name: 'Secret' }],
    events: [
      { title: 'a', start: now, end: now + 1000, calendar: 'Work' },
      { title: 'b', start: now, end: now + 1000, calendar: 'Secret' },
    ],
  }));
  fs.writeFileSync(path.join(dir, 'calendar-hidden.json'), JSON.stringify(['Secret']));
  const services = {};
  const app = { get() {}, put() {}, post() {}, delete() {}, use() {} };
  calendarModule.setup({ app, config: { calendar: { macExport: { path: exp } } }, rootDir: dir, dataDir: dir, services });
  assert.strictEqual(services.calendar.exportPath, exp);
  const { events } = await services.calendar.events(now - 1000, now + 5000);
  assert.deepStrictEqual(events.map((e) => e.calendar), ['Work']);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('startDaySync sends once at start and stops cleanly', async () => {
  const sent = [];
  const logs = [];
  const sync = startDaySync({
    config: { hermes: { pushMinutes: 5 } },
    instances: [{ id: 'weather', brief: async () => ({ t: 1 }) }, { id: 'oura', brief: async () => { throw new Error('secret text'); } }],
    services: {},
    link: { sendDay: async (j) => { sent.push(j); } },
    log: (m) => logs.push(m),
  });
  await new Promise((r) => setTimeout(r, 2200));
  sync.stop();
  assert.strictEqual(sent.length, 1);
  const day = JSON.parse(sent[0]);
  assert.deepStrictEqual(day.brief, { weather: { t: 1 }, oura: { error: 'unavailable' } });
  const span = (day.windowEnd - day.windowStart) / 86_400_000;
  assert.ok(span > 15.9 && span < 16.1, 'window is yesterday .. day+14 (16 days)');
  assert.ok(day.windowStart < day.generatedAt && day.generatedAt < day.windowEnd);
  assert.ok(logs.some((l) => /no calendar/.test(l)));
});
