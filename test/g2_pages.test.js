const test = require('node:test');
const assert = require('node:assert/strict');
const { buildG2Pages } = require('../lib/g2_pages.js');

const GiB = 1024 ** 3;
const NOW = Date.parse('2026-12-05T12:00:00Z');

function guest(name, cpuPct, status = 'running') {
  return { name, status, cpuPct, memUsed: 2 * GiB, memTotal: 4 * GiB, diskUsed: 0, diskTotal: 0, uptime: 3600 };
}

function mkState() {
  return {
    lastPoll: '2026-12-05T11:59:50Z',
    globalStatus: 'degraded',
    machines: {
      pve1: {
        type: 'proxmox', label: 'proxmox-internal', status: 'up',
        host: { cpuPct: 12.4, memUsed: 8 * GiB, memTotal: 32 * GiB, diskUsed: 50, diskTotal: 100, netRx: 2048, netTx: 1024 * 1024, uptime: 90061, loadavg: [0.52, 0.4, 0.3] },
        guests: [guest('plex', 5), guest('mealie', 30), guest('old-vm', 0, 'stopped')],
      },
      nas: {
        type: 'truenas', label: 'nas', status: 'up',
        host: { cpuPct: 3, memUsed: 1, memTotal: 4, diskUsed: 0, diskTotal: 0, uptime: 60 },
        guests: [{ name: 'tank', status: 'running', health: 'ONLINE', diskUsed: 40, diskTotal: 100 }],
      },
      pve2: { type: 'proxmox', label: 'proxmox-dmz', status: 'down', error: 'connect ECONNREFUSED', host: null, guests: [] },
    },
  };
}

test('overview page lists every machine and the alert count', () => {
  const { pages, lastPoll, alertCount } = buildG2Pages(mkState(), [], NOW);
  assert.equal(lastPoll, '2026-12-05T11:59:50Z');
  assert.equal(alertCount, 0);
  assert.equal(pages[0].title, 'HOMELAB DEGRADED  2/3 up');
  assert.match(pages[0].lines[0], /^proxmox-int~ C 12%  M 25%  D 50%$/);
  assert.match(pages[0].lines[2], /^proxmox-dmz +DOWN$/);
  assert.equal(pages[0].lines.at(-1), 'no alerts');
});

test('alerts get their own page right after the overview', () => {
  const alerts = [
    { machine: 'pve1', guest: 'plex', metric: 'cpu', value: 97.2, threshold: 90, since: NOW - 12 * 60_000 },
    { machine: 'pve2', guest: null, metric: 'reachability', value: null, threshold: null, since: NOW - 3 * 3600_000 },
  ];
  const { pages } = buildG2Pages(mkState(), alerts, NOW);
  assert.equal(pages[0].lines.at(-1), '2 alerts firing');
  assert.equal(pages[1].title, 'ALERTS (2)');
  // oldest first
  assert.deepEqual(pages[1].lines, ['! proxmox-dmz DOWN 3h0m', '! proxmox-internal/plex cpu 97% >90 12m']);
});

test('machine page: host header, running guests by cpu, stopped summary', () => {
  const { pages } = buildG2Pages(mkState(), [], NOW);
  const p = pages.find((x) => x.title === 'proxmox-internal');
  assert.deepEqual(p.lines.slice(0, 4), [
    'C 12%  M 25%  D 50%',
    'up 1d1h  load 0.52',
    'net in 2.0K/s  out 1.0M/s',
    '-- 2/3 running --',
  ]);
  assert.match(p.lines[4], /^mealie +C  30%  M 2\.0G$/);
  assert.match(p.lines[5], /^plex /);
  assert.equal(p.lines[6], 'stopped: old-vm');
});

test('truenas pools show health and disk use', () => {
  const { pages } = buildG2Pages(mkState(), [], NOW);
  const p = pages.find((x) => x.title === 'nas');
  assert.equal(p.lines[3], '-- 1 pool --');
  assert.match(p.lines[4], /^tank +ONLINE +D 40%$/);
});

test('down machine page shows the error', () => {
  const { pages } = buildG2Pages(mkState(), [], NOW);
  assert.deepEqual(pages.find((x) => x.title === 'proxmox-dmz: DOWN').lines, ['connect ECONNREFUSED']);
});

test('many guests spill onto continuation pages without losing any', () => {
  const state = mkState();
  state.machines.pve1.guests = Array.from({ length: 15 }, (_, i) => guest(`g${i}`, 15 - i));
  const { pages } = buildG2Pages(state, [], NOW);
  const mine = pages.filter((p) => p.title.startsWith('proxmox-internal'));
  assert.equal(mine.length, 3);
  const listed = mine.flatMap((p) => p.lines).filter((l) => /^g\d+ /.test(l)).map((l) => l.split(' ')[0]);
  assert.deepEqual(listed, Array.from({ length: 15 }, (_, i) => `g${i}`));
  for (const p of pages) assert.ok(p.lines.length <= 8, `${p.title} has ${p.lines.length} lines`);
});

test('empty state still yields an overview page', () => {
  const { pages } = buildG2Pages({ machines: {} }, [], NOW);
  assert.equal(pages.length, 1);
  assert.equal(pages[0].title, 'HOMELAB DOWN  0/0 up');
});
