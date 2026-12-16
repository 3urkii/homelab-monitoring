const test = require('node:test');
const assert = require('node:assert/strict');
const { readiness, WEIGHTS } = require('../lib/oura_readiness.js');

// Synthetic history only. One night per day ending on `last`, steady values unless overridden.
function ymdMinus(ymd, n) {
  const d = new Date(`${ymd}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - n);
  return d.toISOString().slice(0, 10);
}
function history(count, last = '2027-03-01', over = {}) {
  const nights = [];
  const activity = {};
  for (let i = count - 1; i >= 0; i--) {
    const ymd = ymdMinus(last, i);
    nights.push({
      ymd, sleepScore: 80, totalH: 7.5, bedH: -0.5, wakeH: 7.5, hrv: 70, lowHr: 50, skinTemp: 36.0,
      lowestToEndH: 6, ...(over[ymd] || {}),
    });
    activity[ymdMinus(ymd, 1)] = 300;
  }
  return { nights, activity };
}
const part = (r, key) => r.contributors.find((c) => c.key === key);

test('weights are Oura\'s readiness weights (temperature is a penalty, not a weight)', () => {
  assert.deepEqual(WEIGHTS, {
    previous_night: 0.15, sleep_balance: 0.15, sleep_regularity: 0.10, hrv_balance: 0.15,
    resting_heart_rate: 0.15, recovery_index: 0.10, previous_day_activity: 0.10, activity_balance: 0.10,
  });
});

test('parts wait for enough history', () => {
  const short = history(4);
  const r = readiness(short.nights, short.activity, '2027-03-01');
  assert.ok(r.missing.includes('hrv_balance'));          // needs 10 nights
  assert.ok(r.missing.includes('resting_heart_rate'));   // needs 5 nights
  assert.ok(r.missing.includes('activity_balance'));     // needs 10 days
  assert.ok(r.missing.includes('previous_day_activity'));
  assert.equal(r.temperature, null);                     // needs 5 prior nights
  assert.ok(part(r, 'previous_night'));
  assert.ok(part(r, 'sleep_balance'));
  const full = history(40);
  const f = readiness(full.nights, full.activity, '2027-03-01');
  assert.deepEqual(f.missing, []);
  assert.equal(f.contributors.length, 8);
});

test('score is the weighted mean of the available parts', () => {
  const h = history(4);
  const r = readiness(h.nights, h.activity, '2027-03-01');
  const num = r.contributors.reduce((a, c) => a + c.weight * c.score, 0);
  const den = r.contributors.reduce((a, c) => a + c.weight, 0);
  assert.ok(Math.abs(r.score - num / den) <= 1);
});

test('null when under half the weight is available or the night is unknown', () => {
  const h = history(2);
  h.nights.forEach((n) => { n.sleepScore = null; n.lowestToEndH = null; });
  assert.equal(readiness(h.nights, h.activity, '2027-03-01'), null);
  assert.equal(readiness(h.nights, h.activity, '2026-01-01'), null);
});

test('resting HR and HRV move against their own baselines', () => {
  const base = history(40);
  const low = history(40, '2027-03-01', { '2027-03-01': { lowHr: 46 } });
  const high = history(40, '2027-03-01', { '2027-03-01': { lowHr: 55 } });
  const rhr = (h) => part(readiness(h.nights, h.activity, '2027-03-01'), 'resting_heart_rate').score;
  assert.ok(rhr(low) > rhr(base));
  assert.ok(rhr(high) < rhr(base));
  const over = {};
  for (let i = 0; i < 7; i++) over[ymdMinus('2027-03-01', i)] = { hrv: 85 };
  const up = history(40, '2027-03-01', over);
  const hrv = (h) => part(readiness(h.nights, h.activity, '2027-03-01'), 'hrv_balance').score;
  assert.ok(hrv(up) > hrv(base));
});

test('a warm night costs points through the temperature penalty', () => {
  const base = history(40);
  const fever = history(40, '2027-03-01', { '2027-03-01': { skinTemp: 37.5 } });
  const b = readiness(base.nights, base.activity, '2027-03-01');
  const f = readiness(fever.nights, fever.activity, '2027-03-01');
  assert.equal(b.temperature.penalty, 0);
  assert.ok(Math.abs(f.temperature.deviation - 1.5) < 1e-9);
  assert.ok(f.temperature.penalty > 20);
  assert.ok(f.score < b.score - 20);
});

test('history windows are calendar days, so gaps age out', () => {
  const h = history(40);
  // only the last 3 nights inside the 7-day sleep balance window are short
  const recent = history(40, '2027-03-01', Object.fromEntries([0, 1, 2].map((i) => [ymdMinus('2027-03-01', i), { totalH: 5.5 }])));
  const old = history(40, '2027-03-01', Object.fromEntries([10, 11, 12].map((i) => [ymdMinus('2027-03-01', i), { totalH: 5.5 }])));
  const sb = (x) => part(readiness(x.nights, x.activity, '2027-03-01'), 'sleep_balance').score;
  assert.ok(sb(recent) < sb(h));
  assert.equal(sb(old), sb(h));
});
