// Reads Proxmox history from VictoriaMetrics.
//
// Proxmox VE pushes metrics through its built-in Metric Server (Datacenter →
// Metric Server → InfluxDB, HTTP) to VictoriaMetrics' /api/v2/write endpoint.
// VictoriaMetrics names each series `<measurement>_<field>` and keeps the
// InfluxDB tags as labels:
//
//   nodes:  cpustat_cpu{object="nodes",host="<node>"}           (0..1)
//           memory_memused / memory_memtotal{host="<node>"}     (bytes)
//           nics_receive / nics_transmit{host="<node>",instance="<nic>"} (cumulative bytes)
//   guests: system_cpu / system_mem / system_maxmem / system_disk / system_maxdisk /
//           system_netin / system_netout{object="qemu|lxc",host="<guest>",nodename="<node>"}
//
// If your Proxmox version names something differently, list the real names
// with `curl http://<vm>:8428/api/v1/label/__name__/values` and fix the
// table below. It is the only place those names appear.

const HOST_NIC_EXCLUDE = 'lo|veth.*|tap.*|fwbr.*|fwpr.*|fwln.*|vmbr.*';

// Each entry: (sel) => PromQL. `sel` holds escaped label selectors and the rate window.
const PROXMOX_QUERIES = {
  host: {
    cpu:       (s) => `cpustat_cpu{object="nodes",host="${s.node}"} * 100`,
    memUsed:   (s) => `memory_memused{object="nodes",host="${s.node}"}`,
    memTotal:  (s) => `memory_memtotal{object="nodes",host="${s.node}"}`,
    netRx:     (s) => `sum(rate(nics_receive{object="nodes",host="${s.node}",instance!~"${HOST_NIC_EXCLUDE}"}[${s.win}]))`,
    netTx:     (s) => `sum(rate(nics_transmit{object="nodes",host="${s.node}",instance!~"${HOST_NIC_EXCLUDE}"}[${s.win}]))`,
    // No root-disk series in the push; host disk history stays empty in VM mode.
  },
  guest: {
    cpu:       (s) => `system_cpu{object=~"qemu|lxc",nodename="${s.node}",host="${s.guest}"} * 100`,
    memUsed:   (s) => `system_mem{object=~"qemu|lxc",nodename="${s.node}",host="${s.guest}"}`,
    memTotal:  (s) => `system_maxmem{object=~"qemu|lxc",nodename="${s.node}",host="${s.guest}"}`,
    diskUsed:  (s) => `system_disk{object=~"qemu|lxc",nodename="${s.node}",host="${s.guest}"}`,
    diskTotal: (s) => `system_maxdisk{object=~"qemu|lxc",nodename="${s.node}",host="${s.guest}"}`,
    netRx:     (s) => `rate(system_netin{object=~"qemu|lxc",nodename="${s.node}",host="${s.guest}"}[${s.win}])`,
    netTx:     (s) => `rate(system_netout{object=~"qemu|lxc",nodename="${s.node}",host="${s.guest}"}[${s.win}])`,
  },
};

// Range length → query step. Keeps every range at a few hundred to ~1500 points.
function stepForRange(rangeMs) {
  const h = 60 * 60 * 1000;
  if (rangeMs <= h) return 15;
  if (rangeMs <= 24 * h) return 60;
  if (rangeMs <= 7 * 24 * h) return 600;
  return 1800;
}

function escapeLabel(v) {
  return String(v).replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n');
}

function buildQuery({ machine, guest, metric, stepSec }) {
  const table = guest ? PROXMOX_QUERIES.guest : PROXMOX_QUERIES.host;
  const fn = table[metric];
  if (!fn) return null;
  const win = `${Math.max(60, stepSec * 2)}s`;
  return fn({ node: escapeLabel(machine), guest: guest == null ? '' : escapeLabel(guest), win });
}

// Turn a query_range result into [[tsMs, value], ...]. Multiple series (e.g.
// a guest that changed type) are summed per timestamp so the chart gets one line.
function parseMatrix(body) {
  if (!body || body.status !== 'success') {
    throw new Error(`victoriametrics: ${body?.error ?? 'bad response'}`);
  }
  const byTs = new Map();
  for (const series of body.data?.result ?? []) {
    for (const [tsSec, raw] of series.values ?? []) {
      const v = Number(raw);
      if (!Number.isFinite(v)) continue;
      const ts = Math.round(Number(tsSec) * 1000);
      byTs.set(ts, (byTs.get(ts) ?? 0) + v);
    }
  }
  return [...byTs.entries()].sort((a, b) => a[0] - b[0]);
}

// The chart pairs series by index, so put every metric on the union of all
// timestamps and fill gaps with null.
function alignSeries(seriesByMetric) {
  const all = new Set();
  for (const pts of Object.values(seriesByMetric)) for (const [ts] of pts) all.add(ts);
  if (all.size === 0) {
    return Object.fromEntries(Object.keys(seriesByMetric).map((m) => [m, []]));
  }
  const grid = [...all].sort((a, b) => a - b);
  const out = {};
  for (const [metric, pts] of Object.entries(seriesByMetric)) {
    const lookup = new Map(pts);
    out[metric] = grid.map((ts) => [ts, lookup.has(ts) ? lookup.get(ts) : null]);
  }
  return out;
}

class VmStore {
  #url;
  #timeoutMs;
  #fetch;

  constructor({ url, timeoutMs = 5000, fetch: fetchImpl = globalThis.fetch }) {
    this.#url = String(url).replace(/\/+$/, '');
    this.#timeoutMs = timeoutMs;
    this.#fetch = fetchImpl;
  }

  async queryRange(promql, { fromTs, toTs, stepSec }) {
    const params = new URLSearchParams({
      query: promql,
      start: String(Math.floor(fromTs / 1000)),
      end: String(Math.floor(toTs / 1000)),
      step: `${stepSec}s`,
    });
    const res = await this.#fetch(`${this.#url}/api/v1/query_range?${params}`, {
      signal: AbortSignal.timeout(this.#timeoutMs),
    });
    let body;
    try { body = await res.json(); } catch { body = null; }
    if (!res.ok) throw new Error(`victoriametrics HTTP ${res.status}${body?.error ? `: ${body.error}` : ''}`);
    return parseMatrix(body);
  }

  // Current value of `promql`, or null when there's no recent sample. Several
  // series are summed.
  async queryInstant(promql) {
    const params = new URLSearchParams({ query: promql });
    const res = await this.#fetch(`${this.#url}/api/v1/query?${params}`, {
      signal: AbortSignal.timeout(this.#timeoutMs),
    });
    let body;
    try { body = await res.json(); } catch { body = null; }
    if (!res.ok || body?.status !== 'success') {
      throw new Error(`victoriametrics HTTP ${res.status}${body?.error ? `: ${body.error}` : ''}`);
    }
    const values = (body.data?.result ?? [])
      .map((r) => Number(r.value?.[1]))
      .filter((v) => Number.isFinite(v));
    return values.length ? values.reduce((a, b) => a + b, 0) : null;
  }

  // Same contract as /api/history's SQLite path: { metric: [[ts, v], ...] }.
  // Metrics with no Proxmox equivalent come back as [].
  async queryMany({ machine, guest, metrics, fromTs, toTs }) {
    const stepSec = stepForRange(toTs - fromTs);
    const entries = await Promise.all(metrics.map(async (metric) => {
      const q = buildQuery({ machine, guest, metric, stepSec });
      if (!q) return [metric, []];
      return [metric, await this.queryRange(q, { fromTs, toTs, stepSec })];
    }));
    return alignSeries(Object.fromEntries(entries));
  }
}

module.exports = { VmStore, buildQuery, stepForRange, parseMatrix, alignSeries, escapeLabel, PROXMOX_QUERIES };
