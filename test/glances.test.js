// Today cards: each module's glance builder, from plain inputs.
const test = require('node:test');
const assert = require('node:assert/strict');
const M = Object.fromEntries(require('../lib/modules/index.js').map((m) => [m.id, m]));
const { requestDay, addDays } = require('../lib/day.js');

// Flatten a line's parts to text, for readable assertions.
const text = (line) => line.map((p) => (typeof p === 'object' ? Object.values(p)[0] : p)).join('');

test('requestDay takes the page\'s date and ignores junk', () => {
  assert.equal(requestDay({ query: { day: '2026-12-15' } }), '2026-12-15');
  assert.match(requestDay({ query: { day: 'yesterday' } }), /^\d{4}-\d{2}-\d{2}$/);
  assert.equal(addDays('2026-03-01', -1), '2026-02-28');
});

test('monitoring: all up, then a machine down and an alert firing', () => {
  const now = Date.parse('2026-12-15T12:00:10Z');
  const state = {
    globalStatus: 'up',
    lastPoll: '2026-12-15T12:00:00.000Z',
    machines: {
      a: { status: 'up', guests: [{ status: 'running' }, { status: 'stopped' }] },
      b: { status: 'up', guests: [] },
    },
  };
  let g = M.monitoring.monitoringGlance(state, [], now);
  assert.equal(g.status, 'up');
  assert.equal(text(g.lines[0]), '2 machines · all up');
  assert.equal(text(g.lines[1]), '1 of 2 guests running');
  assert.equal(g.foot, 'polled 10s ago');
  assert.equal(g.summary, '2 machines up · 1 guests running');

  g = M.monitoring.monitoringGlance(state, [{ machine: 'a', guest: 'plex', metric: 'cpu' }], now);
  assert.equal(g.status, 'degraded');
  assert.equal(text(g.lines[2]), '1 alert firing · plex cpu');

  state.machines.b.status = 'down';
  state.globalStatus = 'degraded';
  g = M.monitoring.monitoringGlance(state, [], now);
  assert.equal(g.status, 'degraded');
  assert.equal(text(g.lines[0]), '1 of 2 machines up · 1 down');
  assert.equal(g.summary, '1 of 2 machines down');
});

test('lights: counts lights on and names active rooms', () => {
  const snap = {
    rooms: [
      { name: 'Kitchen', lights: [{ on: true }, { on: false }] },
      { name: 'Office', lights: [{ on: false }] },
    ],
    unassigned: { lights: [{ on: true }] },
  };
  const g = M.lights.lightsGlance(snap);
  assert.equal(g.status, 'active');
  assert.equal(text(g.lines[0]), '2 of 4 lights on');
  assert.equal(text(g.lines[1]), 'active: kitchen');
  assert.deepEqual(g.hero, { value: '2', label: 'of 4 on' });
  assert.equal(M.lights.lightsGlance(null, false).status, 'down');
});

test('minecraft: a stopped server is not a problem', () => {
  const g = M.minecraft.minecraftGlance([
    { label: 'Vanilla', guestStatus: 'stopped', players: null },
    { label: 'Modded', guestStatus: 'running', players: 2 },
  ]);
  assert.equal(g.status, 'up');
  assert.equal(text(g.lines[0]), 'Vanilla · stopped');
  assert.equal(text(g.lines[1]), 'Modded · 2 online');
  assert.equal(g.summary, '2 playing minecraft');
  assert.equal(M.minecraft.minecraftGlance([{ label: 'V', guestStatus: 'stopped', players: null }]).status, 'idle');
});

test('fitness: today\'s food totals against the protein target, and sets', () => {
  const n = (kcal, prot) => [kcal, prot, ...Array(29).fill(0)];
  const log = {
    profile: { kg: 70 },
    days: {
      '2026-12-15': {
        foods: [{ n: n(400, 20) }, { n: n(250.4, 12.6) }],
        sets: [{ ex: 'Push-up' }, { ex: 'Push-up' }, { ex: 'Squat' }, { ex: 'Row' }],
      },
    },
  };
  const g = M.fitness.fitnessGlance(log, '2026-12-15');
  assert.equal(g.status, 'active');
  assert.equal(text(g.lines[0]), '650 kcal · 33 / 112 g protein');
  assert.equal(text(g.lines[1]), '4 sets · push-up, squat +1');
  assert.deepEqual(g.hero, { value: '650', label: 'kcal · 33 / 112 g protein' });
  const empty = M.fitness.fitnessGlance(log, '2026-12-16');
  assert.equal(empty.status, 'idle');
  assert.equal(empty.hero, undefined);
});

test('oura: last night, and an old sync is flagged', () => {
  const nights = [{ ymd: '2026-12-15', asleepMin: 452, efficiency: 91, hrv: 48, rhr: 52 }];
  const activity = [{ ymd: '2026-12-15', steps: 8421 }];
  let g = M.oura.ouraGlance(nights, activity, '2026-12-15');
  assert.equal(g.status, 'up');
  assert.equal(text(g.lines[0]), '7h 32m asleep · 91% efficient');
  assert.equal(text(g.lines[1]), 'hrv 48 ms · rhr 52');
  assert.equal(text(g.lines[2]), '8,421 steps today');
  assert.deepEqual(g.hero, { value: '7h 32m', label: 'asleep' });
  g = M.oura.ouraGlance(nights, activity, '2026-12-18');
  assert.equal(g.status, 'degraded');
  assert.equal(g.foot, 'last night synced 2026-12-15');
  assert.equal(M.oura.ouraGlance([], [], '2026-12-15').status, 'idle');
});

test('weather, tv, network and camera cards', () => {
  const w = M.weather.weatherGlance({
    label: 'Home',
    current: { temperature_2m: 4.6, apparent_temperature: 1.2, weather_code: 61 },
    daily: { temperature_2m_min: [1], temperature_2m_max: [7], precipitation_probability_max: [80] },
  });
  assert.equal(text(w.lines[0]), '5° light rain · feels 1°');
  assert.equal(text(w.lines[1]), 'today 1° – 7° · 80% rain');
  assert.equal(w.action, 'weather');
  assert.deepEqual(w.hero, { value: '5°', label: 'light rain' });

  const tv = M.tv.tvGlance({ connected: true, power: { on: true }, volume: { level: 0.25, muted: false }, shortcuts: [{ label: 'plex', active: true }] });
  assert.equal(tv.status, 'active');
  assert.equal(text(tv.lines[0]), 'on · plex');
  assert.equal(text(tv.lines[1]), 'volume 25');
  assert.deepEqual(tv.hero, { value: 'on', label: 'plex' });
  assert.equal(M.tv.tvGlance({ connected: false }).status, 'down');

  const net = M.network.networkGlance({ url: 'https://unifi', label: 'unifi controller', gateway: '10.0.0.1' });
  assert.equal(text(net.lines[0]), 'unifi controller');
  assert.equal(text(net.lines[1]), 'gateway · 10.0.0.1');

  const cam = M.camera.cameraGlance({ label: 'hall', running: true, viewers: 2 });
  assert.equal(cam.status, 'active');
  assert.equal(text(cam.lines[1]), '2 watching');
});
