// Estimate of Oura's Readiness Score from our own nights and activity.
// Fit (2026-12-16) to the owner's official Oura export, 145 days 2026-07-16..2026-12-08.
// Score = weighted mean of the available contributors (Oura renormalizes over what it has),
// minus a body-temperature penalty: temperature is not weighted, it costs ~0.32 points per
// point its contributor falls below 81. Each contributor is piecewise-linear in one input,
// clamped at the end knots. Held-out error on Oura's own inputs (non-fever days): MAE ~2.6,
// max 7; fever days under-penalized (3 examples). Weakest parts: recovery index and both
// activity parts. Baselines come only from our nights: open_health HRV reads ~10 ms higher and
// lowest HR ~2 bpm lower than Oura, so Oura history can't seed them. Activity inputs are ratios
// to our own averages because open_health active kcal runs ~1.5x Oura's.

const WEIGHTS = {
  previous_night: 0.15, sleep_balance: 0.15, sleep_regularity: 0.10, hrv_balance: 0.15,
  resting_heart_rate: 0.15, recovery_index: 0.10, previous_day_activity: 0.10, activity_balance: 0.10,
};

const CURVES = {
  // Sleep Score of the night
  previous_night: { knots: [39, 74, 79, 81, 83, 85, 87, 90, 95], values: [0, 59.8, 75.2, 79.9, 84.4, 89.7, 95.1, 99.9, 100] },
  // mean total sleep (h), last 7 nights
  sleep_balance: { knots: [6.82, 7.188, 7.323, 7.422, 7.577, 7.741, 7.851, 7.96, 8.353], values: [68.3, 74.4, 77.4, 84, 84, 86.6, 91.7, 92.7, 92.7] },
  // sd of bedtime + sd of wake time (h), last 14 nights
  sleep_regularity: { knots: [1.348, 1.753, 1.836, 2.063, 2.251, 2.385, 2.487, 2.629, 2.95], values: [89.3, 83.4, 83.4, 82, 79.2, 79.2, 79.2, 77.1, 70.8] },
  // mean HRV last 7 nights / mean HRV last 90 nights
  hrv_balance: { knots: [0.868, 0.896, 0.929, 0.976, 0.994, 1.011, 1.035, 1.078, 1.136], values: [64.1, 68.6, 74.3, 83.5, 85.6, 86.2, 87.4, 89.6, 92.9] },
  // lowest HR minus mean lowest HR of the last 90 nights (bpm)
  resting_heart_rate: { knots: [-5.581, -2.067, -1.155, -0.396, 0.055, 0.419, 1.326, 2.459, 9.92], values: [98.9, 98.9, 98.9, 94.6, 94.5, 86.4, 80, 70.2, 4.7] },
  // hours from the lowest 5-min HR to the end of the night
  recovery_index: { knots: [0.75, 2.562, 3.312, 6.146, 7.625, 8.156, 8.688, 9.052, 10.25], values: [49.7, 56.8, 61.4, 77.6, 92.2, 94.9, 94.9, 94.9, 94.9] },
  // previous day's active kcal / mean active kcal of the last 30 days
  previous_day_activity: { knots: [0.15, 0.469, 0.698, 0.829, 0.968, 1.155, 1.431, 1.811, 3.397], values: [92.6, 86.2, 82.8, 82.8, 78.3, 76.8, 75.6, 71.2, 42.8] },
  // mean active kcal last 7 days / last 60 days
  activity_balance: { knots: [0.078, 0.312, 0.767, 0.926, 1.061, 1.252, 1.341, 1.499, 2.141], values: [96.9, 93.3, 86.4, 85.3, 82.6, 70.5, 70.1, 59.2, 39.7] },
};
// skin temperature minus mean of the previous 90 nights (C)
const TEMPERATURE = { knots: [-0.56, -0.189, -0.108, -0.07, -0.036, -0.01, 0.03, 0.06, 0.08, 0.14, 0.23, 1.68], values: [86.1, 98.8, 100, 100, 100, 100, 100, 100, 98.9, 94.1, 85.2, 0] };
const TEMP_PENALTY = { threshold: 81, perPoint: 0.3154 };

function interp(x, { knots, values }) {
  if (x <= knots[0]) return values[0];
  for (let i = 1; i < knots.length; i++) {
    if (x <= knots[i]) return values[i - 1] + ((x - knots[i - 1]) / (knots[i] - knots[i - 1])) * (values[i] - values[i - 1]);
  }
  return values[values.length - 1];
}

function shiftYmd(ymd, days) {
  const d = new Date(`${ymd}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

const fin = (v) => typeof v === 'number' && Number.isFinite(v);
const avg = (v, min = 1) => (v.length >= min ? v.reduce((a, b) => a + b, 0) / v.length : null);
const sd = (v, min = 3) => {
  if (v.length < min) return null;
  const m = avg(v);
  return Math.sqrt(v.reduce((a, b) => a + (b - m) ** 2, 0) / v.length);
};

// nights: [{ ymd, sleepScore, totalH, bedH, wakeH, hrv, lowHr, skinTemp, lowestToEndH }]
//   (bedH/wakeH: local hours relative to midnight; ymd: wake date)
// activity: { ymd: activeKcal }
// Returns null when under half the weight has enough history, or the night is unknown.
function readiness(nights, activity, ymd) {
  const byYmd = new Map(nights.map((n) => [n.ymd, n]));
  const today = byYmd.get(ymd);
  if (!today) return null;
  // values of key over the k calendar days ending at ymd (minus `skip` days)
  const win = (key, k, skip = 0) => {
    const out = [];
    for (let i = skip; i < k + skip; i++) {
      const v = byYmd.get(shiftYmd(ymd, -i))?.[key];
      if (fin(v)) out.push(v);
    }
    return out;
  };
  // active kcal of the k days before ymd
  const act = (k) => {
    const out = [];
    for (let i = 1; i <= k; i++) {
      const v = activity?.[shiftYmd(ymd, -i)];
      if (fin(v)) out.push(v);
    }
    return out;
  };
  const ratio = (a, b) => (a !== null && b ? a / b : null);
  const sdBed = sd(win('bedH', 14));
  const sdWake = sd(win('wakeH', 14));
  const rhrBase = avg(win('lowHr', 90), 5);
  const prevKcal = activity?.[shiftYmd(ymd, -1)];
  const inputs = {
    previous_night: fin(today.sleepScore) ? today.sleepScore : null,
    sleep_balance: avg(win('totalH', 7), 3),
    sleep_regularity: sdBed !== null && sdWake !== null ? sdBed + sdWake : null,
    hrv_balance: ratio(avg(win('hrv', 7), 3), avg(win('hrv', 90), 10)),
    resting_heart_rate: fin(today.lowHr) && rhrBase !== null ? today.lowHr - rhrBase : null,
    recovery_index: fin(today.lowestToEndH) ? today.lowestToEndH : null,
    previous_day_activity: fin(prevKcal) ? ratio(prevKcal, avg(act(30), 10)) : null,
    activity_balance: ratio(avg(act(7), 3), avg(act(60), 10)),
  };
  const contributors = [];
  const missing = [];
  let num = 0, den = 0;
  for (const [key, w] of Object.entries(WEIGHTS)) {
    if (!fin(inputs[key])) { missing.push(key); continue; }
    const v = interp(inputs[key], CURVES[key]);
    num += w * v;
    den += w;
    contributors.push({ key, score: Math.round(v), weight: w });
  }
  if (den < 0.5) return null;
  const tempBase = avg(win('skinTemp', 90, 1), 5);
  let temperature = null;
  let penalty = 0;
  if (fin(today.skinTemp) && tempBase !== null) {
    const deviation = today.skinTemp - tempBase;
    const score = interp(deviation, TEMPERATURE);
    penalty = TEMP_PENALTY.perPoint * Math.max(0, TEMP_PENALTY.threshold - score);
    temperature = { deviation, score: Math.round(score), penalty: Math.round(penalty * 10) / 10 };
  }
  return { score: Math.max(0, Math.round(num / den - penalty)), contributors, missing, temperature, inputs };
}

module.exports = { readiness, WEIGHTS, CURVES, TEMPERATURE, TEMP_PENALTY };
