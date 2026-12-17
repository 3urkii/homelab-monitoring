// buildDay output (Node) must be readable by hermes/assistant/assistant.py (Python): the one place the two sides meet.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { buildDay } = require('../lib/hermes_day.js');

const SCRIPT = path.join(__dirname, '..', 'hermes', 'assistant', 'assistant.py');
const HAVE_PY = spawnSync('python3', ['--version']).status === 0;

test('assistant.py day renders a buildDay document', { skip: !HAVE_PY && 'python3 not on PATH' }, (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'hermes-contract-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const zone = 'UTC';
  const now = Date.UTC(2026, 11, 17, 10, 0);
  const day = buildDay({
    events: [
      { title: 'Conference', location: null, url: null, allDay: true, start: Date.UTC(2026, 11, 17), end: Date.UTC(2026, 11, 18), date: '2026-12-17', endDate: '2026-12-18', busy: false, calendar: 'Work' },
      { title: 'Dentist', location: 'Main St', url: null, allDay: false, start: Date.UTC(2026, 11, 17, 14), end: Date.UTC(2026, 11, 17, 15), busy: true, calendar: 'Home' },
    ],
  }, {
    zone,
    now,
    calendarUpdatedAt: now,
    windowStart: Date.UTC(2026, 11, 16),
    windowEnd: Date.UTC(2026, 11, 31),
    briefs: { weather: { temp: 7, unit: 'C', label: 'Cloudy' }, oura: { fresh: true, night: { asleepMin: 450, hrv: 50, rhr: 52 } } },
  });
  fs.writeFileSync(path.join(home, 'day.json'), JSON.stringify(day));
  const r = spawnSync('python3', [SCRIPT, 'day', '2026-12-17'], {
    env: { ...process.env, ASSISTANT_HOME: home, ASSISTANT_NOW_MS: String(now) }, encoding: 'utf8',
  });
  assert.strictEqual(r.status, 0, r.stderr);
  assert.match(r.stdout, /all day Conference/);
  assert.match(r.stdout, /14:00–15:00 Dentist @ Main St/);
  assert.match(r.stdout, /weather: 7C.*Cloudy/);
  assert.match(r.stdout, /sleep: 7h 30m/);
  assert.doesNotMatch(r.stdout, /no calendar data/);
});
