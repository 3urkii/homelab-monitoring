// Home: chat with the Home Assistant conversation agent.
const path = require('node:path');

function chatGlance(connected, info) {
  if (!connected) {
    return { status: 'down', lines: [[{ dim: 'home assistant offline' }]], foot: 'reconnecting…' };
  }
  return {
    status: 'up',
    lines: [
      ['talk to ', { strong: 'nabu' }],
      ['model · ', { strong: info?.model || 'unknown' }],
    ],
    foot: 'via home assistant',
  };
}

module.exports = {
  id: 'chat',
  title: 'chat',
  area: 'home',
  enabled: (config) => !!config.homeAssistant,
  chatGlance,

  setup({ app, config, rootDir, haClient }) {
    app.get('/chat', (_req, res) => res.sendFile(path.join(rootDir, 'public', 'chat.html')));

    // Cached for a minute; the Today card and the chat page both read it.
    let agentInfoCache = { at: 0, value: null };
    async function getAgentInfo() {
      const now = Date.now();
      if (agentInfoCache.value && now - agentInfoCache.at < 60_000) return agentInfoCache.value;
      const info = await haClient.getConversationAgentInfo(config.homeAssistant.conversationAgentId);
      agentInfoCache = { at: now, value: info };
      return info;
    }

    app.get('/api/chat/agent-info', async (_req, res) => {
      if (!haClient.isConnected()) {
        return res.status(503).json({ error: 'home assistant offline' });
      }
      try {
        res.json(await getAgentInfo());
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

    return {
      nav: [{ href: '/chat' }],
      glance: async () => {
        if (!haClient.isConnected()) return chatGlance(false);
        let info = agentInfoCache.value;
        try { info = await getAgentInfo(); } catch { /* keep the last known model */ }
        return chatGlance(true, info);
      },
    };
  },
};
