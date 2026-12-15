// Lab: Proxmox / TrueNAS / node_exporter machines, their guests, history charts, alerts,
// and the Even Realities G2 glasses views (built from the same poller state).
const path = require('node:path');
const { METRIC_COLUMNS } = require('../storage.js');
const { buildG2Pages } = require('../g2_pages.js');
const { widgetManifest } = require('../g2_widget.js');

function plural(n, word) { return `${word}${n === 1 ? '' : 's'}`; }

// Today card for the machines: how many are up, guests running, alerts firing.
function monitoringGlance(state, activeAlerts = [], now = Date.now()) {
  const machines = Object.values(state?.machines || {});
  const total = machines.length;
  const up = machines.filter((m) => m.status === 'up').length;
  const down = total - up;
  let guestsRunning = 0;
  let guestsTotal = 0;
  for (const m of machines) {
    if (!Array.isArray(m.guests)) continue;
    guestsTotal += m.guests.length;
    guestsRunning += m.guests.filter((g) => g.status === 'running').length;
  }
  const lines = [
    down > 0
      ? [{ strong: up }, ' of ', { strong: total }, ` ${plural(total, 'machine')} up `, { alert: `· ${down} down` }]
      : [{ strong: total }, ` ${plural(total, 'machine')} · all up`],
    guestsTotal > 0
      ? [{ strong: guestsRunning }, ' of ', { strong: guestsTotal }, ' guests running']
      : [{ dim: 'no guests reported' }],
  ];
  if (activeAlerts.length) {
    const names = activeAlerts.slice(0, 2).map((a) => `${a.guest || a.machine} ${a.metric}`).join(', ');
    lines.push([{ alert: `${activeAlerts.length} ${plural(activeAlerts.length, 'alert')} firing` }, ` · ${names}`]);
  }
  let status = state?.globalStatus || 'down';
  if (status === 'up' && activeAlerts.length) status = 'degraded';
  const polledAt = typeof state?.lastPoll === 'string' ? Date.parse(state.lastPoll) : state?.lastPoll;
  const ago = Number.isFinite(polledAt) ? Math.max(0, Math.round((now - polledAt) / 1000)) : null;
  return {
    status,
    lines,
    foot: ago == null ? 'waiting for first poll' : `polled ${ago}s ago`,
    summary: down > 0
      ? `${down} of ${total} ${plural(total, 'machine')} down`
      : `${total} ${plural(total, 'machine')} up · ${guestsRunning} guests running`,
  };
}

// Brief: the lab in numbers, for the G2 glasses (lib/g2_brief.js). The Today page ignores it.
function monitoringBrief(state, activeAlerts = []) {
  const machines = Object.values(state?.machines || {});
  let status = state?.globalStatus || 'down';
  if (status === 'up' && activeAlerts.length) status = 'degraded';
  return {
    status,
    up: machines.filter((m) => m.status === 'up').length,
    total: machines.length,
    alerts: activeAlerts.length,
    lastPoll: state?.lastPoll ?? null,
  };
}

module.exports = {
  id: 'monitoring',
  title: 'monitoring',
  area: 'lab',
  enabled: () => true,
  monitoringGlance,
  monitoringBrief,

  setup({ app, config, rootDir, poller, alertManager, storage, vmStore, RANGE_PRESETS }) {
    const machineTypes = new Map(config.machines.map((m) => [m.name, m.type]));
    const activeAlerts = () => (alertManager ? alertManager.getActive() : []);

    app.get('/monitoring', (_req, res) => res.sendFile(path.join(rootDir, 'public', 'monitoring.html')));
    app.get('/api/stats', (_req, res) => res.json(poller.getState()));

    app.get('/api/monitoring-config', (_req, res) => {
      const g = config.metrics?.grafana;
      res.json({
        historySource: vmStore ? 'victoriametrics' : 'sqlite',
        grafana: g
          ? {
              url: g.url.replace(/\/+$/, ''),
              dashboards: { proxmox: 'homelab-proxmox', truenas: 'homelab-truenas', ...(g.dashboards ?? {}) },
            }
          : null,
      });
    });

    app.get('/api/history', async (req, res) => {
      try {
        const { machine, guest, range } = req.query;
        const metrics = String(req.query.metrics ?? 'cpu,memUsed,memTotal,diskUsed,diskTotal,netRx,netTx')
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean);
        if (!machine) return res.status(400).json({ error: 'machine query param is required' });
        const rangeMs = RANGE_PRESETS[range] ?? RANGE_PRESETS['24h'];
        const toTs = Date.now();
        const fromTs = toTs - rangeMs;
        for (const metric of metrics) {
          if (!METRIC_COLUMNS[metric]) {
            return res.status(400).json({ error: `unknown metric: ${metric}` });
          }
        }
        if (vmStore && machineTypes.get(machine) === 'proxmox') {
          const result = await vmStore.queryMany({ machine, guest: guest || null, metrics, fromTs, toTs });
          return res.json({ machine, guest: guest || null, range, fromTs, toTs, source: 'victoriametrics', metrics: result });
        }
        const result = {};
        for (const metric of metrics) {
          result[metric] = storage.query({
            machine,
            guest: guest || null,
            metric,
            fromTs,
            toTs,
          });
        }
        res.json({ machine, guest: guest || null, range, fromTs, toTs, metrics: result });
      } catch (err) {
        res.status(500).json({ error: err.message });
      }
    });

    app.get('/api/alerts', (req, res) => {
      try {
        const limit = Math.min(500, Math.max(1, parseInt(req.query.limit ?? '100', 10) || 100));
        const machine = req.query.machine || null;
        const guest = req.query.guest || null;
        res.json({ events: storage.listAlertEvents({ limit, machine, guest }) });
      } catch (err) {
        res.status(500).json({ error: err.message });
      }
    });

    app.get('/api/alerts/active', (_req, res) => {
      try {
        res.json({ active: activeAlerts() });
      } catch (err) {
        res.status(500).json({ error: err.message });
      }
    });

    // Even Realities G2 glasses plugin. The page itself is public/g2/ (served by
    // express.static); these routes give it pre-formatted text pages and the SDK
    // module. CORS is only for a packaged .ehpk, which loads from the Even app
    // rather than from this origin; dev-mode sideloading is same-origin.
    const g2Cors = config.g2?.corsOrigin ?? null;
    app.get('/api/g2/pages', (_req, res) => {
      if (g2Cors) res.set('Access-Control-Allow-Origin', g2Cors);
      res.set('Cache-Control', 'no-store');
      res.json(buildG2Pages(poller.getState(), activeAlerts()));
    });
    // Dashboard widget manifest; its data route (/api/g2/widget) is mounted with the shell,
    // since it needs the daily brief. The Even app fetches both itself (not from the
    // WebView), so no CORS. The manifest points at this server as the app reached it,
    // unless g2.publicUrl overrides that (e.g. behind a reverse proxy).
    app.get('/g2/widget/manifest.json', (req, res) => {
      const base = (config.g2?.publicUrl || `${req.protocol}://${req.get('host')}`).replace(/\/+$/, '');
      res.set('Cache-Control', 'no-cache');
      res.json(widgetManifest(`${base}/api/g2/widget`));
    });
    // The Even app's WebView caches aggressively; always revalidate plugin files.
    app.use('/g2', (_req, res, next) => { res.set('Cache-Control', 'no-cache'); next(); });
    app.get('/g2/even_hub_sdk.js', (_req, res) => {
      try {
        const cjs = require.resolve('@evenrealities/even_hub_sdk');
        res.type('application/javascript').sendFile(path.join(path.dirname(cjs), 'index.js'));
      } catch {
        res.status(404).type('text/plain').send('Run `npm install` to fetch @evenrealities/even_hub_sdk');
      }
    });

    return {
      nav: [{ href: '/monitoring', label: 'machines' }],
      glance: () => monitoringGlance(poller.getState(), activeAlerts()),
      brief: () => monitoringBrief(poller.getState(), activeAlerts()),
    };
  },
};
