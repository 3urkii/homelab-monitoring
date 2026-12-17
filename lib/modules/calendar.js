// Me: calendars from private ICS links (Google, iCloud, Outlook, Fastmail, ...) and/or the
// Mac's Calendar app export (mac/calendar-export → /srv/calendar/events.json), read-only.
// Personal data: gated (lib/access.js). The links themselves are secrets and never leave
// the server; the browser only gets the events. Event titles are never logged.
const fs = require('node:fs');
const path = require('node:path');
const { accessGate } = require('../access.js');
const { requestDay } = require('../day.js');
const cal = require('../calendar.js');
const { HiddenCalendars, withoutHidden, registerHiddenRoutes } = require('../calendar_hidden.js');

const THEME_COLORS = ['cyan', 'pink', 'green', 'orange', 'purple', 'yellow', 'red'];
const FETCH_TIMEOUT_MS = 15_000;
const MAX_FEED_BYTES = 20 * 1024 * 1024;
const MAX_RANGE_DAYS = 92;
const MAX_EXPORT_BYTES = 50 * 1024 * 1024;
const MAC_PLACEHOLDER = 'Mac calendars'; // shown while there is no export at all
const COLOR_RE = /^(#[0-9a-f]{3,8}|[a-z-]+)$/i;

const overlaps = (e, a, b) => e.start < b && (e.end > a || (e.end === e.start && e.start >= a));

function timeFmt(zone) {
  const f = new Intl.DateTimeFormat('en-GB', { timeZone: zone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  return (ms) => f.format(new Date(ms));
}

// Today card: what's on now, what's next, and today's all-day events. With nothing left today,
// the first thing tomorrow.
function calendarGlance(state, { day, now = Date.now(), zone }) {
  const { events = [], failed = [], calendars = 0 } = state || {};
  const hm = timeFmt(zone);
  const today = cal.dayNum(...day.split('-').map(Number));
  const dayStart = cal.startOfDayMs(today, zone);
  const dayEnd = cal.startOfDayMs(today + 1, zone);
  const tomorrowEnd = cal.startOfDayMs(today + 2, zone);

  if (calendars && failed.length >= calendars && !events.length) {
    return { status: 'down', lines: [[{ alert: 'calendar feeds unreachable' }]] };
  }
  const allDay = events.filter((e) => e.allDay && overlaps(e, dayStart, dayEnd));
  const timed = events.filter((e) => !e.allDay && overlaps(e, dayStart, dayEnd));
  const ongoing = timed.filter((e) => e.start <= now && e.end > now);
  const upcoming = timed.filter((e) => e.start > now);
  const evLine = (prefix, e) => [prefix, { strong: hm(e.start) }, ` ${e.title}`];

  const lines = [];
  let hero = null;
  let status = 'up';
  if (ongoing.length) {
    const e = ongoing[0];
    status = 'active';
    hero = { value: 'now', label: `${e.title} · until ${hm(e.end)}` };
    lines.push(['now ', { strong: e.title }, { dim: ` · until ${hm(e.end)}` }]);
    lines.push(upcoming.length ? evLine('next ', upcoming[0]) : [{ dim: 'nothing after this today' }]);
  } else if (upcoming.length) {
    const e = upcoming[0];
    hero = { value: hm(e.start), label: e.title };
    lines.push([{ strong: hm(e.start) }, ` ${e.title}`, e.location ? { dim: ` · ${e.location}` } : '']);
    lines.push(upcoming[1]
      ? evLine('then ', upcoming[1])
      : [{ dim: 'last one today' }]);
  } else {
    lines.push([{ dim: timed.length ? 'nothing else today' : 'nothing scheduled today' }]);
    const tomorrow = events.filter((e) => overlaps(e, dayEnd, tomorrowEnd) && e.start >= dayEnd);
    const first = tomorrow.find((e) => !e.allDay) || tomorrow[0];
    if (first) lines.push(first.allDay ? ['tomorrow ', { strong: first.title }, { dim: ' · all day' }] : evLine('tomorrow ', first));
    else if (allDay.length) lines.push([{ dim: 'all day ' }, allDay.map((e) => e.title).join(', ')]);
  }
  if (allDay.length && lines.length >= 2 && !lines.some((l) => l[0]?.dim === 'all day ')) {
    lines.push([{ dim: 'all day ' }, allDay.map((e) => e.title).join(', ')]);
  }
  if (failed.length) {
    status = 'degraded';
    lines.push([{ alert: `${failed.join(', ')} not updating` }]);
  }
  const left = upcoming.length + ongoing.length;
  return {
    status,
    ...(hero && { hero }),
    lines,
    foot: left ? `${left} left today` : `${calendars} calendar${calendars === 1 ? '' : 's'}`,
  };
}

// Daily brief: the whole of today (past events included, so the page can dim them) and the
// first thing tomorrow. The page works out "now" / "in N min" from start and end.
function calendarBrief(state, { day, zone }) {
  const { events = [], failed = [] } = state || {};
  const today = cal.dayNum(...day.split('-').map(Number));
  const dayStart = cal.startOfDayMs(today, zone);
  const dayEnd = cal.startOfDayMs(today + 1, zone);
  const tomorrowEnd = cal.startOfDayMs(today + 2, zone);
  const pick = (e) => ({ start: e.start, end: e.end, title: e.title, location: e.location || null });
  const tomorrow = events.filter((e) => overlaps(e, dayEnd, tomorrowEnd) && e.start >= dayEnd);
  const first = tomorrow.find((e) => !e.allDay) || tomorrow[0] || null;
  return {
    allDay: events.filter((e) => e.allDay && overlaps(e, dayStart, dayEnd)).map((e) => ({ title: e.title })),
    events: events.filter((e) => !e.allDay && overlaps(e, dayStart, dayEnd)).sort((a, b) => a.start - b.start).map(pick),
    tomorrow: first && { ...pick(first), allDay: !!first.allDay },
    failed: [...failed],
  };
}

const str = (v) => (typeof v === 'string' && v ? v : null);
const YMD_RE = /^\d{4}-\d{2}-\d{2}$/;

// Validate and whitelist an export: only the fields the page uses survive, whatever the file
// holds. Calendar names that clash with an ICS feed get " (mac)". Throws on a wrong shape.
function normalizeMacExport(raw, reserved = new Set()) {
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.calendars) || !Array.isArray(raw.events)) {
    throw new Error('not a calendar export');
  }
  const calendars = [];
  const byName = new Map();
  for (const c of raw.calendars) {
    const name = str(c?.name);
    if (!name || byName.has(name)) continue;
    let shown = reserved.has(name) ? `${name} (mac)` : name;
    while (reserved.has(shown) || byName.has(shown)) shown += ' 2';
    const entry = { name: shown, color: str(c.color) && COLOR_RE.test(c.color) ? c.color : THEME_COLORS[calendars.length % THEME_COLORS.length] };
    byName.set(name, entry);
    calendars.push(entry);
  }
  const events = [];
  for (const e of raw.events) {
    const c = byName.get(e?.calendar);
    const start = e?.start;
    const end = e?.end;
    if (!c || !Number.isFinite(start) || !Number.isFinite(end) || end < start) continue;
    const allDay = e.allDay === true;
    if (allDay && !(YMD_RE.test(e.date) && YMD_RE.test(e.endDate))) continue;
    events.push({
      uid: str(e.uid),
      title: typeof e.title === 'string' ? e.title : '',
      location: str(e.location),
      url: str(e.url),
      allDay,
      start,
      end,
      ...(allDay && { date: e.date, endDate: e.endDate }),
      busy: e.busy !== false,
      calendar: c.name,
      color: c.color,
    });
  }
  return { calendars, events, windowStart: Number(raw.windowStart) || null, windowEnd: Number(raw.windowEnd) || null };
}

// The Mac export file: reread whenever its inode/mtime/size changes. Missing, malformed or
// older than maxAgeMinutes → its calendars are "not updating"; the last good copy keeps serving.
class MacExportSource {
  constructor({ path: file, maxAgeMinutes = 30 }, { fsImpl = fs, now = () => Date.now(), reserved } = {}) {
    this.path = file;
    this.maxAgeMs = maxAgeMinutes * 60_000;
    this.fs = fsImpl;
    this.now = now;
    this.reserved = reserved || new Set();
    this.data = null;
    this.key = null;
    this.mtimeMs = 0;
    this.statError = null;
    this.parseError = null;
    this.error = null;
  }

  async refresh() {
    let st = null;
    try {
      st = await this.fs.promises.stat(this.path);
      this.statError = null;
    } catch (err) {
      this.statError = err.code === 'ENOENT' ? 'export missing' : (err.code || err.message);
    }
    const key = st && `${st.ino}:${st.mtimeMs}:${st.size}`;
    if (st && key !== this.key) {
      this.key = key; // a broken file is reported once, not reparsed on every request
      try {
        if (st.size > MAX_EXPORT_BYTES) throw new Error('export too large');
        const raw = JSON.parse(await this.fs.promises.readFile(this.path, 'utf8'));
        this.data = normalizeMacExport(raw, this.reserved);
        this.mtimeMs = st.mtimeMs;
        this.parseError = null;
      } catch (err) {
        this.parseError = err instanceof SyntaxError ? 'malformed export' : err.message;
      }
    }
    let error = this.statError || this.parseError;
    if (!error && this.data) {
      const age = this.now() - this.mtimeMs;
      if (age > this.maxAgeMs) error = `not updated for ${Math.round(age / 60_000)} min`;
    }
    const kind = (e) => e && e.replace(/\d+/g, 'N'); // log "not updated for N min" once, not every minute
    if (error && kind(error) !== kind(this.error)) console.error(`[calendar] mac export: ${error}`);
    this.error = error;
  }

  calendars() {
    const base = { ok: !this.error, error: this.error, stale: !!(this.error && this.data), fetchedAt: this.mtimeMs || null };
    if (!this.data) return [{ name: MAC_PLACEHOLDER, color: 'purple', ...base }];
    return this.data.calendars.map((c) => ({ ...c, ...base }));
  }

  events(fromMs, toMs) {
    return (this.data?.events || []).filter((e) => overlaps(e, fromMs, toMs));
  }
}

class CalendarStore {
  constructor(config, { fetchImpl = globalThis.fetch, fsImpl, now } = {}) {
    this.zone = config.timezone || cal.defaultZone();
    this.ttlMs = (config.refreshMinutes || 10) * 60_000;
    this.fetch = fetchImpl;
    this.feeds = (config.calendars || []).map((c, i) => ({
      name: c.name,
      color: c.color || THEME_COLORS[i % THEME_COLORS.length],
      url: c.url.replace(/^webcal:\/\//i, 'https://'),
      parsed: null, fetchedAt: 0, error: null, inflight: null,
    }));
    this.mac = config.macExport
      ? new MacExportSource(config.macExport, { fsImpl, now, reserved: new Set(this.feeds.map((f) => f.name)) })
      : null;
  }

  async refreshFeed(f) {
    const resp = await this.fetch(f.url, {
      headers: { accept: 'text/calendar, */*;q=0.5', 'user-agent': 'homelab-dashboard' },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    // Never put the URL in the error: it is the secret.
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    const len = Number(resp.headers?.get?.('content-length'));
    if (len > MAX_FEED_BYTES) throw new Error('feed too large');
    const text = await resp.text();
    if (text.length > MAX_FEED_BYTES) throw new Error('feed too large');
    if (!/BEGIN:VCALENDAR/i.test(text.slice(0, 2000))) throw new Error('not an iCalendar feed');
    f.parsed = cal.parseIcs(text);
    f.fetchedAt = Date.now();
    f.error = null;
  }

  async ensureFresh(f) {
    if (f.parsed && Date.now() - f.fetchedAt < this.ttlMs) return;
    if (!f.inflight) {
      f.inflight = this.refreshFeed(f)
        .catch((err) => {
          const msg = err.name === 'TimeoutError' ? 'timed out' : (err.cause?.code || err.message);
          if (f.error !== msg) console.error(`[calendar] ${f.name}: ${msg}`);
          f.error = msg;
          // Retry a failing feed after a minute rather than on every request.
          if (f.parsed) f.fetchedAt = Date.now() - this.ttlMs + 60_000;
        })
        .finally(() => { f.inflight = null; });
    }
    // Serve stale data right away while a refresh runs; wait only when there's nothing yet.
    if (!f.parsed) await f.inflight;
  }

  async events(fromMs, toMs) {
    await Promise.all([...this.feeds.map((f) => this.ensureFresh(f)), this.mac?.refresh()]);
    const events = [];
    const calendars = [];
    const failed = this.feeds.filter((f) => f.error).map((f) => f.name);
    for (const f of this.feeds) {
      calendars.push({ name: f.name, color: f.color, ok: !f.error, error: f.error, stale: !!(f.error && f.parsed), fetchedAt: f.fetchedAt || null });
      if (!f.parsed) continue;
      try {
        for (const e of cal.expandEvents(f.parsed, { fromMs, toMs, zone: this.zone })) {
          events.push({ ...e, calendar: f.name, color: f.color });
        }
      } catch (err) {
        console.error(`[calendar] ${f.name}: expanding failed: ${err.message}`);
      }
    }
    if (this.mac) {
      const macCals = this.mac.calendars();
      calendars.push(...macCals);
      if (this.mac.error) failed.push(...macCals.map((c) => c.name));
      events.push(...this.mac.events(fromMs, toMs));
    }
    events.sort((a, b) => a.start - b.start || (b.allDay - a.allDay) || a.title.localeCompare(b.title));
    return {
      zone: this.zone,
      calendars,
      events,
      failed,
    };
  }
}

module.exports = {
  id: 'calendar',
  title: 'calendar',
  area: 'me',
  enabled: (config) => !!config.calendar,
  calendarGlance,
  calendarBrief,
  CalendarStore,
  MacExportSource,
  normalizeMacExport,

  setup({ app, config, rootDir, dataDir, services }) {
    const store = new CalendarStore(config.calendar);
    const gate = accessGate(config.calendar.cfAccessEmails || []);
    const hidden = new HiddenCalendars(path.join(dataDir, 'calendar-hidden.json'));
    registerHiddenRoutes(app, hidden, gate);
    const pagePath = path.join(rootDir, 'private', 'calendar.html');
    // For the Hermes day push (lib/hermes_day.js): events with hidden calendars already removed.
    if (services) {
      services.calendar = {
        zone: store.zone,
        exportPath: config.calendar.macExport?.path || null,
        events: async (from, to) => withoutHidden(await store.events(from, to), hidden.list()),
      };
    }

    app.get('/calendar', gate, (_req, res) => res.sendFile(pagePath));
    app.get('/api/calendar/events', gate, async (req, res) => {
      const now = Date.now();
      let start = Number(req.query.start);
      let end = Number(req.query.end);
      if (!Number.isFinite(start)) start = now - cal.DAY_MS;
      if (!Number.isFinite(end) || end <= start) end = start + 14 * cal.DAY_MS;
      end = Math.min(end, start + MAX_RANGE_DAYS * cal.DAY_MS);
      try {
        res.json({ ...(await store.events(start, end)), start, end });
      } catch (err) {
        res.status(500).json({ error: err.message });
      }
    });

    return {
      nav: [{ href: '/calendar', label: 'calendar' }],
      access: config.calendar.cfAccessEmails || [],
      glance: async (req) => {
        const day = requestDay(req);
        const d = cal.dayNum(...day.split('-').map(Number));
        const state = withoutHidden(await store.events(cal.startOfDayMs(d, store.zone), cal.startOfDayMs(d + 2, store.zone)), hidden.list());
        return calendarGlance({ ...state, calendars: state.calendars.length }, { day, zone: store.zone });
      },
      brief: async (req) => {
        const day = requestDay(req);
        const d = cal.dayNum(...day.split('-').map(Number));
        const state = withoutHidden(await store.events(cal.startOfDayMs(d, store.zone), cal.startOfDayMs(d + 2, store.zone)), hidden.list());
        return calendarBrief(state, { day, zone: store.zone });
      },
    };
  },
};
