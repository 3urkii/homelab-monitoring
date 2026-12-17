const test = require('node:test');
const assert = require('node:assert/strict');
const { TasksSource } = require('../lib/modules/tasks.js');
const { makeInstance, buildToday } = require('../lib/registry.js');
const MODULES = require('../lib/modules/index.js');

const doc = (...titles) => JSON.stringify({
  version: 1,
  tasks: titles.map((title, i) => ({ id: `abcde${i}`, title, due: null, createdAt: 1, doneAt: null })),
});

function fakeLink(...results) {
  const link = { calls: 0, fetchTasks() { link.calls++; const r = results.shift(); return r instanceof Error ? Promise.reject(r) : Promise.resolve(r); } };
  return link;
}

function quiet(t) {
  const logs = [];
  t.mock.method(console, 'error', (...a) => logs.push(a.join(' ')));
  return logs;
}

test('TasksSource: caches for the ttl, then refetches', async () => {
  let now = 1000;
  const link = fakeLink(doc('a'), doc('a', 'b'));
  const s = new TasksSource({ link, now: () => now });
  assert.equal((await s.get()).tasks.length, 1);
  now += 59_000;
  await s.get();
  assert.equal(link.calls, 1);
  now += 2000;
  assert.equal((await s.get()).tasks.length, 2);
  assert.equal(link.calls, 2);
});

test('TasksSource: failure after success keeps last tasks and fetchedAt, with error; no retry for 60 s', async (t) => {
  const logs = quiet(t);
  let now = 1000;
  const link = fakeLink(doc('a'), new Error('timed out'), new Error('timed out'));
  const s = new TasksSource({ link, now: () => now });
  await s.get();
  now += 61_000;
  const r = await s.get();
  assert.deepEqual([r.tasks.length, r.fetchedAt, r.error], [1, 1000, 'timed out']);
  now += 30_000;
  await s.get();
  assert.equal(link.calls, 2, 'no retry inside the backoff');
  now += 31_000;
  await s.get();
  assert.equal(link.calls, 3);
  assert.deepEqual(logs, ['[tasks] fetch failed: timed out'], 'same message logged once');
});

test('TasksSource: never succeeded + reject -> empty tasks with error; malformed counts as failure', async (t) => {
  quiet(t);
  const s = new TasksSource({ link: fakeLink(new Error('ssh failed')) });
  assert.deepEqual(await s.get(), { tasks: [], fetchedAt: null, error: 'ssh failed' });
  const m = new TasksSource({ link: fakeLink('not json') });
  assert.equal((await m.get()).error, 'malformed tasks');
});

test('TasksSource: concurrent gets share one fetch; task text is never logged', async (t) => {
  const logs = quiet(t);
  const link = fakeLink(doc('secret title'));
  const s = new TasksSource({ link });
  const [a, b] = await Promise.all([s.get(), s.get()]);
  assert.equal(a, b);
  assert.equal(link.calls, 1);
  const bad = new TasksSource({ link: fakeLink('{"secret title"') });
  await bad.get();
  assert.ok(logs.every((l) => !l.includes('secret')));
});

test('glance: a fetch that never resolves yields a down card within the registry cut', async () => {
  const def = MODULES.find((m) => m.id === 'tasks');
  assert.deepEqual([def.area, def.enabled({}), def.enabled({ hermes: {} })], ['me', false, true]);
  const source = new TasksSource({ link: { fetchTasks: () => new Promise(() => {}) } });
  const inst = makeInstance(def, {
    access: [],
    glance: async () => require('../lib/tasks.js').tasksGlance(await source.get(), { day: '2026-12-17', now: Date.now() }),
  });
  const req = { query: {}, get: () => undefined };
  const t0 = Date.now();
  const today = await buildToday([inst], req);
  assert.ok(Date.now() - t0 < 3200);
  assert.equal(today.areas[0].cards[0].status, 'down');
});
