// Me: training and nutrition log. Personal data: gated (lib/access.js).
const path = require('node:path');
const { FitnessStore, registerFitnessRoutes } = require('../fitness.js');
const { requestDay } = require('../day.js');

// Today card: food totals (n[0] kcal, n[1] protein g, per entry) and the sets logged today.
function fitnessGlance(log, day) {
  const today = log?.days?.[day] || { sets: [], foods: [] };
  const sum = (i) => today.foods.reduce((t, f) => t + (f.n?.[i] || 0), 0);
  const kg = log?.profile?.kg;
  const proteinTarget = kg ? Math.round(kg * 1.6) : null;
  const exercises = [...new Set(today.sets.map((s) => s.ex))];
  const lines = [
    today.foods.length
      ? [{ strong: Math.round(sum(0)).toLocaleString('en-US') }, ' kcal · ', { strong: Math.round(sum(1)) },
        proteinTarget ? ` / ${proteinTarget} g protein` : ' g protein']
      : [{ dim: 'no food logged yet' }],
    today.sets.length
      ? [{ strong: today.sets.length }, ` set${today.sets.length === 1 ? '' : 's'} · `, exercises.slice(0, 2).join(', ').toLowerCase(),
        exercises.length > 2 ? ` +${exercises.length - 2}` : '']
      : [{ dim: 'no training logged' }],
  ];
  const hero = today.foods.length
    ? { value: Math.round(sum(0)).toLocaleString('en-US'),
      label: `kcal · ${Math.round(sum(1))}${proteinTarget ? ` / ${proteinTarget}` : ''} g protein` }
    : null;
  return {
    status: today.foods.length || today.sets.length ? 'active' : 'idle',
    ...(hero && { hero }),
    lines,
    foot: 'tap to log',
  };
}

module.exports = {
  id: 'fitness',
  title: 'fitness',
  area: 'me',
  enabled: (config) => !!config.fitness,
  fitnessGlance,

  setup({ app, config, rootDir, dataDir }) {
    // Same gating as /oura: page and food table live in private/, served only through the gate.
    const store = new FitnessStore({ dbPath: config.fitness.dbPath || path.join(dataDir, 'fitness.db') });
    registerFitnessRoutes(app, store, {
      cfAccessEmails: config.fitness.cfAccessEmails,
      pagePath: path.join(rootDir, 'private', 'fitness.html'),
      foodsPath: path.join(rootDir, 'private', 'fitness-foods.json.gz'),
      barcodeLookup: config.fitness.barcodeLookup !== false,
    });
    return {
      nav: [{ href: '/fitness' }],
      access: config.fitness.cfAccessEmails || [],
      glance: (req) => fitnessGlance(store.log(), requestDay(req)),
    };
  },
};
