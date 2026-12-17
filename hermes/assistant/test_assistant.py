import importlib.util
import io
import json
import multiprocessing
import os
import re
import tempfile
import unittest
from datetime import datetime
from zoneinfo import ZoneInfo

_spec = importlib.util.spec_from_file_location('assistant', os.path.join(os.path.dirname(os.path.abspath(__file__)), 'assistant.py'))
assistant = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(assistant)

NOW = 1_800_000_000_000  # fixed clock (ms)
DAY_MS = 86_400_000


def run(argv, home, stdin=b'', now=NOW, extra=None):
    env = {'ASSISTANT_HOME': home, 'ASSISTANT_NOW_MS': str(now)}
    env.update(extra or {})
    out, err = io.StringIO(), io.StringIO()
    code = assistant.main(argv, env, io.BytesIO(stdin), out, err)
    return code, out.getvalue(), err.getvalue()


def _worker(args):
    home, i = args
    spec = importlib.util.spec_from_file_location('assistant_w', assistant.__file__)
    m = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(m)
    return m.main(['tasks', 'add', f'task {i}'], {'ASSISTANT_HOME': home}, io.BytesIO(), io.StringIO(), io.StringIO())


def ms(y, mo, d, h=0, mi=0, zone='America/New_York'):
    return int(datetime(y, mo, d, h, mi, tzinfo=ZoneInfo(zone)).timestamp() * 1000)


class Base(unittest.TestCase):
    def setUp(self):
        self._t = tempfile.TemporaryDirectory()
        self.home = os.path.join(self._t.name, 'home')
        self.addCleanup(self._t.cleanup)

    def tasks(self):
        with open(os.path.join(self.home, 'tasks.json')) as f:
            return json.load(f)


class TasksTest(Base):
    def test_add_list_done(self):
        code, out, _ = run(['tasks', 'add', 'Buy milk', '--due', '2026-12-20', '--notes', 'oat'], self.home)
        self.assertEqual(code, 0)
        tid = out.strip()
        self.assertRegex(tid, r'^[a-z0-9]{6}$')
        t = self.tasks()['tasks'][0]
        self.assertEqual((t['title'], t['notes'], t['due'], t['createdAt']), ('Buy milk', 'oat', '2026-12-20', NOW))
        self.assertNotIn('doneAt', t)
        self.assertIn('Buy milk', run(['tasks', 'list'], self.home)[1])
        self.assertEqual(run(['tasks', 'done', tid], self.home)[0], 0)
        self.assertNotIn('Buy milk', run(['tasks', 'list'], self.home)[1])
        self.assertIn('Buy milk', run(['tasks', 'list', '--all'], self.home)[1])
        self.assertEqual(self.tasks()['tasks'][0]['doneAt'], NOW)
        run(['tasks', 'undo', tid], self.home)
        self.assertIn('Buy milk', run(['tasks', 'list'], self.home)[1])
        self.assertNotIn('doneAt', self.tasks()['tasks'][0])

    def test_files_private(self):
        run(['tasks', 'add', 'x'], self.home)
        self.assertEqual(os.stat(self.home).st_mode & 0o777, 0o700)
        self.assertEqual(os.stat(os.path.join(self.home, 'tasks.json')).st_mode & 0o777, 0o600)

    def test_edit_remove_unknown(self):
        tid = run(['tasks', 'add', 'a', '--due', '2026-12-20', '--notes', 'n'], self.home)[1].strip()
        self.assertEqual(run(['tasks', 'edit', tid, '--title', 'b', '--no-due', '--notes', ''], self.home)[0], 0)
        t = self.tasks()['tasks'][0]
        self.assertEqual(t, {'id': tid, 'title': 'b', 'createdAt': NOW})
        self.assertEqual(run(['tasks', 'edit', tid, '--due', '2026-02-30'], self.home)[0], 1)
        code, _, err = run(['tasks', 'done', 'zzzzzz'], self.home)
        self.assertEqual((code, err.strip()), (1, 'no task zzzzzz'))
        self.assertEqual(run(['tasks', 'remove', tid], self.home)[0], 0)
        self.assertEqual(self.tasks()['tasks'], [])

    def test_dash_title_and_usage(self):
        self.assertEqual(run(['tasks', 'add', '--', '--weird'], self.home)[0], 0)
        self.assertEqual(self.tasks()['tasks'][0]['title'], '--weird')
        self.assertEqual(run(['tasks', 'add', 'x', '--bogus'], self.home)[0], 2)
        self.assertEqual(run(['tasks', 'edit', 'abcdef'], self.home)[0], 2)
        self.assertEqual(run([], self.home)[0], 2)
        self.assertEqual(run(['nope'], self.home)[0], 2)

    def test_limits(self):
        self.assertEqual(run(['tasks', 'add', ''], self.home)[0], 1)
        self.assertEqual(run(['tasks', 'add', ' \x07 '], self.home)[0], 1)
        self.assertEqual(run(['tasks', 'add', 'a' * 201], self.home)[0], 1)
        self.assertEqual(run(['tasks', 'add', 'a' * 200], self.home)[0], 0)
        self.assertEqual(run(['tasks', 'add', 'x', '--notes', 'n' * 2001], self.home)[0], 1)
        self.assertEqual(run(['tasks', 'add', 'x', '--due', '12/20/2026'], self.home)[0], 1)
        run(['tasks', 'add', 'a\x07b\nc'], self.home)
        self.assertEqual(self.tasks()['tasks'][-1]['title'], 'ab c')
        # fill to 500 open, 501st rejected
        tasks = [{'id': f'a{i:05d}', 'title': 't', 'createdAt': 1} for i in range(500)]
        with open(os.path.join(self.home, 'tasks.json'), 'w') as f:
            json.dump({'version': 1, 'tasks': tasks}, f)
        code, _, err = run(['tasks', 'add', 'one more'], self.home)
        self.assertEqual(code, 1)
        self.assertIn('too many', err)

    def test_prune(self):
        tasks = [
            {'id': 'old001', 'title': 'old', 'createdAt': 1, 'doneAt': NOW - 31 * DAY_MS},
            {'id': 'new001', 'title': 'new', 'createdAt': 1, 'doneAt': NOW - 29 * DAY_MS},
        ]
        os.makedirs(self.home)
        with open(os.path.join(self.home, 'tasks.json'), 'w') as f:
            json.dump({'version': 1, 'tasks': tasks}, f)
        run(['tasks', 'add', 'trigger'], self.home)
        ids = [t['id'] for t in self.tasks()['tasks']]
        self.assertNotIn('old001', ids)
        self.assertIn('new001', ids)

    def test_size_cap_refuses_write(self):
        os.makedirs(self.home)
        p = os.path.join(self.home, 'tasks.json')
        tasks = [{'id': f'a{i:05d}', 'title': 't', 'notes': 'n' * 2000, 'createdAt': 1} for i in range(440)]
        with open(p, 'w') as f:
            json.dump({'version': 1, 'tasks': tasks}, f)
        with open(p, 'rb') as f:
            before = f.read()
        self.assertGreater(len(before), 900_000)
        code, _, err = run(['tasks', 'add', 'x', '--notes', 'n' * 2000], self.home)
        self.assertEqual((code, err.strip()), (1, 'task list is full'))
        with open(p, 'rb') as f:
            self.assertEqual(f.read(), before)

    def test_done_cap(self):
        os.makedirs(self.home)
        tasks = [{'id': f'd{i:05d}', 'title': 't', 'createdAt': 1, 'doneAt': NOW - i * 1000} for i in range(250)]
        with open(os.path.join(self.home, 'tasks.json'), 'w') as f:
            json.dump({'version': 1, 'tasks': tasks}, f)
        run(['tasks', 'add', 'trigger'], self.home)
        t = self.tasks()['tasks']
        done = [x['id'] for x in t if 'doneAt' in x]
        self.assertEqual(len(done), 200)
        self.assertIn('d00000', done)
        self.assertNotIn('d00249', done)
        self.assertEqual(len(t), 201)

    def test_concurrent_adds(self):
        os.makedirs(self.home)
        with multiprocessing.Pool(10) as pool:
            codes = pool.map(_worker, [(self.home, i) for i in range(20)])
        self.assertEqual(codes, [0] * 20)
        tasks = self.tasks()['tasks']
        self.assertEqual(len(tasks), 20)
        self.assertEqual(len({t['id'] for t in tasks}), 20)

    def test_corrupt_tasks_not_overwritten(self):
        os.makedirs(self.home)
        p = os.path.join(self.home, 'tasks.json')
        with open(p, 'w') as f:
            f.write('{broken')
        self.assertEqual(run(['tasks', 'add', 'x'], self.home)[0], 1)
        with open(p) as f:
            self.assertEqual(f.read(), '{broken')


class ReceiveTest(Base):
    def test_receive_day(self):
        body = json.dumps({'version': 1, 'zone': 'UTC', 'events': []}).encode()
        self.assertEqual(run(['receive'], self.home, body, extra={'SSH_ORIGINAL_COMMAND': 'day'})[0], 0)
        with open(os.path.join(self.home, 'day.json'), 'rb') as f:
            self.assertEqual(f.read(), body)
        self.assertEqual(os.stat(os.path.join(self.home, 'day.json')).st_mode & 0o777, 0o600)
        for bad in (b'x' * (2 * 1024 * 1024 + 1), b'{"version":2}', b'not json', b'[1]'):
            code, out, _ = run(['receive'], self.home, bad, extra={'SSH_ORIGINAL_COMMAND': ' day '})
            self.assertEqual((code, out), (1, ''))
            with open(os.path.join(self.home, 'day.json'), 'rb') as f:
                self.assertEqual(f.read(), body)

    def test_receive_day_exactly_limit_ok(self):
        pad = 2 * 1024 * 1024 - len(b'{"version":1,"p":""}')
        body = b'{"version":1,"p":"' + b'a' * pad + b'"}'
        self.assertEqual(len(body), 2 * 1024 * 1024)
        self.assertEqual(run(['receive'], self.home, body, extra={'SSH_ORIGINAL_COMMAND': 'day'})[0], 0)

    def test_receive_tasks(self):
        code, out, _ = run(['receive'], self.home, extra={'SSH_ORIGINAL_COMMAND': 'tasks'})
        self.assertEqual((code, out), (0, '{"version": 1, "tasks": []}'))
        run(['tasks', 'add', 'hello'], self.home)
        code, out, _ = run(['receive'], self.home, extra={'SSH_ORIGINAL_COMMAND': 'tasks'})
        with open(os.path.join(self.home, 'tasks.json')) as f:
            self.assertEqual(out, f.read())
        self.assertEqual(json.loads(out)['tasks'][0]['title'], 'hello')

    def test_receive_tasks_writes_raw_bytes(self):
        os.makedirs(self.home)
        raw = '{"version": 1, "tasks": [{"id": "abcdef", "title": "caf\u00e9 \u2713"}]}'.encode('utf-8')
        with open(os.path.join(self.home, 'tasks.json'), 'wb') as f:
            f.write(raw)
        raw_out = io.BytesIO()
        out = io.TextIOWrapper(raw_out, encoding='ascii', errors='strict')  # a C/ASCII locale
        code = assistant.main(['receive'], {'ASSISTANT_HOME': self.home, 'SSH_ORIGINAL_COMMAND': 'tasks'}, io.BytesIO(), out, io.StringIO())
        out.flush()
        self.assertEqual((code, raw_out.getvalue()), (0, raw))

    def test_receive_denied(self):
        for cmd in ('rm -rf /', '', 'tasks; ls', 'day extra', 'day\nrm', 'DAY'):
            code, out, err = run(['receive'], self.home, b'{"version":1}', extra={'SSH_ORIGINAL_COMMAND': cmd})
            self.assertEqual((code, out, err.strip()), (1, '', 'denied'), cmd)
        code, out, err = run(['receive'], self.home, b'{"version":1}')  # unset
        self.assertEqual((code, out, err.strip()), (1, '', 'denied'))
        self.assertFalse(os.path.exists(os.path.join(self.home, 'day.json')))


class DayTest(Base):
    def write_day(self, **over):
        z = 'America/New_York'
        day = {
            'version': 1, 'generatedAt': NOW, 'zone': z, 'calendarUpdatedAt': NOW, 'failedCalendars': [],
            'events': [], 'brief': {},
        }
        day.update(over)
        os.makedirs(self.home, exist_ok=True)
        with open(os.path.join(self.home, 'day.json'), 'w') as f:
            json.dump(day, f)

    def now(self):  # 2026-12-17 10:00 New York
        return ms(2026, 12, 17, 10)

    def render(self, *args, now=None):
        code, out, err = run(['day', *args], self.home, now=now or self.now())
        self.assertEqual((code, err), (0, ''))
        return out

    def day_with(self, **over):
        n = self.now()
        base = dict(generatedAt=n, calendarUpdatedAt=n)
        base.update(over)
        self.write_day(**base)

    def test_missing(self):
        self.assertEqual(run(['day'], self.home), (0, 'no day data received yet\n', ''))

    def test_events_and_ranges(self):
        events = [
            {'title': 'Trip', 'allDay': True, 'date': '2026-12-17', 'endDate': '2026-12-19', 'start': 0, 'end': 0, 'location': None},
            {'title': 'Late', 'allDay': False, 'start': ms(2026, 12, 17, 23, 30), 'end': ms(2026, 12, 18, 0, 30), 'location': 'Bar'},
            {'title': 'Standup', 'allDay': False, 'start': ms(2026, 12, 17, 9), 'end': ms(2026, 12, 17, 9, 15), 'location': None},
        ]
        self.day_with(events=events)
        out = self.render('week')
        sections = re.split(r'\n(?=[A-Z][a-z]+day \d)', out)
        d17 = next(s for s in sections if s.startswith('Thursday 17 Dec'))
        d18 = next(s for s in sections if s.startswith('Friday 18 Dec'))
        d19 = next(s for s in sections if s.startswith('Saturday 19 Dec'))
        self.assertIn('23:30–00:30 Late @ Bar', d17)
        self.assertIn('23:30–00:30 Late @ Bar', d18)
        self.assertNotIn('Late', d19)
        self.assertIn('Trip', d17)
        self.assertIn('Trip', d18)
        self.assertNotIn('Trip', d19)
        self.assertLess(d17.index('Trip'), d17.index('Standup'))  # all-day first
        self.assertLess(d17.index('Standup'), d17.index('Late'))
        self.assertIn('nothing scheduled', d19)
        self.assertEqual(len(re.findall(r'^[A-Z][a-z]+day \d+ \w{3}$', out, re.M)), 7)

    def test_day_args(self):
        self.day_with(events=[{'title': 'E', 'allDay': True, 'date': '2026-12-18', 'endDate': '2026-12-19'}])
        self.assertNotIn('E\n', self.render())
        self.assertIn('Friday 18 Dec', self.render('tomorrow'))
        self.assertIn('all day E', self.render('2026-12-18'))
        self.assertEqual(run(['day', '12-18'], self.home)[0], 1)
        self.assertEqual(run(['day', 'a', 'b'], self.home)[0], 2)

    def test_outside_window(self):
        events = [{'title': 'Far', 'allDay': True, 'date': '2027-01-05', 'endDate': '2027-01-06'}]
        # no window fields (older file): derived from generatedAt = 2026-12-17 -> have 2026-12-16 to 2026-12-31
        self.day_with(events=events)
        self.assertIn('no calendar data for 2027-01-05 (have 2026-12-16 to 2026-12-31)', self.render('2027-01-05'))
        self.assertNotIn('nothing scheduled', self.render('2027-01-05'))
        self.assertIn('no calendar data for 2026-12-15 (have 2026-12-16 to 2026-12-31)', self.render('2026-12-15'))
        self.assertIn('nothing scheduled', self.render('2026-12-16'))
        self.assertIn('nothing scheduled', self.render('2026-12-31'))
        self.assertIn('no calendar data for 2027-01-01', self.render('2027-01-01'))
        # explicit window wins over generatedAt
        self.day_with(windowStart=ms(2026, 12, 17), windowEnd=ms(2026, 12, 19))
        self.assertIn('no calendar data for 2026-12-16 (have 2026-12-17 to 2026-12-18)', self.render('2026-12-16'))
        self.assertIn('nothing scheduled', self.render('2026-12-18'))
        self.assertIn('no calendar data for 2026-12-19', self.render('2026-12-19'))

    def test_week_partly_outside(self):
        now = ms(2026, 12, 29, 10)
        self.write_day(generatedAt=now, calendarUpdatedAt=now, windowStart=ms(2026, 12, 28), windowEnd=ms(2027, 1, 1))
        out = self.render('week', now=now)
        self.assertEqual(out.count('nothing scheduled'), 3)  # 29, 30, 31
        self.assertEqual(out.count('no calendar data for'), 4)  # Jan 1..4
        self.assertIn('no calendar data for 2027-01-01 (have 2026-12-28 to 2026-12-31)', out)

    def test_warnings(self):
        n = self.now()
        self.day_with(calendarUpdatedAt=n - 31 * 60_000, failedCalendars=['Work'])
        out = self.render()
        self.assertIn('warning: calendar data is 31 min old', out)
        self.assertIn('Work is not updating', out)
        self.assertNotIn('no update from the dashboard', out)
        self.day_with(generatedAt=n - 46 * 60_000, calendarUpdatedAt=n)
        self.assertIn('warning: no update from the dashboard for 46 min', self.render())
        self.day_with(calendarUpdatedAt=n - 29 * 60_000)
        self.assertNotIn('warning', self.render())

    def test_header_and_briefs_today_only(self):
        brief = {
            'weather': {'temp': 8, 'hi': 10, 'lo': 2, 'label': 'Cloudy', 'unit': 'C', 'rain': {'fromHour': 15, 'pct': 70}},
            'oura': {'night': {'asleepMin': 425, 'hrv': 48, 'rhr': 52}, 'fresh': True, 'hrvDelta': 3},
        }
        self.day_with(brief=brief)
        out = self.render('week')
        self.assertTrue(out.startswith('data as of 10:00 (America/New_York)\n'))
        self.assertEqual(out.count('weather:'), 1)
        self.assertIn('weather: 8C, hi 10 lo 2, Cloudy, rain from 15:00 (70%)', out)
        self.assertIn('sleep: 7h 05m, hrv 48, rhr 52', out)
        self.assertLess(out.index('weather:'), out.index('Friday 18 Dec'))
        self.assertNotIn('weather:', self.render('tomorrow'))

    def test_briefs_skipped(self):
        self.day_with(brief={'weather': None, 'oura': {'error': 'boom'}})
        out = self.render()
        self.assertNotIn('weather', out)
        self.assertNotIn('sleep', out)
        self.day_with(brief={'weather': {'error': 'x'}, 'oura': {'night': None, 'fresh': False, 'hrvDelta': None}})
        self.assertNotIn('sleep', self.render())

    def test_untrusted_text_stripped(self):
        self.day_with(events=[{'title': 'x\x1b[31mred', 'allDay': True, 'date': '2026-12-17', 'endDate': '2026-12-18'}])
        self.assertNotIn('\x1b', self.render())

    def test_bad_day_file(self):
        os.makedirs(self.home)
        with open(os.path.join(self.home, 'day.json'), 'w') as f:
            f.write('{nope')
        self.assertEqual(run(['day'], self.home)[0], 1)


if __name__ == '__main__':
    unittest.main()
