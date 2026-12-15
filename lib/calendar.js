// Calendars from iCalendar (ICS) feeds: the private "secret address in iCal format" of a Google
// calendar, an iCloud public calendar link, an Outlook "publish calendar" ICS link, Fastmail,
// Nextcloud, Proton... Read-only. The parser covers what those feeds use: folded lines, TZID and
// UTC and floating times, all-day events, RRULE (DAILY/WEEKLY/MONTHLY/YEARLY with INTERVAL,
// COUNT, UNTIL, BYDAY, BYMONTHDAY, BYMONTH, BYSETPOS, WKST), RDATE, EXDATE, and moved or
// cancelled single instances (RECURRENCE-ID).
//
// Times are handled as wall-clock values in the event's own time zone while expanding, and
// turned into instants at the end, so a weekly 09:00 meeting stays at 09:00 across DST.

const DAY_MS = 86_400_000;
const WEEKDAYS = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];
const MAX_ITERATIONS = 100_000;

// Outlook/Exchange feeds name zones the Windows way. The common ones; anything else falls back
// to the calendar's X-WR-TIMEZONE, then the configured zone.
const WINDOWS_ZONES = {
  'UTC': 'UTC', 'Coordinated Universal Time': 'UTC', 'GMT Standard Time': 'Europe/London',
  'Greenwich Standard Time': 'Atlantic/Reykjavik', 'W. Europe Standard Time': 'Europe/Berlin',
  'Central Europe Standard Time': 'Europe/Budapest', 'Romance Standard Time': 'Europe/Paris',
  'Central European Standard Time': 'Europe/Warsaw', 'E. Europe Standard Time': 'Europe/Chisinau',
  'FLE Standard Time': 'Europe/Kiev', 'GTB Standard Time': 'Europe/Bucharest',
  'Turkey Standard Time': 'Europe/Istanbul', 'Russian Standard Time': 'Europe/Moscow',
  'Israel Standard Time': 'Asia/Jerusalem', 'Arabian Standard Time': 'Asia/Dubai',
  'India Standard Time': 'Asia/Kolkata', 'China Standard Time': 'Asia/Shanghai',
  'Singapore Standard Time': 'Asia/Singapore', 'Tokyo Standard Time': 'Asia/Tokyo',
  'Korea Standard Time': 'Asia/Seoul', 'AUS Eastern Standard Time': 'Australia/Sydney',
  'E. Australia Standard Time': 'Australia/Brisbane', 'W. Australia Standard Time': 'Australia/Perth',
  'New Zealand Standard Time': 'Pacific/Auckland', 'Eastern Standard Time': 'America/New_York',
  'Central Standard Time': 'America/Chicago', 'Mountain Standard Time': 'America/Denver',
  'US Mountain Standard Time': 'America/Phoenix', 'Pacific Standard Time': 'America/Los_Angeles',
  'Alaskan Standard Time': 'America/Anchorage', 'Hawaiian Standard Time': 'Pacific/Honolulu',
  'Atlantic Standard Time': 'America/Halifax', 'Canada Central Standard Time': 'America/Regina',
  'SA Pacific Standard Time': 'America/Bogota', 'Central Standard Time (Mexico)': 'America/Mexico_City',
  'E. South America Standard Time': 'America/Sao_Paulo', 'Argentina Standard Time': 'America/Buenos_Aires',
  'South Africa Standard Time': 'Africa/Johannesburg', 'Egypt Standard Time': 'Africa/Cairo',
};

// ---------- time zones ----------

const zoneCache = new Map();
function isValidZone(tz) {
  if (typeof tz !== 'string' || !tz) return false;
  if (zoneCache.has(tz)) return zoneCache.get(tz);
  let ok = true;
  try { new Intl.DateTimeFormat('en-US', { timeZone: tz }); } catch { ok = false; }
  zoneCache.set(tz, ok);
  return ok;
}

// Map a TZID to an IANA zone, or null when it can't be resolved.
function resolveZone(tzid) {
  if (!tzid) return null;
  let t = String(tzid).replace(/^"|"$/g, '').trim();
  if (WINDOWS_ZONES[t]) return WINDOWS_ZONES[t];
  if (isValidZone(t)) return t;
  // "/mozilla.org/20070129_1/Europe/Berlin" and similar prefixed ids.
  const m = t.match(/([A-Za-z_]+\/[A-Za-z_]+(?:\/[A-Za-z_]+)?)$/);
  if (m && isValidZone(m[1])) return m[1];
  return null;
}

const fmtCache = new Map();
function partsFormatter(tz) {
  let f = fmtCache.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric',
      hour: 'numeric', minute: 'numeric', second: 'numeric',
    });
    fmtCache.set(tz, f);
  }
  return f;
}

// Wall-clock fields of an instant in a zone.
function wallTime(ms, tz) {
  const p = {};
  for (const { type, value } of partsFormatter(tz).formatToParts(new Date(ms))) p[type] = Number(value);
  return { y: p.year, m: p.month, d: p.day, h: p.hour, mi: p.minute, s: p.second };
}

function zoneOffset(ms, tz) {
  const w = wallTime(ms, tz);
  return Date.UTC(w.y, w.m - 1, w.d, w.h, w.mi, w.s) - Math.floor(ms / 1000) * 1000;
}

// Instant of a wall-clock time in a zone. In a DST gap the time is moved forward; in an
// overlap the earlier of the two instants is used.
function zonedToUtc(y, m, d, h, mi, s, tz) {
  const guess = Date.UTC(y, m - 1, d, h, mi, s);
  if (tz === 'UTC') return guess;
  const o1 = zoneOffset(guess - zoneOffset(guess, tz), tz);
  const t1 = guess - o1;
  const o2 = zoneOffset(t1, tz);
  return o1 === o2 ? t1 : Math.min(t1, guess - o2);
}

// Days since the epoch for a calendar date, and back.
const dayNum = (y, m, d) => Math.floor(Date.UTC(y, m - 1, d) / DAY_MS);
function fromDayNum(n) {
  const dt = new Date(n * DAY_MS);
  return { y: dt.getUTCFullYear(), m: dt.getUTCMonth() + 1, d: dt.getUTCDate(), wd: dt.getUTCDay() };
}
const ymdOf = (n) => new Date(n * DAY_MS).toISOString().slice(0, 10);
const daysInMonth = (y, m) => new Date(Date.UTC(y, m, 0)).getUTCDate();

// Calendar day of an instant in a zone, as a day number.
function dayInZone(ms, tz) {
  const w = wallTime(ms, tz);
  return dayNum(w.y, w.m, w.d);
}
function startOfDayMs(n, tz) {
  const { y, m, d } = fromDayNum(n);
  return zonedToUtc(y, m, d, 0, 0, 0, tz);
}

// ---------- parsing ----------

function unfold(text) {
  return String(text).replace(/\r\n/g, '\n').replace(/\r/g, '\n').replace(/\n[ \t]/g, '').split('\n');
}

function unescapeText(v) {
  return v.replace(/\\([\\;,nN])/g, (_, c) => (c === 'n' || c === 'N' ? '\n' : c));
}

// "DTSTART;TZID=Europe/Berlin:20260105T090000" -> { name, params, value }
function parseLine(line) {
  let i = 0;
  let quoted = false;
  for (; i < line.length; i++) {
    const c = line[i];
    if (c === '"') quoted = !quoted;
    else if (c === ':' && !quoted) break;
  }
  if (i >= line.length) return null;
  const head = line.slice(0, i);
  const value = line.slice(i + 1);
  const segs = head.match(/(?:[^;"]|"[^"]*")+/g) || [];
  const name = (segs.shift() || '').toUpperCase();
  const params = {};
  for (const s of segs) {
    const eq = s.indexOf('=');
    if (eq > 0) params[s.slice(0, eq).toUpperCase()] = s.slice(eq + 1).replace(/^"|"$/g, '');
  }
  return { name, params, value };
}

// A date or date-time value -> { allDay, y, m, d, h, mi, s, tz } where tz is an IANA zone,
// 'UTC', or null for floating times (resolved later to the calendar's zone).
function parseDateValue(value, params = {}) {
  const v = String(value).trim();
  const m = v.match(/^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})?(Z)?)?$/);
  if (!m) return null;
  const [, y, mo, d, h, mi, s, z] = m;
  if (params.VALUE === 'DATE' || h === undefined) {
    return { allDay: true, y: +y, m: +mo, d: +d, h: 0, mi: 0, s: 0, tz: null };
  }
  let tz = null;
  if (z) tz = 'UTC';
  else if (params.TZID) tz = resolveZone(params.TZID) || params.TZID;
  return { allDay: false, y: +y, m: +mo, d: +d, h: +h, mi: +mi, s: +(s || 0), tz };
}

// "P1DT2H30M" / "-PT15M" / "P2W" -> milliseconds
function parseDuration(v) {
  const m = String(v).trim().match(/^([+-])?P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/);
  if (!m) return null;
  const [, sign, w, d, h, mi, s] = m;
  const ms = ((+(w || 0) * 7 + +(d || 0)) * 86400 + +(h || 0) * 3600 + +(mi || 0) * 60 + +(s || 0)) * 1000;
  return sign === '-' ? -ms : ms;
}

function parseRrule(v) {
  const r = {};
  for (const part of String(v).split(';')) {
    const [k, val] = part.split('=');
    if (!k || val === undefined) continue;
    r[k.toUpperCase()] = val;
  }
  const ints = (s) => (s ? s.split(',').map(Number).filter((n) => Number.isInteger(n) && n !== 0) : []);
  const rule = {
    freq: (r.FREQ || '').toUpperCase(),
    interval: Math.max(1, parseInt(r.INTERVAL, 10) || 1),
    count: r.COUNT ? parseInt(r.COUNT, 10) : null,
    until: r.UNTIL ? parseDateValue(r.UNTIL) : null,
    byMonth: ints(r.BYMONTH),
    byMonthDay: ints(r.BYMONTHDAY),
    bySetPos: ints(r.BYSETPOS),
    byDay: [],
    wkst: WEEKDAYS.indexOf((r.WKST || 'MO').toUpperCase()),
  };
  if (rule.wkst < 0) rule.wkst = 1;
  for (const s of (r.BYDAY || '').split(',')) {
    const m = s.trim().toUpperCase().match(/^([+-]?\d{1,2})?(SU|MO|TU|WE|TH|FR|SA)$/);
    if (m) rule.byDay.push({ n: m[1] ? parseInt(m[1], 10) : 0, wd: WEEKDAYS.indexOf(m[2]) });
  }
  return rule;
}

// Split a feed into its events. Returns { name, zone, events: [raw event] }.
function parseIcs(text) {
  const events = [];
  let calName = null;
  let calZone = null;
  let cur = null;
  let depth = 0; // nesting inside the current VEVENT (VALARM etc.)
  for (const raw of unfold(text)) {
    if (!raw) continue;
    const line = parseLine(raw);
    if (!line) continue;
    const { name, params, value } = line;
    if (name === 'BEGIN') {
      if (value.toUpperCase() === 'VEVENT' && !cur) { cur = { exdates: [], rdates: [] }; depth = 0; }
      else if (cur) depth++;
      continue;
    }
    if (name === 'END') {
      if (cur && depth > 0) { depth--; continue; }
      if (cur && value.toUpperCase() === 'VEVENT') { events.push(cur); cur = null; }
      continue;
    }
    if (!cur) {
      if (name === 'X-WR-CALNAME') calName = unescapeText(value);
      else if (name === 'X-WR-TIMEZONE') calZone = resolveZone(value);
      continue;
    }
    if (depth > 0) continue;
    switch (name) {
      case 'UID': cur.uid = value.trim(); break;
      case 'SUMMARY': cur.summary = unescapeText(value); break;
      case 'LOCATION': cur.location = unescapeText(value); break;
      case 'DESCRIPTION': cur.description = unescapeText(value); break;
      case 'URL': cur.url = value.trim(); break;
      case 'STATUS': cur.status = value.trim().toUpperCase(); break;
      case 'TRANSP': cur.transp = value.trim().toUpperCase(); break;
      case 'DTSTART': cur.start = parseDateValue(value, params); break;
      case 'DTEND': cur.end = parseDateValue(value, params); break;
      case 'DURATION': cur.duration = parseDuration(value); break;
      case 'RRULE': cur.rrule = parseRrule(value); break;
      case 'RECURRENCE-ID': cur.recurrenceId = parseDateValue(value, params); break;
      case 'EXDATE':
        for (const v of value.split(',')) { const d = parseDateValue(v, params); if (d) cur.exdates.push(d); }
        break;
      case 'RDATE':
        if (params.VALUE === 'PERIOD') break;
        for (const v of value.split(',')) { const d = parseDateValue(v, params); if (d) cur.rdates.push(d); }
        break;
      default: break;
    }
  }
  return { name: calName, zone: calZone, events };
}

// ---------- recurrence ----------

// Dates (day numbers) the rule yields in one period, before BYSETPOS.
function monthDays(rule, y, m, fallbackDay) {
  const dim = daysInMonth(y, m);
  const first = dayNum(y, m, 1);
  let days = null;
  if (rule.byMonthDay.length) {
    days = rule.byMonthDay
      .map((n) => (n > 0 ? n : dim + n + 1))
      .filter((n) => n >= 1 && n <= dim)
      .map((n) => first + n - 1);
  }
  if (rule.byDay.length) {
    const fromDay = new Set();
    for (const { n, wd } of rule.byDay) {
      const firstWd = (wd - weekdayOf(first) + 7) % 7; // offset of the first such weekday
      const matches = [];
      for (let d = firstWd; d < dim; d += 7) matches.push(first + d);
      if (n === 0) matches.forEach((x) => fromDay.add(x));
      else {
        const pick = n > 0 ? matches[n - 1] : matches[matches.length + n];
        if (pick !== undefined) fromDay.add(pick);
      }
    }
    days = days ? days.filter((x) => fromDay.has(x)) : [...fromDay];
  }
  if (!days) days = fallbackDay <= dim ? [first + fallbackDay - 1] : [];
  return days;
}
function weekdayOf(n) { return (((n + 4) % 7) + 7) % 7; } // 1970-01-01 was a Thursday

function yearDays(rule, y, start) {
  if (rule.byMonth.length) return rule.byMonth.flatMap((m) => monthDays(rule, y, m, start.d));
  if (rule.byMonthDay.length) {
    const out = [];
    for (let m = 1; m <= 12; m++) out.push(...monthDays(rule, y, m, 0));
    return out;
  }
  if (!rule.byDay.length) return start.d <= daysInMonth(y, start.m) ? [dayNum(y, start.m, start.d)] : [];
  // BYDAY within the whole year (e.g. 20MO = the 20th Monday).
  const first = dayNum(y, 1, 1);
  const last = dayNum(y, 12, 31);
  const set = new Set();
  for (const { n, wd } of rule.byDay) {
    const matches = [];
    for (let d = first + ((wd - weekdayOf(first) + 7) % 7); d <= last; d += 7) matches.push(d);
    if (n === 0) matches.forEach((x) => set.add(x));
    else {
      const pick = n > 0 ? matches[n - 1] : matches[matches.length + n];
      if (pick !== undefined) set.add(pick);
    }
  }
  return [...set];
}

function applySetPos(days, setPos) {
  if (!setPos.length) return days;
  const out = new Set();
  for (const p of setPos) {
    const v = p > 0 ? days[p - 1] : days[days.length + p];
    if (v !== undefined) out.add(v);
  }
  return [...out].sort((a, b) => a - b);
}

// Day numbers of every occurrence of `rule` starting at day `startDay`, up to `lastDay`
// (inclusive), honouring COUNT and UNTIL (`untilOk(day) -> boolean`).
function expandRuleDays(rule, startDay, lastDay, untilOk) {
  const start = fromDayNum(startDay);
  const out = [startDay];
  let count = 1;
  const limit = rule.count ?? Infinity;
  const done = () => count >= limit;
  const take = (d) => {
    if (d <= startDay || d > lastDay || !untilOk(d)) return d > lastDay || !untilOk(d);
    out.push(d);
    count++;
    return done();
  };
  const inMonths = (d) => !rule.byMonth.length || rule.byMonth.includes(fromDayNum(d).m);

  let iter = 0;
  if (rule.freq === 'DAILY') {
    for (let d = startDay; iter++ < MAX_ITERATIONS; d += rule.interval) {
      if (d > lastDay || !untilOk(d)) break;
      const info = fromDayNum(d);
      if (!inMonths(d)) continue;
      if (rule.byMonthDay.length) {
        const dim = daysInMonth(info.y, info.m);
        if (!rule.byMonthDay.some((n) => (n > 0 ? n : dim + n + 1) === info.d)) continue;
      }
      if (rule.byDay.length && !rule.byDay.some((b) => b.wd === info.wd)) continue;
      if (take(d)) break;
    }
  } else if (rule.freq === 'WEEKLY') {
    const wds = rule.byDay.length ? rule.byDay.map((b) => b.wd) : [start.wd];
    const weekStart = startDay - ((start.wd - rule.wkst + 7) % 7);
    outer: for (let ws = weekStart; iter++ < MAX_ITERATIONS; ws += 7 * rule.interval) {
      if (ws > lastDay) break;
      const days = wds.map((wd) => ws + ((wd - rule.wkst + 7) % 7)).sort((a, b) => a - b).filter(inMonths);
      for (const d of applySetPos(days, rule.bySetPos)) if (take(d)) break outer;
    }
  } else if (rule.freq === 'MONTHLY') {
    let { y, m } = start;
    outer: while (iter++ < MAX_ITERATIONS) {
      if (dayNum(y, m, 1) > lastDay) break;
      if (!rule.byMonth.length || rule.byMonth.includes(m)) {
        const days = monthDays(rule, y, m, start.d).sort((a, b) => a - b);
        for (const d of applySetPos(days, rule.bySetPos)) if (take(d)) break outer;
      }
      m += rule.interval;
      while (m > 12) { m -= 12; y++; }
    }
  } else if (rule.freq === 'YEARLY') {
    outer: for (let y = start.y; iter++ < MAX_ITERATIONS; y += rule.interval) {
      if (dayNum(y, 1, 1) > lastDay) break;
      const days = [...new Set(yearDays(rule, y, start))].sort((a, b) => a - b);
      for (const d of applySetPos(days, rule.bySetPos)) if (take(d)) break outer;
    }
  }
  return out;
}

// ---------- events ----------

// One feed's events that overlap [fromMs, toMs), as plain objects sorted by start.
// `zone` is the fallback for floating times (the calendar's own zone, else the configured one).
function expandEvents(parsed, { fromMs, toMs, zone }) {
  const calZone = parsed.zone || zone;
  const zoneOf = (dv) => (dv.tz && dv.tz !== 'UTC' && !isValidZone(dv.tz) ? calZone : dv.tz || calZone);
  const instant = (dv) => (dv.allDay
    ? startOfDayMs(dayNum(dv.y, dv.m, dv.d), zone)
    : zonedToUtc(dv.y, dv.m, dv.d, dv.h, dv.mi, dv.s, zoneOf(dv)));
  // Identity of one instance, for EXDATE and RECURRENCE-ID matching.
  const keyOf = (dv) => (dv.allDay ? `D${dayNum(dv.y, dv.m, dv.d)}` : `T${instant(dv)}`);

  const masters = [];
  const overrides = new Map(); // uid -> Map(key -> event)
  for (const ev of parsed.events) {
    if (!ev.start) continue;
    if (ev.recurrenceId) {
      if (!overrides.has(ev.uid)) overrides.set(ev.uid, new Map());
      overrides.get(ev.uid).set(keyOf(ev.recurrenceId), ev);
    } else masters.push(ev);
  }

  const out = [];
  const emit = (ev, startDv, startMs) => {
    if (ev.status === 'CANCELLED') return;
    let endMs;
    let allDay = !!ev.start.allDay;
    if (ev.end) {
      endMs = allDay
        ? startMs + (dayNum(ev.end.y, ev.end.m, ev.end.d) - dayNum(ev.start.y, ev.start.m, ev.start.d)) * DAY_MS
        : startMs + (instant(ev.end) - instant(ev.start));
    } else if (ev.duration != null) endMs = startMs + ev.duration;
    else endMs = allDay ? startMs + DAY_MS : startMs;
    if (allDay) {
      // Re-anchor to local midnights so a multi-day event spans whole days across DST.
      const sDay = dayNum(startDv.y, startDv.m, startDv.d);
      const nDays = Math.max(1, Math.round((endMs - startMs) / DAY_MS));
      startMs = startOfDayMs(sDay, zone);
      endMs = startOfDayMs(sDay + nDays, zone);
    }
    if (endMs < startMs) endMs = startMs;
    if (!(endMs > fromMs || (endMs === startMs && startMs >= fromMs)) || startMs >= toMs) return;
    out.push({
      uid: ev.uid || null,
      title: ev.summary || '(no title)',
      location: ev.location || null,
      url: ev.url || null,
      allDay,
      start: startMs,
      end: endMs,
      ...(allDay && {
        date: ymdOf(dayInZone(startMs, zone)),
        endDate: ymdOf(dayInZone(endMs, zone)),
      }),
      busy: ev.transp !== 'TRANSPARENT',
    });
  };

  for (const ev of masters) {
    if (ev.status === 'CANCELLED') continue;
    const s = ev.start;
    const ovr = overrides.get(ev.uid) || new Map();
    if (!ev.rrule && !ev.rdates.length) {
      emit(ev, s, instant(s));
      continue;
    }
    const tz = s.allDay ? zone : zoneOf(s);
    const startDay = dayNum(s.y, s.m, s.d);
    // Long events still overlap the window when they start before it.
    const durMs = ev.end ? Math.max(0, instant(ev.end) - instant(s)) : (ev.duration || 0);
    const lastDay = dayInZone(toMs, tz) + 1;
    const firstUsefulMs = fromMs - durMs - DAY_MS;

    const starts = []; // [dv]
    if (ev.rrule && ['DAILY', 'WEEKLY', 'MONTHLY', 'YEARLY'].includes(ev.rrule.freq)) {
      const u = ev.rrule.until;
      let untilOk = () => true;
      if (u) {
        if (u.allDay) { const ud = dayNum(u.y, u.m, u.d); untilOk = (d) => d <= ud; }
        else {
          const um = zonedToUtc(u.y, u.m, u.d, u.h, u.mi, u.s, u.tz || tz);
          untilOk = (d) => {
            const { y, m, d: dd } = fromDayNum(d);
            return (s.allDay ? startOfDayMs(d, tz) : zonedToUtc(y, m, dd, s.h, s.mi, s.s, tz)) <= um;
          };
        }
      }
      for (const d of expandRuleDays(ev.rrule, startDay, lastDay, untilOk)) {
        const { y, m, d: dd } = fromDayNum(d);
        starts.push({ ...s, y, m, d: dd });
      }
    } else starts.push(s);
    for (const r of ev.rdates) starts.push({ ...r, allDay: s.allDay, tz: r.tz || s.tz, ...(r.allDay && !s.allDay ? { h: s.h, mi: s.mi, s: s.s } : {}) });

    const ex = new Set(ev.exdates.map((e) => keyOf({ ...e, allDay: s.allDay, tz: e.tz || s.tz, ...(e.allDay && !s.allDay ? { h: s.h, mi: s.mi, s: s.s } : {}) })));
    const seen = new Set();
    for (const dv of starts) {
      const key = keyOf(dv);
      if (seen.has(key) || ex.has(key)) continue;
      seen.add(key);
      const o = ovr.get(key);
      if (o) { ovr.delete(key); emit(o, o.start, instant(o.start)); continue; }
      const ms = instant(dv);
      if (ms < firstUsefulMs) continue;
      emit(ev, dv, ms);
    }
    // Overrides whose original slot isn't generated (moved from outside the window, etc.).
    for (const o of ovr.values()) emit(o, o.start, instant(o.start));
  }
  // Orphan overrides (no master in this feed).
  const masterUids = new Set(masters.map((m) => m.uid));
  for (const [uid, map] of overrides) {
    if (masterUids.has(uid)) continue;
    for (const o of map.values()) emit(o, o.start, instant(o.start));
  }
  return out.sort((a, b) => a.start - b.start || (b.allDay - a.allDay) || a.title.localeCompare(b.title));
}

// ---------- config ----------

function defaultZone() {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
}

function validateCalendarConfig(c) {
  const errors = [];
  if (!c || typeof c !== 'object') return ['calendar must be an object'];
  if (c.macExport !== undefined) {
    const m = c.macExport;
    if (!m || typeof m !== 'object') errors.push('calendar.macExport must be an object');
    else {
      if (typeof m.path !== 'string' || !m.path.startsWith('/')) errors.push('calendar.macExport.path must be an absolute path like "/srv/calendar/events.json"');
      if (m.maxAgeMinutes !== undefined && (typeof m.maxAgeMinutes !== 'number' || !(m.maxAgeMinutes >= 1))) {
        errors.push('calendar.macExport.maxAgeMinutes must be a number ≥ 1');
      }
    }
  }
  const needsFeeds = c.macExport === undefined; // with a Mac export, ICS feeds are optional
  if (c.calendars === undefined && !needsFeeds) {
    // Mac export only.
  } else if (!Array.isArray(c.calendars) || (needsFeeds && !c.calendars.length)) {
    errors.push('calendar needs calendars (a non-empty array of ICS feeds) and/or macExport');
  } else {
    const ids = new Set();
    for (const [i, cal] of c.calendars.entries()) {
      if (!cal || typeof cal !== 'object') { errors.push(`calendar.calendars[${i}] must be an object`); continue; }
      if (typeof cal.url !== 'string' || !/^(https?|webcal):\/\//i.test(cal.url) || cal.url.includes('REPLACE_ME')) {
        errors.push(`calendar.calendars[${i}].url must be an https:// or webcal:// ICS link`);
      }
      if (typeof cal.name !== 'string' || !cal.name) errors.push(`calendar.calendars[${i}].name must be a non-empty string`);
      else if (ids.has(cal.name)) errors.push(`calendar.calendars[${i}].name '${cal.name}' is used twice`);
      else ids.add(cal.name);
      if (cal.color !== undefined && (typeof cal.color !== 'string' || !/^(#[0-9a-f]{3,8}|[a-z-]+)$/i.test(cal.color))) {
        errors.push(`calendar.calendars[${i}].color must be a CSS colour like "#8be9fd" or a theme name like "cyan"`);
      }
    }
  }
  if (c.timezone !== undefined && !isValidZone(c.timezone)) errors.push('calendar.timezone must be an IANA zone like "Europe/Berlin"');
  if (c.refreshMinutes !== undefined && (typeof c.refreshMinutes !== 'number' || c.refreshMinutes < 1)) {
    errors.push('calendar.refreshMinutes must be a number ≥ 1');
  }
  if (c.cfAccessEmails !== undefined) {
    if (!Array.isArray(c.cfAccessEmails) || c.cfAccessEmails.some((e) => typeof e !== 'string' || !e.includes('@'))) {
      errors.push('calendar.cfAccessEmails must be an array of email addresses if set');
    }
  }
  return errors;
}

module.exports = {
  parseIcs, parseRrule, parseDateValue, parseDuration, expandEvents, expandRuleDays,
  zonedToUtc, wallTime, dayInZone, startOfDayMs, dayNum, ymdOf, resolveZone, isValidZone,
  defaultZone, validateCalendarConfig, DAY_MS,
};
