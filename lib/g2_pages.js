// Formats poller state into table pages for the Even Realities G2 glasses
// plugin (public/g2/). Every page is { title, subtitle, columns, rows }:
// four columns, each rendered by the plugin as its own text container so the
// columns line up whatever the glasses font. The plugin adds the page counter
// and data age, so this stays a pure function.
//
// Text is plain ASCII. Stopped guests are left out (the subtitle still counts
// them); TrueNAS pools are always shown, since an unhealthy pool matters.

const ROWS_PER_PAGE = 6;
const NAME_MAX = 16;

function pct(used, total) {
  if (used == null || !total) return null;
  return (used / total) * 100;
}

function fmtPct(n) {
  return n == null || !Number.isFinite(n) ? '--' : `${Math.round(n)}%`;
}

function fmtBytes(n) {
  if (n == null || !Number.isFinite(n)) return '--';
  const units = ['B', 'K', 'M', 'G', 'T'];
  let i = 0, v = n;
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
  return `${v.toFixed(v >= 10 || i === 0 ? 0 : 1)}${units[i]}`;
}

function fmtDuration(sec) {
  if (sec == null || !Number.isFinite(sec)) return '--';
  const d = Math.floor(sec / 86400);
  const h = Math.floor((sec % 86400) / 3600);
  const m = Math.floor((sec % 3600) / 60);
  if (d > 0) return `${d}d ${h}h`;
  if (h > 0) return `${h}h ${m}m`;
  return `${m}m`;
}

function trunc(s, max = NAME_MAX) {
  const str = String(s ?? '');
  return str.length > max ? str.slice(0, max - 1) + '~' : str;
}

// Splits rows into pages of ROWS_PER_PAGE; continuation pages get "(cont.)".
function paginate({ title, subtitle, columns, rows }) {
  if (rows.length === 0) return [{ title, subtitle, columns, rows }];
  const pages = [];
  for (let i = 0; i < rows.length; i += ROWS_PER_PAGE) {
    pages.push({
      title: i === 0 ? title : `${title} (cont.)`,
      subtitle,
      columns,
      rows: rows.slice(i, i + ROWS_PER_PAGE),
    });
  }
  return pages;
}

function alertRow(a, labels, now) {
  const who = `${labels[a.machine] ?? a.machine}${a.guest ? '/' + a.guest : ''}`;
  let what, value = '';
  if (a.metric === 'reachability') what = 'down';
  else if (a.metric === 'health') what = 'unhealthy';
  else {
    what = a.metric;
    value = Number.isFinite(a.value) ? `${Math.round(a.value)}%` : '--';
    if (Number.isFinite(a.threshold)) value += ` >${a.threshold}`;
  }
  const age = Number.isFinite(a.since) ? fmtDuration((now - a.since) / 1000) : '';
  return [trunc(who, 18), what, value, age];
}

function machinePages(name, m) {
  const label = m.label ?? name;
  if (m.status !== 'up' || !m.host) {
    return [{
      title: label,
      subtitle: `DOWN${m.error ? ': ' + String(m.error).slice(0, 60) : ''}`,
      columns: [],
      rows: [],
    }];
  }
  const h = m.host;
  const guests = m.guests ?? [];
  const up = `up ${fmtDuration(h.uptime)}`;
  const load = h.loadavg?.length ? `load ${Number(h.loadavg[0]).toFixed(2)}` : null;

  if (m.type === 'truenas') {
    return paginate({
      title: label,
      subtitle: [`CPU ${fmtPct(h.cpuPct)}`, `MEM ${fmtPct(pct(h.memUsed, h.memTotal))}`, up].join(' | '),
      columns: ['POOL', 'HEALTH', 'USED', 'SIZE'],
      rows: guests.map((g) => [
        trunc(g.name),
        String(g.health ?? g.status ?? '--'),
        fmtPct(pct(g.diskUsed, g.diskTotal)),
        fmtBytes(g.diskTotal),
      ]),
    });
  }

  const running = guests
    .filter((g) => g.status === 'running')
    .sort((a, b) => (b.cpuPct ?? 0) - (a.cpuPct ?? 0));
  const net = h.netRx != null || h.netTx != null ? `net ${fmtBytes(h.netRx)}/${fmtBytes(h.netTx)}` : null;
  const subtitle = [
    guests.length ? `${running.length}/${guests.length} running` : null,
    up, load, net,
  ].filter(Boolean).join(' | ');

  const rows = [
    ['host', fmtPct(h.cpuPct), fmtPct(pct(h.memUsed, h.memTotal)), fmtPct(pct(h.diskUsed, h.diskTotal))],
    ...running.map((g) => [
      trunc(g.name),
      fmtPct(g.cpuPct),
      fmtPct(pct(g.memUsed, g.memTotal)),
      fmtPct(pct(g.diskUsed, g.diskTotal)),
    ]),
  ];
  return paginate({ title: label, subtitle, columns: ['NAME', 'CPU', 'MEM', 'DISK'], rows });
}

function buildG2Pages(state, activeAlerts = [], now = Date.now()) {
  const machines = Object.entries(state?.machines ?? {});
  const labels = Object.fromEntries(machines.map(([n, m]) => [n, m.label ?? n]));
  const upCount = machines.filter(([, m]) => m.status === 'up').length;
  const alertText = activeAlerts.length
    ? `${activeAlerts.length} alert${activeAlerts.length === 1 ? '' : 's'} firing`
    : 'no alerts';

  const pages = paginate({
    title: 'Homelab',
    subtitle: [String(state?.globalStatus ?? 'down').toUpperCase(), `${upCount}/${machines.length} up`, alertText].join(' | '),
    columns: ['MACHINE', 'CPU', 'MEM', 'DISK'],
    rows: machines.map(([name, m]) => (m.status === 'up' && m.host
      ? [trunc(labels[name]), fmtPct(m.host.cpuPct), fmtPct(pct(m.host.memUsed, m.host.memTotal)), fmtPct(pct(m.host.diskUsed, m.host.diskTotal))]
      : [trunc(labels[name]), 'DOWN', '', ''])),
  });

  if (activeAlerts.length) {
    const sorted = [...activeAlerts].sort((a, b) => (a.since ?? 0) - (b.since ?? 0));
    pages.push(...paginate({
      title: 'Alerts',
      subtitle: `${sorted.length} firing, oldest first`,
      columns: ['TARGET', 'ALERT', 'VALUE', 'FOR'],
      rows: sorted.map((a) => alertRow(a, labels, now)),
    }));
  }

  for (const [name, m] of machines) pages.push(...machinePages(name, m));
  return { lastPoll: state?.lastPoll ?? null, alertCount: activeAlerts.length, pages };
}

module.exports = { buildG2Pages, paginate, trunc, fmtBytes, fmtDuration, ROWS_PER_PAGE };
