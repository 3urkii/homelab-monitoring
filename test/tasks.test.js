// Tasks data: parsing the Air's untrusted JSON, glance and brief.
const test = require('node:test');
const assert = require('node:assert/strict');
const { parseTasks, tasksGlance, tasksBrief, MAX_TASKS_BYTES, STALE_MS } = require('../lib/tasks.js');

const NOW = Date.parse('2026-12-17T10:00:00Z');
const wrap = (tasks) => JSON.stringify({ version: 1, tasks });
const t = (id, title, extra = {}) => ({ id, title, createdAt: 1, ...extra });

test('parseTasks keeps valid tasks', () => {
  const { tasks } = parseTasks(wrap([t('a1b2c3', 'Buy milk', { due: '2026-12-17' })]), { now: NOW });
  assert.deepEqual(tasks, [{ id: 'a1b2c3', title: 'Buy milk', notes: null, due: '2026-12-17', createdAt: 1, doneAt: null }]);
});

test('parseTasks drops bad entries and strips control chars', () => {
  const { tasks } = parseTasks(wrap([
    t('aaaaa1', ''),
    t('aaaaa2', 'x'.repeat(201)),
    t('aaaaa3', 'ok', { due: 'tomorrow' }),
    t('aaaaa4', 'ok', { notes: 'n'.repeat(2001) }),
    { ...t('aaaaa5', 'ok'), id: 42 },
    null,
    t('aaaaa6', 'a\u0007b\nc\td\u0085e', { extra: 'dropped' }),
  ]), { now: NOW });
  assert.deepEqual(tasks.map((x) => x.id), ['aaaaa6']);
  assert.equal(tasks[0].title, 'ab c de');
  assert.equal('extra' in tasks[0], false);
});

test('parseTasks requires ids of exactly 6 lowercase alphanumerics', () => {
  const { tasks } = parseTasks(wrap(['abc', 'ABCDEF', 'abc-12', 'abcdefg', 'abc123'].map((id) => t(id, 'x'))), { now: NOW });
  assert.deepEqual(tasks.map((x) => x.id), ['abc123']);
});

test('parseTasks caps open tasks at 500, keeping done ones', () => {
  const open = Array.from({ length: 600 }, (_, i) => t(`o${String(i).padStart(5, '0')}`, 'x'));
  const done = [t('dddddd', 'y', { doneAt: 5 })];
  const { tasks } = parseTasks(wrap([...open, ...done]), { now: NOW });
  assert.equal(tasks.filter((x) => x.doneAt === null).length, 500);
  assert.equal(tasks[0].id, 'o00000');
  assert.ok(tasks.some((x) => x.id === 'dddddd'));
});

test('parseTasks rejects malformed input', () => {
  for (const bad of ['<html>', '[]', '{"version":2,"tasks":[]}', '{"version":1}']) {
    assert.throws(() => parseTasks(bad, { now: NOW }), /malformed tasks/);
  }
  assert.equal(MAX_TASKS_BYTES, 1_000_000);
});

const fixture = () => parseTasks(wrap([
  t('uuuuuu', 'Undated', { createdAt: 1 }),
  t('tttttt', 'Today thing', { due: '2026-12-17' }),
  t('oooooo', 'Overdue thing', { due: '2026-12-16' }),
  t('d00000', 'Finished', { due: '2026-12-16', doneAt: 9 }),
]), { now: NOW }).tasks;
const ctx = { day: '2026-12-17', now: NOW };

test('tasksGlance: counts and orders open tasks', () => {
  const g = tasksGlance({ tasks: fixture(), fetchedAt: NOW, error: null }, ctx);
  assert.equal(g.status, 'up');
  assert.equal(g.hero.value, 3);
  assert.equal(g.lines.length, 4);
  assert.deepEqual(g.lines[0], [{ strong: '3' }, ' open', ' · ', { alert: '1 overdue' }]);
  assert.deepEqual(g.lines[1][0], { alert: 'Overdue thing' });
  assert.match(JSON.stringify(g.lines[2]), /Today thing/);
  assert.match(JSON.stringify(g.lines[3]), /Undated/);
});

test('tasksGlance: truncates long titles to 60 chars', () => {
  const tasks = parseTasks(wrap([t('llllll', 'z'.repeat(100))]), { now: NOW }).tasks;
  const g = tasksGlance({ tasks, fetchedAt: NOW, error: null }, ctx);
  assert.equal(JSON.stringify(g.lines[1]).includes('z'.repeat(60) + '…'), true);
  assert.equal(JSON.stringify(g.lines[1]).includes('z'.repeat(61)), false);
});

test('tasksGlance: empty, stale, error', () => {
  const empty = tasksGlance({ tasks: [], fetchedAt: NOW, error: null }, ctx);
  assert.equal(empty.status, 'idle');
  assert.equal(empty.lines[0][0].dim, 'no tasks yet');
  const stale = tasksGlance({ tasks: fixture(), fetchedAt: NOW - 11 * 60_000, error: null }, ctx);
  assert.equal(stale.status, 'degraded');
  assert.equal(stale.foot, 'not updated for 11 min');
  const down = tasksGlance({ tasks: [], fetchedAt: null, error: 'ssh failed' }, ctx);
  assert.equal(down.status, 'down');
  assert.equal(STALE_MS, 600_000);
});

test('tasksBrief: open, overdue, due today; done excluded', () => {
  const b = tasksBrief({ tasks: fixture(), fetchedAt: NOW - 60_000 }, { day: '2026-12-17', now: NOW });
  assert.equal(b.open, 3);
  assert.deepEqual(b.overdue.map((x) => x.title), ['Overdue thing']);
  assert.deepEqual(b.dueToday.map((x) => x.title), ['Today thing']);
  assert.equal(b.stale, false);
  assert.equal(tasksBrief({ tasks: [], fetchedAt: NOW - STALE_MS - 1 }, { day: '2026-12-17', now: NOW }).stale, true);
});

// Module: TasksSource caching, failure handling, glance timeout.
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
