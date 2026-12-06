const test = require('node:test');
const assert = require('node:assert/strict');
const { buildG2Pages, ROWS_PER_PAGE } = require('../lib/g2_pages.js');

const GiB = 1024 ** 3;
const NOW = Date.parse('2026-12-05T12:00:00Z');

function guest(name, cpuPct, status = 'running') {
  return { name, status, cpuPct, memUsed: 2 * GiB, memTotal: 4 * GiB, diskUsed: 10, diskTotal: 40, uptime: 3600 };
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
        guests: [{ name: 'tank', status: 'running', health: 'ONLINE', diskUsed: 40 * GiB, diskTotal: 100 * GiB }],
      },
      pve2: { type: 'proxmox', label: 'proxmox-dmz', status: 'down', error: 'connect ECONNREFUSED', host: null, guests: [] },
    },
  };
}

const find = (pages, title) => pages.find((p) => p.title === title);

test('every page has four column headers and rows of four cells', () => {
  const { pages } = buildG2Pages(mkState(), [{ machine: 'pve1', guest: null, metric: 'cpu', value: 95, threshold: 90, since: NOW }], NOW);
  for (const p of pages) {
    if (p.columns.length === 0) { assert.equal(p.rows.length, 0); continue; }
    assert.equal(p.columns.length, 4, p.title);
    for (const r of p.rows) assert.equal(r.length, 4, `${p.title}: ${r}`);
    assert.ok(p.rows.length <= ROWS_PER_PAGE, p.title);
  }
});

test('overview: one row per machine, status summary in the subtitle', () => {
  const { pages, lastPoll, alertCount } = buildG2Pages(mkState(), [], NOW);
  assert.equal(lastPoll, '2026-12-05T11:59:50Z');
  assert.equal(alertCount, 0);
  const p = pages[0];
  assert.equal(p.title, 'Homelab');
  assert.equal(p.subtitle, 'DEGRADED | 2/3 up | no alerts');
  assert.deepEqual(p.columns, ['MACHINE', 'CPU', 'MEM', 'DISK']);
  assert.deepEqual(p.rows, [
    ['proxmox-internal', '12%', '25%', '50%'],
    ['nas', '3%', '25%', '--'],
    ['proxmox-dmz', 'DOWN', '', ''],
  ]);
});

test('alerts page comes right after the overview, oldest first', () => {
  const alerts = [
    { machine: 'pve1', guest: 'plex', metric: 'cpu', value: 97.2, threshold: 90, since: NOW - 12 * 60_000 },
    { machine: 'pve2', guest: null, metric: 'reachability', value: null, threshold: null, since: NOW - 3 * 3600_000 },
  ];
  const { pages } = buildG2Pages(mkState(), alerts, NOW);
  assert.match(pages[0].subtitle, /2 alerts firing$/);
  assert.equal(pages[1].title, 'Alerts');
  assert.deepEqual(pages[1].rows, [
    ['proxmox-dmz', 'down', '', '3h 0m'],
    ['proxmox-internal/~', 'cpu', '97% >90', '12m'],
  ]);
});

test('proxmox page: host row first, running guests by cpu, stopped guests hidden', () => {
  const { pages } = buildG2Pages(mkState(), [], NOW);
  const p = find(pages, 'proxmox-internal');
  assert.equal(p.subtitle, '2/3 running | up 1d 1h | load 0.52 | net 2.0K/1.0M');
  assert.deepEqual(p.rows, [
    ['host', '12%', '25%', '50%'],
    ['mealie', '30%', '50%', '25%'],
    ['plex', '5%', '50%', '25%'],
  ]);
  assert.ok(!pages.some((pg) => pg.rows.some((r) => r[0] === 'old-vm')), 'stopped guest is not listed anywhere');
});

test('truenas page lists pools with health, use and size', () => {
  const { pages } = buildG2Pages(mkState(), [], NOW);
  const p = find(pages, 'nas');
  assert.deepEqual(p.columns, ['POOL', 'HEALTH', 'USED', 'SIZE']);
  assert.deepEqual(p.rows, [['tank', 'ONLINE', '40%', '100G']]);
});

test('down machine shows the error and no table', () => {
  const { pages } = buildG2Pages(mkState(), [], NOW);
  const p = find(pages, 'proxmox-dmz');
  assert.equal(p.subtitle, 'DOWN: connect ECONNREFUSED');
  assert.deepEqual(p.columns, []);
});

test('many guests continue on further pages without losing any', () => {
  const state = mkState();
  state.machines.pve1.guests = Array.from({ length: 15 }, (_, i) => guest(`g${i}`, 15 - i));
  const { pages } = buildG2Pages(state, [], NOW);
  const mine = pages.filter((p) => p.title.startsWith('proxmox-internal'));
  assert.deepEqual(mine.map((p) => p.title), ['proxmox-internal', 'proxmox-internal (cont.)', 'proxmox-internal (cont.)']);
  const listed = mine.flatMap((p) => p.rows.map((r) => r[0])).filter((n) => n !== 'host');
  assert.deepEqual(listed, Array.from({ length: 15 }, (_, i) => `g${i}`));
});

test('empty state still yields an overview page', () => {
  const { pages } = buildG2Pages({ machines: {} }, [], NOW);
  assert.equal(pages.length, 1);
  assert.equal(pages[0].subtitle, 'DOWN | 0/0 up | no alerts');
  assert.deepEqual(pages[0].rows, []);
});
