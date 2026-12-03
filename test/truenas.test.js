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
