// TrueNAS SCALE scraper: JSON-RPC 2.0 over WebSocket at wss://<host>/api/current
// (TrueNAS 25.04+). Authenticates with a read-only API key and reads the
// system summary, pools and active alerts. Each poll opens one short-lived socket.
//
// The result has the same { host, guests } shape as lib/proxmox.js. Pools
// become "guests" so the existing card UI, history and disk % alerts work for
// them unchanged.

const WebSocket = require('ws');

const CRITICAL_LEVELS = new Set(['CRITICAL', 'ALERT', 'EMERGENCY']);

function parseTrueNas({ info, pools, alerts }) {
  const poolGuests = (pools ?? []).map((p, i) => {
    const size = Number(p.size ?? 0);
    const allocated = Number(p.allocated ?? (size - Number(p.free ?? size)));
    const healthy = p.healthy !== false && String(p.status ?? '').toUpperCase() === 'ONLINE';
    return {
      vmid: p.id ?? i,
      name: p.name,
      type: 'pool',
      // 'running' keeps healthy pools in the main list. Unhealthy pools use
      // their ZFS state (degraded / faulted / …) and move to the offline list.
      status: healthy ? 'running' : String(p.status ?? 'unknown').toLowerCase(),
      healthy,
      health: String(p.status ?? 'UNKNOWN').toUpperCase(),
      cpuPct: null,
      memUsed: null,
      memTotal: null,
      diskUsed: allocated,
      diskTotal: size,
      uptime: info?.uptime_seconds ?? null,
      netRx: null,
      netTx: null,
    };
  });

  const critical = (alerts ?? []).filter((a) => !a.dismissed && CRITICAL_LEVELS.has(String(a.level ?? '').toUpperCase()));
  const diskUsed = poolGuests.reduce((s, p) => s + (p.diskUsed || 0), 0);
  const diskTotal = poolGuests.reduce((s, p) => s + (p.diskTotal || 0), 0);

  const host = {
    cpuPct: null,
    memUsed: null,
    memTotal: info?.physmem ?? null,
    diskUsed: diskTotal ? diskUsed : null,
    diskTotal: diskTotal || null,
    uptime: info?.uptime_seconds != null ? Math.floor(info.uptime_seconds) : null,
    loadavg: Array.isArray(info?.loadavg) ? info.loadavg.map(Number) : null,
    version: info?.version ?? null,
    hostname: info?.hostname ?? null,
    healthy: critical.length === 0,
    health: critical.length === 0
      ? 'OK'
      : critical.map((a) => (a.formatted ?? a.klass ?? 'alert').split('\n')[0]).join('; '),
    alerts: critical.length,
  };
  return { host, guests: poolGuests };
}

// ── Live CPU / memory / network from the Graphite export in VictoriaMetrics ──
// The JSON-RPC calls above don't return CPU %, memory in use or interface
// rates. TrueNAS's Graphite export (System → Reporting → Exporters) does, under
// truenas.<namespace>.*, where <namespace> is the exporter's Namespace field.
// Units, checked against a live SCALE 25.x export:
//   truenas_cpu_usage.cpu.cpu      percent
//   truenas_meminfo.*              bytes; "available" EXCLUDES the ZFS ARC
//   truenas_arcstats.size.size     bytes
//   net.<iface>.received / sent    kilobits/s; "sent" is negative (netdata convention)

const NET_EXCLUDE = '(br_|veth|docker|lo\\.)';

function promqlString(v) {
  return String(v).replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

function regexEscape(v) {
  return String(v).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function liveQueries(namespace) {
  const exact = (path) => `{__name__="${promqlString(`truenas.${namespace}.${path}`)}"}`;
  const prefix = promqlString(`truenas\\.${regexEscape(namespace)}\\.net\\.`);
  const net = (dim) =>
    `sum(abs({__name__=~"${prefix}[^.]+\\\\.${dim}", __name__!~"${promqlString(`.*\\.net\\.${NET_EXCLUDE}.*`)}"}))`;
  return {
    cpu: exact('truenas_cpu_usage.cpu.cpu'),
    memTotal: exact('truenas_meminfo.total.total'),
    memAvailable: exact('truenas_meminfo.available.available'),
    arc: exact('truenas_arcstats.size.size'),
    netRxKbit: net('received'),
    netTxKbit: net('sent'),
  };
}

// Fill CPU %, memory used and network rates into a parseTrueNas host. Memory
// "used" leaves out the ZFS ARC: it is cache that ZFS gives back when apps
// need memory (TrueNAS calls the rest "services"). Missing values stay null.
function applyLive(host, v) {
  const num = (x) => (x == null || !Number.isFinite(x) ? null : x);
  const out = { ...host };
  out.cpuPct = num(v.cpu);
  const total = num(v.memTotal), avail = num(v.memAvailable), arc = num(v.arc);
  if (total != null && avail != null) {
    out.memTotal = out.memTotal ?? total;
    out.memUsed = Math.max(0, total - avail - (arc ?? 0));
    out.arcSize = arc;
  }
  out.netRx = num(v.netRxKbit) == null ? null : (Math.abs(v.netRxKbit) * 1000) / 8;
  out.netTx = num(v.netTxKbit) == null ? null : (Math.abs(v.netTxKbit) * 1000) / 8;
  return out;
}

// Minimal JSON-RPC client. Each call() resolves with `result` or rejects with the RPC error.
function openRpc({ host, port, rejectUnauthorized, timeoutMs }) {
  const url = `wss://${host}${port ? `:${port}` : ''}/api/current`;
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url, { rejectUnauthorized: rejectUnauthorized !== false, handshakeTimeout: timeoutMs });
    const pending = new Map();
    let nextId = 1;
    const failAll = (err) => {
      for (const { reject: r } of pending.values()) r(err);
      pending.clear();
    };
    ws.on('message', (data) => {
      let msg;
      try { msg = JSON.parse(data.toString()); } catch { return; }
      const p = pending.get(msg.id);
      if (!p) return;
      pending.delete(msg.id);
      if (msg.error) p.reject(new Error(`truenas ${p.method}: ${msg.error.message ?? JSON.stringify(msg.error)}`));
      else p.resolve(msg.result);
    });
    ws.on('error', (err) => { failAll(err); reject(err); });
    ws.on('close', () => failAll(new Error('truenas: connection closed')));
    ws.on('open', () => {
      resolve({
        call(method, params = []) {
          return new Promise((res, rej) => {
            const id = nextId++;
            pending.set(id, { resolve: res, reject: rej, method });
            ws.send(JSON.stringify({ jsonrpc: '2.0', id, method, params }));
          });
        },
        close() { ws.close(); },
      });
    });
  });
}

async function fetchTrueNas(entry) {
  const timeoutMs = entry.truenasTimeoutMs ?? 5000;
  let rpc = null;
  let timer;
  const work = (async () => {
    rpc = await openRpc({ host: entry.host, port: entry.port, rejectUnauthorized: entry.rejectUnauthorized, timeoutMs });
    const ok = await rpc.call('auth.login_with_api_key', [entry.apiKey]);
    if (ok === false) throw new Error('truenas: API key rejected');
    const [info, pools, alerts] = await Promise.all([
      rpc.call('system.info'),
      rpc.call('pool.query'),
      rpc.call('alert.list'),
    ]);
    return parseTrueNas({ info, pools, alerts });
  })();
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`truenas ${entry.name}: timeout after ${timeoutMs}ms`)), timeoutMs);
  });
  try {
    return await Promise.race([work, timeout]);
  } finally {
    clearTimeout(timer);
    rpc?.close();
    work.catch(() => {});
  }
}

module.exports = { parseTrueNas, liveQueries, applyLive, fetch: fetchTrueNas };
