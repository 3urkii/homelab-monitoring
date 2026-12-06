const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { buildG2Widget, widgetManifest, FIELDS, MAX_ROWS } = require('../lib/g2_widget.js');
const layout = require(path.join(__dirname, '..', 'public', 'g2', 'widget', 'layout.json'));

const GiB = 1024 ** 3;
const bytes = (s) => Buffer.byteLength(s, 'utf8');

function mkState() {
  return {
    globalStatus: 'degraded',
    machines: {
      pve1: {
        type: 'proxmox', label: 'proxmox-internal', status: 'up',
        host: { cpuPct: 12.4, memUsed: 8 * GiB, memTotal: 32 * GiB, diskUsed: 50, diskTotal: 100 },
        guests: [
          { name: 'plex-lxc', status: 'running', cpuPct: 17 },
          { name: 'idle-vm', status: 'stopped', cpuPct: 99 },
          { name: 'pihole', status: 'running', cpuPct: 1 },
        ],
      },
      nas: {
        type: 'truenas', label: 'nas', status: 'up',
        host: { cpuPct: 3, memUsed: 1, memTotal: 4, diskUsed: 0, diskTotal: 0 },
        guests: [
          { name: 'tank', health: 'ONLINE', diskUsed: 40, diskTotal: 100 },
          { name: 'backup', health: 'ONLINE', diskUsed: 80, diskTotal: 100 },
        ],
      },
      pve2: { type: 'proxmox', label: 'proxmox-dmz', status: 'down', host: null, guests: [] },
    },
  };
}

test('widget data: aligned columns with a header row', () => {
  const w = buildG2Widget(mkState(), []);
  assert.deepEqual(Object.keys(w).sort(), [...FIELDS].sort());
  assert.equal(w.title, 'Homelab  DEGRADED  2/3');
  assert.equal(w.alerts, 'no alerts');
  assert.equal(w.names, 'MACHINE\nproxmox-inter~\nnas\nproxmox-dmz');
  assert.equal(w.cpu, 'CPU\n12%\n3%\nDOWN');
  assert.equal(w.mem, 'MEM\n25%\n25%\n');
  assert.equal(w.disk, 'DISK\n50%\n--\n');
  // busiest running guest (stopped ones ignored); fullest pool on TrueNAS
  assert.equal(w.top, 'BUSIEST\nplex-lxc 17%\nbackup 80%\n');
});

test('an unhealthy pool beats a fuller healthy one', () => {
  const state = mkState();
  state.machines.nas.guests[0].health = 'DEGRADED';
  assert.equal(buildG2Widget(state, []).top.split('\n')[2], 'tank DEGRADED');
});

test('alerts line shows the oldest alert and how many more', () => {
  const w = buildG2Widget(mkState(), [
    { machine: 'pve1', guest: 'plex-lxc', metric: 'cpu', value: 97.4, since: 2000 },
    { machine: 'pve2', guest: null, metric: 'reachability', value: null, since: 1000 },
  ]);
  assert.equal(w.alerts, 'ALERT: proxmox-dmz down (+1 more)');
});

test('many machines: capped rows with a "+N more" line', () => {
  const state = { globalStatus: 'up', machines: {} };
  for (let i = 0; i < 9; i++) state.machines[`m${i}`] = { type: 'node_exporter', status: 'up', host: { cpuPct: i }, guests: [] };
  const w = buildG2Widget(state, []);
  const names = w.names.split('\n');
  assert.equal(names.length, MAX_ROWS + 1); // header + rows, all within the 7-line table
  assert.equal(names.at(-1), '+4 more');
  for (const f of FIELDS) assert.ok(bytes(w[f]) <= 512, `${f} exceeds the 512-byte refresh budget`);
});

test('manifest: endpoint, interval and bindings for every layout container', () => {
  const m = widgetManifest('http://192.168.1.10:3000/api/g2/widget');
  assert.equal(m.layout, 'layout.json');
  assert.equal(m.data.endpoint, 'http://192.168.1.10:3000/api/g2/widget');
  assert.equal(m.data.request.url, m.data.endpoint);
  assert.ok(Number.isInteger(m.data.interval) && m.data.interval >= 60);
  assert.equal(m.interval.seconds, m.data.interval);
  for (const f of FIELDS) {
    assert.equal(m.data.responseMap[f], `$.${f}`);
    assert.deepEqual(m.bindings[f], { from: `data.${f}` });
    assert.ok(bytes(m.defaultData.response[f]) <= 32, `default ${f} exceeds 32 bytes`);
  }
  for (const view of ['card', 'expanded']) {
    for (const c of layout[view].textObject) assert.ok(m.bindings[c.containerName], `${view}/${c.containerName} has no binding`);
  }
});

test('layout: both views valid and within their canvas', () => {
  for (const [view, width] of [['card', 352], ['expanded', 576]]) {
    const v = layout[view];
    assert.equal(v.containerTotalNum, v.textObject.length + v.imageObject.length, view);
    assert.ok(v.textObject.length <= 8, view);
    const ids = new Set(v.textObject.map((c) => c.containerID));
    const names = new Set(v.textObject.map((c) => c.containerName));
    assert.equal(ids.size, v.textObject.length, `${view}: duplicate IDs`);
    assert.equal(names.size, v.textObject.length, `${view}: duplicate names`);
    for (const c of v.textObject) {
      assert.ok(c.xPosition + c.width <= width && c.yPosition + c.height <= 288, `${view}/${c.containerName} out of bounds`);
    }
  }
});
