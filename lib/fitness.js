// Training and nutrition log at /fitness: calisthenics sets, food entries with per-entry
// nutrient totals (USDA SR Legacy), and a nutrient-gap report computed in the page.
// Everything lives in one SQLite file on this host (config.fitness.dbPath, default
// data/fitness.db), which is gitignored like the rest of data/. Health data: never commit
// a real log as a fixture.
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const express = require('express');
const { ouraAccessGate } = require('./oura.js');

// Order of the per-entry nutrient array `n`. The page holds the same list; the food file
// (tools/usda-foods/build.py) writes values in this order. Append only: stored rows rely on it.
const NUTRIENTS = [
  'kcal', 'prot', 'fat', 'carb', 'fib', 'ca', 'fe', 'mg', 'p', 'k', 'na', 'zn', 'cu', 'mn', 'se',
  'va', 've', 'vd', 'vk', 'vc', 'b1', 'b2', 'b3', 'b5', 'b6', 'fol', 'b12', 'chol', 'ala', 'epa', 'dha',
];

const ID_RE = /^[A-Za-z0-9_-]{1,40}$/;
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

function validateFitnessConfig(f) {
  const errors = [];
  if (!f || typeof f !== 'object') return ['fitness must be an object'];
  if (f.dbPath !== undefined && (typeof f.dbPath !== 'string' || !f.dbPath)) {
    errors.push('fitness.dbPath must be a non-empty path if set');
  }
  if (f.cfAccessEmails !== undefined) {
    if (!Array.isArray(f.cfAccessEmails) || f.cfAccessEmails.some((e) => typeof e !== 'string' || !e.includes('@'))) {
      errors.push('fitness.cfAccessEmails must be an array of email addresses if set');
    }
  }
  return errors;
}

class InputError extends Error {}

function isDay(s) {
  if (typeof s !== 'string' || !DAY_RE.test(s)) return false;
  const [y, m, d] = s.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

function text(v, max, field, { required = false } = {}) {
  if (v === undefined || v === null || v === '') {
    if (required) throw new InputError(`${field} is required`);
    return '';
  }
  if (typeof v !== 'string') throw new InputError(`${field} must be a string`);
  const s = v.trim().replace(/\s+/g, ' ');
  if (required && !s) throw new InputError(`${field} is required`);
  if (s.length > max) throw new InputError(`${field} is longer than ${max} characters`);
  return s;
}

function finite(v, field, { min = 0, max = 1e6 } = {}) {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < min || v > max) {
    throw new InputError(`${field} must be a number between ${min} and ${max}`);
  }
  return v;
}

function cleanId(v, field = 'id') {
  if (typeof v !== 'string' || !ID_RE.test(v)) throw new InputError(`${field} must be 1-40 letters, digits, _ or -`);
  return v;
}

function cleanTime(v) {
  return finite(v, 't', { min: 0, max: 1e14 });
}

function cleanSet(s) {
  if (!s || typeof s !== 'object') throw new InputError('set must be an object');
  if (s.kind !== 'r' && s.kind !== 'h') throw new InputError('kind must be "r" (reps) or "h" (hold seconds)');
  return {
    id: cleanId(s.id),
    t: cleanTime(s.t),
    ex: text(s.ex, 80, 'ex', { required: true }),
    lvl: text(s.lvl, 60, 'lvl'),
    kind: s.kind,
    v: finite(s.v, 'v', { min: 0, max: 100000 }),
    band: text(s.band, 60, 'band'),
    note: text(s.note, 200, 'note'),
  };
}

function cleanFood(f) {
  if (!f || typeof f !== 'object') throw new InputError('food must be an object');
  if (!Array.isArray(f.n) || f.n.length !== NUTRIENTS.length) {
    throw new InputError(`n must be an array of ${NUTRIENTS.length} nutrient values`);
  }
  const n = f.n.map((v, i) => (v === null ? null : finite(v, `n[${i}]`, { min: 0, max: 1e7 })));
  const unit = f.unit === 'g' ? 'g' : String(f.unit ?? '');
  if (!/^(g|\d{1,2})$/.test(unit)) throw new InputError('unit must be "g" or a measure index');
  return {
    id: cleanId(f.id),
    t: cleanTime(f.t),
    fid: text(f.fid, 20, 'fid', { required: true }),
    name: text(f.name, 200, 'name', { required: true }),
    g: finite(f.g, 'g', { min: 0, max: 100000 }),
    qty: finite(f.qty, 'qty', { min: 0, max: 100000 }),
    unit,
    label: text(f.label, 120, 'label'),
    n,
  };
}

function cleanProfile(p) {
  if (!p || typeof p !== 'object') throw new InputError('profile must be an object');
  const sex = p.sex === 'f' ? 'f' : 'm';
  const age = ['19', '31', '51', '71'].includes(String(p.age)) ? String(p.age) : '19';
  const kg = p.kg === null || p.kg === undefined || p.kg === '' ? null : finite(Number(p.kg), 'kg', { min: 1, max: 500 });
  return { sex, age, kg };
}

const DEFAULT_PROFILE = { sex: 'm', age: '19', kg: null };

class FitnessStore {
  constructor({ dbPath, Database = require('better-sqlite3') }) {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    this.db = new Database(dbPath);
    this.db.pragma('journal_mode = WAL');
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS fitness_sets (
        id TEXT PRIMARY KEY, day TEXT NOT NULL, t INTEGER NOT NULL, ex TEXT NOT NULL, lvl TEXT NOT NULL,
        kind TEXT NOT NULL CHECK (kind IN ('r','h')), v REAL NOT NULL, band TEXT NOT NULL, note TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS fitness_sets_day ON fitness_sets(day, t);
      CREATE TABLE IF NOT EXISTS fitness_foods (
        id TEXT PRIMARY KEY, day TEXT NOT NULL, t INTEGER NOT NULL, fid TEXT NOT NULL, name TEXT NOT NULL,
        g REAL NOT NULL, qty REAL NOT NULL, unit TEXT NOT NULL, label TEXT NOT NULL, n TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS fitness_foods_day ON fitness_foods(day, t);
      CREATE TABLE IF NOT EXISTS fitness_profile (k TEXT PRIMARY KEY, v TEXT NOT NULL);
    `);
    this._putSet = this.db.prepare(`INSERT OR REPLACE INTO fitness_sets (id, day, t, ex, lvl, kind, v, band, note)
      VALUES (@id, @day, @t, @ex, @lvl, @kind, @v, @band, @note)`);
    this._putFood = this.db.prepare(`INSERT OR REPLACE INTO fitness_foods (id, day, t, fid, name, g, qty, unit, label, n)
      VALUES (@id, @day, @t, @fid, @name, @g, @qty, @unit, @label, @n)`);
  }

  // The whole log, shaped like the page's state: { profile, days: { 'YYYY-MM-DD': { sets, foods } } }.
  // A personal log stays small (tens of thousands of rows after years), so one read is fine.
  log() {
    const days = {};
    const day = (d) => days[d] || (days[d] = { sets: [], foods: [] });
    for (const r of this.db.prepare('SELECT * FROM fitness_sets ORDER BY day, t, id').all()) {
      const { day: d, ...s } = r;
      day(d).sets.push(s);
    }
    for (const r of this.db.prepare('SELECT * FROM fitness_foods ORDER BY day, t, id').all()) {
      const { day: d, n, ...f } = r;
      day(d).foods.push({ ...f, n: JSON.parse(n) });
    }
    return { profile: this.profile(), days };
  }

  profile() {
    const row = this.db.prepare("SELECT v FROM fitness_profile WHERE k = 'profile'").get();
    return row ? { ...DEFAULT_PROFILE, ...JSON.parse(row.v) } : { ...DEFAULT_PROFILE };
  }

  setProfile(p) {
    const clean = cleanProfile(p);
    this.db.prepare("INSERT OR REPLACE INTO fitness_profile (k, v) VALUES ('profile', ?)").run(JSON.stringify(clean));
    return clean;
  }

  addSet(day, s) {
    if (!isDay(day)) throw new InputError('day must be YYYY-MM-DD');
    const clean = cleanSet(s);
    this._putSet.run({ ...clean, day });
    return clean;
  }

  addFood(day, f) {
    if (!isDay(day)) throw new InputError('day must be YYYY-MM-DD');
    const clean = cleanFood(f);
    this._putFood.run({ ...clean, day, n: JSON.stringify(clean.n) });
    return clean;
  }

  deleteSet(id) { return this.db.prepare('DELETE FROM fitness_sets WHERE id = ?').run(cleanId(id)).changes; }
  deleteFood(id) { return this.db.prepare('DELETE FROM fitness_foods WHERE id = ?').run(cleanId(id)).changes; }

  // Restore from a backup: each day in `days` replaces that day's sets and foods. All-or-nothing.
  importDays(days) {
    if (!days || typeof days !== 'object' || Array.isArray(days)) throw new InputError('days must be an object');
    const rows = [];
    for (const [d, v] of Object.entries(days)) {
      if (!isDay(d)) throw new InputError(`bad day key ${JSON.stringify(d).slice(0, 20)}`);
      const sets = Array.isArray(v?.sets) ? v.sets.map(cleanSet) : [];
      const foods = Array.isArray(v?.foods) ? v.foods.map(cleanFood) : [];
      rows.push([d, sets, foods]);
    }
    const delSets = this.db.prepare('DELETE FROM fitness_sets WHERE day = ?');
    const delFoods = this.db.prepare('DELETE FROM fitness_foods WHERE day = ?');
    this.db.transaction(() => {
      for (const [d, sets, foods] of rows) {
        delSets.run(d);
        delFoods.run(d);
        for (const s of sets) this._putSet.run({ ...s, day: d });
        for (const f of foods) this._putFood.run({ ...f, day: d, n: JSON.stringify(f.n) });
      }
    })();
    return rows.length;
  }

  close() { this.db.close(); }
}

// Mounts the page, the food file and the API. Shared by server.js and dev.js.
function registerFitnessRoutes(app, store, { cfAccessEmails = [], pagePath, foodsPath } = {}) {
  const gate = ouraAccessGate(cfAccessEmails);
  // Own body parser so the routes work with or without a global one (server.js has one, dev.js
  // doesn't). A no-op when the body was already parsed. Same 64 KB cap as server.js.
  const json = express.json({ limit: '64kb' });
  const handle = (fn) => (req, res) => {
    try {
      res.json(fn(req) ?? { ok: true });
    } catch (err) {
      if (err instanceof InputError) return res.status(400).json({ error: err.message });
      console.error(`[fitness] ${req.method} ${req.path}: ${err.message}`);
      res.status(500).json({ error: 'failed to save' });
    }
  };

  app.get('/fitness', gate, (_req, res) => res.sendFile(pagePath));

  // USDA food table, stored gzipped (public data, ~0.5 MB). Sent as-is to clients that take gzip.
  app.get('/fitness/foods.json', gate, (req, res) => {
    if (!foodsPath || !fs.existsSync(foodsPath)) return res.status(503).json({ error: 'food table missing' });
    res.set('Cache-Control', 'private, max-age=604800');
    res.type('application/json');
    res.vary('Accept-Encoding');
    if (/\bgzip\b/.test(req.get('accept-encoding') || '')) {
      res.set('Content-Encoding', 'gzip');
      return res.sendFile(foodsPath, { headers: { 'Content-Type': 'application/json' } });
    }
    fs.createReadStream(foodsPath).pipe(zlib.createGunzip()).pipe(res);
  });

  app.get('/api/fitness/log', gate, handle(() => store.log()));
  app.put('/api/fitness/profile', gate, json, handle((req) => ({ profile: store.setProfile(req.body) })));
  app.post('/api/fitness/sets', gate, json, handle((req) => ({ set: store.addSet(req.body?.day, req.body?.set) })));
  app.delete('/api/fitness/sets/:id', gate, handle((req) => ({ deleted: store.deleteSet(req.params.id) })));
  app.post('/api/fitness/foods', gate, json, handle((req) => ({ food: store.addFood(req.body?.day, req.body?.food) })));
  app.delete('/api/fitness/foods/:id', gate, handle((req) => ({ deleted: store.deleteFood(req.params.id) })));
  // The global JSON body limit is 64 KB, so the page imports a backup in batches of days.
  app.post('/api/fitness/import', gate, json, handle((req) => ({ days: store.importDays(req.body?.days) })));
  app.get('/api/fitness/export', gate, (_req, res) => {
    try {
      const body = { app: 'homelab-fitness', version: 1, exported: new Date().toISOString(), nutrients: NUTRIENTS, ...store.log() };
      res.set('Content-Disposition', 'attachment; filename="fitness-log.json"');
      res.json(body);
    } catch (err) {
      console.error(`[fitness] export: ${err.message}`);
      res.status(500).json({ error: 'export failed' });
    }
  });
}

module.exports = {
  NUTRIENTS, validateFitnessConfig, FitnessStore, registerFitnessRoutes,
  cleanSet, cleanFood, cleanProfile, isDay, InputError,
};
