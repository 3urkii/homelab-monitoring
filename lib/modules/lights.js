// Home: Home Assistant lights and scenes, grouped by room.
const path = require('node:path');
const { pctToBrightness } = require('../home_assistant.js');

// Today card: how many lights are on and where.
function lightsGlance(snap, connected = true) {
  if (!connected || !snap) {
    return { status: 'down', lines: [[{ dim: 'home assistant offline' }]], foot: 'reconnecting…' };
  }
  const rooms = snap.rooms || [];
  const unassigned = snap.unassigned?.lights || [];
  const all = [...rooms.flatMap((r) => r.lights || []), ...unassigned];
  const on = all.filter((l) => l.on).length;
  if (all.length === 0) {
    return { status: 'idle', lines: [[{ dim: 'no lights detected' }]], foot: 'idle' };
  }
  const active = rooms.filter((r) => (r.lights || []).some((l) => l.on));
  let roomsLine;
  if (rooms.length === 0) roomsLine = [{ dim: 'no rooms grouped' }];
  else if (active.length === 0) roomsLine = [{ strong: rooms.length }, ' rooms · ', { dim: 'all dark' }];
  else if (active.length <= 2) roomsLine = ['active: ', { strong: active.map((r) => r.name.toLowerCase()).join(', ') }];
  else roomsLine = [{ strong: active.length }, ' of ', { strong: rooms.length }, ' rooms active'];
  return {
    status: on > 0 ? 'active' : 'up',
    hero: { value: String(on), label: `of ${all.length} on` },
    lines: [[{ strong: on }, ' of ', { strong: all.length }, ' lights on'], roomsLine],
    foot: on > 0 ? `${on} active` : 'idle',
  };
}

module.exports = {
  id: 'lights',
  title: 'lights',
  area: 'home',
  enabled: (config) => !!config.homeAssistant,
  lightsGlance,

  setup({ app, rootDir, haClient, haBroker }) {
    app.get('/lights',(_req, res) => res.sendFile(path.join(rootDir, 'public', 'lights.html')));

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

    app.get('/api/lights/stream', (req, res) => {
      haBroker.addClient(res);
      if (haClient.isConnected()) {
        res.write(`event: snapshot\ndata: ${JSON.stringify(haClient.getSnapshot())}\n\n`);
      } else {
        res.write(`event: offline\ndata: ${JSON.stringify({ connected: false })}\n\n`);
      }
    });

    return {
      nav: [{ href: '/lights' }],
      glance: () => lightsGlance(haClient.isConnected() ? haClient.getSnapshot() : null, haClient.isConnected()),
    };
  },
};
