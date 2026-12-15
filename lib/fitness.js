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
  if (f.barcodeLookup !== undefined && typeof f.barcodeLookup !== 'boolean') {
    errors.push('fitness.barcodeLookup must be true or false if set');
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
  if (!/^(g|s|\d{1,2})$/.test(unit)) throw new InputError('unit must be "g", "s" (serving) or a measure index');
  return {
    id: cleanId(f.id),
    t: cleanTime(f.t),
    fid: text(f.fid, 50, 'fid', { required: true }), // USDA NDB id, or my:<id> for a saved food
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

// A saved food ("my foods"): a USDA food under your own name and portion, or a product from a
// label or barcode scan. `n` is per 100 g in NUTRIENTS order; `label` lists the nutrients that
// came from the package label (the rest were filled in from the `base` USDA food, or are null).
function cleanMyFood(f) {
  if (!f || typeof f !== 'object') throw new InputError('food must be an object');
  if (!Array.isArray(f.n) || f.n.length !== NUTRIENTS.length) {
    throw new InputError(`n must be an array of ${NUTRIENTS.length} nutrient values`);
  }
  const barcode = f.barcode === undefined || f.barcode === null || f.barcode === '' ? '' : String(f.barcode);
  if (barcode && !/^\d{6,14}$/.test(barcode)) throw new InputError('barcode must be 6-14 digits');
  if (!['usda', 'label', 'off'].includes(f.source)) throw new InputError('source must be usda, label or off');
  const label = Array.isArray(f.label) ? f.label.filter((k) => NUTRIENTS.includes(k)) : [];
  return {
    id: cleanId(f.id),
    name: text(f.name, 120, 'name', { required: true }),
    brand: text(f.brand, 80, 'brand'),
    barcode,
    source: f.source,
    base: text(f.base, 20, 'base'),
    servingG: finite(f.servingG, 'servingG', { min: 0.1, max: 5000 }),
    servingLabel: text(f.servingLabel, 60, 'servingLabel'),
    n: f.n.map((v, i) => (v === null ? null : finite(v, `n[${i}]`, { min: 0, max: 1e7 }))),
    label: [...new Set(label)],
    t: cleanTime(f.t),
  };
}

// ---------- Open Food Facts ----------
// Per-100 g values in an OFF product's `nutriments` are normalized to grams (energy in kcal).
// [our key, OFF key, factor from grams to our unit]
const OFF_MAP = [
  ['kcal', 'energy-kcal', 1], ['prot', 'proteins', 1], ['fat', 'fat', 1], ['carb', 'carbohydrates', 1],
  ['fib', 'fiber', 1], ['ca', 'calcium', 1e3], ['fe', 'iron', 1e3], ['mg', 'magnesium', 1e3],
  ['p', 'phosphorus', 1e3], ['k', 'potassium', 1e3], ['na', 'sodium', 1e3], ['zn', 'zinc', 1e3],
  ['cu', 'copper', 1e3], ['mn', 'manganese', 1e3], ['se', 'selenium', 1e6], ['va', 'vitamin-a', 1e6],
  ['ve', 'vitamin-e', 1e3], ['vd', 'vitamin-d', 1e6], ['vk', 'vitamin-k', 1e6], ['vc', 'vitamin-c', 1e3],
  ['b1', 'vitamin-b1', 1e3], ['b2', 'vitamin-b2', 1e3], ['b3', 'vitamin-pp', 1e3],
  ['b5', 'pantothenic-acid', 1e3], ['b6', 'vitamin-b6', 1e3], ['fol', 'vitamin-b9', 1e6],
  ['b12', 'vitamin-b12', 1e6], ['chol', 'choline', 1e3], ['ala', 'alpha-linolenic-acid', 1],
  ['epa', 'eicosapentaenoic-acid', 1], ['dha', 'docosahexaenoic-acid', 1],
];

function round4(v) { return Math.round(v * 1e4) / 1e4; }

// Turn an OFF API v2 product into a draft saved food: per-100 g nutrients (null where OFF has
// nothing), the serving, and the keys that had values. The page asks the user to confirm it.
function parseOffProduct(code, body) {
  const p = body && body.status === 1 && body.product;
  if (!p) return null;
  const nm = p.nutriments || {};
  const n = NUTRIENTS.map(() => null);
  const label = [];
  for (const [key, off, factor] of OFF_MAP) {
    let v = nm[`${off}_100g`];
    if (key === 'kcal' && (v === undefined || v === '') && nm['energy_100g'] !== undefined && nm['energy_unit'] !== 'kcal') {
      v = Number(nm['energy_100g']) / 4.184; // kJ
    }
    if (key === 'na' && (v === undefined || v === '') && nm['salt_100g'] !== undefined) v = Number(nm['salt_100g']) / 2.5;
    // '' and null mean unknown, never zero
    const num = typeof v === 'string' ? (v.trim() === '' ? NaN : Number(v)) : v;
    if (typeof num === 'number' && Number.isFinite(num) && num >= 0) {
      n[NUTRIENTS.indexOf(key)] = round4(num * factor);
      label.push(key);
    }
  }
  const sq = Number(p.serving_quantity);
  const servingG = Number.isFinite(sq) && sq > 0 && sq <= 5000 ? sq : 100;
  const clip = (s, max) => (typeof s === 'string' ? s.trim().replace(/\s+/g, ' ').slice(0, max) : '');
  return {
    barcode: code,
    name: clip(p.product_name || p.generic_name, 120),
    brand: clip(String(p.brands || '').split(',')[0], 80),
    servingG,
    servingLabel: clip(p.serving_size, 60),
    n,
    label,
    source: 'off',
  };
}

// Looks a barcode up on Open Food Facts. Only the barcode leaves the homelab.
async function lookupOff(code, { fetchImpl = fetch, timeoutMs = 6000 } = {}) {
  const url = `https://world.openfoodfacts.org/api/v2/product/${code}.json?fields=product_name,generic_name,brands,serving_size,serving_quantity,nutriments`;
  const res = await fetchImpl(url, {
    headers: { 'User-Agent': 'homelab-dashboard-fitness/1.0 (self-hosted)' },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`Open Food Facts answered HTTP ${res.status}`);
  return parseOffProduct(code, await res.json());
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
      CREATE TABLE IF NOT EXISTS fitness_myfoods (id TEXT PRIMARY KEY, barcode TEXT NOT NULL, body TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS fitness_myfoods_barcode ON fitness_myfoods(barcode);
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
    return { profile: this.profile(), myFoods: this.myFoods(), days };
  }

  myFoods() {
    return this.db.prepare('SELECT body FROM fitness_myfoods').all().map((r) => JSON.parse(r.body))
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  myFoodByBarcode(code) {
    const row = this.db.prepare("SELECT body FROM fitness_myfoods WHERE barcode = ? AND barcode != '' LIMIT 1").get(code);
    return row ? JSON.parse(row.body) : null;
  }

  putMyFood(f) {
    const clean = cleanMyFood(f);
    this.db.prepare('INSERT OR REPLACE INTO fitness_myfoods (id, barcode, body) VALUES (?, ?, ?)').run(clean.id, clean.barcode, JSON.stringify(clean));
    return clean;
  }

  deleteMyFood(id) { return this.db.prepare('DELETE FROM fitness_myfoods WHERE id = ?').run(cleanId(id)).changes; }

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
function registerFitnessRoutes(app, store, { cfAccessEmails = [], pagePath, foodsPath, barcodeLookup = true, lookup = lookupOff } = {}) {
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
  // Saved foods in a backup are restored one at a time through PUT /api/fitness/myfoods/:id.
  app.put('/api/fitness/myfoods/:id', gate, json, handle((req) => ({ food: store.putMyFood({ ...req.body, id: req.params.id }) })));
  app.delete('/api/fitness/myfoods/:id', gate, handle((req) => ({ deleted: store.deleteMyFood(req.params.id) })));

  // Barcode: a saved food first, then Open Food Facts (unless barcodeLookup is false).
  const offCache = new Map();
  app.get('/api/fitness/barcode/:code', gate, async (req, res) => {
    const code = req.params.code;
    if (!/^\d{6,14}$/.test(code)) return res.status(400).json({ error: 'barcode must be 6-14 digits' });
    try {
      const mine = store.myFoodByBarcode(code);
      if (mine) return res.json({ found: 'mine', food: mine });
      if (!barcodeLookup) return res.json({ found: null, lookup: false });
      if (!offCache.has(code)) {
        offCache.set(code, await lookup(code));
        if (offCache.size > 200) offCache.delete(offCache.keys().next().value);
      }
      const draft = offCache.get(code);
      res.json(draft ? { found: 'off', draft } : { found: null, lookup: true });
    } catch (err) {
      console.error(`[fitness] barcode ${code}: ${err.message}`);
      res.status(502).json({ error: 'barcode lookup failed: ' + err.message });
    }
  });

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
  cleanSet, cleanFood, cleanProfile, cleanMyFood, isDay, InputError, parseOffProduct, lookupOff, OFF_MAP,
};
