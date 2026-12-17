// The owner's day for the Air (the AI agent machine): calendar events + weather/sleep briefs as
// one JSON document, pushed over SSH (lib/hermes_link.js) whenever the calendar export changes,
// when the content differs on the timer tick, and as a heartbeat. Event titles are never logged.
const fs = require('node:fs');
const path = require('node:path');
const cal = require('./calendar.js');

const BRIEF_TIMEOUT_MS = 3000;
const BRIEF_IDS = ['weather', 'oura'];
const EVENT_FIELDS = ['title', 'location', 'url', 'allDay', 'start', 'end', 'date', 'endDate', 'busy', 'calendar'];

function pickEvent(e) {
  const out = {};
  for (const f of EVENT_FIELDS) out[f] = e[f] ?? null;
  return out;
}

// Whitelist everything: color, uid and unknown fields never reach the Air; only weather/oura briefs.
function buildDay({ events = [], failed = [] } = {}, { zone, briefs = {}, calendarUpdatedAt = null, now, windowStart = null, windowEnd = null }) {
  const brief = {};
  for (const id of BRIEF_IDS) if (briefs[id] !== undefined) brief[id] = briefs[id];
  return {
    version: 1,
    generatedAt: now,
    zone,
    calendarUpdatedAt,
    windowStart, // [windowStart, windowEnd) is the range the events were queried for; outside it the CLI has no data
    windowEnd,
    failedCalendars: [...failed],
    events: events.map(pickEvent),
    brief,
  };
}

// Content identity of a day: everything except generatedAt.
function dayKey(day) {
  return JSON.stringify({ ...day, generatedAt: undefined });
}

// One send at a time; trigger() (debounced), tick() and the queue share _request(). While a send
// runs, further requests collapse into one pending re-run. lastKey/lastSentAt only move on success.
class DaySync {
  constructor({ collect, send, now = () => Date.now(), debounceMs = 2000, heartbeatMs = 30 * 60_000, log = () => {}, host = '?' }) {
    Object.assign(this, { host, collectDay: collect, sendJson: send, now, debounceMs, heartbeatMs, log });
    this.timer = null;
    this.running = null;
    this.pending = false;
    this.lastKey = null;
    this.lastSentAt = 0;
    this.lastError = null;
    this.stopped = false;
  }

  trigger() {
    if (this.stopped) return;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => { this.timer = null; this._request(); }, this.debounceMs);
  }

  tick() {
    return this.stopped ? Promise.resolve() : this._request();
  }

  stop() {
    this.stopped = true;
    clearTimeout(this.timer);
    this.timer = null;
  }

  _request() {
    if (this.running) {
      this.pending = true;
      return this.running;
    }
    this.running = (async () => {
      try {
        do {
          this.pending = false;
          await this._once();
        } while (this.pending && !this.stopped);
      } finally {
        this.running = null;
      }
    })();
    return this.running;
  }

  async _once() {
    let day;
    try {
      day = await this.collectDay();
    } catch {
      this._fail('[hermes] building the day failed'); // fixed text: a collect error may quote event content
      return;
    }
    const key = dayKey(day);
    if (key === this.lastKey && this.now() - this.lastSentAt < this.heartbeatMs) return;
    const startedAt = this.now(); // heartbeat counts from send start so a slow send cannot push it past the tick after
    try {
      await this.sendJson(JSON.stringify(day));
    } catch (err) {
      this._fail(`[hermes] send to ${this.host} failed: ${err?.message || 'failed'}`); // host is config, HermesLink errors carry no content
      return;
    }
    this.lastKey = key;
    this.lastSentAt = startedAt;
    this.lastError = null;
    this.log(`[hermes] sent day (${day.events.length} events)`);
  }

  _fail(msg) {
    if (msg !== this.lastError) this.log(msg);
    this.lastError = msg;
  }
}

function withTimeout(promise, ms) {
  let t;
  const timeout = new Promise((_, rej) => { t = setTimeout(() => rej(new Error('timeout')), ms); });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(t));
}

async function collectBrief(instance, day) {
  if (!instance?.brief) return undefined; // module absent: key omitted
  try {
    return await withTimeout(Promise.resolve().then(() => instance.brief({ query: { day }, get: () => undefined })), BRIEF_TIMEOUT_MS);
  } catch {
    return { error: 'unavailable' };
  }
}

// Wire the day to the live dashboard: watch the export's directory, tick on a timer, send once now.
function startDaySync({ config, instances = [], services = {}, link, log = (m) => console.log(m), now = () => Date.now() }) {
  const calSvc = services.calendar || null;
  if (!calSvc) log('[hermes] no calendar configured: sending days without events');
  const zone = calSvc?.zone || cal.defaultZone();

  const collect = async () => {
    const t = now();
    const d = cal.dayInZone(t, zone);
    const day = cal.ymdOf(d);
    const windowStart = cal.startOfDayMs(d - 1, zone);
    const windowEnd = cal.startOfDayMs(d + 15, zone);
    const state = calSvc
      ? await calSvc.events(windowStart, windowEnd)
      : { events: [], failed: [] };
    const briefs = {};
    await Promise.all(BRIEF_IDS.map(async (id) => {
      const b = await collectBrief(instances.find((m) => m.id === id), day);
      if (b !== undefined) briefs[id] = b;
    }));
    let calendarUpdatedAt = null;
    if (calSvc?.exportPath) {
      try { calendarUpdatedAt = (await fs.promises.stat(calSvc.exportPath)).mtimeMs; } catch { /* no export yet */ }
    }
    return buildDay(state, { zone, briefs, calendarUpdatedAt, now: t, windowStart, windowEnd });
  };

  const sync = new DaySync({ collect, send: (json) => link.sendDay(json), now, log, host: config.hermes?.host });
  const minutes = config.hermes?.pushMinutes || 5;
  const interval = setInterval(() => sync.tick(), minutes * 60_000);
  let watcher = null;
  if (calSvc?.exportPath) {
    try {
      watcher = fs.watch(path.dirname(calSvc.exportPath), (_evt, name) => {
        if (name === path.basename(calSvc.exportPath)) sync.trigger();
      });
      watcher.on('error', (err) => { log(`[hermes] export watch failed: ${err.message}`); watcher.close(); });
    } catch (err) {
      log(`[hermes] export watch failed: ${err.message}`);
    }
  }
  const stop = sync.stop.bind(sync);
  sync.stop = () => { stop(); clearInterval(interval); watcher?.close(); };
  sync.trigger();
  return sync;
}

module.exports = { buildDay, dayKey, DaySync, startDaySync };
