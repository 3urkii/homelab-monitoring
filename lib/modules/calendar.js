// Me: calendars from private ICS links (Google, iCloud, Outlook, Fastmail, ...), read-only.
// Personal data: gated (lib/access.js). The links themselves are secrets and never leave
// the server; the browser only gets the events.
const path = require('node:path');
const { accessGate } = require('../access.js');
const { requestDay } = require('../day.js');
const cal = require('../calendar.js');

const THEME_COLORS = ['cyan', 'pink', 'green', 'orange', 'purple', 'yellow', 'red'];
const FETCH_TIMEOUT_MS = 15_000;
const MAX_FEED_BYTES = 20 * 1024 * 1024;
const MAX_RANGE_DAYS = 92;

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
  const overlaps = (e, a, b) => e.start < b && (e.end > a || (e.end === e.start && e.start >= a));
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

class CalendarStore {
  constructor(config, { fetchImpl = globalThis.fetch } = {}) {
    this.zone = config.timezone || cal.defaultZone();
    this.ttlMs = (config.refreshMinutes || 10) * 60_000;
    this.fetch = fetchImpl;
    this.feeds = config.calendars.map((c, i) => ({
      name: c.name,
      color: c.color || THEME_COLORS[i % THEME_COLORS.length],
      url: c.url.replace(/^webcal:\/\//i, 'https://'),
      parsed: null, fetchedAt: 0, error: null, inflight: null,
    }));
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
    await Promise.all(this.feeds.map((f) => this.ensureFresh(f)));
    const events = [];
    const calendars = [];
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
    events.sort((a, b) => a.start - b.start || (b.allDay - a.allDay) || a.title.localeCompare(b.title));
    return {
      zone: this.zone,
      calendars,
      events,
      failed: this.feeds.filter((f) => f.error).map((f) => f.name),
    };
  }
}

module.exports = {
  id: 'calendar',
  title: 'calendar',
  area: 'me',
  enabled: (config) => !!config.calendar,
  calendarGlance,
  CalendarStore,

  setup({ app, config, rootDir }) {
    const store = new CalendarStore(config.calendar);
    const gate = accessGate(config.calendar.cfAccessEmails || []);
    const pagePath = path.join(rootDir, 'private', 'calendar.html');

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
        const state = await store.events(cal.startOfDayMs(d, store.zone), cal.startOfDayMs(d + 2, store.zone));
        return calendarGlance({ ...state, calendars: state.calendars.length }, { day, zone: store.zone });
      },
    };
  },
};
