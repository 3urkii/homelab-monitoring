const path = require('node:path');
const fs = require('node:fs');
const express = require('express');
const { Poller } = require('./lib/poller.js');
const { AlertManager } = require('./lib/alerts.js');
const { Storage } = require('./lib/storage.js');
const proxmox = require('./lib/proxmox.js');
const truenas = require('./lib/truenas.js');
const { VmStore } = require('./lib/metrics_store.js');
const nodeExporter = require('./lib/node_exporter.js');
const { HAClient } = require('./lib/home_assistant.js');
const { validateTvConfig, trackedEntitiesFromTv, buildTvSnapshot } = require('./lib/tv.js');
const { validateTrainerConfig } = require('./lib/spanish_trainer.js');
const { SseBroker } = require('./lib/sse_broker.js');
const { normalizeServersConfig, validateServersConfig } = require('./lib/minecraft.js');
const { validateCameraConfig, resolveCameraConfig } = require('./lib/camera.js');
const { validateOuraConfig } = require('./lib/oura.js');
const { validateFitnessConfig } = require('./lib/fitness.js');
const { validateCalendarConfig } = require('./lib/calendar.js');
const { validateHermesConfig, HermesLink } = require('./lib/hermes_link.js');
const { startDaySync } = require('./lib/hermes_day.js');
const { setupModules, mountShell } = require('./lib/registry.js');
const MODULES = require('./lib/modules/index.js');
const { originGuard, validateAllowedHosts } = require('./lib/origin_guard.js');

const ROLLUP_INTERVAL_MS = 5 * 60 * 1000; // every 5 minutes
const RANGE_PRESETS = {
  '1h':  60 * 60 * 1000,
  '24h': 24 * 60 * 60 * 1000,
  '7d':  7  * 24 * 60 * 60 * 1000,
  '30d': 30 * 24 * 60 * 60 * 1000,
};

function validateMetricsConfig(mc) {
  const errors = [];
  if (!mc || typeof mc !== 'object') return ['metrics must be an object'];
  const isUrl = (u) => typeof u === 'string' && /^https?:\/\//.test(u) && !u.includes('REPLACE_ME');
  if (mc.victoria !== undefined) {
    if (!mc.victoria || !isUrl(mc.victoria.url)) errors.push('metrics.victoria.url must be an http(s) URL');
  }
  if (mc.grafana !== undefined) {
    if (!mc.grafana || !isUrl(mc.grafana.url)) errors.push('metrics.grafana.url must be an http(s) URL');
    if (mc.grafana?.dashboards !== undefined && typeof mc.grafana.dashboards !== 'object') {
      errors.push('metrics.grafana.dashboards must be an object of { machineType: dashboardUid }');
    }
  }
  return errors;
}

function validateConfig(cfg) {
  const errors = [];
  if (!cfg || typeof cfg !== 'object') errors.push('config.js must export an object');
  normalizeServersConfig(cfg);
  if (!cfg.server || typeof cfg.server.port !== 'number') errors.push('server.port must be a number');
  for (const e of validateAllowedHosts(cfg.server?.allowedHosts)) errors.push(e);
  if (!Array.isArray(cfg.machines) || cfg.machines.length === 0) errors.push('machines must be a non-empty array');
  const machineNames = new Set();
  for (const [i, m] of (cfg.machines ?? []).entries()) {
    if (!m.name) errors.push(`machines[${i}].name is required`);
    if (!['proxmox', 'node_exporter', 'truenas'].includes(m.type)) errors.push(`machines[${i}].type must be 'proxmox', 'node_exporter' or 'truenas'`);
    if (!m.host || m.host === 'REPLACE_ME') errors.push(`machines[${i}].host must be set (not REPLACE_ME)`);
    if (m.type === 'proxmox') {
      if (!m.tokenId || m.tokenId === 'REPLACE_ME') errors.push(`machines[${i}].tokenId must be set`);
      if (!m.tokenSecret || m.tokenSecret === 'REPLACE_ME') errors.push(`machines[${i}].tokenSecret must be set`);
    }
    if (m.type === 'node_exporter' && !m.port) errors.push(`machines[${i}].port required for node_exporter`);
    if (m.type === 'truenas' && (!m.apiKey || m.apiKey === 'REPLACE_ME')) errors.push(`machines[${i}].apiKey must be set for truenas`);
    if (m.graphiteNamespace !== undefined && (typeof m.graphiteNamespace !== 'string' || !m.graphiteNamespace)) errors.push(`machines[${i}].graphiteNamespace must be a non-empty string if set`);
    if (m.label !== undefined && (typeof m.label !== 'string' || !m.label)) errors.push(`machines[${i}].label must be a non-empty string if set`);
    machineNames.add(m.name);
  }
  for (const [i, l] of (cfg.guestLinks ?? []).entries()) {
    if (!l.machine || !machineNames.has(l.machine)) errors.push(`guestLinks[${i}].machine '${l.machine}' not in machines`);
    if (!l.guest) errors.push(`guestLinks[${i}].guest is required`);
    if (!l.url) errors.push(`guestLinks[${i}].url is required`);
  }
  if (cfg.alerts !== undefined) {
    const a = cfg.alerts;
    if (!a || typeof a !== 'object') errors.push('alerts must be an object');
    if (!a.ntfy || typeof a.ntfy.url !== 'string' || !a.ntfy.url || a.ntfy.url.includes('REPLACE_ME')) {
      errors.push('alerts.ntfy.url must be a non-empty URL');
    }
    if (!a.defaults || typeof a.defaults !== 'object') {
      errors.push('alerts.defaults must be an object');
    } else {
      for (const k of ['cpuPct', 'memPct', 'diskPct']) {
        const v = a.defaults[k];
        if (typeof v !== 'number' || v < 0 || v > 100) errors.push(`alerts.defaults.${k} must be a number in [0,100]`);
      }
      if (typeof a.defaults.forMs !== 'number' || a.defaults.forMs <= 0) errors.push('alerts.defaults.forMs must be a positive number');
    }
    for (const [i, o] of (a.overrides ?? []).entries()) {
      if (!o.machine || !machineNames.has(o.machine)) errors.push(`alerts.overrides[${i}].machine '${o.machine}' not in machines`);
    }
  }
  if (cfg?.servers !== undefined) {
    if (cfg.plan !== undefined || cfg.minecraft !== undefined) {
      errors.push('top-level plan/minecraft blocks cannot be combined with servers[] — move them into a servers entry');
    }
    for (const e of validateServersConfig(cfg.servers)) errors.push(e);
  } else if (cfg?.plan !== undefined) {
    // normalizeServersConfig migrates any legacy plan object, so reaching here
    // means plan is not an object at all.
    errors.push('plan must be an object');
  } else if (cfg?.minecraft !== undefined) {
    errors.push('minecraft requires plan (the admin UI lives on /plan)');
  }
  if (cfg.network !== undefined) {
    const n = cfg.network;
    if (!n || typeof n !== 'object') {
      errors.push('network must be an object');
    } else {
      if (!n.url || typeof n.url !== 'string' || n.url.includes('REPLACE_ME')) {
        errors.push('network.url must be a non-empty URL');
      }
      if (n.label !== undefined && (typeof n.label !== 'string' || !n.label)) {
        errors.push('network.label must be a non-empty string if set');
      }
      if (n.gateway !== undefined && (typeof n.gateway !== 'string' || !n.gateway)) {
        errors.push('network.gateway must be a non-empty string if set');
      }
    }
  }
  if (cfg.weather !== undefined) {
    const w = cfg.weather;
    if (!w || typeof w !== 'object') {
      errors.push('weather must be an object');
    } else {
      if (typeof w.latitude !== 'number' || w.latitude < -90 || w.latitude > 90) {
        errors.push('weather.latitude must be a number in [-90,90]');
      }
      if (typeof w.longitude !== 'number' || w.longitude < -180 || w.longitude > 180) {
        errors.push('weather.longitude must be a number in [-180,180]');
      }
      if (w.label !== undefined && (typeof w.label !== 'string' || !w.label)) {
        errors.push('weather.label must be a non-empty string if set');
      }
      if (w.unit !== undefined && !['celsius', 'fahrenheit'].includes(w.unit)) {
        errors.push("weather.unit must be 'celsius' or 'fahrenheit' if set");
      }
    }
  }
  if (cfg.homeAssistant !== undefined) {
    const ha = cfg.homeAssistant;
    if (!ha || typeof ha !== 'object') {
      errors.push('homeAssistant must be an object');
    } else {
      if (!ha.url || typeof ha.url !== 'string' || ha.url.includes('REPLACE_ME')) {
        errors.push('homeAssistant.url must be a non-empty URL');
      }
      if (!ha.token || typeof ha.token !== 'string' || ha.token.includes('REPLACE_ME')) {
        errors.push('homeAssistant.token must be a non-empty long-lived access token');
      }
      if (ha.conversationAgentId !== undefined && (typeof ha.conversationAgentId !== 'string' || !ha.conversationAgentId)) {
        errors.push('homeAssistant.conversationAgentId must be a non-empty string if set');
      }
      if (ha.conversationLanguage !== undefined && (typeof ha.conversationLanguage !== 'string' || !ha.conversationLanguage)) {
        errors.push('homeAssistant.conversationLanguage must be a non-empty string if set');
      }
    }
  }
  if (cfg.tv !== undefined) {
    const tvErrors = validateTvConfig(cfg.tv, !!cfg.homeAssistant);
    for (const e of tvErrors) errors.push(e);
  }
  if (cfg.camera !== undefined) {
    for (const e of validateCameraConfig(cfg.camera)) errors.push(e);
  }
  if (cfg.metrics !== undefined) {
    for (const e of validateMetricsConfig(cfg.metrics)) errors.push(e);
  }
  if (cfg.spanishTrainer !== undefined) {
    const trainerErrors = validateTrainerConfig(cfg.spanishTrainer);
    for (const e of trainerErrors) errors.push(e);
  }
  if (cfg.oura !== undefined) {
    for (const e of validateOuraConfig(cfg.oura)) errors.push(e);
  }
  if (cfg.fitness !== undefined) {
    for (const e of validateFitnessConfig(cfg.fitness)) errors.push(e);
  }
  if (cfg.calendar !== undefined) {
    for (const e of validateCalendarConfig(cfg.calendar)) errors.push(e);
  }
  if (cfg.hermes !== undefined) {
    for (const e of validateHermesConfig(cfg.hermes)) errors.push(e);
  }
  if (errors.length) {
    throw new Error('config.js validation failed:\n  - ' + errors.join('\n  - '));
  }
}

function main() {
  let config;
  try {
    if (!fs.existsSync(path.join(__dirname, 'config.js'))) {
      throw new Error(
        'config.js not found. Copy config.example.js to config.js and fill in your values:\n' +
        '    cp config.example.js config.js'
      );
    }
    config = require('./config.js');
    validateConfig(config);
  } catch (err) {
    console.error(`[fatal] ${err.message}`);
    process.exit(1);
  }

  const dataDir = path.join(__dirname, 'data');
  if (!fs.existsSync(dataDir)) fs.mkdirSync(dataDir, { recursive: true });
  const storage = new Storage(path.join(dataDir, 'dashboard.db'));
  setInterval(() => {
    try {
      storage.rollup();
      storage.pruneAlertEvents();
      storage.pruneMcSamples();
    } catch (err) {
      console.error(`[storage] rollup failed: ${err.message}`);
    }
  }, ROLLUP_INTERVAL_MS);

  const alertManager = config.alerts
    ? new AlertManager({ config: config.alerts, storage })
    : null;

  const vmStore = config.metrics?.victoria
    ? new VmStore({ url: config.metrics.victoria.url, timeoutMs: config.metrics.victoria.timeoutMs ?? 5000 })
    : null;

  // TrueNAS's API has no CPU %, memory in use or network rates; when the
  // Graphite export lands in VictoriaMetrics, fill those in from there.
  const trueNasLiveErrors = new Map();
  async function scrapeTrueNas(entry) {
    const raw = await truenas.fetch({ ...entry, truenasTimeoutMs: config.server.truenasTimeoutMs ?? config.server.proxmoxTimeoutMs });
    const namespace = entry.graphiteNamespace ?? raw.host.hostname;
    if (!vmStore || !namespace) return raw;
    try {
      const queries = truenas.liveQueries(namespace);
      const keys = Object.keys(queries);
      const values = await Promise.all(keys.map((k) => vmStore.queryInstant(queries[k])));
      raw.host = truenas.applyLive(raw.host, Object.fromEntries(keys.map((k, i) => [k, values[i]])));
      if (values.every((v) => v == null)) {
        const hint = `no Graphite data under truenas.${namespace}.* in victoriametrics — check the TrueNAS exporter, or set graphiteNamespace on this machine to the exporter's Namespace`;
        if (trueNasLiveErrors.get(entry.name) !== hint) console.error(`[truenas] ${entry.name}: ${hint}`);
        trueNasLiveErrors.set(entry.name, hint);
      } else {
        trueNasLiveErrors.delete(entry.name);
      }
    } catch (err) {
      if (trueNasLiveErrors.get(entry.name) !== err.message) {
        console.error(`[truenas] ${entry.name}: live metrics from victoriametrics failed: ${err.message}`);
        trueNasLiveErrors.set(entry.name, err.message);
      }
    }
    return raw;
  }

  const poller = new Poller(config, {
    scrapers: {
      proxmox: (entry) => proxmox.fetch({ ...entry, proxmoxTimeoutMs: config.server.proxmoxTimeoutMs }),
      node_exporter: (entry) => nodeExporter.fetch({ ...entry, nodeExporterTimeoutMs: config.server.nodeExporterTimeoutMs }),
      truenas: scrapeTrueNas,
    },
    storage,
    alertManager,
  });
  poller.start();

  let haClient = null;
  let haBroker = null;
  let tvBroker = null;
  if (config.homeAssistant) {
    const trackedMediaPlayers = trackedEntitiesFromTv(config.tv);
    haClient = new HAClient({ ...config.homeAssistant, trackedMediaPlayers });
    haBroker = new SseBroker();
    haClient.on('snapshot', (snap) => haBroker.broadcast('snapshot', snap));
    haClient.on('state', (evt) => haBroker.broadcast('state', evt));
    haClient.on('disconnect', () => haBroker.broadcast('offline', { connected: false }));
    if (config.tv) {
      tvBroker = new SseBroker();
      const broadcastTv = () => tvBroker.broadcast('snapshot', buildTvSnapshot(config.tv, haClient));
      haClient.on('media-state', broadcastTv);
      haClient.on('snapshot', broadcastTv);
      haClient.on('disconnect', () => tvBroker.broadcast('offline', { connected: false }));
    }
    haClient.start();
  }

  const app = express();
  app.use(originGuard({ allowedHosts: config.server.allowedHosts }));
  app.use(express.json({ limit: '64kb' }));

  app.get('/api/landing-config', (_req, res) => {
    res.json({
      network: config.network
        ? {
            url: config.network.url,
            label: config.network.label || 'unifi controller',
            gateway: config.network.gateway || null,
          }
        : null,
      tv: config.tv
        ? {
            available: true,
            shortcuts: config.tv.shortcuts.map((s) => ({
              id: s.id,
              label: s.label,
              icon: s.icon || null,
            })),
          }
        : null,
      camera: config.camera
        ? { available: true, label: resolveCameraConfig(config.camera).label }
        : null,
    });
  });

  // Every area of the dashboard mounts its own routes; the shared navigation and the Today
  // page are built from the same list (lib/registry.js).
  const services = {};
  const modules = setupModules(MODULES, {
    app, config, rootDir: __dirname, dataDir, services,
    storage, poller, alertManager, vmStore, haClient, haBroker, tvBroker, RANGE_PRESETS,
  });
  if (config.hermes) startDaySync({ config, instances: modules, services, link: new HermesLink(config.hermes) });
  mountShell(app, modules, { g2: config.g2 || {}, ownerName: config.ownerName });

  app.use(express.static(path.join(__dirname, 'public')));

  app.listen(config.server.port, () => {
    console.log(`[dashboard] listening on http://0.0.0.0:${config.server.port}`);
    console.log(`[dashboard] polling every ${config.server.pollIntervalMs}ms`);
    console.log(`[dashboard] storage at ${path.join(dataDir, 'dashboard.db')}`);
  });
}

main();
