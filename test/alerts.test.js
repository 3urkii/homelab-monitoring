const test = require('node:test');
const assert = require('node:assert/strict');
const { AlertManager } = require('../lib/alerts.js');
const { Storage } = require('../lib/storage.js');

function mkConfig(overrides = []) {
  return {
    ntfy: { url: 'https://ntfy.sh/fake', firingPriority: 'high', resolvedPriority: 'default', firingTags: ['warning'], resolvedTags: ['white_check_mark'] },
    defaults: { cpuPct: 90, memPct: 90, diskPct: 90, forMs: 60_000, reachability: true },
    overrides,
  };
}

test('AlertManager.resolveRule: guest override beats machine override beats defaults', () => {
  const mgr = new AlertManager({
    config: mkConfig([
      { machine: 'a',                       cpuPct: 80 },
      { machine: 'a', guest: 'g1', cpuPct: 70 },
    ]),
    storage: new Storage(':memory:'),
    fetch: async () => ({ ok: true }),
  });
  assert.equal(mgr.resolveRule('a', null).cpuPct, 80, 'machine-level override applies to host');
  assert.equal(mgr.resolveRule('a', 'g1').cpuPct, 70, 'guest override wins');
  assert.equal(mgr.resolveRule('a', 'g2').cpuPct, 80, 'fallback to machine override');
  assert.equal(mgr.resolveRule('b', null).cpuPct, 90, 'fallback to defaults');
  // Non-overridden fields come from defaults
  assert.equal(mgr.resolveRule('a', 'g1').memPct, 90);
});

function mkState(machine, host) {
  return { lastPoll: null, globalStatus: 'up', machines: { [machine]: { type: 'proxmox', status: 'up', host, guests: [] } } };
}

test('AlertManager.evaluate: cpu ok→pending→firing→resolved with forMs gate', async () => {
  const calls = [];
  const storage = new Storage(':memory:');
  const mgr = new AlertManager({
    config: mkConfig(),
    storage,
    fetch: async (url, opts) => { calls.push({ url, opts }); return { ok: true }; },
  });
  const hot = { cpuPct: 95, memUsed: 0, memTotal: 100, diskUsed: 0, diskTotal: 100 };
  const cold = { cpuPct: 10, memUsed: 0, memTotal: 100, diskUsed: 0, diskTotal: 100 };

  // t=0: cpu hot, ok→pending, no POST
  await mgr.evaluate(mkState('m', hot), 0);
  assert.equal(calls.length, 0);
  // t=30s: still hot, still pending
  await mgr.evaluate(mkState('m', hot), 30_000);
  assert.equal(calls.length, 0);
  // t=60s: forMs elapsed, pending→firing, POST
  await mgr.evaluate(mkState('m', hot), 60_000);
  assert.equal(calls.length, 1);
  assert.match(calls[0].opts.headers.Title, /FIRING.*m.*cpu/);
  assert.equal(calls[0].opts.headers.Priority, 'high');
  // t=70s: still firing, no new POST
  await mgr.evaluate(mkState('m', hot), 70_000);
  assert.equal(calls.length, 1);
  // t=80s: cool, firing→ok, resolved POST
  await mgr.evaluate(mkState('m', cold), 80_000);
  assert.equal(calls.length, 2);
  assert.match(calls[1].opts.headers.Title, /OK.*m.*cpu/);
  assert.equal(calls[1].opts.headers.Priority, 'default');
  storage.close();
});

test('AlertManager.evaluate: condition flaps below forMs → no notification', async () => {
  const calls = [];
  const storage = new Storage(':memory:');
  const mgr = new AlertManager({
    config: mkConfig(),
    storage,
    fetch: async (url, opts) => { calls.push({ url, opts }); return { ok: true }; },
  });
  const hot  = { cpuPct: 95, memUsed: 0, memTotal: 100, diskUsed: 0, diskTotal: 100 };
  const cold = { cpuPct: 10, memUsed: 0, memTotal: 100, diskUsed: 0, diskTotal: 100 };
  await mgr.evaluate(mkState('m', hot),  0);
  await mgr.evaluate(mkState('m', hot),  30_000);
  await mgr.evaluate(mkState('m', cold), 40_000);
  assert.equal(calls.length, 0);
  storage.close();
});

test('AlertManager.evaluate: reachability fires immediately on scrape failure', async () => {
  const calls = [];
  const storage = new Storage(':memory:');
  const mgr = new AlertManager({
    config: mkConfig(),
    storage,
    fetch: async (url, opts) => { calls.push({ url, opts }); return { ok: true }; },
  });
  // up
  await mgr.evaluate(mkState('m', { cpuPct: 10, memUsed: 0, memTotal: 100, diskUsed: 0, diskTotal: 100 }), 0);
  assert.equal(calls.length, 0);
  // down — fires with no forMs delay
  const downState = { lastPoll: null, globalStatus: 'down', machines: { m: { type: 'proxmox', status: 'down', host: null, guests: [], error: 'boom' } } };
  await mgr.evaluate(downState, 1000);
  assert.equal(calls.length, 1);
  assert.match(calls[0].opts.headers.Title, /FIRING.*m.*reachability/);
  // still down, no new POST
  await mgr.evaluate(downState, 2000);
  assert.equal(calls.length, 1);
  // recovered
  await mgr.evaluate(mkState('m', { cpuPct: 10, memUsed: 0, memTotal: 100, diskUsed: 0, diskTotal: 100 }), 3000);
  assert.equal(calls.length, 2);
  assert.match(calls[1].opts.headers.Title, /OK.*m.*reachability/);
  storage.close();
});

test('AlertManager.evaluate: transitions persist to storage', async () => {
  const storage = new Storage(':memory:');
  const mgr = new AlertManager({
    config: mkConfig(),
    storage,
    fetch: async () => ({ ok: true }),
  });
  const hot  = { cpuPct: 95, memUsed: 0, memTotal: 100, diskUsed: 0, diskTotal: 100 };
  const cold = { cpuPct: 10, memUsed: 0, memTotal: 100, diskUsed: 0, diskTotal: 100 };
  await mgr.evaluate(mkState('m', hot),  0);
  await mgr.evaluate(mkState('m', hot),  60_000);
  await mgr.evaluate(mkState('m', cold), 120_000);
  const events = storage.listAlertEvents({ limit: 10 });
  assert.equal(events.length, 2);
  assert.equal(events[1].kind, 'firing');
  assert.equal(events[0].kind, 'resolved');
  assert.equal(events[1].value, 95);
  assert.equal(events[1].threshold, 90);
  storage.close();
});

test('AlertManager.evaluate: ntfy failure does not prevent event row or block next call', async () => {
  const storage = new Storage(':memory:');
  const mgr = new AlertManager({
    config: mkConfig(),
    storage,
    fetch: async () => { throw new Error('network'); },
  });
  const hot  = { cpuPct: 95, memUsed: 0, memTotal: 100, diskUsed: 0, diskTotal: 100 };
  await mgr.evaluate(mkState('m', hot), 0);
  await mgr.evaluate(mkState('m', hot), 60_000);
  const events = storage.listAlertEvents({ limit: 10 });
  assert.equal(events.length, 1);
  assert.equal(events[0].kind, 'firing');
  storage.close();
});

test('AlertManager: rehydrates firing state from storage on construct', async () => {
  const storage = new Storage(':memory:');
  // Seed: a firing event with no later resolved for m/_host/cpu
  storage.insertAlertEvent({ ts: 1000, machine: 'm', guest: null, metric: 'cpu', kind: 'firing', value: 95, threshold: 90, message: 'cpu hot' });

  const calls = [];
  const mgr = new AlertManager({
    config: mkConfig(),
    storage,
    fetch: async (url, opts) => { calls.push({ url, opts }); return { ok: true }; },
  });

  const hot  = { cpuPct: 95, memUsed: 0, memTotal: 100, diskUsed: 0, diskTotal: 100 };
  const cold = { cpuPct: 10, memUsed: 0, memTotal: 100, diskUsed: 0, diskTotal: 100 };

  // First evaluate with condition still hot → must NOT re-fire
  await mgr.evaluate(mkState('m', hot), 10_000);
  assert.equal(calls.length, 0);

  // Cool down → resolved POST fires
  await mgr.evaluate(mkState('m', cold), 11_000);
  assert.equal(calls.length, 1);
  assert.match(calls[0].opts.headers.Title, /OK.*m.*cpu/);
  storage.close();
});

test('AlertManager.getActive: returns currently-firing rules from in-memory state', async () => {
  const storage = new Storage(':memory:');
  const mgr = new AlertManager({
    config: mkConfig(),
    storage,
    fetch: async () => ({ ok: true }),
  });
  const hot = { cpuPct: 95, memUsed: 0, memTotal: 100, diskUsed: 0, diskTotal: 100 };
  await mgr.evaluate(mkState('m', hot), 0);
  await mgr.evaluate(mkState('m', hot), 60_000);
  const active = mgr.getActive();
  assert.equal(active.length, 1);
  assert.equal(active[0].machine, 'm');
  assert.equal(active[0].metric, 'cpu');
  assert.equal(active[0].value, 95);
  assert.equal(active[0].since, 60_000);
  storage.close();
});

test('AlertManager.evaluate: guest reachability ignored when guest has never been running', async () => {
  const calls = [];
  const storage = new Storage(':memory:');
  const mgr = new AlertManager({
    config: mkConfig(),
    storage,
    fetch: async (url, opts) => { calls.push({ url, opts }); return { ok: true }; },
  });
  const stateWithStoppedGuest = {
    lastPoll: null, globalStatus: 'up',
    machines: { m: {
      type: 'proxmox', status: 'up',
      host: { cpuPct: 10, memUsed: 0, memTotal: 100, diskUsed: 0, diskTotal: 100 },
      guests: [{ name: 'g1', status: 'stopped', cpuPct: 0, memUsed: 0, memTotal: 100, diskUsed: 0, diskTotal: 100 }],
    }},
  };
  await mgr.evaluate(stateWithStoppedGuest, 0);
  await mgr.evaluate(stateWithStoppedGuest, 1000);
  assert.equal(calls.length, 0);
  storage.close();
});

test('AlertManager.evaluate: guest reachability fires when previously-running guest goes down', async () => {
  const calls = [];
  const storage = new Storage(':memory:');
  const mgr = new AlertManager({
    config: mkConfig(),
    storage,
    fetch: async (url, opts) => { calls.push({ url, opts }); return { ok: true }; },
  });
  const host = { cpuPct: 10, memUsed: 0, memTotal: 100, diskUsed: 0, diskTotal: 100 };
  const running = { name: 'g1', status: 'running', cpuPct: 0, memUsed: 0, memTotal: 100, diskUsed: 0, diskTotal: 100 };
  const stopped = { ...running, status: 'stopped' };
  const mk = (guest) => ({
    lastPoll: null, globalStatus: 'up',
    machines: { m: { type: 'proxmox', status: 'up', host, guests: [guest] } },
  });

  await mgr.evaluate(mk(running), 0);
  assert.equal(calls.length, 0);
  await mgr.evaluate(mk(stopped), 1000);
  assert.equal(calls.length, 1);
  assert.match(calls[0].opts.headers.Title, /FIRING.*m\/g1.*reachability/);
  // still stopped — idempotent
  await mgr.evaluate(mk(stopped), 2000);
  assert.equal(calls.length, 1);
  // recovered
  await mgr.evaluate(mk(running), 3000);
  assert.equal(calls.length, 2);
  assert.match(calls[1].opts.headers.Title, /OK.*m\/g1.*reachability/);
  storage.close();
});

test('AlertManager: rehydrates guest reachability and resolves on recovery', async () => {
  const storage = new Storage(':memory:');
  storage.insertAlertEvent({ ts: 500, machine: 'm', guest: 'g1', metric: 'reachability', kind: 'firing', value: null, threshold: null, message: 'unreachable' });

  const calls = [];
  const mgr = new AlertManager({
    config: mkConfig(),
    storage,
    fetch: async (url, opts) => { calls.push({ url, opts }); return { ok: true }; },
  });

  const host = { cpuPct: 10, memUsed: 0, memTotal: 100, diskUsed: 0, diskTotal: 100 };
  const stoppedState = {
    lastPoll: null, globalStatus: 'up',
    machines: { m: { type: 'proxmox', status: 'up', host, guests: [{ name: 'g1', status: 'stopped', cpuPct: 0, memUsed: 0, memTotal: 100, diskUsed: 0, diskTotal: 100 }] } },
  };
  const runningState = {
    lastPoll: null, globalStatus: 'up',
    machines: { m: { type: 'proxmox', status: 'up', host, guests: [{ name: 'g1', status: 'running', cpuPct: 0, memUsed: 0, memTotal: 100, diskUsed: 0, diskTotal: 100 }] } },
  };

  // First poll: guest still stopped — should NOT re-fire (state was rehydrated)
  await mgr.evaluate(stoppedState, 1000);
  assert.equal(calls.length, 0);
  // Recovery — resolved POST
  await mgr.evaluate(runningState, 2000);
  assert.equal(calls.length, 1);
  assert.match(calls[0].opts.headers.Title, /OK.*m\/g1.*reachability/);
  storage.close();
});

test('AlertManager.#notify: non-2xx ntfy response logs error but does not throw', async () => {
  const errs = [];
  const origErr = console.error;
  console.error = (msg) => { errs.push(msg); };
  try {
    const storage = new Storage(':memory:');
    const mgr = new AlertManager({
      config: mkConfig(),
      storage,
      fetch: async () => ({ ok: false, status: 429 }),
    });
    const hot  = { cpuPct: 95, memUsed: 0, memTotal: 100, diskUsed: 0, diskTotal: 100 };
    await mgr.evaluate(mkState('m', hot), 0);
    await mgr.evaluate(mkState('m', hot), 60_000);
    assert.ok(errs.some((e) => /429/.test(String(e))), 'expected 429 to appear in error log');
    storage.close();
  } finally {
    console.error = origErr;
  }
});

test('AlertManager.evaluate: mute=true on guest skips all alert evaluation', async () => {
  const calls = [];
  const storage = new Storage(':memory:');
  const mgr = new AlertManager({
    config: mkConfig([{ machine: 'm', guest: 'g1', mute: true }]),
    storage,
    fetch: async (url, opts) => { calls.push({ url, opts }); return { ok: true }; },
  });
  const host = { cpuPct: 10, memUsed: 0, memTotal: 100, diskUsed: 0, diskTotal: 100 };
  const hotGuest = { name: 'g1', status: 'running', cpuPct: 99, memUsed: 99, memTotal: 100, diskUsed: 99, diskTotal: 100 };
  const mk = (guest) => ({
    lastPoll: null, globalStatus: 'up',
    machines: { m: { type: 'proxmox', status: 'up', host, guests: [guest] } },
  });
  // Hot for well past forMs — would normally fire cpu/mem/disk
  await mgr.evaluate(mk(hotGuest), 0);
  await mgr.evaluate(mk(hotGuest), 60_000);
  await mgr.evaluate(mk(hotGuest), 120_000);
  // Then guest goes away — would normally fire reachability
  await mgr.evaluate(mk({ ...hotGuest, status: 'stopped' }), 130_000);
  assert.equal(calls.length, 0);
  assert.equal(mgr.getActive().length, 0);
  storage.close();
});

test('AlertManager.evaluate: adding mute auto-resolves currently-firing alerts', async () => {
  const calls = [];
  const storage = new Storage(':memory:');
  let overrides = [];
  // Wrap config so we can flip mute on after firing
  const config = {
    ntfy: { url: 'https://ntfy.sh/fake', firingPriority: 'high', resolvedPriority: 'default', firingTags: ['warning'], resolvedTags: ['white_check_mark'] },
    defaults: { cpuPct: 90, memPct: 90, diskPct: 90, forMs: 60_000, reachability: true },
    get overrides() { return overrides; },
  };
  const mgr = new AlertManager({
    config,
    storage,
    fetch: async (url, opts) => { calls.push({ url, opts }); return { ok: true }; },
  });
  const hot = { cpuPct: 95, memUsed: 0, memTotal: 100, diskUsed: 0, diskTotal: 100 };
  await mgr.evaluate(mkState('m', hot), 0);
  await mgr.evaluate(mkState('m', hot), 60_000);
  assert.equal(calls.length, 1);
  assert.match(calls[0].opts.headers.Title, /FIRING.*m.*cpu/);
  // Mute the host — next eval should auto-resolve
  overrides = [{ machine: 'm', mute: true }];
  await mgr.evaluate(mkState('m', hot), 70_000);
  assert.equal(calls.length, 2);
  assert.match(calls[1].opts.headers.Title, /OK.*m.*cpu/);
  assert.equal(mgr.getActive().length, 0);
  // Subsequent polls while still muted: no new alerts
  await mgr.evaluate(mkState('m', hot), 130_000);
  assert.equal(calls.length, 2);
  storage.close();
});

test('AlertManager.evaluate: machine-level mute silences host and all guests', async () => {
  const calls = [];
  const storage = new Storage(':memory:');
  const mgr = new AlertManager({
    config: mkConfig([{ machine: 'm', mute: true }]),
    storage,
    fetch: async (url, opts) => { calls.push({ url, opts }); return { ok: true }; },
  });
  const hotHost = { cpuPct: 99, memUsed: 99, memTotal: 100, diskUsed: 99, diskTotal: 100 };
  const hotGuest = { name: 'g1', status: 'running', cpuPct: 99, memUsed: 99, memTotal: 100, diskUsed: 99, diskTotal: 100 };
  const downState = { lastPoll: null, globalStatus: 'down', machines: { m: { type: 'proxmox', status: 'down', host: null, guests: [], error: 'boom' } } };
  await mgr.evaluate({ lastPoll: null, globalStatus: 'up', machines: { m: { type: 'proxmox', status: 'up', host: hotHost, guests: [hotGuest] } } }, 0);
  await mgr.evaluate({ lastPoll: null, globalStatus: 'up', machines: { m: { type: 'proxmox', status: 'up', host: hotHost, guests: [hotGuest] } } }, 60_000);
  // Even when host goes down, no reachability alert
  await mgr.evaluate(downState, 70_000);
  assert.equal(calls.length, 0);
  assert.equal(mgr.getActive().length, 0);
  storage.close();
});

test('AlertManager.evaluate: deleted guest resolves stuck alert and forgets state', async () => {
  const calls = [];
  const storage = new Storage(':memory:');
  const mgr = new AlertManager({
    config: mkConfig(),
    storage,
    fetch: async (url, opts) => { calls.push({ url, opts }); return { ok: true }; },
  });
  const host = { cpuPct: 10, memUsed: 0, memTotal: 100, diskUsed: 0, diskTotal: 100 };
  const running = { name: 'g1', status: 'running', cpuPct: 0, memUsed: 0, memTotal: 100, diskUsed: 0, diskTotal: 100 };
  const stopped = { ...running, status: 'stopped' };
  const mk = (guests) => ({
    lastPoll: null, globalStatus: 'up',
    machines: { m: { type: 'proxmox', status: 'up', host, guests } },
  });
  // Guest seen running, then stopped → reachability fires
  await mgr.evaluate(mk([running]), 0);
  await mgr.evaluate(mk([stopped]), 1000);
  assert.equal(calls.length, 1);
  assert.match(calls[0].opts.headers.Title, /FIRING.*m\/g1.*reachability/);
  assert.equal(mgr.getActive().length, 1);
  // Guest deleted from Proxmox — disappears from m.guests entirely
  await mgr.evaluate(mk([]), 2000);
  assert.equal(calls.length, 2);
  assert.match(calls[1].opts.headers.Title, /OK.*m\/g1.*reachability/);
  assert.equal(mgr.getActive().length, 0);
  // Subsequent polls — no churn, state stays clean
  await mgr.evaluate(mk([]), 3000);
  assert.equal(calls.length, 2);
  storage.close();
});

test('AlertManager.evaluate: deleted guest cleanup skipped when host is unreachable', async () => {
  const calls = [];
  const storage = new Storage(':memory:');
  const mgr = new AlertManager({
    config: mkConfig(),
    storage,
    fetch: async (url, opts) => { calls.push({ url, opts }); return { ok: true }; },
  });
  const host = { cpuPct: 10, memUsed: 0, memTotal: 100, diskUsed: 0, diskTotal: 100 };
  const running = { name: 'g1', status: 'running', cpuPct: 0, memUsed: 0, memTotal: 100, diskUsed: 0, diskTotal: 100 };
  const stopped = { ...running, status: 'stopped' };
  const mkUp = (guests) => ({ lastPoll: null, globalStatus: 'up', machines: { m: { type: 'proxmox', status: 'up', host, guests } } });
  const downState = { lastPoll: null, globalStatus: 'down', machines: { m: { type: 'proxmox', status: 'down', host: null, guests: [], error: 'boom' } } };
  await mgr.evaluate(mkUp([running]), 0);
  await mgr.evaluate(mkUp([stopped]), 1000);
  assert.equal(calls.length, 1);
  // Host scrape fails → guests array is empty but we shouldn't decide they're deleted
  await mgr.evaluate(downState, 2000);
  // Host reachability fires, guest reachability stays firing (no resolve for g1)
  const okCalls = calls.filter((c) => /OK.*g1.*reachability/.test(c.opts.headers.Title));
  assert.equal(okCalls.length, 0, 'guest must NOT be marked resolved while host is down');
  storage.close();
});

test('AlertManager.evaluate: ntfy title uses machine.label when set', async () => {
  const calls = [];
  const storage = new Storage(':memory:');
  const mgr = new AlertManager({
    config: mkConfig(),
    storage,
    fetch: async (url, opts) => { calls.push({ url, opts }); return { ok: true }; },
  });
  const hot = { cpuPct: 95, memUsed: 0, memTotal: 100, diskUsed: 0, diskTotal: 100 };
  const labeledState = {
    lastPoll: null, globalStatus: 'up',
    machines: { 'pve01': { type: 'proxmox', label: 'proxmox-dmz', status: 'up', host: hot, guests: [] } },
  };
  await mgr.evaluate(labeledState, 0);
  await mgr.evaluate(labeledState, 60_000);
  assert.equal(calls.length, 1);
  assert.match(calls[0].opts.headers.Title, /FIRING.*proxmox-dmz.*cpu/);
  assert.doesNotMatch(calls[0].opts.headers.Title, /pve01/);
  storage.close();
});

test('AlertManager.evaluate: unhealthy pool fires health immediately, no reachability alert', async () => {
  const calls = [];
  const storage = new Storage(':memory:');
  const mgr = new AlertManager({ config: mkConfig(), storage, fetch: async (url, opts) => { calls.push(opts); return { ok: true }; } });
  const state = (pool) => ({ machines: { nas: { type: 'truenas', status: 'up', host: { healthy: true, health: 'OK' }, guests: [pool] } } });
  const online = { name: 'tank', type: 'pool', status: 'running', healthy: true, health: 'ONLINE', diskUsed: 1, diskTotal: 10 };
  const degraded = { ...online, status: 'degraded', healthy: false, health: 'DEGRADED' };

  await mgr.evaluate(state(online), 0);
  assert.equal(calls.length, 0);
  await mgr.evaluate(state(degraded), 1000);
  assert.equal(calls.length, 1, 'only the health alert fires');
  assert.match(calls[0].headers.Title, /\[FIRING\] nas\/tank health/);
  assert.equal(calls[0].body, 'health: DEGRADED');
  assert.deepEqual(mgr.getActive().map((a) => a.metric), ['health']);
  await mgr.evaluate(state(degraded), 2000);
  assert.equal(calls.length, 1, 'no re-notify');
  await mgr.evaluate(state(online), 3000);
  assert.equal(calls.length, 2);
  assert.match(calls[1].headers.Title, /\[OK\] nas\/tank health/);
});

test('AlertManager.evaluate: health: false override silences health alerts', async () => {
  const calls = [];
  const mgr = new AlertManager({ config: mkConfig([{ machine: 'nas', health: false }]), storage: new Storage(':memory:'), fetch: async (u, o) => { calls.push(o); return { ok: true }; } });
  await mgr.evaluate({ machines: { nas: { type: 'truenas', status: 'up', host: { healthy: false, health: 'boom' }, guests: [] } } }, 0);
  assert.equal(calls.length, 0);
});
