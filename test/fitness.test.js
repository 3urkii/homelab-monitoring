const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const express = require('express');
const {
  NUTRIENTS, validateFitnessConfig, FitnessStore, registerFitnessRoutes, cleanSet, cleanFood, cleanProfile, isDay,
  cleanMyFood, parseOffProduct, lookupOff,
} = require('../lib/fitness.js');

// Synthetic data only: never commit a real log as a fixture.
function tmpStore() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fitness-test-'));
  const store = new FitnessStore({ dbPath: path.join(dir, 'nested', 'fitness.db') });
  return { dir, store };
}
const aSet = (o = {}) => ({ id: 's1', t: 1_800_000_000_000, ex: 'Pull-up', lvl: 'Full', kind: 'r', v: 8, band: '', note: '', ...o });
const aFood = (o = {}) => ({
  id: 'f1', t: 1_800_000_000_000, fid: '11457', name: 'Spinach, raw', g: 60, qty: 2, unit: '0', label: '2 × 1 cup',
  n: NUTRIENTS.map((_, i) => (i === 17 ? null : i + 0.5)), ...o,
});

test('validateFitnessConfig', () => {
  assert.deepEqual(validateFitnessConfig({}), []);
  assert.deepEqual(validateFitnessConfig({ dbPath: '/x/f.db', cfAccessEmails: ['me@x.y'] }), []);
  assert.ok(validateFitnessConfig({ dbPath: '' }).some((e) => /dbPath/.test(e)));
  assert.ok(validateFitnessConfig({ cfAccessEmails: ['nope'] }).some((e) => /cfAccessEmails/.test(e)));
  assert.deepEqual(validateFitnessConfig(null), ['fitness must be an object']);
  assert.deepEqual(validateFitnessConfig({ barcodeLookup: false }), []);
  assert.ok(validateFitnessConfig({ barcodeLookup: 'no' }).some((e) => /barcodeLookup/.test(e)));
});

test('isDay accepts real calendar days only', () => {
  assert.ok(isDay('2026-12-15'));
  assert.ok(isDay('2028-02-29'));
  assert.ok(!isDay('2026-02-30'));
  assert.ok(!isDay('2026-1-5'));
  assert.ok(!isDay('../etc'));
});

test('cleanSet trims text and rejects bad values', () => {
  assert.equal(cleanSet(aSet({ ex: '  Front   lever ' })).ex, 'Front lever');
  assert.throws(() => cleanSet(aSet({ kind: 'x' })), /kind/);
  assert.throws(() => cleanSet(aSet({ v: -1 })), /v must/);
  assert.throws(() => cleanSet(aSet({ v: Number.NaN })), /v must/);
  assert.throws(() => cleanSet(aSet({ ex: '   ' })), /ex is required/);
  assert.throws(() => cleanSet(aSet({ id: 'a/b' })), /id must/);
  assert.throws(() => cleanSet(aSet({ note: 'x'.repeat(201) })), /note/);
});

test('cleanFood keeps nulls (unknown) distinct from zero and checks the nutrient array', () => {
  const f = cleanFood(aFood());
  assert.equal(f.n[17], null);
  assert.equal(f.n[0], 0.5);
  assert.throws(() => cleanFood(aFood({ n: [1, 2] })), /n must be an array/);
  assert.throws(() => cleanFood(aFood({ n: NUTRIENTS.map(() => 'x') })), /n\[0\]/);
  assert.throws(() => cleanFood(aFood({ unit: 'cup' })), /unit/);
});

test('cleanProfile falls back to defaults for unknown values', () => {
  assert.deepEqual(cleanProfile({ sex: 'f', age: '51', kg: 70 }), { sex: 'f', age: '51', kg: 70 });
  assert.deepEqual(cleanProfile({ sex: 'z', age: '5', kg: '' }), { sex: 'm', age: '19', kg: null });
  assert.throws(() => cleanProfile({ kg: 9999 }), /kg/);
});

test('FitnessStore round-trips sets, foods and profile in the page shape', () => {
  const { dir, store } = tmpStore();
  try {
    assert.deepEqual(store.log(), { profile: { sex: 'm', age: '19', kg: null }, myFoods: [], days: {} });
    store.addSet('2026-12-15', aSet());
    store.addSet('2026-12-15', aSet({ id: 's2', t: 1_800_000_000_500, ex: 'L-sit', kind: 'h', v: 20 }));
    store.addFood('2026-12-14', aFood());
    store.setProfile({ sex: 'f', age: '31', kg: 62.5 });
    const log = store.log();
    assert.deepEqual(log.profile, { sex: 'f', age: '31', kg: 62.5 });
    assert.deepEqual(log.days['2026-12-15'].sets.map((s) => s.id), ['s1', 's2']);
    assert.equal(log.days['2026-12-15'].sets[1].kind, 'h');
    assert.equal(log.days['2026-12-14'].foods[0].n[17], null);
    assert.equal(log.days['2026-12-14'].sets.length, 0);
    // re-adding the same id (undo of a delete) replaces, never duplicates
    store.addSet('2026-12-15', aSet({ v: 9 }));
    assert.equal(store.log().days['2026-12-15'].sets.find((s) => s.id === 's1').v, 9);
    assert.equal(store.deleteSet('s1'), 1);
    assert.equal(store.deleteFood('f1'), 1);
    assert.equal(store.deleteFood('f1'), 0);
    assert.throws(() => store.addSet('2026-13-01', aSet()), /day/);
  } finally {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('importDays replaces only the days it names, and is all-or-nothing', () => {
  const { dir, store } = tmpStore();
  try {
    store.addSet('2026-12-01', aSet({ id: 'keep' }));
    store.addSet('2026-12-02', aSet({ id: 'old' }));
    assert.equal(store.importDays({ '2026-12-02': { sets: [aSet({ id: 'new' })], foods: [aFood()] } }), 1);
    let days = store.log().days;
    assert.deepEqual(days['2026-12-01'].sets.map((s) => s.id), ['keep']);
    assert.deepEqual(days['2026-12-02'].sets.map((s) => s.id), ['new']);
    assert.equal(days['2026-12-02'].foods.length, 1);
    assert.throws(() => store.importDays({ '2026-12-01': { sets: [] }, '2026-12-03': { sets: [aSet({ kind: 'bad' })] } }), /kind/);
    days = store.log().days;
    assert.deepEqual(days['2026-12-01'].sets.map((s) => s.id), ['keep'], 'a failed import changes nothing');
    assert.throws(() => store.importDays([]), /days must be an object/);
  } finally {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('registerFitnessRoutes: page, food table, API and Cloudflare Access gate', async () => {
  const { dir, store } = tmpStore();
  const pagePath = path.join(dir, 'fitness.html');
  fs.writeFileSync(pagePath, '<!doctype html><title>fitness</title>');
  const foodsPath = path.join(dir, 'foods.json.gz');
  fs.writeFileSync(foodsPath, zlib.gzipSync(JSON.stringify([['01001', 'Butter, salted', 1, NUTRIENTS.map(() => 1), []]])));
  const app = express(); // no global body parser, like dev.js: the routes bring their own
  registerFitnessRoutes(app, store, { cfAccessEmails: ['me@example.com'], pagePath, foodsPath });
  const server = app.listen(0);
  const base = `http://127.0.0.1:${server.address().port}`;
  const send = (method, url, body, headers = {}) => fetch(base + url, {
    method, headers: { 'Content-Type': 'application/json', ...headers }, body: body ? JSON.stringify(body) : undefined,
  });
  try {
    const page = await fetch(`${base}/fitness`);
    assert.equal(page.status, 200);
    assert.equal(page.headers.get('cache-control'), 'no-store');

    const foods = await fetch(`${base}/fitness/foods.json`); // fetch sends Accept-Encoding: gzip and decodes it
    assert.equal(foods.status, 200);
    assert.equal((await foods.json())[0][1], 'Butter, salted');

    assert.equal((await send('POST', '/api/fitness/sets', { day: '2026-12-15', set: aSet() })).status, 200);
    assert.equal((await send('POST', '/api/fitness/foods', { day: '2026-12-15', food: aFood() })).status, 200);
    const bad = await send('POST', '/api/fitness/sets', { day: '2026-12-15', set: aSet({ v: 'lots' }) });
    assert.equal(bad.status, 400);
    assert.match((await bad.json()).error, /v must/);
    assert.equal((await send('PUT', '/api/fitness/profile', { sex: 'f', age: '31', kg: 60 })).status, 200);

    const log = await (await fetch(`${base}/api/fitness/log`)).json();
    assert.equal(log.days['2026-12-15'].sets[0].ex, 'Pull-up');
    assert.equal(log.days['2026-12-15'].foods[0].name, 'Spinach, raw');
    assert.equal(log.profile.sex, 'f');

    const exp = await fetch(`${base}/api/fitness/export`);
    assert.match(exp.headers.get('content-disposition'), /attachment/);
    assert.deepEqual((await exp.json()).nutrients, NUTRIENTS);

    assert.deepEqual(await (await send('DELETE', '/api/fitness/sets/s1')).json(), { deleted: 1 });
    assert.equal((await send('DELETE', '/api/fitness/sets/..%2Fx')).status, 400);
    assert.equal((await send('POST', '/api/fitness/import', { days: { '2026-12-16': { sets: [aSet({ id: 's9' })] } } })).status, 200);

    // Through Cloudflare Access only the listed email gets in; LAN/Tailscale requests carry no header.
    const blocked = await fetch(`${base}/api/fitness/log`, { headers: { 'Cf-Access-Authenticated-User-Email': 'family@example.com' } });
    assert.equal(blocked.status, 403);
    const blockedWrite = await send('POST', '/api/fitness/sets', { day: '2026-12-15', set: aSet({ id: 'zz' }) }, { 'Cf-Access-Authenticated-User-Email': 'family@example.com' });
    assert.equal(blockedWrite.status, 403);
    const allowed = await fetch(`${base}/api/fitness/log`, { headers: { 'Cf-Access-Authenticated-User-Email': 'ME@example.com' } });
    assert.equal(allowed.status, 200);
  } finally {
    server.close();
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('food table: shipped file parses and matches the nutrient order', () => {
  const file = path.join(__dirname, '..', 'private', 'fitness-foods.json.gz');
  const foods = JSON.parse(zlib.gunzipSync(fs.readFileSync(file)).toString('utf8'));
  assert.ok(foods.length > 8000);
  for (const f of foods.slice(0, 50)) {
    assert.equal(f[3].length, NUTRIENTS.length);
    assert.ok(Array.isArray(f[4]));
  }
  const spinach = foods.find((f) => f[1] === 'Spinach, raw');
  assert.ok(spinach, 'spinach is in the table');
  assert.equal(spinach[3][NUTRIENTS.indexOf('kcal')], 23);
});

const aMyFood = (o = {}) => ({
  id: 'm1', name: 'Skyr, plain', brand: 'Testbrand', barcode: '1234567890128', source: 'off', base: '01256',
  servingG: 150, servingLabel: '1 cup', n: NUTRIENTS.map((_, i) => (i < 5 ? 10 : null)), label: ['kcal', 'prot', 'bogus'], t: 1_800_000_000_000, ...o,
});
// Shaped like an Open Food Facts API v2 product (synthetic values): per-100 g nutriments in grams.
const offBody = {
  status: 1,
  product: {
    product_name: '  Skyr   nature 0% ', brands: 'Testbrand, Other', serving_size: '1 pot (150 g)', serving_quantity: 150,
    nutriments: {
      'energy-kcal_100g': 57, proteins_100g: 10, fat_100g: 0.2, carbohydrates_100g: 3.6, sodium_100g: 0.04,
      calcium_100g: 0.15, 'vitamin-d_100g': 1e-6, 'vitamin-b12_100g': 6e-7, fiber_100g: '', iron_100g: -1,
    },
  },
};

test('cleanMyFood validates saved foods', () => {
  const f = cleanMyFood(aMyFood());
  assert.deepEqual(f.label, ['kcal', 'prot']);
  assert.equal(f.n[5], null);
  assert.throws(() => cleanMyFood(aMyFood({ barcode: '12ab' })), /barcode/);
  assert.throws(() => cleanMyFood(aMyFood({ source: 'web' })), /source/);
  assert.throws(() => cleanMyFood(aMyFood({ servingG: 0 })), /servingG/);
  assert.equal(cleanMyFood(aMyFood({ barcode: '' })).barcode, '');
});

test('parseOffProduct converts grams to each nutrient unit and keeps gaps as null', () => {
  const d = parseOffProduct('1234567890128', offBody);
  const v = (k) => d.n[NUTRIENTS.indexOf(k)];
  assert.equal(d.name, 'Skyr nature 0%');
  assert.equal(d.brand, 'Testbrand');
  assert.equal(d.servingG, 150);
  assert.equal(d.source, 'off');
  assert.equal(v('kcal'), 57);
  assert.equal(v('na'), 40);        // 0.04 g -> 40 mg
  assert.equal(v('ca'), 150);       // g -> mg
  assert.equal(v('vd'), 1);         // g -> µg
  assert.equal(v('b12'), 0.6);      // g -> µg
  assert.equal(v('fib'), null);     // empty string is unknown, not zero
  assert.equal(v('fe'), null);      // negative is rejected
  assert.equal(v('mg'), null);
  assert.deepEqual(d.label.sort(), ['b12', 'ca', 'carb', 'fat', 'kcal', 'na', 'prot', 'vd'].sort());
  assert.equal(parseOffProduct('1', { status: 0 }), null);
  // kJ only and salt only
  const kj = parseOffProduct('1', { status: 1, product: { nutriments: { energy_100g: 418.4, energy_unit: 'kJ', salt_100g: 1 } } });
  assert.equal(kj.n[NUTRIENTS.indexOf('kcal')], 100);
  assert.equal(kj.n[NUTRIENTS.indexOf('na')], 400);
  assert.equal(kj.servingG, 100);
});

test('lookupOff: 404 is not found, other errors throw', async () => {
  const fake = (status, body) => async (url, opts) => {
    assert.match(url, /^https:\/\/world\.openfoodfacts\.org\/api\/v2\/product\/1234567890128\.json\?fields=/);
    assert.match(opts.headers['User-Agent'], /homelab-dashboard-fitness/);
    return { status, ok: status === 200, json: async () => body };
  };
  assert.equal((await lookupOff('1234567890128', { fetchImpl: fake(200, offBody) })).name, 'Skyr nature 0%');
  assert.equal(await lookupOff('1234567890128', { fetchImpl: fake(404, {}) }), null);
  await assert.rejects(lookupOff('1234567890128', { fetchImpl: fake(500, {}) }), /HTTP 500/);
});

test('my foods and barcode routes: saved food first, then Open Food Facts, cached', async () => {
  const { dir, store } = tmpStore();
  let calls = 0;
  const lookup = async (code) => { calls++; return code === '1234567890128' ? parseOffProduct(code, offBody) : null; };
  const app = express();
  registerFitnessRoutes(app, store, { pagePath: __filename, lookup });
  const off = express();
  registerFitnessRoutes(off, store, { pagePath: __filename, barcodeLookup: false, lookup });
  const server = app.listen(0), server2 = off.listen(0);
  const base = `http://127.0.0.1:${server.address().port}`, base2 = `http://127.0.0.1:${server2.address().port}`;
  const put = (id, body) => fetch(`${base}/api/fitness/myfoods/${id}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  try {
    assert.equal((await fetch(`${base}/api/fitness/barcode/12ab`)).status, 400);
    let r = await (await fetch(`${base}/api/fitness/barcode/1234567890128`)).json();
    assert.equal(r.found, 'off');
    assert.equal(r.draft.n[NUTRIENTS.indexOf('ca')], 150);
    await fetch(`${base}/api/fitness/barcode/1234567890128`);
    assert.equal(calls, 1, 'second lookup comes from the cache');
    r = await (await fetch(`${base}/api/fitness/barcode/9999999999994`)).json();
    assert.deepEqual(r, { found: null, lookup: true });
    assert.equal(calls, 2);

    assert.equal((await put('m1', aMyFood({ id: 'ignored' }))).status, 200);
    assert.equal((await put('m2', aMyFood({ barcode: 'x' }))).status, 400);
    r = await (await fetch(`${base}/api/fitness/barcode/1234567890128`)).json();
    assert.equal(r.found, 'mine');
    assert.equal(r.food.id, 'm1', 'id comes from the URL');
    assert.equal(calls, 2, 'a saved food answers without calling out');
    const log = await (await fetch(`${base}/api/fitness/log`)).json();
    assert.deepEqual(log.myFoods.map((f) => f.name), ['Skyr, plain']);

    r = await (await fetch(`${base2}/api/fitness/barcode/5555555555557`)).json();
    assert.deepEqual(r, { found: null, lookup: false });
    assert.equal(calls, 2, 'barcodeLookup: false never calls out');

    assert.deepEqual(await (await fetch(`${base}/api/fitness/myfoods/m1`, { method: 'DELETE' })).json(), { deleted: 1 });
    assert.equal((await (await fetch(`${base}/api/fitness/log`)).json()).myFoods.length, 0);
    // a food logged from a saved food keeps working after the saved food is deleted
    const food = { ...aFood({ id: 'f9', fid: 'my:m1', unit: '0' }) };
    assert.equal((await fetch(`${base}/api/fitness/foods`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ day: '2026-12-15', food }) })).status, 200);
  } finally {
    server.close(); server2.close(); store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
