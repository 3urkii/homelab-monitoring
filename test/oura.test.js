const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const express = require('express');
const Database = require('better-sqlite3');
const {
  validateOuraConfig, ouraAccessGate, pickStaging, stageStats, autonomicByStage,
  buildNights, buildNightDetail, buildActivity, OuraStore, registerOuraRoutes,
} = require('../lib/oura.js');

// Synthetic data only: never commit real ring data as a fixture.
const T0 = 1_800_000_000;
function night(overrides = {}) {
  return {
    ymd: '2027-01-02', wake_ymd: '2027-01-02', start_unix: T0, end_unix: T0 + 8 * 120, in_bed_h: 0.27,
    staging_source: 'signals', stages_full: [2, 2, 2, 2, 2, 2, 2, 2],
    hrv_ms: 70.4, rhr: 50.2, spo2_mean: 95.1, skin_temp: 35.42, breath_rate: null,
    sleep_score: { score: 80, components: [{ key: 'duration', score: 60, weight: 0.33, detail: {} }] },
    series_t: { hr: [[T0 + 10, 60], [T0 + 100, 50]], hrv: [[T0 + 10, 40], [T0 + 100, 80]], spo2: [], temp: [[T0, 34.1]], motion: [] },
    ...overrides,
  };
}
const stagerFor = {
  stages: [4, 2, 1, 1, 3, 3, 2, 4], t0_unix: T0, epoch_s: 30, stages_5min: [2],
  debug: { mean_confidence: 80.123, pct_ibi_missing: 4, pct_motion_missing: 1.5 },
};

test('validateOuraConfig', () => {
  assert.deepEqual(validateOuraConfig({ dbPath: '/a', summaryPath: '/b' }), []);
  assert.deepEqual(validateOuraConfig({ dbPath: '/a', summaryPath: '/b', cfAccessEmails: ['me@x.y'] }), []);
  assert.ok(validateOuraConfig({ summaryPath: '/b' }).some((e) => /dbPath/.test(e)));
  assert.ok(validateOuraConfig({ dbPath: '/a', summaryPath: '/b', cfAccessEmails: ['nope'] }).some((e) => /cfAccessEmails/.test(e)));
  assert.deepEqual(validateOuraConfig(null), ['oura must be an object']);
});

test('pickStaging prefers Oura staging, then stager, then signals', () => {
  assert.equal(pickStaging(night({ staging_source: 'ring' })).source, 'ring');
  assert.equal(pickStaging(night({ staging_source: 'nssa', stager: stagerFor })).source, 'nssa');
  assert.equal(pickStaging(night({ stager: stagerFor })).source, 'stager');
  assert.equal(pickStaging(night()).source, 'signals');
  assert.equal(pickStaging(night({ stages_full: [] })).source, null);
});

test('stageStats counts minutes, efficiency and latency', () => {
  const s = stageStats([4, 2, 1, 1, 3, 3, 2, 4], 30);
  assert.equal(s.deepMin, 1);
  assert.equal(s.remMin, 1);
  assert.equal(s.lightMin, 1);
  assert.equal(s.wakeMin, 1);
  assert.equal(s.asleepMin, 3);
  assert.equal(s.efficiency, 75);
  assert.equal(s.latencyMin, 0.5);
  assert.equal(s.deepPct, 25);
  const unknown = stageStats([0, 0], 30);
  assert.equal(unknown.asleepMin, null);
  assert.equal(unknown.latencyMin, null);
});

test('autonomicByStage maps samples onto the epoch they fall in', () => {
  const a = autonomicByStage({ stages: [1, 3], t0Unix: 0, epochS: 30 }, [[5, 50], [10, 52], [40, 60]], [[5, 90]]);
  assert.equal(a.hr_deep, 51);
  assert.equal(a.hr_rem, 60);
  assert.equal(a.hrv_deep, 90);
  assert.equal(a.hr_deep_n, 2);
  assert.equal(autonomicByStage({ stages: [], t0Unix: 0, epochS: 30 }, [], []), null);
});

test('buildNights sorts by wake date and uses the chosen staging', () => {
  const summary = { nights: [night({ wake_ymd: '2027-01-03', stager: stagerFor }), night(), { ymd: null }] };
  const ns = buildNights(summary);
  assert.deepEqual(ns.map((n) => n.ymd), ['2027-01-02', '2027-01-03']);
  assert.equal(ns[0].stagingSource, 'signals');
  assert.equal(ns[0].efficiency, 100);
  assert.equal(ns[1].stagingSource, 'stager');
  assert.equal(ns[1].deepPct, 25);
  assert.equal(ns[1].hrv, 70.4);
  assert.equal(ns[1].skinTemp, 35.42);
  assert.equal(ns[1].breathRate, null);
  assert.equal(typeof ns[1].sleepScore, 'number');
  assert.equal('normsScore' in ns[1], false);
  assert.deepEqual(buildNights({}), []);
});

test('buildNightDetail returns hypnogram, series, autonomic and quality', () => {
  const d = buildNightDetail({ nights: [night({ stager: stagerFor })] }, '2027-01-02');
  assert.equal(d.hypnogram.source, 'stager');
  assert.deepEqual(d.hypnogram.stages, stagerFor.stages);
  assert.deepEqual(d.hypnogram.stages5min, [2]);
  assert.deepEqual(d.series.hr, [[T0 + 10, 60], [T0 + 100, 50]]);
  assert.equal(d.autonomic.hr_wake, 60);   // T0+10  -> epoch 0 (wake)
  assert.equal(d.autonomic.hr_deep, 50);   // T0+100 -> epoch 3 (deep)
  assert.equal(d.stagerQuality.meanConfidence, 80.1);
  assert.deepEqual(d.sleepScoreContributors.map((c) => c.key),
    ['total_sleep', 'efficiency', 'restfulness', 'rem_sleep', 'deep_sleep', 'latency', 'timing']);
  assert.equal('normsScoreComponents' in d, false);
  assert.equal(buildNightDetail({ nights: [night()] }, '1999-01-01'), null);
});

test('sleep score timing uses the summary tz', () => {
  // stager hypnogram midpoint is T0 + 120 s; T0 = 2027-01-15T08:00:00Z
  const at = (tz) => buildNightDetail({ tz, nights: [night({ stager: stagerFor })] }, '2027-01-02')
    .sleepScoreContributors.find((c) => c.key === 'timing');
  assert.notEqual(at(-5).score, at(0).score);
  assert.equal(buildNights({ tz: -5, nights: [night({ stager: stagerFor })] })[0].sleepScore,
    buildNightDetail({ tz: -5, nights: [night({ stager: stagerFor })] }, '2027-01-02').sleepScore);
});

test('readiness appears once there is enough history', () => {
  assert.equal(buildNights({ tz: 0, nights: [night({ stager: stagerFor })] })[0].readiness, null);
  const days = ['2027-01-02', '2027-01-03', '2027-01-04', '2027-01-05', '2027-01-06', '2027-01-07'];
  const nights = days.map((ymd, i) => night({
    ymd, wake_ymd: ymd, start_unix: T0 + i * 86400,
    stager: { ...stagerFor, t0_unix: T0 + i * 86400 },
    series_t: { hr: [[T0 + i * 86400 + 30, 55], [T0 + i * 86400 + 90, 50]] },
  }));
  const summary = { tz: 0, nights, activity_daily: { '2027-01-01': { active_kcal: 300 } } };
  const last = buildNights(summary).at(-1);
  assert.equal(typeof last.readiness, 'number');
  const d = buildNightDetail(summary, '2027-01-07');
  assert.equal(d.readiness, last.readiness);
  assert.ok(d.readinessDetail.missing.includes('hrv_balance'));
  assert.ok(d.readinessDetail.contributors.some((c) => c.key === 'resting_heart_rate'));
  assert.equal(d.readinessDetail.temperature.penalty, 0);
});

test('buildActivity sorts days and rounds', () => {
  const a = buildActivity({ activity_daily: { '2027-01-02': { steps: 99.6, active_kcal: 10.2, total_kcal: 1800.4, distance_m: 70 }, '2027-01-01': { steps: 1 } } });
  assert.deepEqual(a.map((d) => d.ymd), ['2027-01-01', '2027-01-02']);
  assert.equal(a[1].steps, 100);
  assert.equal(a[0].activeKcal, null);
});

test('ouraAccessGate blocks other Cloudflare Access users, passes LAN', () => {
  const gate = ouraAccessGate(['Me@Example.com']);
  const run = (email) => {
    let status = 200, nextCalled = false;
    const headers = {};
    const req = { get: (h) => (h === 'cf-access-authenticated-user-email' ? email : undefined) };
    const res = { set: (k, v) => { headers[k] = v; }, status(s) { status = s; return this; }, json() { return this; } };
    gate(req, res, () => { nextCalled = true; });
    return { status, nextCalled, headers };
  };
  assert.equal(run(undefined).nextCalled, true);
  assert.equal(run('me@example.com').nextCalled, true);
  const blocked = run('family@example.com');
  assert.equal(blocked.nextCalled, false);
  assert.equal(blocked.status, 403);
  assert.equal(blocked.headers['Cache-Control'], 'no-store');
});

function makeDb(file, events) {
  const db = new Database(file);
  db.exec(`CREATE TABLE events (id INTEGER PRIMARY KEY, serial TEXT, tag INTEGER, name TEXT,
             ring_timestamp INTEGER, body BLOB, decoded_json TEXT, captured_unix INTEGER);
           CREATE TABLE sync_state (serial TEXT PRIMARY KEY, next_cursor INTEGER, last_sync_unix INTEGER);`);
  const ins = db.prepare("INSERT INTO events (serial, tag, name, ring_timestamp, body, captured_unix) VALUES ('s', 1, 'x', ?, x'', ?)");
  for (let i = 0; i < events; i++) ins.run(i, T0 + i);
  db.prepare("INSERT INTO sync_state VALUES ('s', 0, ?)").run(T0 + events);
  db.close();
}

test('OuraStore reopens the DB and summary after they are replaced by rename', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oura-test-'));
  const dbPath = path.join(dir, 'oura.db');
  const summaryPath = path.join(dir, 'summary.json');
  try {
    makeDb(dbPath, 3);
    fs.writeFileSync(summaryPath, JSON.stringify({ generated_at: 1, nights: [night()] }));
    const store = new OuraStore({ dbPath, summaryPath });
    const s1 = store.status();
    assert.equal(s1.eventCount, 3);
    assert.equal(s1.newestEventUnix, T0 + 2);
    assert.equal(s1.lastSyncUnix, T0 + 3);
    assert.equal(s1.nights, 1);
    assert.equal(store.db().readonly, true);

    makeDb(path.join(dir, 'oura.db.new'), 5);
    fs.renameSync(path.join(dir, 'oura.db.new'), dbPath);
    fs.writeFileSync(path.join(dir, 's.new'), JSON.stringify({ generated_at: 2, nights: [night(), night({ wake_ymd: '2027-01-03' })] }));
    fs.renameSync(path.join(dir, 's.new'), summaryPath);

    const s2 = store.status();
    assert.equal(s2.eventCount, 5);
    assert.equal(s2.summaryGeneratedAt, 2);
    assert.equal(store.nights().length, 2);
    store.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('routes: 503 before any push, 404 for unknown night, JSON otherwise', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oura-routes-'));
  const dbPath = path.join(dir, 'oura.db');
  const summaryPath = path.join(dir, 'summary.json');
  const app = express();
  const store = new OuraStore({ dbPath, summaryPath });
  registerOuraRoutes(app, store, { pagePath: path.join(__dirname, '..', 'private', 'oura.html') });
  const server = app.listen(0);
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    assert.equal((await fetch(`${base}/api/oura/status`)).status, 503);
    makeDb(dbPath, 2);
    fs.writeFileSync(summaryPath, JSON.stringify({ generated_at: 1, nights: [night({ stager: stagerFor })], activity_daily: {} }));
    const st = await (await fetch(`${base}/api/oura/status`)).json();
    assert.equal(st.eventCount, 2);
    const ns = await (await fetch(`${base}/api/oura/nights`)).json();
    assert.equal(ns.nights[0].stagingSource, 'stager');
    assert.equal((await fetch(`${base}/api/oura/nights/2027-01-02`)).status, 200);
    assert.equal((await fetch(`${base}/api/oura/nights/2000-01-01`)).status, 404);
    assert.equal((await fetch(`${base}/api/oura/nights/..%2Fetc`)).status, 404);
    const page = await fetch(`${base}/oura`);
    assert.equal(page.status, 200);
    assert.equal(page.headers.get('cache-control'), 'no-store');
    const blocked = await fetch(`${base}/api/oura/nights`, { headers: { 'Cf-Access-Authenticated-User-Email': 'family@example.com' } });
    assert.equal(blocked.status, 403);
  } finally {
    server.close();
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
