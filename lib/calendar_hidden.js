// Hidden calendars: one list of calendar names, kept on the server so hiding a calendar on
// /calendar applies on every device and on the Today brief. Stored as a JSON array; a missing
// or unreadable file means nothing is hidden. Writes go to a temp file, then a rename.
const fs = require('node:fs');
const path = require('node:path');

const MAX_NAMES = 100;
const MAX_NAME_LEN = 200;

// Request body { hidden: [name, ...] } → the deduplicated list, or null if it isn't one.
function parseHidden(body) {
  const list = body?.hidden;
  if (!Array.isArray(list) || list.length > MAX_NAMES) return null;
  if (!list.every((n) => typeof n === 'string' && n.length > 0 && n.length <= MAX_NAME_LEN)) return null;
  return [...new Set(list)];
}

class HiddenCalendars {
  constructor(filePath) {
    this.filePath = filePath;
    this.names = null;
  }

  list() {
    if (this.names) return [...this.names];
    try {
      this.names = parseHidden({ hidden: JSON.parse(fs.readFileSync(this.filePath, 'utf8')) }) || [];
    } catch {
      this.names = [];
    }
    return [...this.names];
  }

  set(names) {
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    const tmp = `${this.filePath}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(names));
    fs.renameSync(tmp, this.filePath);
    this.names = [...names];
    return this.list();
  }
}

// Calendar state ({ events, failed, calendars }) without the hidden calendars.
function withoutHidden(state, hidden) {
  if (!hidden?.length || !state) return state;
  const h = new Set(hidden);
  return {
    ...state,
    events: (state.events || []).filter((e) => !h.has(e.calendar)),
    failed: (state.failed || []).filter((n) => !h.has(n)),
    ...(Array.isArray(state.calendars) && { calendars: state.calendars.filter((c) => !h.has(c.name)) }),
  };
}

// GET/PUT /api/calendar/hidden behind the calendar's access gate.
function registerHiddenRoutes(app, store, gate) {
  app.get('/api/calendar/hidden', gate, (_req, res) => {
    res.set('Cache-Control', 'no-store');
    res.json({ hidden: store.list() });
  });
  app.put('/api/calendar/hidden', gate, require('express').json({ limit: '32kb' }), (req, res) => {
    const names = parseHidden(req.body);
    if (!names) return res.status(400).json({ error: `hidden must be a list of up to ${MAX_NAMES} calendar names` });
    try {
      res.json({ hidden: store.set(names) });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });
}

module.exports = { HiddenCalendars, parseHidden, withoutHidden, registerHiddenRoutes };
