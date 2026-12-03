const test = require('node:test');
const assert = require('node:assert/strict');
const { VmStore, buildQuery, stepForRange, parseMatrix, alignSeries, escapeLabel } = require('../lib/metrics_store.js');

const H = 60 * 60 * 1000;

test('stepForRange: picks coarser steps for longer ranges', () => {
  assert.equal(stepForRange(H), 15);
  assert.equal(stepForRange(24 * H), 60);
  assert.equal(stepForRange(7 * 24 * H), 600);
  assert.equal(stepForRange(30 * 24 * H), 1800);
});

test('buildQuery: host vs guest selectors and rate windows', () => {
  assert.equal(buildQuery({ machine: 'pve01', guest: null, metric: 'cpu', stepSec: 15 }),
    'cpustat_cpu{object="nodes",host="pve01"} * 100');
  assert.equal(buildQuery({ machine: 'pve01', guest: 'plex', metric: 'memTotal', stepSec: 15 }),
    'system_maxmem{object=~"qemu|lxc",nodename="pve01",host="plex"}');
  assert.match(buildQuery({ machine: 'pve01', guest: 'plex', metric: 'netRx', stepSec: 600 }),
    /^rate\(system_netin\{.*host="plex"\}\[1200s\]\)$/);
  assert.match(buildQuery({ machine: 'pve01', guest: null, metric: 'netTx', stepSec: 15 }),
    /^sum\(rate\(nics_transmit\{.*\}\[60s\]\)\)$/, 'rate window never below 60s');
  assert.equal(buildQuery({ machine: 'pve01', guest: null, metric: 'diskUsed', stepSec: 15 }), null,
    'host disk has no Proxmox push equivalent');
});

test('escapeLabel: quotes and backslashes cannot break out of the selector', () => {
  assert.equal(escapeLabel('a"b\\c'), 'a\\"b\\\\c');
  assert.ok(buildQuery({ machine: 'x"} or vector(1)', guest: null, metric: 'cpu', stepSec: 15 })
    .includes('host="x\\"} or vector(1)"'));
});

test('parseMatrix: converts to ms and sums multiple series per timestamp', () => {
  const pts = parseMatrix({
    status: 'success',
    data: { resultType: 'matrix', result: [
      { metric: {}, values: [[100, '1'], [115, '2']] },
      { metric: {}, values: [[115, '3'], [130, 'NaN']] },
    ] },
  });
  assert.deepEqual(pts, [[100000, 1], [115000, 5]]);
  assert.throws(() => parseMatrix({ status: 'error', error: 'bad query' }), /bad query/);
});

test('alignSeries: puts all metrics on a shared timestamp grid', () => {
  const out = alignSeries({ cpu: [[1, 10], [2, 20]], memUsed: [[2, 5], [3, 6]], diskUsed: [] });
  assert.deepEqual(out.cpu, [[1, 10], [2, 20], [3, null]]);
  assert.deepEqual(out.memUsed, [[1, null], [2, 5], [3, 6]]);
  assert.deepEqual(out.diskUsed, [[1, null], [2, null], [3, null]]);
  assert.deepEqual(alignSeries({ cpu: [], netRx: [] }), { cpu: [], netRx: [] });
});

test('VmStore.queryMany: calls query_range per mapped metric with step and range', async () => {
  const urls = [];
  const fakeFetch = async (url) => {
    urls.push(new URL(url));
    return { ok: true, status: 200, json: async () => ({ status: 'success', data: { result: [{ values: [[1700000000, '42']] }] } }) };
  };
  const store = new VmStore({ url: 'http://vm:8428/', fetch: fakeFetch });
  const toTs = 1700000000000;
  const out = await store.queryMany({ machine: 'pve01', guest: null, metrics: ['cpu', 'diskUsed'], fromTs: toTs - H, toTs });
  assert.equal(urls.length, 1, 'unmapped diskUsed makes no request');
  assert.equal(urls[0].origin + urls[0].pathname, 'http://vm:8428/api/v1/query_range');
  assert.equal(urls[0].searchParams.get('step'), '15s');
  assert.equal(urls[0].searchParams.get('start'), String((toTs - H) / 1000));
  assert.deepEqual(out.cpu, [[1700000000000, 42]]);
  assert.deepEqual(out.diskUsed, [[1700000000000, null]]);
});

test('VmStore.queryRange: surfaces HTTP errors with the VM error text', async () => {
  const store = new VmStore({ url: 'http://vm:8428', fetch: async () => ({ ok: false, status: 422, json: async () => ({ status: 'error', error: 'cannot parse' }) }) });
  await assert.rejects(store.queryRange('x', { fromTs: 0, toTs: 1000, stepSec: 15 }), /422: cannot parse/);
});

test('VmStore.queryInstant: returns the value, sums several series, null when empty', async () => {
  const mk = (result) => new VmStore({ url: 'http://vm:8428', fetch: async (url) => {
    assert.match(url, /\/api\/v1\/query\?query=/);
    return { ok: true, status: 200, json: async () => ({ status: 'success', data: { resultType: 'vector', result } }) };
  } });
  assert.equal(await mk([{ value: [1700000000, '1.4'] }]).queryInstant('x'), 1.4);
  assert.equal(await mk([{ value: [1, '2'] }, { value: [1, '3'] }]).queryInstant('x'), 5);
  assert.equal(await mk([]).queryInstant('x'), null);
  assert.equal(await mk([{ value: [1, 'NaN'] }]).queryInstant('x'), null);
});
