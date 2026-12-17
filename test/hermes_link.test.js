const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');
const { HermesLink, validateHermesConfig } = require('../lib/hermes_link.js');

const CFG = { host: 'air', user: 'hermes', keyPath: '/k/id', knownHostsPath: '/k/kh' };

function fakeSpawn() {
  const calls = [];
  const spawnImpl = (cmd, args, opts) => {
    const child = new EventEmitter();
    child.stdin = new PassThrough();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.stdinData = '';
    child.stdin.on('data', (d) => { child.stdinData += d; });
    child.killed = [];
    child.kill = (sig) => { child.killed.push(sig); };
    calls.push({ cmd, args, opts, child });
    return child;
  };
  return { spawnImpl, calls };
}

const tick = () => new Promise((r) => setImmediate(r));

test('args for day and tasks', async () => {
  const { spawnImpl, calls } = fakeSpawn();
  const link = new HermesLink(CFG, { spawnImpl });
  const p = link.sendDay('{}');
  const base = ['-i', '/k/id', '-o', 'BatchMode=yes', '-o', 'IdentitiesOnly=yes', '-o', 'ConnectTimeout=5',
    '-o', 'StrictHostKeyChecking=yes', '-o', 'UserKnownHostsFile=/k/kh', 'hermes@air'];
  assert.equal(calls[0].cmd, 'ssh');
  assert.deepEqual(calls[0].args, [...base, 'day']);
  calls[0].child.emit('close', 0);
  await p;
  const t = link.fetchTasks();
  assert.deepEqual(calls[1].args, [...base, 'tasks']);
  calls[1].child.emit('close', 0);
  await t;
});

test('sendDay writes stdin, resolves on exit 0', async () => {
  const { spawnImpl, calls } = fakeSpawn();
  const p = new HermesLink(CFG, { spawnImpl }).sendDay('{"a":1}');
  await tick();
  assert.equal(calls[0].child.stdinData, '{"a":1}');
  calls[0].child.emit('close', 0);
  await p;
});

test('sendDay rejects on exit 255, message has no stderr', async () => {
  const { spawnImpl, calls } = fakeSpawn();
  const p = new HermesLink(CFG, { spawnImpl }).sendDay('{}');
  calls[0].child.stderr.write('secret task text');
  calls[0].child.emit('close', 255);
  await assert.rejects(p, (e) => /^ssh exit 255$/.test(e.message));
});

test('sendDay survives stdin EPIPE', async () => {
  const { spawnImpl, calls } = fakeSpawn();
  const p = new HermesLink(CFG, { spawnImpl }).sendDay('{}');
  calls[0].child.stdin.emit('error', Object.assign(new Error('write EPIPE'), { code: 'EPIPE' }));
  calls[0].child.emit('close', 0);
  await p;
});

test('fetchTasks resolves stdout', async () => {
  const { spawnImpl, calls } = fakeSpawn();
  const p = new HermesLink(CFG, { spawnImpl }).fetchTasks();
  calls[0].child.stdout.write('[{"id":"abc123"}]');
  await tick();
  calls[0].child.emit('close', 0);
  assert.equal(await p, '[{"id":"abc123"}]');
});

test('fetchTasks rejects past 1 MB and kills', async () => {
  const { spawnImpl, calls } = fakeSpawn();
  const p = new HermesLink(CFG, { spawnImpl }).fetchTasks();
  calls[0].child.stdout.write(Buffer.alloc(1024 * 1024 + 1, 97));
  await assert.rejects(p, /output too large/);
  assert.deepEqual(calls[0].child.killed, ['SIGKILL']);
});

test('timeout kills and rejects once', async () => {
  const { spawnImpl, calls } = fakeSpawn();
  const p = new HermesLink(CFG, { spawnImpl, timeoutMs: 50 }).fetchTasks();
  await assert.rejects(p, /timed out/);
  assert.deepEqual(calls[0].child.killed, ['SIGKILL']);
  calls[0].child.emit('close', null); // late close: no throw
});

test('sendDay uses its own longer timeout, fetchTasks keeps the short one', async () => {
  const { spawnImpl, calls } = fakeSpawn();
  const link = new HermesLink(CFG, { spawnImpl, timeoutMs: 30, sendTimeoutMs: 300 });
  assert.equal(new HermesLink(CFG).sendTimeoutMs, 15000);
  assert.equal(new HermesLink(CFG).timeoutMs, 3000);
  const p = link.sendDay('{}');
  await new Promise((r) => setTimeout(r, 100)); // past timeoutMs, inside sendTimeoutMs
  assert.deepEqual(calls[0].child.killed, []);
  calls[0].child.emit('close', 0);
  await p;
  const q = link.sendDay('{}');
  await assert.rejects(q, /timed out/);
  assert.deepEqual(calls[1].child.killed, ['SIGKILL']);
});

test('spawn error rejects with code only', async () => {
  const { spawnImpl, calls } = fakeSpawn();
  const p = new HermesLink(CFG, { spawnImpl }).fetchTasks();
  calls[0].child.emit('error', Object.assign(new Error('spawn ssh ENOENT /x'), { code: 'ENOENT' }));
  await assert.rejects(p, (e) => e.message === 'spawn ENOENT');
});

test('validateHermesConfig', () => {
  const errs = validateHermesConfig({});
  for (const f of ['host', 'user', 'keyPath', 'knownHostsPath']) assert.ok(errs.some((e) => e.includes(`hermes.${f}`)), f);
  assert.deepEqual(validateHermesConfig({ ...CFG, pushMinutes: 5, cfAccessEmails: ['a@b.c'] }), []);
  assert.ok(validateHermesConfig({ ...CFG, pushMinutes: 0 }).some((e) => e.includes('pushMinutes')));
  assert.ok(validateHermesConfig({ ...CFG, cfAccessEmails: ['x'] }).some((e) => e.includes('cfAccessEmails')));
  assert.ok(validateHermesConfig({ ...CFG, keyPath: 'rel/k' }).some((e) => e.includes('keyPath')));
  assert.ok(validateHermesConfig(null).length);
  assert.ok(validateHermesConfig({ ...CFG, host: '-oProxyCommand=x' }).some((e) => e.includes('hermes.host')));
  assert.ok(validateHermesConfig({ ...CFG, user: ' -x' }).some((e) => e.includes('hermes.user')));
});
