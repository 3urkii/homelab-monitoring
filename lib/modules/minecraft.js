// Lab: Minecraft servers. Plan analytics, RCON console, whitelist, live logs, and an RCON
// sampler for player/TPS history on servers without Plan. One page per server: /plan/:id.
const path = require('node:path');
const { SseBroker } = require('../sse_broker.js');
const { checkCommand, isValidUsername, stripColorCodes, parseWhitelistList, classifyWhitelistResponse, DEFAULT_COMMAND_ALLOWLIST, McLogRelay } = require('../minecraft.js');
const { McSampler } = require('../mc_sampler.js');
const { rconExec } = require('../rcon.js');

// Bucket sizes for RCON-sampler history so long ranges stay a bounded number
// of points; short ranges return raw ~30s samples.
const SAMPLER_BUCKET_MS = {
  '1h':  0,
  '24h': 0,
  '7d':  5 * 60 * 1000,
  '30d': 20 * 60 * 1000,
};

// Today card: one line per server. A stopped server is normal, so it never turns the card red.
// servers: [{ label, guestStatus: 'running'|'stopped'|null, players: number|null }]
function minecraftGlance(servers) {
  let running = 0;
  const lines = servers.slice(0, 4).map((s) => {
    if (s.guestStatus === 'running' || s.players != null) running += 1;
    if (s.players != null) return [{ strong: s.label }, ' · ', { strong: s.players }, ` online`];
    if (s.guestStatus === 'running') return [{ strong: s.label }, ' · running'];
    if (s.guestStatus) return [{ strong: s.label }, ' · ', { dim: s.guestStatus }];
    return [{ strong: s.label }];
  });
  const players = servers.reduce((n, s) => n + (s.players || 0), 0);
  return {
    status: running > 0 ? 'up' : 'idle',
    lines,
    foot: `${servers.length} server${servers.length === 1 ? '' : 's'}`,
    summary: players > 0 ? `${players} playing minecraft` : `${running} of ${servers.length} mc servers running`,
  };
}

function guestStatus(state, machine, guest) {
  if (!machine || !guest) return null;
  const g = state?.machines?.[machine]?.guests?.find((x) => x.name === guest);
  return g?.status ?? null;
}

module.exports = {
  id: 'minecraft',
  title: 'minecraft',
  area: 'lab',
  enabled: (config) => !!config.servers?.length,
  minecraftGlance,

  setup({ app, config, rootDir, storage, poller, RANGE_PRESETS }) {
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
      res.sendFile(path.join(rootDir, 'public', 'plan.html'));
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

    return {
      nav: config.servers.map((s) => ({ href: `/plan/${s.id}`, label: s.label || s.id })),
      glance: () => {
        const state = poller.getState();
        return minecraftGlance(config.servers.map((s) => {
          const sampler = serverEntries.get(s.id)?.sampler;
          const sample = sampler?.status();
          const players = sample?.online && sample.sample ? sample.sample.players : null;
          return { label: s.label || s.id, guestStatus: guestStatus(state, s.machine, s.guest), players };
        }));
      },
    };
  },
};
