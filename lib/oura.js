// Oura ring data pushed from the Mac (see mac/README.md): /srv/oura/oura.db (open_oura
// event DB snapshot) + /srv/oura/summary.json (open_health summary with oura-stager sleep
// stages attached per night as nights[].stager). Both files are replaced by rename, so the
// DB is reopened whenever its inode/mtime/size changes. Read-only throughout.
const fs = require('node:fs');
const { accessGate } = require('./access.js');
const { sleepScore } = require('./oura_sleep_score.js');
const { readiness } = require('./oura_readiness.js');

const STAGE_NAMES = { 1: 'deep', 2: 'light', 3: 'rem', 4: 'wake' };

function validateOuraConfig(o) {
  const errors = [];
  if (!o || typeof o !== 'object') return ['oura must be an object'];
  if (typeof o.dbPath !== 'string' || !o.dbPath) errors.push('oura.dbPath must be a non-empty path');
  if (typeof o.summaryPath !== 'string' || !o.summaryPath) errors.push('oura.summaryPath must be a non-empty path');
  if (o.cfAccessEmails !== undefined) {
    if (!Array.isArray(o.cfAccessEmails) || o.cfAccessEmails.some((e) => typeof e !== 'string' || !e.includes('@'))) {
      errors.push('oura.cfAccessEmails must be an array of email addresses if set');
    }
  }
  return errors;
}

// Kept under its old name for callers and tests; the gate itself lives in lib/access.js.
const ouraAccessGate = accessGate;

function round(v, dp = 1) {
  if (typeof v !== 'number' || !Number.isFinite(v)) return null;
  const f = 10 ** dp;
  return Math.round(v * f) / f;
}

// Which hypnogram to trust for a night: Oura's own (ring firmware / NSSA) if open_health has
// it, then the oura-stager classifier, then open_health's signal-based estimate.
function pickStaging(n) {
  const full = Array.isArray(n.stages_full) ? n.stages_full : [];
  if ((n.staging_source === 'ring' || n.staging_source === 'nssa') && full.length) {
    return { source: n.staging_source, stages: full, t0Unix: n.stages_t0_unix ?? n.start_unix, epochS: 30 };
  }
  const st = n.stager;
  if (st && Array.isArray(st.stages) && st.stages.length) {
    return { source: 'stager', stages: st.stages, t0Unix: st.t0_unix ?? st.bedtime_start_unix, epochS: st.epoch_s || 30 };
  }
  if (full.length) return { source: n.staging_source || 'signals', stages: full, t0Unix: n.start_unix, epochS: 30 };
  return { source: null, stages: [], t0Unix: n.start_unix ?? null, epochS: 30 };
}

function stageStats(stages, epochS) {
  const min = { deep: 0, light: 0, rem: 0, wake: 0 };
  let known = 0;
  for (const c of stages) {
    const k = STAGE_NAMES[c];
    if (!k) continue;
    min[k] += epochS / 60;
    known += 1;
  }
  const asleep = min.deep + min.light + min.rem;
  const pct = (k) => (known ? round((100 * min[k] * 60) / (known * epochS)) : null);
  const first = stages.findIndex((c) => c >= 1 && c <= 3);
  return {
    asleepMin: known ? round(asleep) : null,
    efficiency: known ? round((100 * asleep * 60) / (known * epochS)) : null,
    latencyMin: first >= 0 ? round((first * epochS) / 60) : null,
    deepMin: round(min.deep), lightMin: round(min.light), remMin: round(min.rem), wakeMin: round(min.wake),
    deepPct: pct('deep'), lightPct: pct('light'), remPct: pct('rem'), wakePct: pct('wake'),
  };
}

// Local UTC offset (hours) for clock-based scoring: the Mac's, as open_health wrote it into
// the summary; else this server's at the night's start.
function tzOffsetH(summary, n) {
  if (Number.isFinite(summary?.tz)) return summary.tz;
  const t = Number.isFinite(n.start_unix) ? n.start_unix * 1000 : Date.now();
  return -new Date(t).getTimezoneOffset() / 60;
}

function nightKey(n) {
  return n.wake_ymd || n.ymd || null;
}

// Local clock hour of a unix time, relative to midnight (evening negative).
function localHour(unix, tz) {
  let h = ((unix / 3600 + tz) % 24 + 24) % 24;
  if (h >= 12) h -= 24;
  return h;
}

// Per-night inputs for the readiness estimate, all on the chosen hypnogram's window.
function readinessInputs(n, tz) {
  const staging = pickStaging(n);
  const stats = stageStats(staging.stages, staging.epochS);
  const t0 = staging.t0Unix;
  const end = Number.isFinite(t0) ? t0 + staging.stages.length * staging.epochS : null;
  let lowestToEndH = null;
  const hr = pairs(n.series_t?.hr);
  if (hr.length && end !== null) {
    let min = hr[0];
    for (const p of hr) if (p[1] < min[1]) min = p;
    lowestToEndH = Math.max(0, (end - min[0]) / 3600);
  }
  return {
    ymd: nightKey(n),
    sleepScore: sleepScore(staging, tz)?.score ?? null,
    totalH: stats.asleepMin !== null ? stats.asleepMin / 60 : null,
    bedH: Number.isFinite(t0) ? localHour(t0, tz) : null,
    wakeH: end !== null ? localHour(t0, tz) + (end - t0) / 3600 : null,
    hrv: n.hrv_ms ?? null,
    lowHr: n.rhr ?? null,
    skinTemp: n.skin_temp ?? null,
    lowestToEndH,
  };
}

function readinessContext(summary) {
  const nights = (Array.isArray(summary?.nights) ? summary.nights : [])
    .filter(nightKey).map((n) => readinessInputs(n, tzOffsetH(summary, n)));
  const days = summary?.activity_daily && typeof summary.activity_daily === 'object' ? summary.activity_daily : {};
  const activity = {};
  for (const [ymd, d] of Object.entries(days)) if (Number.isFinite(d?.active_kcal)) activity[ymd] = d.active_kcal;
  return { nights, activity };
}

function buildNight(n, tz, ready = null) {
  const staging = pickStaging(n);
  return {
    ymd: nightKey(n),
    startUnix: n.start_unix ?? null,
    endUnix: n.end_unix ?? null,
    inBedH: round(n.in_bed_h, 2),
    stagingSource: staging.source,
    ...stageStats(staging.stages, staging.epochS),
    hrv: round(n.hrv_ms),
    rhr: round(n.rhr),
    spo2: round(n.spo2_mean),
    skinTemp: round(n.skin_temp, 2),
    breathRate: round(n.breath_rate),
    sleepScore: sleepScore(staging, tz)?.score ?? null,
    readiness: ready?.score ?? null,
  };
}

function buildNights(summary) {
  const nights = Array.isArray(summary?.nights) ? summary.nights : [];
  const ctx = readinessContext(summary);
  return nights.filter(nightKey)
    .map((n) => buildNight(n, tzOffsetH(summary, n), readiness(ctx.nights, ctx.activity, nightKey(n))))
    .sort((a, b) => (a.ymd < b.ymd ? -1 : a.ymd > b.ymd ? 1 : 0));
}

function pairs(arr) {
  if (!Array.isArray(arr)) return [];
  return arr
    .filter((p) => Array.isArray(p) && Number.isFinite(p[0]) && Number.isFinite(p[1]))
    .map(([t, v]) => [Math.round(t), v]);
}

// Mean HR / HRV per stage: each [unix, value] sample takes the stage of the epoch it falls in.
function autonomicByStage(staging, hr, hrv) {
  if (!staging.stages.length || !Number.isFinite(staging.t0Unix)) return null;
  const out = {};
  for (const [name, series] of [['hr', hr], ['hrv', hrv]]) {
    const acc = {};
    for (const [t, v] of series) {
      const i = Math.floor((t - staging.t0Unix) / staging.epochS);
      const stage = STAGE_NAMES[staging.stages[i]];
      if (!stage) continue;
      (acc[stage] ??= []).push(v);
    }
    for (const [stage, vals] of Object.entries(acc)) {
      out[`${name}_${stage}`] = round(vals.reduce((a, b) => a + b, 0) / vals.length);
      out[`${name}_${stage}_n`] = vals.length;
    }
  }
  return Object.keys(out).length ? out : null;
}

function buildNightDetail(summary, ymd) {
  const n = (summary?.nights ?? []).find((x) => nightKey(x) === ymd);
  if (!n) return null;
  const staging = pickStaging(n);
  const st = n.stager && staging.source === 'stager' ? n.stager : null;
  const score = sleepScore(staging, tzOffsetH(summary, n));
  const ctx = readinessContext(summary);
  const ready = readiness(ctx.nights, ctx.activity, ymd);
  return {
    ...buildNight(n, tzOffsetH(summary, n), ready),
    hypnogram: {
      source: staging.source,
      t0Unix: staging.t0Unix,
      epochS: staging.epochS,
      stages: staging.stages,
      stages5min: st?.stages_5min ?? n.stages_5min ?? null,
    },
    series: {
      hr: pairs(n.series_t?.hr),
      hrv: pairs(n.series_t?.hrv),
      spo2: pairs(n.series_t?.spo2),
      temp: pairs(n.series_t?.temp),
      motion: pairs(n.series_t?.motion),
    },
    // open_health's nights[].autonomic uses its own signal-based stages; recompute on the
    // chosen hypnogram.
    autonomic: autonomicByStage(staging, pairs(n.series_t?.hr), pairs(n.series_t?.hrv)),
    sleepScoreContributors: score?.contributors ?? [],
    readinessDetail: ready ? {
      contributors: ready.contributors,
      missing: ready.missing,
      temperature: ready.temperature && {
        deviation: round(ready.temperature.deviation, 2), score: ready.temperature.score, penalty: ready.temperature.penalty,
      },
    } : null,
    stagerQuality: st ? {
      meanConfidence: round(st.debug?.mean_confidence),
      ibiMissingPct: round(st.debug?.pct_ibi_missing),
      motionMissingPct: round(st.debug?.pct_motion_missing),
    } : null,
  };
}

function buildActivity(summary) {
  const days = summary?.activity_daily && typeof summary.activity_daily === 'object' ? summary.activity_daily : {};
  return Object.keys(days).sort().map((ymd) => ({
    ymd,
    steps: round(days[ymd].steps, 0),
    activeKcal: round(days[ymd].active_kcal, 0),
    totalKcal: round(days[ymd].total_kcal, 0),
    distanceM: round(days[ymd].distance_m, 0),
  }));
}

function fileKey(st) {
  return `${st.ino}:${st.mtimeMs}:${st.size}`;
}

class OuraStore {
  constructor({ dbPath, summaryPath }, { Database = require('better-sqlite3'), fsImpl = fs } = {}) {
    this.dbPath = dbPath;
    this.summaryPath = summaryPath;
    this.Database = Database;
    this.fs = fsImpl;
    this._db = null;
    this._dbKey = null;
    this._summary = null;
    this._summaryKey = null;
  }

  // Returns an open read-only handle on the current file, reopening after a replace.
  db() {
    const st = this.fs.statSync(this.dbPath);
    const key = fileKey(st);
    if (this._db && key === this._dbKey) return this._db;
    if (this._db) {
      try { this._db.close(); } catch { /* already closed */ }
    }
    this._db = new this.Database(this.dbPath, { readonly: true, fileMustExist: true });
    this._dbKey = key;
    this.dbMtimeMs = st.mtimeMs;
    return this._db;
  }

  summary() {
    const st = this.fs.statSync(this.summaryPath);
    const key = fileKey(st);
    if (this._summary && key === this._summaryKey) return this._summary;
    this._summary = JSON.parse(this.fs.readFileSync(this.summaryPath, 'utf8'));
    this._summaryKey = key;
    return this._summary;
  }

  status() {
    const db = this.db();
    const ev = db.prepare('SELECT COUNT(*) AS n, MAX(captured_unix) AS newest FROM events').get();
    const sync = db.prepare('SELECT MAX(last_sync_unix) AS t FROM sync_state').get();
    let summary = null;
    try { summary = this.summary(); } catch { /* summary optional for status */ }
    return {
      eventCount: ev.n,
      newestEventUnix: ev.newest ?? null,
      lastSyncUnix: sync?.t ?? null,
      pushedAtUnix: Math.floor(this.dbMtimeMs / 1000),
      summaryGeneratedAt: summary?.generated_at ? Math.floor(summary.generated_at) : null,
      nights: Array.isArray(summary?.nights) ? summary.nights.length : 0,
      battery: summary?.device?.battery_pct ?? null,
      firmware: summary?.device?.firmware ?? null,
      stager: summary?.stager?.classifier ?? null,
    };
  }

  nights() { return buildNights(this.summary()); }
  night(ymd) { return buildNightDetail(this.summary(), ymd); }
  activity() { return buildActivity(this.summary()); }

  close() {
    if (this._db) {
      try { this._db.close(); } catch { /* ignore */ }
    }
    this._db = null;
    this._dbKey = null;
  }
}

// Mounts the Oura page and API on an Express app. Shared by server.js and dev.js.
function registerOuraRoutes(app, store, { cfAccessEmails = [], pagePath } = {}) {
  const gate = ouraAccessGate(cfAccessEmails);
  const handle = (fn) => (req, res) => {
    try {
      const out = fn(req);
      if (out === null) return res.status(404).json({ error: 'not found' });
      res.json(out);
    } catch (err) {
      if (err.code === 'ENOENT') return res.status(503).json({ error: 'no Oura data pushed yet' });
      console.error(`[oura] ${req.path}: ${err.message}`);
      res.status(500).json({ error: 'failed to read Oura data' });
    }
  };
  app.get('/oura', gate, (_req, res) => res.sendFile(pagePath));
  app.get('/api/oura/status', gate, handle(() => store.status()));
  app.get('/api/oura/nights', gate, handle(() => ({ nights: store.nights() })));
  app.get('/api/oura/nights/:ymd', gate, handle((req) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(req.params.ymd)) return null;
    return store.night(req.params.ymd);
  }));
  app.get('/api/oura/activity', gate, handle(() => ({ days: store.activity() })));
}

module.exports = {
  registerOuraRoutes,
  validateOuraConfig, ouraAccessGate, pickStaging, stageStats, autonomicByStage,
  buildNights, buildNightDetail, buildActivity, OuraStore,
};
