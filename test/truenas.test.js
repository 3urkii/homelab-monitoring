const test = require('node:test');
const assert = require('node:assert/strict');
const { parseTrueNas } = require('../lib/truenas.js');

const info = require('./fixtures/truenas-system-info.json');
const pools = require('./fixtures/truenas-pool-query.json');

test('parseTrueNas: pools become guest rows with disk usage and health', () => {
  const { host, guests } = parseTrueNas({ info, pools, alerts: [] });
  assert.equal(guests.length, 2);
  const tank = guests.find((g) => g.name === 'tank');
  assert.equal(tank.type, 'pool');
  assert.equal(tank.status, 'running');
  assert.equal(tank.healthy, true);
  assert.equal(tank.diskUsed, 2e12);
  assert.equal(tank.diskTotal, 8e12);
  const scratch = guests.find((g) => g.name === 'scratch');
  assert.equal(scratch.status, 'degraded');
  assert.equal(scratch.healthy, false);
  assert.equal(scratch.health, 'DEGRADED');

  assert.equal(host.memTotal, 34359738368);
  assert.equal(host.uptime, 86400);
  assert.deepEqual(host.loadavg, [0.5, 0.4, 0.3]);
  assert.equal(host.diskUsed, 2.9e12);
  assert.equal(host.diskTotal, 9e12);
  assert.equal(host.healthy, true);
  assert.equal(host.cpuPct, null);
});

test('parseTrueNas: only undismissed critical-level alerts make the host unhealthy', () => {
  const alerts = [
    { level: 'WARNING', dismissed: false, formatted: 'Update available' },
    { level: 'CRITICAL', dismissed: true, formatted: 'Old problem' },
    { level: 'CRITICAL', dismissed: false, formatted: 'Device /dev/sdb is causing slow I/O\nmore detail' },
  ];
  const { host } = parseTrueNas({ info, pools: [], alerts });
  assert.equal(host.healthy, false);
  assert.equal(host.alerts, 1);
  assert.equal(host.health, 'Device /dev/sdb is causing slow I/O');
  assert.equal(host.diskTotal, null, 'no pools → no disk totals');
});

test('parseTrueNas: falls back to size - free when allocated is missing', () => {
  const { guests } = parseTrueNas({ info, pools: [{ name: 'p', status: 'ONLINE', size: 100, free: 30 }], alerts: [] });
  assert.equal(guests[0].diskUsed, 70);
  assert.equal(guests[0].status, 'running');
});

const { applyLive, liveQueries } = require('../lib/truenas.js');

// Values from a live TrueNAS SCALE 25.x Graphite export.
const LIVE = {
  cpu: 1.4,
  memTotal: 67189460000,
  memAvailable: 5683994700,
  arc: 53941844000,
  netRxKbit: 29.248522,
  netTxKbit: -4517.96406,
};

test('applyLive: memory used leaves out the ZFS ARC; network sign and units fixed', () => {
  const { host } = parseTrueNas({ info, pools, alerts: [] });
  const live = applyLive(host, LIVE);
  assert.equal(live.cpuPct, 1.4);
  assert.equal(live.memTotal, 34359738368, 'keeps physmem from system.info as the total');
  assert.equal(live.memUsed, 67189460000 - 5683994700 - 53941844000);
  assert.ok(live.memUsed / 67189460000 < 0.15, 'about 11% used, not ~92%');
  assert.equal(live.arcSize, 53941844000);
  assert.ok(Math.abs(live.netRx - 3656.07) < 0.01, 'kbit/s → bytes/s');
  assert.ok(Math.abs(live.netTx - 564745.5) < 0.1, 'negative "sent" becomes a positive rate');
  assert.equal(host.cpuPct, null, 'input is not mutated');
});

test('applyLive: missing values stay null; no ARC means used = total - available', () => {
  const { host } = parseTrueNas({ info, pools, alerts: [] });
  const none = applyLive(host, { cpu: null, memTotal: null, memAvailable: null, arc: null, netRxKbit: null, netTxKbit: null });
  assert.equal(none.cpuPct, null);
  assert.equal(none.memUsed, null);
  assert.equal(none.netRx, null);
  const noArc = applyLive(host, { memTotal: 100, memAvailable: 40, arc: null });
  assert.equal(noArc.memUsed, 60);
  const clamped = applyLive(host, { memTotal: 100, memAvailable: 40, arc: 80 });
  assert.equal(clamped.memUsed, 0, 'never negative');
});

test('liveQueries: exact names for single values, regex with bridges excluded for network', () => {
  const q = liveQueries('nas-01');
  assert.equal(q.cpu, '{__name__="truenas.nas-01.truenas_cpu_usage.cpu.cpu"}');
  assert.match(q.netTxKbit, /^sum\(abs\(\{__name__=~"truenas\\\\\.nas-01\\\\\.net\\\\\.\[\^\.\]\+\\\\\.sent"/);
  assert.match(q.netRxKbit, /__name__!~".*br_\|veth/);
  assert.ok(liveQueries('a.b').cpu.includes('truenas.a.b.'), 'exact match keeps dots literal');
  assert.ok(liveQueries('a.b').netRxKbit.includes('truenas\\\\.a\\\\.b\\\\.'), 'regex escapes dots in the namespace');
  assert.ok(!liveQueries('x"y').cpu.includes('x"y'), 'quotes are escaped');
});
