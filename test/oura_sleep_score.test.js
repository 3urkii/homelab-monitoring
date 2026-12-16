const test = require('node:test');
const assert = require('node:assert/strict');
const { sleepScore, countWakeBouts, WEIGHTS } = require('../lib/oura_sleep_score.js');

// Synthetic hypnograms only (1 deep, 2 light, 3 rem, 4 wake; 30 s epochs).
const rep = (code, n) => Array(n).fill(code);

test('weights are Oura\'s and sum to 1', () => {
  assert.deepEqual(WEIGHTS, {
    total_sleep: 0.35, efficiency: 0.10, restfulness: 0.15, rem_sleep: 0.10,
    deep_sleep: 0.10, latency: 0.10, timing: 0.10,
  });
  assert.equal(Math.round(Object.values(WEIGHTS).reduce((a, b) => a + b, 0) * 1000), 1000);
});

test('countWakeBouts counts wake runs of >= 1 min inside the sleep span', () => {
  // leading/trailing wake excluded; inside: 1 epoch (30 s, no), 2 epochs (yes), 3 epochs (yes)
  const st = [4, 4, 2, 4, 2, 4, 4, 2, 4, 4, 4, 2, 4, 4];
  assert.equal(countWakeBouts(st, 30), 2);
  assert.equal(countWakeBouts(st, 60), 3);
  assert.equal(countWakeBouts([4, 4], 30), 0);
});

test('sleepScore composes contributors from the hypnogram', () => {
  // 15 min latency, 8 h asleep (deep 90, light 290, rem 100 min), 4 inside wake bouts of 1 min.
  const stages = [
    ...rep(4, 30), ...rep(1, 90), 4, 4, ...rep(1, 90), 4, 4, ...rep(2, 290), 4, 4,
    ...rep(3, 200), 4, 4, ...rep(2, 290),
  ];
  const mid = Date.UTC(2027, 0, 2, 9, 30) / 1000; // 04:30 at UTC-5
  const t0Unix = mid - (stages.length * 30) / 2;
  const s = sleepScore({ stages, epochS: 30, t0Unix }, -5);
  const c = Object.fromEntries(s.contributors.map((x) => [x.key, x.score]));
  assert.deepEqual(c, {
    total_sleep: 86, efficiency: 100, restfulness: 89, rem_sleep: 81,
    deep_sleep: 89, latency: 99, timing: 100,
  });
  assert.equal(s.score, 90);
  assert.equal(s.inputs.wakeBouts, 4);
  assert.equal(s.inputs.latencyMin, 15);
  assert.equal(s.inputs.midpointH, 4.5);
});

test('sleepScore timing follows the local clock', () => {
  const stages = [...rep(4, 2), ...rep(2, 900), ...rep(4, 2)];
  const mid = Date.UTC(2027, 0, 2, 9, 30) / 1000;
  const t0Unix = mid - (stages.length * 30) / 2;
  const timing = (tz) => sleepScore({ stages, epochS: 30, t0Unix }, tz).contributors.find((x) => x.key === 'timing').score;
  assert.equal(timing(-5), 100);   // 04:30
  assert.equal(timing(-2), 38);    // 07:30, clamped at the last knot
  assert.equal(sleepScore({ stages, epochS: 30, t0Unix }, 1).inputs.midpointH, 10.5);
});

test('sleepScore is null without sleep or a start time', () => {
  assert.equal(sleepScore({ stages: rep(4, 10), epochS: 30, t0Unix: 0 }, 0), null);
  assert.equal(sleepScore({ stages: [], epochS: 30, t0Unix: 0 }, 0), null);
  assert.equal(sleepScore({ stages: rep(2, 10), epochS: 30, t0Unix: null }, 0), null);
});
