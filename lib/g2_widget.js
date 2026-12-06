// Even Hub Dashboard widget for the G2 glasses (public/g2/widget/).
//
// The Even app reads widget/manifest.json and widget/layout.json from the
// plugin's URL, then fetches /api/g2/widget itself (native request, no CORS)
// every data.interval seconds. Each response field is bound to the text
// container of the same name in both views. Text in the widget is a fixed
// 20 px font on 28 px lines, so every table column is its own container and
// each column string is "HEADER\nrow1\nrow2...".

const MAX_ROWS = 6;            // 7 lines (header + rows) fit the 208 px table
const NAME_MAX = 14;
const FIELDS = ['title', 'alerts', 'names', 'cpu', 'mem', 'disk', 'top'];
const INTERVAL_SECONDS = 60;   // the minimum the Even app allows

function pct(used, total) {
  return used == null || !total ? null : (used / total) * 100;
}

function fmtPct(n) {
  return n == null || !Number.isFinite(n) ? '--' : `${Math.round(n)}%`;
}

function trunc(s, max) {
  const str = String(s ?? '');
  return str.length > max ? str.slice(0, max - 1) + '~' : str;
}

function alertSummary(alerts, labels) {
  if (!alerts.length) return 'no alerts';
  const a = [...alerts].sort((x, y) => (x.since ?? 0) - (y.since ?? 0))[0];
  const who = a.guest ?? labels[a.machine] ?? a.machine;
  let what;
  if (a.metric === 'reachability') what = 'down';
  else if (a.metric === 'health') what = 'unhealthy';
  else what = `${a.metric}${Number.isFinite(a.value) ? ' ' + Math.round(a.value) + '%' : ''}`;
  const more = alerts.length > 1 ? ` (+${alerts.length - 1} more)` : '';
  return `ALERT: ${who} ${what}${more}`;
}

// The busiest running guest, or for TrueNAS the least healthy / fullest pool.
function topGuest(m) {
  const guests = m.guests ?? [];
  if (m.type === 'truenas') {
    const bad = guests.find((g) => g.health && g.health !== 'ONLINE');
    const pool = bad ?? [...guests].sort((a, b) => (pct(b.diskUsed, b.diskTotal) ?? 0) - (pct(a.diskUsed, a.diskTotal) ?? 0))[0];
    return pool ? `${trunc(pool.name, 10)} ${bad ? pool.health : fmtPct(pct(pool.diskUsed, pool.diskTotal))}` : '';
  }
  const g = guests.filter((x) => x.status === 'running').sort((a, b) => (b.cpuPct ?? 0) - (a.cpuPct ?? 0))[0];
  return g ? `${trunc(g.name, 10)} ${fmtPct(g.cpuPct)}` : '';
}

function buildG2Widget(state, activeAlerts = []) {
  const machines = Object.entries(state?.machines ?? {});
  const labels = Object.fromEntries(machines.map(([n, m]) => [n, m.label ?? n]));
  const upCount = machines.filter(([, m]) => m.status === 'up').length;

  const cols = { names: ['MACHINE'], cpu: ['CPU'], mem: ['MEM'], disk: ['DISK'], top: ['BUSIEST'] };
  const shown = machines.length > MAX_ROWS ? machines.slice(0, MAX_ROWS - 1) : machines;
  for (const [name, m] of shown) {
    const up = m.status === 'up' && m.host;
    cols.names.push(trunc(labels[name], NAME_MAX));
    cols.cpu.push(up ? fmtPct(m.host.cpuPct) : 'DOWN');
    cols.mem.push(up ? fmtPct(pct(m.host.memUsed, m.host.memTotal)) : '');
    cols.disk.push(up ? fmtPct(pct(m.host.diskUsed, m.host.diskTotal)) : '');
    cols.top.push(up ? topGuest(m) : '');
  }
  if (shown.length < machines.length) cols.names.push(`+${machines.length - shown.length} more`);

  const out = {
    title: `Homelab  ${String(state?.globalStatus ?? 'down').toUpperCase()}  ${upCount}/${machines.length}`,
    alerts: alertSummary(activeAlerts, labels),
  };
  for (const [k, v] of Object.entries(cols)) out[k] = v.join('\n');
  return out;
}

// widget/manifest.json, pointing the Even app at this dashboard's endpoint.
function widgetManifest(endpoint) {
  return {
    layout: 'layout.json',
    config: {},
    interval: { seconds: INTERVAL_SECONDS },
    data: {
      interval: INTERVAL_SECONDS,
      endpoint,
      request: { method: 'GET', url: endpoint },
      responseMap: Object.fromEntries(FIELDS.map((f) => [f, `$.${f}`])),
    },
    // Initial content while live data loads: at most 32 UTF-8 bytes per field.
    defaultData: {
      config: {},
      response: { title: 'Homelab', alerts: 'loading...', names: 'MACHINE', cpu: 'CPU', mem: 'MEM', disk: 'DISK', top: 'BUSIEST' },
    },
    bindings: Object.fromEntries(FIELDS.map((f) => [f, { from: `data.${f}` }])),
  };
}

module.exports = { buildG2Widget, widgetManifest, FIELDS, MAX_ROWS };
