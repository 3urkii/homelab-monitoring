const path = require('node:path');
const fs = require('node:fs');
const express = require('express');
const { Poller } = require('./lib/poller.js');
const { AlertManager } = require('./lib/alerts.js');
const { Storage, METRIC_COLUMNS } = require('./lib/storage.js');
const proxmox = require('./lib/proxmox.js');
const truenas = require('./lib/truenas.js');
const { VmStore } = require('./lib/metrics_store.js');
const nodeExporter = require('./lib/node_exporter.js');
const { HAClient, pctToBrightness } = require('./lib/home_assistant.js');
const { validateTvConfig, trackedEntitiesFromTv, resolveShortcut, buildTvSnapshot } = require('./lib/tv.js');
const { validateTrainerConfig, buildSystemPrompt, parseTrainerReply, validateMessages, TRAINER_SCHEMA, OllamaClient } = require('./lib/spanish_trainer.js');
const { SseBroker } = require('./lib/sse_broker.js');
const { buildG2Pages } = require('./lib/g2_pages.js');
const { buildG2Widget, widgetManifest } = require('./lib/g2_widget.js');
const { normalizeServersConfig, validateServersConfig, checkCommand, isValidUsername, stripColorCodes, parseWhitelistList, classifyWhitelistResponse, DEFAULT_COMMAND_ALLOWLIST, McLogRelay } = require('./lib/minecraft.js');
const { McSampler } = require('./lib/mc_sampler.js');
const { rconExec } = require('./lib/rcon.js');
const { validateCameraConfig, resolveCameraConfig, CameraStream } = require('./lib/camera.js');
const { validateOuraConfig, OuraStore, registerOuraRoutes } = require('./lib/oura.js');
const { validateFitnessConfig, FitnessStore, registerFitnessRoutes } = require('./lib/fitness.js');

const ROLLUP_INTERVAL_MS = 5 * 60 * 1000; // every 5 minutes
const RANGE_PRESETS = {
  '1h':  60 * 60 * 1000,
  '24h': 24 * 60 * 60 * 1000,
  '7d':  7  * 24 * 60 * 60 * 1000,
  '30d': 30 * 24 * 60 * 60 * 1000,
};
// Bucket sizes for RCON-sampler history so long ranges stay a bounded number
// of points; short ranges return raw ~30s samples.
const SAMPLER_BUCKET_MS = {
  '1h':  0,
  '24h': 0,
  '7d':  5 * 60 * 1000,
  '30d': 20 * 60 * 1000,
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
  app.use(express.json({ limit: '64kb' }));
  app.get('/monitoring', (_req, res) => res.sendFile(path.join(__dirname, 'public', 'monitoring.html')));
  app.get('/api/stats', (_req, res) => res.json(poller.getState()));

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

  if (config.camera) {
    const camera = new CameraStream(config.camera);
    camera.on('error-status', (msg) => console.error(`[camera] ${msg}`));
    // MJPEG stream: render with <img src="/api/camera/stream">. ffmpeg only
    // runs while at least one viewer is connected; nothing is recorded.
    app.get('/api/camera/stream', (req, res) => {
      req.socket.setNoDelay(true);
      camera.addClient(res);
    });
    app.get('/api/camera/status', (_req, res) => res.json(camera.status()));
  }

  const machineTypes = new Map(config.machines.map((m) => [m.name, m.type]));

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
      res.json({ active: alertManager ? alertManager.getActive() : [] });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // Even Realities G2 glasses plugin. The page itself is public/g2/ (served by
  // express.static below); these routes give it pre-formatted text pages and
  // the SDK module. CORS is only for a packaged .ehpk, which loads from the
  // Even app rather than from this origin; dev-mode sideloading is same-origin.
  const g2Cors = config.g2?.corsOrigin ?? null;
  app.get('/api/g2/pages', (_req, res) => {
    if (g2Cors) res.set('Access-Control-Allow-Origin', g2Cors);
    res.set('Cache-Control', 'no-store');
    res.json(buildG2Pages(poller.getState(), alertManager ? alertManager.getActive() : []));
  });
  // Dashboard widget. The Even app fetches both itself (not from the WebView),
  // so no CORS. The manifest points at this server as the app reached it,
  // unless g2.publicUrl overrides that (e.g. behind a reverse proxy).
  app.get('/api/g2/widget', (_req, res) => {
    res.set('Cache-Control', 'no-store');
    res.json(buildG2Widget(poller.getState(), alertManager ? alertManager.getActive() : []));
  });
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

  if (config.homeAssistant) {
    app.get('/lights',(_req, res) => res.sendFile(path.join(__dirname, 'public', 'lights.html')));

    app.get('/api/lights', (_req, res) => {
      if (!haClient.isConnected()) {
        return res.status(503).json({ error: 'Home Assistant offline' });
      }
      res.json(haClient.getSnapshot());
    });

    app.post('/api/lights/:entity_id', async (req, res) => {
      const entityId = req.params.entity_id;
      if (!entityId.startsWith('light.')) {
        return res.status(400).json({ error: 'entity_id must be a light.* entity' });
      }
      const { on, brightness_pct, rgb_color } = req.body || {};
      const allowed = new Set(['on', 'brightness_pct', 'rgb_color']);
      for (const k of Object.keys(req.body || {})) {
        if (!allowed.has(k)) return res.status(400).json({ error: `unknown field: ${k}` });
      }
      try {
        if (on === false && brightness_pct == null && rgb_color == null) {
          await haClient.callService('light', 'turn_off', { entity_id: entityId });
        } else {
          const data = { entity_id: entityId };
          if (brightness_pct != null) {
            if (typeof brightness_pct !== 'number' || brightness_pct < 0 || brightness_pct > 100) {
              return res.status(400).json({ error: 'brightness_pct must be 0..100' });
            }
            data.brightness = pctToBrightness(brightness_pct);
          }
          if (rgb_color != null) {
            if (
              !Array.isArray(rgb_color) || rgb_color.length !== 3 ||
              !rgb_color.every((c) => typeof c === 'number' && c >= 0 && c <= 255)
            ) {
              return res.status(400).json({ error: 'rgb_color must be [r,g,b] each 0..255' });
            }
            data.rgb_color = rgb_color;
          }
          await haClient.callService('light', 'turn_on', data);
        }
        res.json({ ok: true });
      } catch (err) {
        res.status(502).json({ error: err.message });
      }
    });

    app.post('/api/scenes/:entity_id/activate', async (req, res) => {
      const entityId = req.params.entity_id;
      if (!entityId.startsWith('scene.')) {
        return res.status(400).json({ error: 'entity_id must be a scene.* entity' });
      }
      try {
        await haClient.callService('scene', 'turn_on', { entity_id: entityId });
        res.json({ ok: true });
      } catch (err) {
        res.status(502).json({ error: err.message });
      }
    });

    app.get('/chat', (_req, res) => res.sendFile(path.join(__dirname, 'public', 'chat.html')));

    let agentInfoCache = { at: 0, value: null };
    app.get('/api/chat/agent-info', async (_req, res) => {
      if (!haClient.isConnected()) {
        return res.status(503).json({ error: 'home assistant offline' });
      }
      const now = Date.now();
      if (agentInfoCache.value && now - agentInfoCache.at < 60_000) {
        return res.json(agentInfoCache.value);
      }
      try {
        const info = await haClient.getConversationAgentInfo(
          config.homeAssistant.conversationAgentId,
        );
        agentInfoCache = { at: now, value: info };
        res.json(info);
      } catch (err) {
        res.status(502).json({ error: err.message });
      }
    });

    app.post('/api/chat', async (req, res) => {
      const { text, conversation_id } = req.body || {};
      if (typeof text !== 'string' || !text.trim()) {
        return res.status(400).json({ error: 'text must be a non-empty string' });
      }
      if (text.length > 4000) {
        return res.status(400).json({ error: 'text exceeds 4000 chars' });
      }
      if (conversation_id !== undefined && (typeof conversation_id !== 'string' || conversation_id.length > 128)) {
        return res.status(400).json({ error: 'conversation_id must be a string up to 128 chars' });
      }
      try {
        const result = await haClient.conversationProcess({
          text: text.trim(),
          conversation_id: conversation_id || undefined,
          agent_id: config.homeAssistant.conversationAgentId,
          language: config.homeAssistant.conversationLanguage || 'en',
        });
        const speech = result?.response?.response?.speech?.plain?.speech
          ?? result?.response?.speech?.plain?.speech
          ?? '';
        const responseType = result?.response?.response_type
          ?? result?.response?.response?.response_type
          ?? null;
        res.json({
          conversation_id: result?.conversation_id || conversation_id || null,
          speech,
          response_type: responseType,
          raw: result,
        });
      } catch (err) {
        res.status(502).json({ error: err.message });
      }
    });

    app.get('/api/lights/stream', (req, res) => {
      haBroker.addClient(res);
      if (haClient.isConnected()) {
        res.write(`event: snapshot\ndata: ${JSON.stringify(haClient.getSnapshot())}\n\n`);
      } else {
        res.write(`event: offline\ndata: ${JSON.stringify({ connected: false })}\n\n`);
      }
    });
  }

  if (config.tv) {
    app.get('/api/tv', (_req, res) => {
      if (!haClient.isConnected()) {
        return res.status(503).json({ error: 'home assistant offline' });
      }
      res.json(buildTvSnapshot(config.tv, haClient));
    });

    app.post('/api/tv/power', async (req, res) => {
      if (!haClient.isConnected()) {
        return res.status(503).json({ error: 'home assistant offline' });
      }
      const body = req.body || {};
      const allowed = new Set(['on']);
      for (const k of Object.keys(body)) {
        if (!allowed.has(k)) return res.status(400).json({ error: `unknown field: ${k}` });
      }
      let on = body.on;
      if (on === undefined || on === null) {
        const cur = haClient.getMediaPlayerState(config.tv.powerEntity);
        on = !cur?.on;
      } else if (typeof on !== 'boolean') {
        return res.status(400).json({ error: 'on must be a boolean' });
      }
      try {
        await haClient.callService('media_player', on ? 'turn_on' : 'turn_off', {
          entity_id: config.tv.powerEntity,
        });
        res.json({ ok: true });
      } catch (err) {
        res.status(502).json({ error: err.message });
      }
    });

    app.post('/api/tv/volume', async (req, res) => {
      if (!haClient.isConnected()) {
        return res.status(503).json({ error: 'home assistant offline' });
      }
      const body = req.body || {};
      const allowed = new Set(['action']);
      for (const k of Object.keys(body)) {
        if (!allowed.has(k)) return res.status(400).json({ error: `unknown field: ${k}` });
      }
      const action = body.action;
      if (!['up', 'down', 'mute'].includes(action)) {
        return res.status(400).json({ error: 'action must be up|down|mute' });
      }
      try {
        if (action === 'up') {
          await haClient.callService('media_player', 'volume_up', {
            entity_id: config.tv.volumeEntity,
          });
        } else if (action === 'down') {
          await haClient.callService('media_player', 'volume_down', {
            entity_id: config.tv.volumeEntity,
          });
        } else {
          const cur = haClient.getMediaPlayerState(config.tv.volumeEntity);
          const target = !(cur?.is_volume_muted ?? false);
          await haClient.callService('media_player', 'volume_mute', {
            entity_id: config.tv.volumeEntity,
            is_volume_muted: target,
          });
        }
        res.json({ ok: true });
      } catch (err) {
        res.status(502).json({ error: err.message });
      }
    });

    app.post('/api/tv/source', async (req, res) => {
      if (!haClient.isConnected()) {
        return res.status(503).json({ error: 'home assistant offline' });
      }
      const body = req.body || {};
      const allowed = new Set(['id']);
      for (const k of Object.keys(body)) {
        if (!allowed.has(k)) return res.status(400).json({ error: `unknown field: ${k}` });
      }
      if (typeof body.id !== 'string' || !body.id) {
        return res.status(400).json({ error: 'id must be a non-empty string' });
      }
      let resolved;
      try {
        resolved = resolveShortcut(config.tv.shortcuts, body.id);
      } catch (err) {
        return res.status(400).json({ error: err.message });
      }
      try {
        await haClient.callService('media_player', 'select_source', {
          entity_id: resolved.entity,
          source: resolved.source,
        });
        res.json({ ok: true });
      } catch (err) {
        res.status(502).json({ error: err.message });
      }
    });

    app.get('/api/tv/stream', (_req, res) => {
      tvBroker.addClient(res);
      if (haClient.isConnected()) {
        res.write(`event: snapshot\ndata: ${JSON.stringify(buildTvSnapshot(config.tv, haClient))}\n\n`);
      } else {
        res.write(`event: offline\ndata: ${JSON.stringify({ connected: false })}\n\n`);
      }
    });
  }

  if (config.spanishTrainer) {
    const trainer = new OllamaClient({
      ollamaUrl: config.spanishTrainer.ollamaUrl,
      model: config.spanishTrainer.model,
      temperature: config.spanishTrainer.temperature,
    });

    app.get('/espanol', (_req, res) => res.sendFile(path.join(__dirname, 'public', 'espanol.html')));

    app.get('/api/espanol/config', (_req, res) => {
      res.json({ voice: config.spanishTrainer.voice || 'es-ES' });
    });

    app.post('/api/espanol', async (req, res) => {
      const check = validateMessages((req.body || {}).messages);
      if (!check.ok) return res.status(400).json({ error: check.error });
      try {
        const messages = [
          { role: 'system', content: buildSystemPrompt(config.spanishTrainer) },
          ...check.trimmed,
        ];
        const content = await trainer.chat(messages, { format: TRAINER_SCHEMA });
        res.json(parseTrainerReply(content));
      } catch (err) {
        res.status(502).json({ error: err.message });
      }
    });
  }

  if (config.servers?.length) {
    // Registry: one entry per configured Minecraft server, each with its own
    // log relay + SSE broker. RCON queues are per host:port inside lib/rcon.
    // Servers without Plan but with RCON get an McSampler for chart data
    // (players online + TPS), unless minecraft.sampler is false.
    const serverEntries = new Map();
    for (const s of config.servers) {
      const entry = {
        id: s.id,
        label: s.label || s.id,
        plan: s.plan || null,
        mc: s.minecraft || null,
        allowlist: s.minecraft?.commandAllowlist || DEFAULT_COMMAND_ALLOWLIST,
        logAgentUrl: null,
        logBroker: null,
        logRelay: null,
        sampler: null,
      };
      if (entry.mc?.logAgent) {
        entry.logAgentUrl = entry.mc.logAgent.url.replace(/\/$/, '');
        entry.logBroker = new SseBroker();
        entry.logRelay = new McLogRelay({ url: entry.logAgentUrl, broker: entry.logBroker });
        entry.logRelay.start();
      }
      if (!entry.plan && entry.mc?.rcon && entry.mc.sampler !== false) {
        entry.sampler = new McSampler({
          serverId: entry.id,
          rcon: entry.mc.rcon,
          storage,
          intervalMs: entry.mc.sampler?.intervalMs,
          tpsCommand: entry.mc.sampler?.tpsCommand,
        });
        entry.sampler.start();
      }
      serverEntries.set(s.id, entry);
    }
    const firstServerId = config.servers[0].id;

    app.get('/plan', (_req, res) => res.redirect(`/plan/${firstServerId}`));
    app.get('/plan/:serverId', (req, res) => {
      if (!serverEntries.has(req.params.serverId)) return res.status(404).send('unknown server');
      res.sendFile(path.join(__dirname, 'public', 'plan.html'));
    });

    app.get('/api/servers', (_req, res) => {
      res.json(config.servers.map((s) => ({
        id: s.id,
        label: s.label || s.id,
        machine: s.machine || null,
        guest: s.guest || null,
        hasPlan: !!s.plan,
        hasMc: !!s.minecraft,
      })));
    });

    const withServer = (handler) => (req, res) => {
      const entry = serverEntries.get(req.params.serverId);
      if (!entry) return res.status(404).json({ error: 'unknown server' });
      return handler(entry, req, res);
    };
    const withMc = (handler) => withServer((entry, req, res) => {
      if (!entry.mc) return res.status(404).json({ error: 'minecraft admin not configured for this server' });
      return handler(entry, req, res);
    });

    app.use('/api/servers/:serverId/plan', withServer(async (entry, req, res) => {
      if (!entry.plan) return res.status(404).json({ error: 'plan not configured for this server' });
      const target = new URL(req.path, entry.plan.url);
      for (const [k, v] of Object.entries(req.query)) target.searchParams.set(k, v);
      try {
        const resp = await globalThis.fetch(target.toString(), { signal: AbortSignal.timeout(10_000) });
        const ct = resp.headers.get('content-type') || '';
        if (ct.includes('json')) {
          res.status(resp.status).json(await resp.json());
        } else {
          res.status(resp.status).type(ct).send(await resp.text());
        }
      } catch (err) {
        res.status(502).json({ error: `Plan API: ${err.message}` });
      }
    }));

    const rconErrorStatus = (err) =>
      err.code === 'rcon_unreachable' || err.code === 'rcon_auth_failed' ? 503 : 502;
    const rconErrorMessage = (err) => {
      if (err.code === 'rcon_auth_failed') return 'rcon auth failed — check the server\'s rcon.password';
      if (err.code === 'rcon_unreachable') return 'minecraft rcon unreachable — is the server up?';
      return `rcon: ${err.message}`;
    };

    app.get('/api/servers/:serverId/mc/config', withMc((entry, _req, res) => {
      res.json({ console: true, whitelist: true, logs: !!entry.mc.logAgent, allowlist: entry.allowlist });
    }));

    app.post('/api/servers/:serverId/mc/command', withMc(async (entry, req, res) => {
      const body = req.body || {};
      const allowed = new Set(['command']);
      for (const k of Object.keys(body)) {
        if (!allowed.has(k)) return res.status(400).json({ error: `unknown field: ${k}` });
      }
      const check = checkCommand(body.command, entry.allowlist);
      if (!check.ok) return res.status(400).json({ error: check.error });
      try {
        const response = await rconExec(entry.mc.rcon, check.command);
        res.json({ command: check.command, response: stripColorCodes(response) });
      } catch (err) {
        res.status(rconErrorStatus(err)).json({ error: rconErrorMessage(err) });
      }
    }));

    async function fetchWhitelist(entry) {
      const response = await rconExec(entry.mc.rcon, 'whitelist list');
      return parseWhitelistList(response);
    }

    app.get('/api/servers/:serverId/mc/whitelist', withMc(async (entry, _req, res) => {
      try {
        res.json({ players: await fetchWhitelist(entry) });
      } catch (err) {
        res.status(rconErrorStatus(err)).json({ error: rconErrorMessage(err) });
      }
    }));

    for (const action of ['add', 'remove']) {
      app.post(`/api/servers/:serverId/mc/whitelist/${action}`, withMc(async (entry, req, res) => {
        const body = req.body || {};
        const allowed = new Set(['name']);
        for (const k of Object.keys(body)) {
          if (!allowed.has(k)) return res.status(400).json({ error: `unknown field: ${k}` });
        }
        if (!isValidUsername(body.name)) {
          return res.status(400).json({ error: 'name must match ^[A-Za-z0-9_]{3,16}$' });
        }
        try {
          const response = stripColorCodes(await rconExec(entry.mc.rcon, `whitelist ${action} ${body.name}`));
          const result = classifyWhitelistResponse(response);
          const players = await fetchWhitelist(entry);
          res.json({ ok: true, result, response, players });
        } catch (err) {
          res.status(rconErrorStatus(err)).json({ error: rconErrorMessage(err) });
        }
      }));
    }

    app.get('/api/servers/:serverId/mc/logs/recent', withMc(async (entry, req, res) => {
      if (!entry.logAgentUrl) return res.status(404).json({ error: 'log agent not configured for this server' });
      const lines = Math.max(1, Math.min(1000, Number(req.query.lines) || 200));
      try {
        const resp = await globalThis.fetch(`${entry.logAgentUrl}/recent?lines=${lines}`, { signal: AbortSignal.timeout(5000) });
        if (!resp.ok) return res.status(502).json({ error: `log agent HTTP ${resp.status}` });
        res.json(await resp.json());
      } catch (err) {
        res.status(503).json({ error: `log agent unreachable: ${err.message}` });
      }
    }));

    app.get('/api/servers/:serverId/mc/logs/stream', withMc((entry, _req, res) => {
      if (!entry.logBroker) return res.status(404).json({ error: 'log agent not configured for this server' });
      entry.logBroker.addClient(res);
      if (!entry.logRelay.isConnected()) {
        res.write(`event: offline\ndata: ${JSON.stringify({ connected: false })}\n\n`);
      }
    }));

    app.get('/api/servers/:serverId/mc/stats/now', withMc((entry, _req, res) => {
      if (!entry.sampler) return res.status(404).json({ error: 'sampler not enabled for this server' });
      res.json(entry.sampler.status());
    }));

    app.get('/api/servers/:serverId/mc/stats/history', withMc((entry, req, res) => {
      if (!entry.sampler) return res.status(404).json({ error: 'sampler not enabled for this server' });
      try {
        const range = RANGE_PRESETS[req.query.range] ? req.query.range : '24h';
        const toTs = Date.now();
        const fromTs = toTs - RANGE_PRESETS[range];
        const values = storage.queryMcSamples({
          serverId: entry.id,
          fromTs,
          toTs,
          bucketMs: SAMPLER_BUCKET_MS[range],
        });
        res.json({ serverId: entry.id, range, fromTs, toTs, keys: ['date', 'playersOnline', 'tps', 'tickMs'], values });
      } catch (err) {
        res.status(500).json({ error: err.message });
      }
    }));
  }

  if (config.weather) {
    const WEATHER_TTL_MS = 10 * 60 * 1000;
    let weatherCache = null;
    let weatherCacheAt = 0;
    let weatherInflight = null;

    async function fetchWeather() {
      const unit = config.weather.unit || 'celsius';
      const url = new URL('https://api.open-meteo.com/v1/forecast');
      url.searchParams.set('latitude', String(config.weather.latitude));
      url.searchParams.set('longitude', String(config.weather.longitude));
      url.searchParams.set('current', 'temperature_2m,apparent_temperature,relative_humidity_2m,weather_code,wind_speed_10m,is_day');
      url.searchParams.set('daily', 'weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max,sunrise,sunset');
      url.searchParams.set('temperature_unit', unit);
      url.searchParams.set('wind_speed_unit', 'kmh');
      url.searchParams.set('timezone', 'auto');
      url.searchParams.set('forecast_days', '7');
      const resp = await globalThis.fetch(url.toString(), { signal: AbortSignal.timeout(8000) });
      if (!resp.ok) throw new Error(`Open-Meteo HTTP ${resp.status}`);
      const data = await resp.json();
      return {
        label: config.weather.label || null,
        unit,
        current: data.current || null,
        daily: data.daily || null,
        fetchedAt: Date.now(),
      };
    }

    app.get('/api/weather', async (_req, res) => {
      const now = Date.now();
      if (weatherCache && now - weatherCacheAt < WEATHER_TTL_MS) {
        return res.json(weatherCache);
      }
      try {
        if (!weatherInflight) {
          weatherInflight = fetchWeather().finally(() => { weatherInflight = null; });
        }
        const fresh = await weatherInflight;
        weatherCache = fresh;
        weatherCacheAt = Date.now();
        res.json(weatherCache);
      } catch (err) {
        if (weatherCache) {
          return res.json({ ...weatherCache, stale: true, error: err.message });
        }
        res.status(502).json({ error: err.message });
      }
    });
  }

  if (config.oura) {
    // Page lives in private/, not public/, so it is only served through the gated route.
    const ouraStore = new OuraStore(config.oura);
    registerOuraRoutes(app, ouraStore, {
      cfAccessEmails: config.oura.cfAccessEmails,
      pagePath: path.join(__dirname, 'private', 'oura.html'),
    });
  }

  if (config.fitness) {
    // Same gating as /oura: page and food table live in private/, served only through the gate.
    const fitnessStore = new FitnessStore({ dbPath: config.fitness.dbPath || path.join(dataDir, 'fitness.db') });
    registerFitnessRoutes(app, fitnessStore, {
      cfAccessEmails: config.fitness.cfAccessEmails,
      pagePath: path.join(__dirname, 'private', 'fitness.html'),
      foodsPath: path.join(__dirname, 'private', 'fitness-foods.json.gz'),
      barcodeLookup: config.fitness.barcodeLookup !== false,
    });
  }

  app.use(express.static(path.join(__dirname, 'public')));

  app.listen(config.server.port, () => {
    console.log(`[dashboard] listening on http://0.0.0.0:${config.server.port}`);
    console.log(`[dashboard] polling every ${config.server.pollIntervalMs}ms`);
    console.log(`[dashboard] storage at ${path.join(dataDir, 'dashboard.db')}`);
  });
}

main();
