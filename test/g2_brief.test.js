// G2 glasses: the daily brief as plugin pages, and the routes that serve it.
const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const { buildG2BriefPages } = require('../lib/g2_brief.js');
const { makeInstance, mountShell } = require('../lib/registry.js');

const at = (iso) => Date.parse(iso);
const ev = (title, s, e) => ({ title, start: at(`2026-12-15T${s}:00Z`), end: at(`2026-12-15T${e}:00Z`), location: null });
const NOW = at('2026-12-15T09:40:00Z');

function mkModules() {
  return {
    weather: { temp: 7, hi: 9, lo: 3, label: 'light rain', unit: 'C', rain: { fromHour: 15, pct: 70 }, hours: [{ h: 9, pct: 10 }], stale: false },
    oura: { night: { ymd: '2026-12-15', startUnix: at('2026-12-14T23:40:00Z') / 1000, endUnix: at('2026-12-15T07:05:00Z') / 1000, asleepMin: 432, efficiency: 88.2, hrv: 45.4, rhr: 52 }, fresh: true, hrvDelta: -3 },
    calendar: {
      allDay: [{ title: 'Birthday' }],
      events: [ev('Gym', '08:00', '09:00'), ev('Standup', '09:30', '09:45'), ev('Café — réview', '14:00', '15:00')],
      tomorrow: { title: 'Dentist', start: at('2026-12-16T09:00:00Z'), end: at('2026-12-16T10:00:00Z'), allDay: false },
      failed: [],
    },
  };
}

test('pages: today (weather, sleep) then the agenda', () => {
  const [today, agenda, ...rest] = buildG2BriefPages(mkModules(), { now: NOW, zone: 'UTC' });
  assert.equal(rest.length, 0);
  assert.equal(today.title, 'Tue 15 Dec');
  assert.equal(today.subtitle, 'Good morning. 2 meetings left, next at 14:00.');
  assert.deepEqual(today.columns, []);
  assert.deepEqual(today.rows, [
    ['Light rain', '7C', 'hi 9C', 'lo 3C'],
    ['rain from 15:00', '70%', '', ''],
    ['', '', '', ''],
    ['Slept 7h 12m', 'HRV 45 -3', 'RHR 52', 'eff 88%'],
    ['23:40 to 07:05', '', '', ''],
  ]);
  assert.equal(agenda.title, 'Agenda');
  assert.equal(agenda.subtitle, '1 done, 2 left');
  assert.deepEqual(agenda.columns, ['EVENT', 'START', 'END', 'WHEN']);
  assert.deepEqual(agenda.rows, [
    ['Birthday', 'all day', '', ''],
    ['Standup', '09:30', '09:45', 'now'],
    ['Cafe - review', '14:00', '15:00', 'in 4h 20m'],
    ['Dentist', '09:00', '10:00', 'tmrw'],
  ]);
});

test('pages: times follow the zone the phone sends', () => {
  const [today, agenda] = buildG2BriefPages(mkModules(), { now: NOW, zone: 'America/New_York' });
  assert.equal(today.subtitle, 'Up late. 2 meetings left, next at 09:00.');
  assert.equal(agenda.rows[1][1], '04:30');
  // an unknown zone falls back to the server's instead of throwing
  assert.doesNotThrow(() => buildG2BriefPages(mkModules(), { now: NOW, zone: 'Not/AZone' }));
});

test('pages: failures and old data are said, not hidden', () => {
  const m = mkModules();
  m.calendar = { allDay: [], events: [], tomorrow: null, failed: ['work'] };
  m.oura = { night: { ymd: '2026-12-11' }, fresh: false, hrvDelta: null };
  m.weather = { ...m.weather, stale: true, rain: null };
  const [today, agenda] = buildG2BriefPages(m, { now: NOW, zone: 'UTC' });
  assert.equal(today.subtitle, 'Good morning. Calendar not updating.');
  assert.deepEqual(today.rows[1], ['dry for now', '', '', 'cached']);
  assert.deepEqual(today.rows.at(-1), ['Last synced night 11 Dec', '', '', '']);
  assert.equal(agenda.subtitle, 'nothing scheduled today | work not updating');
  assert.deepEqual(agenda.rows, []);

  const failed = buildG2BriefPages({ calendar: { error: 'x' }, weather: { error: 'x' }, oura: { error: 'x' } }, { now: NOW, zone: 'UTC' });
  assert.deepEqual(failed[0].rows.map((r) => r[0]), ['Weather unavailable', '', 'Sleep unavailable']);
  assert.equal(failed[1].subtitle, 'calendar unavailable');
});

test('pages: hidden modules leave no trace, a long day is paginated', () => {
  assert.deepEqual(buildG2BriefPages({}, { now: NOW, zone: 'UTC' }).map((p) => p.title), ['Tue 15 Dec']);
  const m = mkModules();
  m.calendar.events = Array.from({ length: 9 }, (_, i) => ev(`Call ${i}`, `1${i}:00`, `1${i}:30`));
  const titles = buildG2BriefPages(m, { now: NOW, zone: 'UTC' }).map((p) => p.title);
  assert.deepEqual(titles, ['Tue 15 Dec', 'Agenda', 'Agenda (cont.)']);
});

async function serve(g2, email) {
  const app = express();
  const cal = makeInstance({ id: 'calendar', title: 'calendar', area: 'me', enabled: () => true, setup: () => ({}) },
    { access: ['me@example.com'], brief: () => mkModules().calendar });
  const lab = makeInstance({ id: 'monitoring', title: 'monitoring', area: 'lab', enabled: () => true, setup: () => ({}) },
    { brief: () => ({ status: 'up', up: 2, total: 2, alerts: 0 }) });
  if (email) app.use((req, _res, next) => { req.headers['cf-access-authenticated-user-email'] = email; next(); });
  mountShell(app, [cal, lab], { g2 });
  const server = app.listen(0);
  await new Promise((r) => server.once('listening', r));
  return { server, url: `http://127.0.0.1:${server.address().port}` };
}

test('route: /api/g2/brief sends CORS only to listed origins', async (t) => {
  const { server, url } = await serve({ briefCorsOrigin: ['app://even'] });
  t.after(() => server.close());
  const ok = await fetch(`${url}/api/g2/brief?day=2026-12-15&tz=UTC`, { headers: { origin: 'app://even' } });
  assert.equal(ok.status, 200);
  assert.equal(ok.headers.get('access-control-allow-origin'), 'app://even');
  const body = await ok.json();
  assert.equal(body.pages[1].title, 'Agenda');
  const other = await fetch(`${url}/api/g2/brief`, { headers: { origin: 'https://evil.example' } });
  assert.equal(other.headers.get('access-control-allow-origin'), null);
});

test('route: no CORS unless configured; access lists still apply', async (t) => {
  const { server, url } = await serve({}, 'stranger@example.com');
  t.after(() => server.close());
  const r = await fetch(`${url}/api/g2/brief`, { headers: { origin: 'app://even' } });
  assert.equal(r.headers.get('access-control-allow-origin'), null);
  const { pages } = await r.json();
  assert.deepEqual(pages.map((p) => p.title).slice(1), [], 'no agenda for a viewer not on the calendar list');
  const w = await (await fetch(`${url}/api/g2/widget`)).json();
  assert.equal(w.eventsLong, '', 'no agenda for a viewer not on the calendar list');
  assert.equal(w.cardEvents, '');
  assert.equal(w.next, '');
  assert.equal(w.lab.trim(), 'Homelab 2/2');
});

test('pages: tasks page lists overdue then due today; none due, no page', () => {
  const m = mkModules();
  m.tasks = { overdue: [{ title: 'Café <b>' }], dueToday: [{ title: 'Call mum' }] };
  const pages = buildG2BriefPages(m, { now: NOW, zone: 'UTC' });
  const last = pages[pages.length - 1];
  assert.equal(last.title, 'Tasks');
  assert.deepEqual(last.columns, ['TASK', 'DUE']);
  assert.deepEqual(last.rows, [['Cafe <b>', 'late'], ['Call mum', 'today']]);
  m.tasks = { overdue: [], dueToday: [] };
  assert.ok(!buildG2BriefPages(m, { now: NOW, zone: 'UTC' }).some((p) => p.title === 'Tasks'));
});
