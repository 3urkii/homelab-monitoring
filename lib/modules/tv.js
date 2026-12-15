// Home: TV remote (power, volume, input shortcuts) through Home Assistant media players.
// The remote is a sheet opened from the header (public/tv.js), so there is no page of its own.
const { resolveShortcut, buildTvSnapshot } = require('../tv.js');

function tvGlance(snap) {
  if (!snap?.connected) {
    return { status: 'down', lines: [[{ dim: 'home assistant offline' }]], action: 'tv' };
  }
  const on = !!snap.power?.on;
  const active = (snap.shortcuts || []).find((s) => s.active);
  const source = active?.label || snap.power?.source || null;
  const lines = [[on ? { strong: 'on' } : { dim: 'off' }, on && source ? ` · ${source}` : '']];
  if (on && snap.volume) {
    const level = typeof snap.volume.level === 'number' ? Math.round(snap.volume.level * 100) : null;
    lines.push(snap.volume.muted ? [{ dim: 'muted' }] : ['volume ', { strong: level ?? '—' }]);
  }
  const hero = { value: on ? 'on' : 'off', label: on && source ? source : '' };
  return { status: on ? 'active' : 'idle', hero, lines, foot: 'tap for remote', action: 'tv' };
}

module.exports = {
  id: 'tv',
  title: 'tv',
  area: 'home',
  enabled: (config) => !!config.tv,
  tvGlance,

  setup({ app, config, haClient, tvBroker }) {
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

    return { glance: () => tvGlance(buildTvSnapshot(config.tv, haClient)) };
  },
};
