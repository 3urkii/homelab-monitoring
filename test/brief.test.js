// Daily brief: each module's brief builder, from plain inputs.
const test = require('node:test');
const assert = require('node:assert/strict');
const M = Object.fromEntries(require('../lib/modules/index.js').map((m) => [m.id, m]));

const at = (iso) => Date.parse(iso);
const ev = (title, start, end, extra = {}) => ({ title, start: at(start), end: at(end), allDay: false, location: null, ...extra });

test('calendar: whole day, past included, tomorrow', () => {
  const zone = 'Europe/London';
  const events = [
    ev('Birthday', '2026-12-15T00:00:00Z', '2026-12-16T00:00:00Z', { allDay: true, date: '2026-12-15', endDate: '2026-12-16' }),
    ev('Gym', '2026-12-15T08:00:00Z', '2026-12-15T09:00:00Z'),
    ev('Standup', '2026-12-15T09:30:00Z', '2026-12-15T09:45:00Z', { location: 'Zoom' }),
    ev('Review', '2026-12-15T14:00:00Z', '2026-12-15T15:00:00Z'),
    ev('Dentist', '2026-12-16T09:00:00Z', '2026-12-16T10:00:00Z'),
  ];
  const b = M.calendar.calendarBrief({ events, failed: [] }, { day: '2026-12-15', zone });
  assert.deepEqual(b.allDay.map((e) => e.title), ['Birthday']);
  assert.deepEqual(b.events.map((e) => e.title), ['Gym', 'Standup', 'Review']);
  assert.equal(b.events[1].location, 'Zoom');
  assert.equal(b.events[0].location, null);
  assert.equal(b.tomorrow.title, 'Dentist');
  assert.deepEqual(b.failed, []);
});

test('calendar: failed feeds', () => {
  const b = M.calendar.calendarBrief({ events: [], failed: ['work'], calendars: 1 }, { day: '2026-12-15', zone: 'Europe/London' });
  assert.deepEqual(b.failed, ['work']);
  assert.deepEqual(b.events, []);
  assert.equal(b.tomorrow, null);
});

const night = (ymd, hrv, extra = {}) => ({ ymd, startUnix: 1, endUnix: 2, asleepMin: 430, efficiency: 90, hrv, rhr: 54, ...extra });

test('oura: last night with hrv delta', () => {
  const hrvs = [40, 42, 44, 46, 38, 41, 43, 48];
  const nights = hrvs.map((h, i) => night(`2026-12-${String(8 + i).padStart(2, '0')}`, h));
  const b = M.oura.ouraBrief(nights, '2026-12-15');
  assert.equal(b.fresh, true);
  assert.equal(b.night.ymd, '2026-12-15');
  assert.equal(b.night.hrv, 48);
  assert.equal(b.hrvDelta, 6);
});

test('oura: stale night', () => {
  const b = M.oura.ouraBrief([night('2026-12-12', 40)], '2026-12-15');
  assert.equal(b.fresh, false);
  assert.equal(b.night.ymd, '2026-12-12');
  assert.equal(b.hrvDelta, null);
});

test('oura: no nights', () => {
  const b = M.oura.ouraBrief([], '2026-12-15');
  assert.equal(b.night, null);
  assert.equal(b.hrvDelta, null);
});
