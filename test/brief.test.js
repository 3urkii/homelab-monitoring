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

// Open-Meteo shape: hourly times are location-local "YYYY-MM-DDTHH:00"; utcOffsetS 0 here.
function forecast() {
  const time = [];
  const pct = [];
  for (const d of ['2026-12-15', '2026-12-16']) {
    for (let h = 0; h < 24; h++) {
      time.push(`${d}T${String(h).padStart(2, '0')}:00`);
      pct.push(h >= 15 && h <= 18 && d === '2026-12-15' ? 70 : 10);
    }
  }
  return {
    utcOffsetS: 0,
    current: { temperature_2m: 6.4, apparent_temperature: 3.2, weather_code: 3, is_day: 1 },
    daily: { temperature_2m_max: [9.2], temperature_2m_min: [1.8] },
    hourly: { time, precipitation_probability: pct },
  };
}

test('weather: morning window to 19:00', () => {
  const b = M.weather.weatherBrief(forecast(), at('2026-12-15T08:20:00Z'));
  assert.equal(b.temp, 6);
  assert.equal(b.feels, 3);
  assert.equal(b.hi, 9);
  assert.equal(b.lo, 2);
  assert.equal(b.label, 'overcast');
  assert.equal(b.hours.length, 12);
  assert.equal(b.hours[0].h, 8);
  assert.equal(b.hours.at(-1).h, 19);
  assert.deepEqual(b.rain, { fromHour: 15, pct: 70 });
});

test('weather: evening window crosses midnight', () => {
  const b = M.weather.weatherBrief(forecast(), at('2026-12-15T21:05:00Z'));
  assert.equal(b.hours.length, 12);
  assert.equal(b.hours[0].h, 21);
  assert.equal(b.hours.at(-1).h, 8);
  assert.equal(b.rain, null);
});

test('weather: no hourly block', () => {
  const w = forecast();
  delete w.hourly;
  const b = M.weather.weatherBrief(w, at('2026-12-15T08:20:00Z'));
  assert.deepEqual(b.hours, []);
  assert.equal(b.rain, null);
  assert.equal(M.weather.weatherBrief({}), null);
});
