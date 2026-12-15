// Learn: Spanish conversation trainer on a local Ollama model.
const path = require('node:path');
const { buildSystemPrompt, parseTrainerReply, validateMessages, TRAINER_SCHEMA, OllamaClient } = require('../spanish_trainer.js');

function espanolGlance(model) {
  return {
    status: 'up',
    lines: [['practice ', { strong: 'español' }], ['model · ', { strong: model || 'unknown' }]],
    foot: 'via ollama',
  };
}

module.exports = {
  id: 'espanol',
  title: 'español',
  area: 'learn',
  enabled: (config) => !!config.spanishTrainer,
  espanolGlance,

  setup({ app, config, rootDir }) {
    const trainer = new OllamaClient({
      ollamaUrl: config.spanishTrainer.ollamaUrl,
      model: config.spanishTrainer.model,
      temperature: config.spanishTrainer.temperature,
    });

    app.get('/espanol', (_req, res) => res.sendFile(path.join(rootDir, 'public', 'espanol.html')));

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

    return {
      nav: [{ href: '/espanol' }],
      glance: () => espanolGlance(config.spanishTrainer.model),
    };
  },
};
