// Estimate of Oura's Sleep Score, computed on whichever hypnogram the /oura page shows.
// Weights and contributor curves were fit (2026-12-16) to the owner's official Oura export,
// 144 nights 2026-07-16..2026-12-08: score = sum(weight * contributor), contributors are
// piecewise-linear in one raw input each, clamped at the end knots.
// Fit quality on Oura's own hypnograms: weights exact; total/efficiency/latency/deep/rem
// within ~0.6; timing ~5 (fit from 2026-09-15 on, before that Oura was still learning the
// chronotype); restfulness ~5-6 (Oura's input isn't in the export; wake bouts are a proxy).
// Held-out score error ~1, max 4. On oura-stager / open_health staging the error is
// unknown: staging can't be checked against Oura for this ring.

const WEIGHTS = {
  total_sleep: 0.35, efficiency: 0.10, restfulness: 0.15, rem_sleep: 0.10,
  deep_sleep: 0.10, latency: 0.10, timing: 0.10,
};

const CURVES = {
  // total sleep, hours
  total_sleep: { knots: [4.5, 5.5, 6, 6.5, 7, 7.5, 8, 8.5, 9, 9.5], values: [36.4, 50.8, 57.4, 64.5, 71.5, 78.4, 85.6, 92.3, 98.5, 100] },
  // asleep / staged time, %
  efficiency: { knots: [65, 70, 75, 80, 85, 88, 90, 92, 95], values: [35.8, 48.7, 60, 71.8, 83.4, 90.4, 94.7, 97.1, 100] },
  // wake bouts >= 1 min between first and last sleep epoch
  restfulness: { knots: [2, 4, 6, 8, 10, 13, 17, 25], values: [88.5, 88.5, 81.1, 80.8, 79.2, 76.1, 72.7, 65.4] },
  // rem, minutes
  rem_sleep: { knots: [50, 60, 70, 80, 90, 100, 110, 120, 135, 155], values: [40.7, 48.5, 56.6, 64.8, 73, 80.8, 89.8, 96, 97.7, 100] },
  // deep, minutes
  deep_sleep: { knots: [50, 60, 70, 80, 90, 100, 120, 140, 165], values: [47.5, 58.3, 68.4, 77.6, 88.6, 95.7, 97, 99.3, 100] },
  // minutes before the first sleep epoch
  latency: { knots: [0, 5, 10, 15, 20, 25, 30, 40, 50, 60], values: [57.1, 72, 85.5, 98.8, 85.3, 72.2, 58.2, 30.5, 17.6, 11.1] },
  // midpoint of the staged window, local hours after midnight
  timing: { knots: [1.8, 3, 3.5, 4, 4.5, 5, 5.5, 6, 6.5, 7], values: [49.2, 75.3, 88.1, 99.4, 100, 96.8, 77.1, 77.1, 43, 38.1] },
};

function interp(x, { knots, values }) {
  if (x <= knots[0]) return values[0];
  for (let i = 1; i < knots.length; i++) {
    if (x <= knots[i]) {
      const f = (x - knots[i - 1]) / (knots[i] - knots[i - 1]);
      return values[i - 1] + f * (values[i] - values[i - 1]);
    }
  }
  return values[values.length - 1];
}

const isSleep = (c) => c >= 1 && c <= 3;

function countWakeBouts(stages, epochS) {
  const first = stages.findIndex(isSleep);
  if (first < 0) return 0;
  let last = stages.length - 1;
  while (!isSleep(stages[last])) last -= 1;
  const minRun = Math.max(1, Math.ceil(60 / epochS));
  let bouts = 0, run = 0;
  for (let i = first; i <= last + 1; i++) {
    if (i <= last && stages[i] === 4) run += 1;
    else {
      if (run >= minRun) bouts += 1;
      run = 0;
    }
  }
  return bouts;
}

// staging: { stages, epochS, t0Unix } (see pickStaging); tzOffsetH: local UTC offset in hours.
function sleepScore({ stages, epochS, t0Unix }, tzOffsetH) {
  if (!Array.isArray(stages) || !Number.isFinite(t0Unix) || !Number.isFinite(tzOffsetH)) return null;
  let known = 0, deep = 0, rem = 0, asleep = 0;
  for (const c of stages) {
    if (c >= 1 && c <= 4) known += 1;
    if (isSleep(c)) asleep += 1;
    if (c === 1) deep += 1;
    if (c === 3) rem += 1;
  }
  if (!asleep) return null;
  const min = (n) => (n * epochS) / 60;
  let midpointH = (((t0Unix + (stages.length * epochS) / 2) / 3600 + tzOffsetH) % 24 + 24) % 24;
  if (midpointH >= 12) midpointH -= 24;
  const inputs = {
    totalH: min(asleep) / 60,
    efficiencyPct: (100 * asleep) / known,
    wakeBouts: countWakeBouts(stages, epochS),
    remMin: min(rem),
    deepMin: min(deep),
    latencyMin: min(stages.findIndex(isSleep)),
    midpointH,
  };
  const x = {
    total_sleep: inputs.totalH, efficiency: inputs.efficiencyPct, restfulness: inputs.wakeBouts,
    rem_sleep: inputs.remMin, deep_sleep: inputs.deepMin, latency: inputs.latencyMin, timing: inputs.midpointH,
  };
  let score = 0;
  const contributors = Object.keys(WEIGHTS).map((key) => {
    const v = interp(x[key], CURVES[key]);
    score += WEIGHTS[key] * v;
    return { key, score: Math.round(v), weight: WEIGHTS[key] };
  });
  return { score: Math.round(score), contributors, inputs };
}

module.exports = { sleepScore, countWakeBouts, WEIGHTS, CURVES };
