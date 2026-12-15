const test = require('node:test');
const assert = require('node:assert/strict');
const cal = require('../lib/calendar.js');
const { calendarGlance } = require('../lib/modules/calendar.js');

const ics = (...events) => [
  'BEGIN:VCALENDAR', 'VERSION:2.0', 'X-WR-CALNAME:Work', 'X-WR-TIMEZONE:Europe/Berlin',
  ...events.flatMap((e) => ['BEGIN:VEVENT', ...e, 'END:VEVENT']),
  'END:VCALENDAR',
].join('\r\n');

const Z = 'Europe/Berlin';
const at = (s) => Date.parse(s);
function expand(text, from, to, zone = Z) {
  return cal.expandEvents(cal.parseIcs(text), { fromMs: at(from), toMs: at(to), zone });
}
const iso = (evs) => evs.map((e) => new Date(e.start).toISOString());

test('parseIcs: folded lines, escapes, calendar name, nested alarms ignored', () => {
  const p = cal.parseIcs(ics([
    'UID:1', 'SUMMARY:Lunch with\\, uh\\, Sam', 'DESCRIPTION:line one\\nline',
    '  two', 'DTSTART:20261215T110000Z', 'DTEND:20261215T120000Z',
    'BEGIN:VALARM', 'SUMMARY:alarm text', 'END:VALARM',
  ]));
  assert.equal(p.name, 'Work');
  assert.equal(p.zone, 'Europe/Berlin');
  assert.equal(p.events.length, 1);
  assert.equal(p.events[0].summary, 'Lunch with, uh, Sam');
  assert.equal(p.events[0].description, 'line one\nline two');
});

test('timed events: UTC, TZID (incl. Windows names) and floating times', () => {
  const evs = expand(ics(
    ['UID:a', 'SUMMARY:utc', 'DTSTART:20261215T080000Z', 'DTEND:20261215T090000Z'],
    ['UID:b', 'SUMMARY:ny', 'DTSTART;TZID=America/New_York:20261215T090000', 'DURATION:PT30M'],
    ['UID:c', 'SUMMARY:pacific', 'DTSTART;TZID="Pacific Standard Time":20261215T090000', 'DTEND;TZID="Pacific Standard Time":20261215T100000'],
    ['UID:d', 'SUMMARY:floating', 'DTSTART:20261215T090000', 'DTEND:20261215T091500'],
  ), '2026-12-15T00:00:00Z', '2026-12-16T00:00:00Z');
  const by = Object.fromEntries(evs.map((e) => [e.title, e]));
  assert.equal(new Date(by.utc.start).toISOString(), '2026-12-15T08:00:00.000Z');
  assert.equal(new Date(by.ny.start).toISOString(), '2026-12-15T14:00:00.000Z');
  assert.equal(by.ny.end - by.ny.start, 30 * 60_000);
  assert.equal(new Date(by.pacific.start).toISOString(), '2026-12-15T17:00:00.000Z');
  assert.equal(new Date(by.floating.start).toISOString(), '2026-12-15T08:00:00.000Z'); // calendar zone (Berlin, UTC+1)
});

test('all-day and multi-day events keep their dates', () => {
  const evs = expand(ics(
    ['UID:a', 'SUMMARY:birthday', 'DTSTART;VALUE=DATE:20261215'],
    ['UID:b', 'SUMMARY:trip', 'DTSTART;VALUE=DATE:20261214', 'DTEND;VALUE=DATE:20261218'],
  ), '2026-12-15T00:00:00Z', '2026-12-16T00:00:00Z');
  const by = Object.fromEntries(evs.map((e) => [e.title, e]));
  assert.equal(by.birthday.allDay, true);
  assert.equal(by.birthday.date, '2026-12-15');
  assert.equal(by.birthday.endDate, '2026-12-16');
  assert.equal(by.trip.date, '2026-12-14');
  assert.equal(by.trip.endDate, '2026-12-18');
});

test('weekly rule keeps wall time across DST, honours EXDATE and a moved instance', () => {
  const evs = expand(ics(
    ['UID:w', 'SUMMARY:standup', 'DTSTART;TZID=Europe/Berlin:20260316T090000', 'DTEND;TZID=Europe/Berlin:20260316T091500',
      'RRULE:FREQ=WEEKLY;BYDAY=MO', 'EXDATE;TZID=Europe/Berlin:20260330T090000'],
    ['UID:w', 'SUMMARY:standup (moved)', 'RECURRENCE-ID;TZID=Europe/Berlin:20260406T090000',
      'DTSTART;TZID=Europe/Berlin:20260407T100000', 'DTEND;TZID=Europe/Berlin:20260407T101500'],
  ), '2026-03-16T00:00:00Z', '2026-04-14T00:00:00Z');
  assert.deepEqual(evs.map((e) => [new Date(e.start).toISOString(), e.title]), [
    ['2026-03-16T08:00:00.000Z', 'standup'],  // CET
    ['2026-03-23T08:00:00.000Z', 'standup'],
    // 03-30 excluded (and DST began 03-29)
    ['2026-04-07T08:00:00.000Z', 'standup (moved)'], // CEST
    ['2026-04-13T07:00:00.000Z', 'standup'],
  ]);
});

test('cancelled instance and cancelled event are dropped', () => {
  const evs = expand(ics(
    ['UID:d', 'SUMMARY:gym', 'DTSTART:20261214T170000Z', 'DTEND:20261214T180000Z', 'RRULE:FREQ=DAILY;COUNT=3'],
    ['UID:d', 'RECURRENCE-ID:20261215T170000Z', 'STATUS:CANCELLED', 'DTSTART:20261215T170000Z'],
    ['UID:x', 'SUMMARY:off', 'STATUS:CANCELLED', 'DTSTART:20261215T100000Z'],
  ), '2026-12-01T00:00:00Z', '2027-01-01T00:00:00Z');
  assert.deepEqual(iso(evs), ['2026-12-14T17:00:00.000Z', '2026-12-16T17:00:00.000Z']);
});

test('monthly: last Friday, 2nd Tuesday, 31st skips short months, last weekday via BYSETPOS', () => {
  const days = (rule, start, from, to) => expand(ics(
    ['UID:m', 'SUMMARY:m', `DTSTART;VALUE=DATE:${start}`, `RRULE:${rule}`],
  ), from, to, 'UTC').map((e) => e.date);
  assert.deepEqual(days('FREQ=MONTHLY;BYDAY=-1FR;COUNT=3', '20261030', '2026-01-01T00:00:00Z', '2027-12-31T00:00:00Z'),
    ['2026-10-30', '2026-11-27', '2026-12-25']);
  assert.deepEqual(days('FREQ=MONTHLY;BYDAY=2TU', '20260113', '2026-01-01T00:00:00Z', '2026-04-01T00:00:00Z'),
    ['2026-01-13', '2026-02-10', '2026-03-10']);
  assert.deepEqual(days('FREQ=MONTHLY', '20260131', '2026-01-01T00:00:00Z', '2026-06-01T00:00:00Z'),
    ['2026-01-31', '2026-03-31', '2026-05-31']);
  assert.deepEqual(days('FREQ=MONTHLY;BYDAY=MO,TU,WE,TH,FR;BYSETPOS=-1', '20260130', '2026-01-01T00:00:00Z', '2026-06-01T00:00:00Z'),
    ['2026-01-30', '2026-02-27', '2026-03-31', '2026-04-30', '2026-05-29']);
});

test('yearly birthday, Feb 29 only on leap years, UNTIL and INTERVAL', () => {
  const days = (rule, start, from, to) => expand(ics(
    ['UID:y', 'SUMMARY:y', `DTSTART;VALUE=DATE:${start}`, `RRULE:${rule}`],
  ), from, to, 'UTC').map((e) => e.date);
  assert.deepEqual(days('FREQ=YEARLY', '19900615', '2026-01-01T00:00:00Z', '2028-01-01T00:00:00Z'), ['2026-06-15', '2027-06-15']);
  assert.deepEqual(days('FREQ=YEARLY', '20240229', '2024-01-01T00:00:00Z', '2029-01-01T00:00:00Z'), ['2024-02-29', '2028-02-29']);
  assert.deepEqual(days('FREQ=YEARLY;BYMONTH=11;BYDAY=4TH', '20261126', '2026-01-01T00:00:00Z', '2028-01-01T00:00:00Z'), ['2026-11-26', '2027-11-25']);
  assert.deepEqual(days('FREQ=WEEKLY;INTERVAL=2;BYDAY=TU,TH;UNTIL=20260122', '20260106', '2026-01-01T00:00:00Z', '2026-03-01T00:00:00Z'),
    ['2026-01-06', '2026-01-08', '2026-01-20', '2026-01-22']);
});

test('a daily rule from years ago still expands into the window', () => {
  const evs = expand(ics(
    ['UID:o', 'SUMMARY:pills', 'DTSTART;TZID=Europe/Berlin:20150101T080000', 'DURATION:PT5M', 'RRULE:FREQ=DAILY'],
  ), '2026-12-15T00:00:00Z', '2026-12-17T00:00:00Z');
  assert.deepEqual(iso(evs), ['2026-12-15T07:00:00.000Z', '2026-12-16T07:00:00.000Z']);
});

test('validateCalendarConfig', () => {
  assert.deepEqual(cal.validateCalendarConfig({ calendars: [{ name: 'home', url: 'webcal://p01.icloud.com/x.ics', color: 'green' }] }), []);
  assert.ok(cal.validateCalendarConfig({ calendars: [] }).length);
  assert.ok(cal.validateCalendarConfig({ calendars: [{ name: 'a', url: 'REPLACE_ME' }] }).length);
  assert.ok(cal.validateCalendarConfig({ calendars: [{ name: 'a', url: 'https://x' }, { name: 'a', url: 'https://y' }] }).length);
  assert.ok(cal.validateCalendarConfig({ calendars: [{ name: 'a', url: 'https://x' }], timezone: 'Mars/Base' }).length);
});

test('calendarGlance: next event, ongoing, all-day, empty day', () => {
  const zone = 'UTC';
  const now = at('2026-12-15T10:00:00Z');
  const ev = (title, s, e, extra = {}) => ({ title, start: at(s), end: at(e), allDay: false, calendar: 'work', ...extra });
  const events = [
    { title: 'birthday', allDay: true, start: at('2026-12-15T00:00:00Z'), end: at('2026-12-16T00:00:00Z'), date: '2026-12-15', endDate: '2026-12-16', calendar: 'home' },
    ev('done', '2026-12-15T08:00:00Z', '2026-12-15T09:00:00Z'),
    ev('review', '2026-12-15T09:30:00Z', '2026-12-15T10:30:00Z'),
    ev('dentist', '2026-12-15T14:30:00Z', '2026-12-15T15:00:00Z'),
    ev('tomorrow thing', '2026-12-16T09:00:00Z', '2026-12-16T10:00:00Z'),
  ];
  const g = calendarGlance({ events, failed: [], calendars: 2 }, { day: '2026-12-15', now, zone });
  assert.equal(g.status, 'active');
  assert.equal(g.hero.value, 'now');
  assert.match(g.hero.label, /review/);
  const flat = (l) => l.map((p) => (typeof p === 'string' ? p : Object.values(p)[0])).join('');
  assert.match(flat(g.lines[1]), /14:30 dentist/);
  assert.ok(g.lines.some((l) => /birthday/.test(flat(l))));

  const later = calendarGlance({ events, failed: [], calendars: 2 }, { day: '2026-12-15', now: at('2026-12-15T16:00:00Z'), zone });
  assert.equal(later.status, 'up');
  assert.match(flat(later.lines[0]), /nothing else today/);
  assert.match(flat(later.lines[1]), /tomorrow.*09:00 tomorrow thing/);

  const broken = calendarGlance({ events: [], failed: ['work'], calendars: 1 }, { day: '2026-12-15', now, zone });
  assert.equal(broken.status, 'down');
});

test('CalendarStore: webcal links, keeps last good data when a feed fails, never leaks the URL', async () => {
  const { CalendarStore } = require('../lib/modules/calendar.js');
  const feed = ics(['UID:1', 'SUMMARY:hello', 'DTSTART:20261215T100000Z', 'DTEND:20261215T110000Z']);
  const seen = [];
  let fail = false;
  const fetchImpl = async (url) => {
    seen.push(url);
    if (fail) return { ok: false, status: 404, headers: new Map(), text: async () => '' };
    return { ok: true, status: 200, headers: new Map(), text: async () => feed };
  };
  const store = new CalendarStore({
    timezone: 'UTC', refreshMinutes: 1,
    calendars: [{ name: 'work', url: 'webcal://example.test/secret-token.ics' }],
  }, { fetchImpl });
  const from = at('2026-12-15T00:00:00Z');
  const to = at('2026-12-16T00:00:00Z');
  const a = await store.events(from, to);
  assert.equal(seen[0], 'https://example.test/secret-token.ics');
  assert.deepEqual(a.events.map((e) => [e.title, e.calendar, e.color]), [['hello', 'work', 'cyan']]);
  assert.deepEqual(a.failed, []);

  fail = true;
  store.feeds[0].fetchedAt = 0;
  await store.events(from, to);              // serves stale, refresh runs in the background
  await store.feeds[0].inflight;
  const b = await store.events(from, to);
  assert.equal(b.events.length, 1);
  assert.deepEqual(b.failed, ['work']);
  assert.equal(b.calendars[0].stale, true);
  assert.ok(!JSON.stringify(b).includes('secret-token'));
});

// ── Mac export (mac/calendar-export → /srv/calendar/events.json) ──────────────────────────

const fs = require('node:fs');
const os = require('node:os');
const pathMod = require('node:path');

function macExport(events, calendars = [{ id: 'A1', name: 'Work', account: 'iCloud', color: '#cb30e0' }]) {
  return {
    generatedAt: at('2026-12-15T09:00:00Z'), timezone: 'UTC',
    windowStart: at('2026-12-08T00:00:00Z'), windowEnd: at('2027-03-15T00:00:00Z'),
    calendars, events,
  };
}
const macEv = (title, s, e, extra = {}) => ({ uid: title, title, location: null, url: null, allDay: false, start: at(s), end: at(e), busy: true, calendar: 'Work', color: '#cb30e0', ...extra });

function tmpExport(t, body) {
  const dir = fs.mkdtempSync(pathMod.join(os.tmpdir(), 'calexp-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = pathMod.join(dir, 'events.json');
  if (body !== undefined) fs.writeFileSync(file, typeof body === 'string' ? body : JSON.stringify(body));
  return file;
}
const setMtime = (file, ms) => fs.utimesSync(file, new Date(ms), new Date(ms));
const quiet = (t) => { const orig = console.error; console.error = () => {}; t.after(() => { console.error = orig; }); };

test('Mac export: fresh file is served, filtered to the window, extra fields dropped', async (t) => {
  const { CalendarStore } = require('../lib/modules/calendar.js');
  const file = tmpExport(t, macExport([
    macEv('before', '2026-12-14T10:00:00Z', '2026-12-14T11:00:00Z'),
    macEv('standup', '2026-12-15T09:00:00Z', '2026-12-15T09:15:00Z', { notes: 'secret', attendees: ['x'] }),
    macEv('spans midnight', '2026-12-14T23:00:00Z', '2026-12-15T01:00:00Z'),
    { ...macEv('holiday', '2026-12-15T00:00:00Z', '2026-12-16T00:00:00Z'), allDay: true, date: '2026-12-15', endDate: '2026-12-16', busy: false },
    macEv('after', '2026-12-16T10:00:00Z', '2026-12-16T11:00:00Z'),
    macEv('unknown calendar', '2026-12-15T12:00:00Z', '2026-12-15T13:00:00Z', { calendar: 'Nope' }),
    macEv('bad times', '2026-12-15T12:00:00Z', '2026-12-15T11:00:00Z'),
  ]));
  const now = at('2026-12-15T09:10:00Z');
  setMtime(file, now - 5 * 60_000);
  const store = new CalendarStore({ timezone: 'UTC', macExport: { path: file, maxAgeMinutes: 30 } }, { now: () => now });
  const r = await store.events(at('2026-12-15T00:00:00Z'), at('2026-12-16T00:00:00Z'));
  assert.deepEqual(r.events.map((e) => e.title), ['spans midnight', 'holiday', 'standup']);
  assert.deepEqual(r.failed, []);
  assert.deepEqual(r.calendars.map((c) => [c.name, c.color, c.ok, c.stale]), [['Work', '#cb30e0', true, false]]);
  const standup = r.events.find((e) => e.title === 'standup');
  assert.deepEqual(Object.keys(standup).sort(), ['allDay', 'busy', 'calendar', 'color', 'end', 'location', 'start', 'title', 'uid', 'url']);
  const holiday = r.events.find((e) => e.title === 'holiday');
  assert.equal(holiday.busy, false);
  assert.equal(holiday.endDate, '2026-12-16');

  // Outside the export window: nothing, not an error.
  const later = await store.events(at('2027-06-01T00:00:00Z'), at('2027-06-15T00:00:00Z'));
  assert.deepEqual(later.events, []);
  assert.deepEqual(later.failed, []);
});

test('Mac export: older than maxAgeMinutes → stale, last data still served', async (t) => {
  quiet(t);
  const { CalendarStore, calendarGlance } = require('../lib/modules/calendar.js');
  const file = tmpExport(t, macExport([macEv('standup', '2026-12-15T09:00:00Z', '2026-12-15T09:15:00Z')]));
  const now = at('2026-12-15T09:10:00Z');
  setMtime(file, now - 45 * 60_000);
  const store = new CalendarStore({ timezone: 'UTC', macExport: { path: file, maxAgeMinutes: 30 } }, { now: () => now });
  const r = await store.events(at('2026-12-15T00:00:00Z'), at('2026-12-16T00:00:00Z'));
  assert.equal(r.events.length, 1);
  assert.deepEqual(r.failed, ['Work']);
  assert.equal(r.calendars[0].stale, true);
  assert.match(r.calendars[0].error, /not updated for 45 min/);
  const g = calendarGlance({ ...r, calendars: r.calendars.length }, { day: '2026-12-15', now, zone: 'UTC' });
  assert.equal(g.status, 'degraded');
});

test('Mac export: missing file → placeholder calendar not updating; appears once written', async (t) => {
  quiet(t);
  const { CalendarStore, calendarGlance } = require('../lib/modules/calendar.js');
  const file = tmpExport(t);
  let now = at('2026-12-15T09:10:00Z');
  const store = new CalendarStore({ timezone: 'UTC', macExport: { path: file } }, { now: () => now });
  const from = at('2026-12-15T00:00:00Z');
  const to = at('2026-12-16T00:00:00Z');
  const a = await store.events(from, to);
  assert.deepEqual(a.events, []);
  assert.equal(a.calendars.length, 1);
  assert.equal(a.calendars[0].error, 'export missing');
  assert.equal(a.calendars[0].stale, false);
  assert.equal(a.failed.length, 1);
  const g = calendarGlance({ ...a, calendars: a.calendars.length }, { day: '2026-12-15', now, zone: 'UTC' });
  assert.equal(g.status, 'down');

  fs.writeFileSync(file, JSON.stringify(macExport([macEv('standup', '2026-12-15T09:00:00Z', '2026-12-15T09:15:00Z')])));
  setMtime(file, now - 60_000);
  const b = await store.events(from, to);
  assert.deepEqual(b.failed, []);
  assert.deepEqual(b.events.map((e) => e.title), ['standup']);

  // Deleted later: keep serving the last good copy, marked stale.
  fs.rmSync(file);
  const c = await store.events(from, to);
  assert.deepEqual(c.events.map((e) => e.title), ['standup']);
  assert.deepEqual(c.failed, ['Work']);
  assert.equal(c.calendars[0].stale, true);
  assert.equal(c.calendars[0].error, 'export missing');
});

test('Mac export: malformed JSON keeps the last good data; a new good file recovers', async (t) => {
  quiet(t);
  const { CalendarStore } = require('../lib/modules/calendar.js');
  const now = at('2026-12-15T09:10:00Z');
  const file = tmpExport(t, macExport([macEv('standup', '2026-12-15T09:00:00Z', '2026-12-15T09:15:00Z')]));
  setMtime(file, now - 60_000);
  const store = new CalendarStore({ timezone: 'UTC', macExport: { path: file } }, { now: () => now });
  const from = at('2026-12-15T00:00:00Z');
  const to = at('2026-12-16T00:00:00Z');
  assert.equal((await store.events(from, to)).events.length, 1);

  fs.writeFileSync(file, '{"calendars": [');
  setMtime(file, now - 30_000);
  const b = await store.events(from, to);
  assert.equal(b.events.length, 1);
  assert.equal(b.calendars[0].error, 'malformed export');
  assert.equal(b.calendars[0].stale, true);

  fs.writeFileSync(file, JSON.stringify({ hello: 'world' }));
  setMtime(file, now - 20_000);
  assert.equal((await store.events(from, to)).calendars[0].error, 'not a calendar export');

  fs.writeFileSync(file, JSON.stringify(macExport([macEv('review', '2026-12-15T10:00:00Z', '2026-12-15T11:00:00Z')])));
  setMtime(file, now - 10_000);
  const d = await store.events(from, to);
  assert.deepEqual(d.failed, []);
  assert.deepEqual(d.events.map((e) => e.title), ['review']);
});

test('Mac export: merged with an ICS feed, name clash renamed, both sorted together', async (t) => {
  const { CalendarStore } = require('../lib/modules/calendar.js');
  const now = at('2026-12-15T09:10:00Z');
  const file = tmpExport(t, macExport([
    macEv('mac early', '2026-12-15T08:00:00Z', '2026-12-15T08:30:00Z'),
    macEv('mac late', '2026-12-15T15:00:00Z', '2026-12-15T16:00:00Z', { calendar: 'Home' }),
  ], [
    { id: 'A1', name: 'Work', account: 'iCloud', color: '#cb30e0' },
    { id: 'B2', name: 'Home', account: 'Google', color: 'javascript:alert(1)' },
  ]));
  setMtime(file, now);
  const feed = ics(['UID:1', 'SUMMARY:ics mid', 'DTSTART:20261215T120000Z', 'DTEND:20261215T130000Z']);
  const fetchImpl = async () => ({ ok: true, status: 200, headers: new Map(), text: async () => feed });
  const store = new CalendarStore({
    timezone: 'UTC',
    calendars: [{ name: 'Work', url: 'https://example.test/work.ics' }],
    macExport: { path: file },
  }, { fetchImpl, now: () => now });
  const r = await store.events(at('2026-12-15T00:00:00Z'), at('2026-12-16T00:00:00Z'));
  assert.deepEqual(r.events.map((e) => [e.title, e.calendar]), [
    ['mac early', 'Work (mac)'], ['ics mid', 'Work'], ['mac late', 'Home'],
  ]);
  assert.deepEqual(r.calendars.map((c) => c.name), ['Work', 'Work (mac)', 'Home']);
  assert.notEqual(r.calendars[2].color, 'javascript:alert(1)');
  assert.deepEqual(r.failed, []);
});

test('validateCalendarConfig: macExport', () => {
  assert.deepEqual(cal.validateCalendarConfig({ macExport: { path: '/srv/calendar/events.json', maxAgeMinutes: 30 } }), []);
  assert.deepEqual(cal.validateCalendarConfig({ calendars: [], macExport: { path: '/srv/calendar/events.json' } }), []);
  assert.ok(cal.validateCalendarConfig({}).length);
  assert.ok(cal.validateCalendarConfig({ macExport: { path: 'events.json' } }).length);
  assert.ok(cal.validateCalendarConfig({ macExport: { path: '/x', maxAgeMinutes: 0 } }).length);
  assert.ok(cal.validateCalendarConfig({ macExport: 'yes' }).length);
});
