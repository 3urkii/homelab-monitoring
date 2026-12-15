// Module registry: every area of the dashboard (lights, Oura, Minecraft, ...) is a module in
// lib/modules/. A module mounts its own routes and describes itself once: where it lives in
// the navigation and what it shows on the Today page. The shared navigation (/api/modules)
// and the Today page (/api/today) are built from that list, so a new area is one new file
// plus a line in lib/modules/index.js.
//
// Module definition:
//   {
//     id, title,
//     area: 'me' | 'home' | 'learn' | 'lab',
//     enabled(config) -> boolean,
//     setup(ctx) -> {
//       nav?:    [{ href, label?, external? }],   // pages this module adds to the navigation
//       glance?: async (req) -> Glance | null,    // its card on the Today page
//       brief?:  async (req) -> object | null,    // structured data for the daily brief (/api/brief)
//       access?: [email, ...],                    // set for personal data: see lib/access.js
//     }
//   }
//
// Glance (one card on Today):
//   {
//     status: 'up' | 'degraded' | 'down' | 'active' | 'idle',
//     lines:  [Line, ...],     // Line = [Part, ...]; Part = string | { strong } | { dim } | { alert }
//     hero?:  { value, label? }, // one big number for the card; it stands in for lines[0], so
//                                // Today shows the hero, then lines[1] (and any line with an alert)
//     foot?:  string,
//     summary?: string,        // one-liner used when the lab section is folded away
//     href?, external?,        // defaults to the module's first nav entry
//     action?: string,         // the page handles the click instead (e.g. 'tv' opens the remote)
//   }
const { isAllowed } = require('./access.js');

const AREAS = [
  { id: 'me', label: 'me' },
  { id: 'home', label: 'home' },
  { id: 'learn', label: 'learn' },
  { id: 'lab', label: 'lab' },
];
const AREA_IDS = new Set(AREAS.map((a) => a.id));
const STATUSES = new Set(['up', 'degraded', 'down', 'active', 'idle']);
const GLANCE_TIMEOUT_MS = 3000;

function makeInstance(def, parts = {}) {
  if (!def.id || !def.title) throw new Error('module needs an id and a title');
  if (!AREA_IDS.has(def.area)) throw new Error(`module ${def.id}: unknown area '${def.area}'`);
  return {
    id: def.id,
    title: def.title,
    area: def.area,
    nav: (parts.nav || []).map((n) => ({ href: n.href, label: n.label || def.title, external: !!n.external })),
    glance: parts.glance || null,
    brief: parts.brief || null,
    access: parts.access || null,
  };
}

function setupModules(defs, ctx) {
  const instances = [];
  for (const def of defs) {
    if (!def.enabled(ctx.config)) continue;
    instances.push(makeInstance(def, def.setup(ctx) || {}));
  }
  return instances;
}

function visibleTo(instances, req) {
  return instances.filter((m) => !m.access || isAllowed(req, m.access));
}

function byArea(instances, pick) {
  return AREAS.map((a) => ({
    id: a.id,
    label: a.label,
    items: instances.filter((m) => m.area === a.id).flatMap(pick),
  })).filter((a) => a.items.length > 0);
}

function buildNav(instances, req) {
  return {
    areas: byArea(visibleTo(instances, req), (m) =>
      m.nav.map((n) => ({ id: m.id, title: n.label, href: n.href, external: n.external }))),
  };
}

function withTimeout(promise, ms) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('timed out')), ms); }),
  ]).finally(() => clearTimeout(timer));
}

async function runGlance(m, req, timeoutMs) {
  const base = {
    id: m.id,
    area: m.area,
    title: m.title,
    href: m.nav[0]?.href ?? null,
    external: m.nav[0]?.external ?? false,
  };
  try {
    const g = await withTimeout(Promise.resolve().then(() => m.glance(req)), timeoutMs);
    if (!g) return null;
    return {
      ...base,
      ...g,
      status: STATUSES.has(g.status) ? g.status : 'idle',
      lines: Array.isArray(g.lines) ? g.lines : [],
    };
  } catch (err) {
    return { ...base, status: 'down', lines: [[{ dim: 'unavailable' }]], foot: err.message };
  }
}

async function buildToday(instances, req, { timeoutMs = GLANCE_TIMEOUT_MS } = {}) {
  const shown = visibleTo(instances, req).filter((m) => m.glance);
  const cards = (await Promise.all(shown.map((m) => runGlance(m, req, timeoutMs)))).filter(Boolean);
  return {
    generatedAt: Date.now(),
    areas: byArea(cards, (c) => [c]).map((a) => ({ id: a.id, label: a.label, cards: a.items })),
  };
}

// Daily brief: each module's brief() keyed by id. One that throws or times out becomes
// { error }; one that returns null is left out, as are modules the viewer may not see.
async function buildBrief(instances, req, { timeoutMs = GLANCE_TIMEOUT_MS } = {}) {
  const shown = visibleTo(instances, req).filter((m) => m.brief);
  const results = await Promise.all(shown.map(async (m) => {
    try {
      return [m.id, await withTimeout(Promise.resolve().then(() => m.brief(req)), timeoutMs)];
    } catch (err) {
      return [m.id, { error: err.message }];
    }
  }));
  return { generatedAt: Date.now(), modules: Object.fromEntries(results.filter(([, v]) => v != null)) };
}

function mountShell(app, instances) {
  app.get('/api/modules', (req, res) => {
    res.set('Cache-Control', 'no-store');
    res.json(buildNav(instances, req));
  });
  app.get('/api/brief', async (req, res) => {
    res.set('Cache-Control', 'no-store');
    try {
      res.json(await buildBrief(instances, req));
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });
  app.get('/api/today', async (req, res) => {
    res.set('Cache-Control', 'no-store');
    try {
      res.json(await buildToday(instances, req));
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });
}

module.exports = { AREAS, makeInstance, setupModules, buildNav, buildToday, buildBrief, mountShell };
