// Formats poller state into short text pages for the Even Realities G2 glasses
// plugin (public/g2/). The glasses show one monochrome text container, so every
// page is plain ASCII, a title plus a handful of short lines. The plugin adds the
// page counter and "updated Xs ago" itself so this stays a pure function.

const GUESTS_PER_PAGE = 6;
const LABEL_WIDTH = 12;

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
  if (d > 0) return `${d}d${h}h`;
  if (h > 0) return `${h}h${m}m`;
  return `${m}m`;
}

function fit(s, width) {
  const str = String(s ?? '');
  return str.length > width ? str.slice(0, width - 1) + '~' : str.padEnd(width);
}

function hostLine(host) {
  return `C ${fmtPct(host?.cpuPct)}  M ${fmtPct(pct(host?.memUsed, host?.memTotal))}  D ${fmtPct(pct(host?.diskUsed, host?.diskTotal))}`;
}

function alertLine(a, labels, now) {
  const who = `${labels[a.machine] ?? a.machine}${a.guest ? '/' + a.guest : ''}`;
  let what;
  if (a.metric === 'reachability') what = 'DOWN';
  else if (a.metric === 'health') what = 'UNHEALTHY';
  else {
    const v = Number.isFinite(a.value) ? `${Math.round(a.value)}%` : '';
    const t = Number.isFinite(a.threshold) ? ` >${a.threshold}` : '';
    what = `${a.metric} ${v}${t}`.trim();
  }
  const age = Number.isFinite(a.since) ? ` ${fmtDuration((now - a.since) / 1000)}` : '';
  return `! ${who} ${what}${age}`;
}

function guestLine(g, isPoolHost) {
  if (isPoolHost) {
    return `${fit(g.name, LABEL_WIDTH)} ${fit(g.health ?? g.status, 9)} D ${fmtPct(pct(g.diskUsed, g.diskTotal))}`;
  }
  return `${fit(g.name, LABEL_WIDTH)} C ${fmtPct(g.cpuPct).padStart(4)}  M ${fmtBytes(g.memUsed)}`;
}

function machinePages(name, m) {
  const label = m.label ?? name;
  if (m.status !== 'up' || !m.host) {
    return [{ title: `${label}: DOWN`, lines: [m.error ? String(m.error).slice(0, 80) : 'no data'] }];
  }
  const h = m.host;
  const header = [
    hostLine(h),
    `up ${fmtDuration(h.uptime)}${h.loadavg?.length ? `  load ${Number(h.loadavg[0]).toFixed(2)}` : ''}`,
    `net in ${fmtBytes(h.netRx)}/s  out ${fmtBytes(h.netTx)}/s`,
  ];
  const isPoolHost = m.type === 'truenas';
  const guests = m.guests ?? [];
  const running = guests
    .filter((g) => isPoolHost || g.status === 'running')
    .sort((a, b) => (b.cpuPct ?? 0) - (a.cpuPct ?? 0));
  const stopped = isPoolHost ? [] : guests.filter((g) => g.status !== 'running');

  const rows = running.map((g) => guestLine(g, isPoolHost));
  if (stopped.length) rows.push(`stopped: ${stopped.map((g) => g.name).join(', ')}`);

  const noun = isPoolHost ? 'pools' : 'guests';
  const summary = isPoolHost ? `${guests.length} pool${guests.length === 1 ? '' : 's'}` : `${running.length}/${guests.length} running`;
  if (rows.length === 0) return [{ title: label, lines: header }];

  // The first page spends rows on the host header, so it holds fewer guests.
  const firstCount = GUESTS_PER_PAGE - 2;
  const pages = [{ title: label, lines: [...header, `-- ${summary} --`, ...rows.slice(0, firstCount)] }];
  for (let i = firstCount; i < rows.length; i += GUESTS_PER_PAGE) {
    pages.push({ title: `${label} (${noun} cont.)`, lines: rows.slice(i, i + GUESTS_PER_PAGE) });
  }
  return pages;
}

function buildG2Pages(state, activeAlerts = [], now = Date.now()) {
  const machines = Object.entries(state?.machines ?? {});
  const labels = Object.fromEntries(machines.map(([n, m]) => [n, m.label ?? n]));
  const upCount = machines.filter(([, m]) => m.status === 'up').length;

  const overview = machines.map(([name, m]) =>
    m.status === 'up' && m.host
      ? `${fit(labels[name], LABEL_WIDTH)} ${hostLine(m.host)}`
      : `${fit(labels[name], LABEL_WIDTH)} DOWN`);
  overview.push(activeAlerts.length
    ? `${activeAlerts.length} alert${activeAlerts.length === 1 ? '' : 's'} firing`
    : 'no alerts');

  const pages = [{
    title: `HOMELAB ${String(state?.globalStatus ?? 'down').toUpperCase()}  ${upCount}/${machines.length} up`,
    lines: overview,
  }];

  if (activeAlerts.length) {
    const sorted = [...activeAlerts].sort((a, b) => (a.since ?? 0) - (b.since ?? 0));
    for (let i = 0; i < sorted.length; i += GUESTS_PER_PAGE + 1) {
      pages.push({
        title: i === 0 ? `ALERTS (${sorted.length})` : 'ALERTS cont.',
        lines: sorted.slice(i, i + GUESTS_PER_PAGE + 1).map((a) => alertLine(a, labels, now)),
      });
    }
  }

  for (const [name, m] of machines) pages.push(...machinePages(name, m));
  return { lastPoll: state?.lastPoll ?? null, alertCount: activeAlerts.length, pages };
}

module.exports = { buildG2Pages, fmtBytes, fmtDuration };
