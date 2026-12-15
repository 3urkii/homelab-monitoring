// Hidden calendars: one list on the server, used by every device and by the Today brief.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { HiddenCalendars, parseHidden, withoutHidden } = require('../lib/calendar_hidden.js');
const M = Object.fromEntries(require('../lib/modules/index.js').map((m) => [m.id, m]));

const tmp = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'calhidden-')), 'calendar-hidden.json');

test('HiddenCalendars: empty by default, saves and reloads, survives a corrupt file', () => {
  const file = tmp();
  const store = new HiddenCalendars(file);
  assert.deepEqual(store.list(), []);
  assert.deepEqual(store.set(['Work', 'Holidays']), ['Work', 'Holidays']);
  assert.deepEqual(new HiddenCalendars(file).list(), ['Work', 'Holidays']);
  fs.writeFileSync(file, '{not json');
  assert.deepEqual(new HiddenCalendars(file).list(), []);
});

test('parseHidden: accepts a list of names, drops duplicates, rejects anything else', () => {
  assert.deepEqual(parseHidden({ hidden: ['a', 'b', 'a'] }), ['a', 'b']);
  assert.deepEqual(parseHidden({ hidden: [] }), []);
  for (const bad of [null, {}, { hidden: 'a' }, { hidden: [1] }, { hidden: [''] }, { hidden: ['x'.repeat(201)] }, { hidden: Array(101).fill(0).map((_, i) => `c${i}`) }]) {
    assert.equal(parseHidden(bad), null, JSON.stringify(bad)?.slice(0, 40));
  }
});

test('withoutHidden: drops a hidden calendar and its failure', () => {
  const state = {
    events: [{ title: 'a', calendar: 'Work' }, { title: 'b', calendar: 'Home' }],
    failed: ['Work'],
    calendars: [{ name: 'Work' }, { name: 'Home' }],
  };
  const out = withoutHidden(state, ['Work']);
  assert.deepEqual(out.events.map((e) => e.title), ['b']);
  assert.deepEqual(out.failed, []);
  assert.deepEqual(out.calendars.map((c) => c.name), ['Home']);
  assert.equal(withoutHidden(state, []), state);
});

test('brief: a hidden calendar is left out of the day, tomorrow and failures', () => {
  const at = (iso) => Date.parse(iso);
  const ev = (title, calendar, s, e) => ({ title, calendar, start: at(s), end: at(e), allDay: false });
  const state = {
    events: [
      ev('Standup', 'Work', '2026-12-15T09:30:00Z', '2026-12-15T09:45:00Z'),
      ev('Gym', 'Home', '2026-12-15T18:00:00Z', '2026-12-15T19:00:00Z'),
      ev('Work early', 'Work', '2026-12-16T08:00:00Z', '2026-12-16T09:00:00Z'),
      ev('Dentist', 'Home', '2026-12-16T10:00:00Z', '2026-12-16T11:00:00Z'),
    ],
    failed: ['Work'],
  };
  const b = M.calendar.calendarBrief(withoutHidden(state, ['Work']), { day: '2026-12-15', zone: 'UTC' });
  assert.deepEqual(b.events.map((e) => e.title), ['Gym']);
  assert.equal(b.tomorrow.title, 'Dentist');
  assert.deepEqual(b.failed, []);
});
