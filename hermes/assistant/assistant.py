#!/usr/bin/env python3
"""Hermes assistant CLI on the Air. Python 3.9+ stdlib only.

Home: $ASSISTANT_HOME (default ~/assistant) with day.json (pushed by the dashboard), tasks.json, .lock.
`receive` is the sshd forced command: it trusts only SSH_ORIGINAL_COMMAND ('day' | 'tasks') and executes nothing.
Every CLI argument may be untrusted chat text: validated, control chars stripped, never evaluated.
Exit codes: 0 ok, 1 denied/invalid, 2 usage. Event titles and task text are never logged.
"""
import fcntl
import json
import os
import re
import secrets
import sys
import time
from datetime import date, datetime, timedelta
from zoneinfo import ZoneInfo

MAX_DAY_BYTES = 2 * 1024 * 1024
MAX_OPEN = 500
MAX_TITLE = 200
MAX_NOTES = 2000
PRUNE_MS = 30 * 86_400_000
MAX_DONE = 200
MAX_FILE_BYTES = 900_000  # headroom under the dashboard's 1,000,000-byte parse limit
CAL_STALE_MIN = 30
PUSH_STALE_MIN = 45
ID_ALPHABET = 'abcdefghijklmnopqrstuvwxyz0123456789'
DAY_RE = re.compile(r'^\d{4}-\d{2}-\d{2}$')
WEEKDAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday']
MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
USAGE = (
    'usage: assistant day [today|tomorrow|week|YYYY-MM-DD]\n'
    '       assistant tasks list [--all]\n'
    '       assistant tasks add TITLE [--due YYYY-MM-DD] [--notes TEXT]\n'
    '       assistant tasks done|undo|remove ID\n'
    '       assistant tasks edit ID [--title T] [--due D | --no-due] [--notes N]\n'
    '       assistant receive'
)


class Usage(Exception):
    pass


class Invalid(Exception):
    pass


def now_ms(env):
    v = env.get('ASSISTANT_NOW_MS')
    return int(v) if v else int(time.time() * 1000)


def home_dir(env):
    return env.get('ASSISTANT_HOME') or os.path.join(os.path.expanduser('~'), 'assistant')


def clean(s):
    """\\n \\r \\t -> space; other C0/C1 controls removed; trimmed (same rule as lib/tasks.js)."""
    s = re.sub(r'[\n\r\t]', ' ', s)
    return re.sub(r'[\x00-\x1f\x7f-\x9f]', '', s).strip()


def utf16_len(s):
    return len(s.encode('utf-16-le')) // 2  # JS string length, which the dashboard checks


def text_arg(s, label, limit, required):
    try:
        s.encode('utf-8')
    except UnicodeEncodeError:
        raise Invalid(f'{label} is not valid text')
    s = clean(s)
    if required and not s:
        raise Invalid(f'{label} must not be empty')
    if utf16_len(s) > limit:
        raise Invalid(f'{label} too long (max {limit})')
    return s


def day_arg(s):
    if not DAY_RE.match(s):
        raise Invalid('date must be YYYY-MM-DD')
    try:
        date.fromisoformat(s)
    except ValueError:
        raise Invalid('date must be YYYY-MM-DD')
    return s


def out_text(s):
    return clean(str(s))


def read_bytes(stream, limit):
    data = stream.read(limit)
    return data.encode('utf-8', 'surrogateescape') if isinstance(data, str) else data


def ensure_home(home):
    os.makedirs(home, mode=0o700, exist_ok=True)
    try:
        os.chmod(home, 0o700)
    except OSError:
        pass


def atomic_write(path, data):
    tmp = f'{path}.{secrets.token_hex(4)}.tmp'
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    try:
        with os.fdopen(fd, 'wb') as f:
            f.write(data)
            f.flush()
            os.fsync(f.fileno())
        os.replace(tmp, path)
    except BaseException:
        try:
            os.unlink(tmp)
        except OSError:
            pass
        raise


class Locked:
    """Exclusive flock on home/.lock for read-modify-write."""

    def __init__(self, home):
        ensure_home(home)
        self.fd = os.open(os.path.join(home, '.lock'), os.O_CREAT | os.O_RDWR, 0o600)

    def __enter__(self):
        fcntl.flock(self.fd, fcntl.LOCK_EX)
        return self

    def __exit__(self, *exc):
        os.close(self.fd)  # closing releases the lock


# tasks.json

def load_tasks(home):
    path = os.path.join(home, 'tasks.json')
    try:
        with open(path, 'rb') as f:
            data = json.loads(f.read().decode('utf-8'))
    except FileNotFoundError:
        return []
    except (OSError, ValueError):
        raise Invalid('tasks.json is unreadable')
    if not isinstance(data, dict) or not isinstance(data.get('tasks'), list):
        raise Invalid('tasks.json is unreadable')
    return [t for t in data['tasks'] if isinstance(t, dict) and isinstance(t.get('id'), str)]


def save_tasks(home, tasks, now):
    tasks = [t for t in tasks if not (isinstance(t.get('doneAt'), (int, float)) and now - t['doneAt'] > PRUNE_MS)]
    done = sorted((t for t in tasks if not is_open(t)), key=lambda t: t.get('doneAt') or 0, reverse=True)
    drop = {id(t) for t in done[MAX_DONE:]}  # keep the newest MAX_DONE done tasks
    tasks = [t for t in tasks if id(t) not in drop]
    body = json.dumps({'version': 1, 'tasks': tasks}, ensure_ascii=False, separators=(',', ':')).encode('utf-8')
    if len(body) > MAX_FILE_BYTES:
        raise Invalid('task list is full')  # before any write: file unchanged
    atomic_write(os.path.join(home, 'tasks.json'), body + b'\n')


def is_open(t):
    return t.get('doneAt') is None


def new_id(tasks):
    taken = {t['id'] for t in tasks}
    while True:
        i = ''.join(secrets.choice(ID_ALPHABET) for _ in range(6))
        if i not in taken:
            return i


def find(tasks, tid):
    for t in tasks:
        if t['id'] == tid:
            return t
    raise Invalid(f'no task {out_text(tid)[:40]}')


def parse_opts(args, valued, flags):
    """-> (positionals, {opt: value|True}). Option values are taken verbatim (may start with --); '--' ends options."""
    pos, opts, i = [], {}, 0
    while i < len(args):
        a = args[i]
        if a == '--':
            pos.extend(args[i + 1:])
            break
        if a in valued:
            if i + 1 >= len(args):
                raise Usage(f'{a} needs a value')
            opts[a] = args[i + 1]
            i += 2
            continue
        if a in flags:
            opts[a] = True
        elif a.startswith('--'):
            raise Usage(f'unknown option {out_text(a)[:40]}')
        else:
            pos.append(a)
        i += 1
    return pos, opts


def print_task(out, t):
    due = f"  due {out_text(t['due'])}" if t.get('due') else ''
    done = '  [done]' if not is_open(t) else ''
    out.write(f"{out_text(t['id'])}{due}{done}  {out_text(t.get('title', ''))}\n")
    if t.get('notes'):
        out.write(f"    {out_text(t['notes'])}\n")


def cmd_tasks(args, env, out):
    if not args:
        raise Usage('tasks needs a subcommand')
    sub, rest = args[0], args[1:]
    home, now = home_dir(env), now_ms(env)
    if sub == 'list':
        _, o = parse_opts(rest, set(), {'--all'})
        tasks = [t for t in load_tasks(home) if o.get('--all') or is_open(t)]
        tasks.sort(key=lambda t: (t.get('due') is None, t.get('due') or '', t.get('createdAt') or 0))
        if not tasks:
            out.write('no tasks\n')
        for t in tasks:
            print_task(out, t)
        return 0
    if sub == 'add':
        pos, o = parse_opts(rest, {'--due', '--notes'}, set())
        if len(pos) != 1:
            raise Usage('add takes exactly one TITLE')
        title = text_arg(pos[0], 'title', MAX_TITLE, True)
        notes = text_arg(o['--notes'], 'notes', MAX_NOTES, False) if '--notes' in o else ''
        due = day_arg(o['--due']) if '--due' in o else None
        with Locked(home):
            tasks = load_tasks(home)
            if sum(1 for t in tasks if is_open(t)) >= MAX_OPEN:
                raise Invalid(f'too many open tasks (max {MAX_OPEN})')
            t = {'id': new_id(tasks), 'title': title}
            if notes:
                t['notes'] = notes
            if due:
                t['due'] = due
            t['createdAt'] = now
            tasks.append(t)
            save_tasks(home, tasks, now)
        out.write(t['id'] + '\n')
        return 0
    if sub in ('done', 'undo', 'remove'):
        if len(rest) != 1:
            raise Usage(f'{sub} takes exactly one ID')
        with Locked(home):
            tasks = load_tasks(home)
            t = find(tasks, rest[0])
            if sub == 'done':
                if is_open(t):
                    t['doneAt'] = now
            elif sub == 'undo':
                if not is_open(t):
                    if sum(1 for x in tasks if is_open(x)) >= MAX_OPEN:
                        raise Invalid(f'too many open tasks (max {MAX_OPEN})')
                    del t['doneAt']
            else:
                tasks.remove(t)
            save_tasks(home, tasks, now)
        return 0
    if sub == 'edit':
        pos, o = parse_opts(rest, {'--title', '--due', '--notes'}, {'--no-due'})
        if len(pos) != 1:
            raise Usage('edit takes exactly one ID')
        if not any(k in o for k in ('--title', '--due', '--no-due', '--notes')):
            raise Usage('edit needs at least one change')
        if '--due' in o and '--no-due' in o:
            raise Usage('--due and --no-due are exclusive')
        title = text_arg(o['--title'], 'title', MAX_TITLE, True) if '--title' in o else None
        notes = text_arg(o['--notes'], 'notes', MAX_NOTES, False) if '--notes' in o else None
        due = day_arg(o['--due']) if '--due' in o else None
        with Locked(home):
            tasks = load_tasks(home)
            t = find(tasks, pos[0])
            if title is not None:
                t['title'] = title
            if notes is not None:
                if notes:
                    t['notes'] = notes
                else:
                    t.pop('notes', None)
            if due:
                t['due'] = due
            if '--no-due' in o:
                t.pop('due', None)
            save_tasks(home, tasks, now)
        return 0
    raise Usage(f'unknown tasks subcommand {out_text(sub)[:40]}')


# day rendering

def fmt_hm(ms, tz):
    return datetime.fromtimestamp(ms / 1000, tz).strftime('%H:%M')


def day_bounds(d, tz):
    start = datetime(d.year, d.month, d.day, tzinfo=tz)
    nxt = d + timedelta(days=1)
    end = datetime(nxt.year, nxt.month, nxt.day, tzinfo=tz)
    return int(start.timestamp() * 1000), int(end.timestamp() * 1000)


def events_on(events, d, tz):
    iso = d.isoformat()
    lo, hi = day_bounds(d, tz)
    allday, timed = [], []
    for e in events:
        if not isinstance(e, dict):
            continue
        if e.get('allDay'):
            s = e.get('date')
            end = e.get('endDate') or s
            if isinstance(s, str) and isinstance(end, str) and (s <= iso < end or (end <= s and s == iso)):
                allday.append(e)
        else:
            s, en = e.get('start'), e.get('end')
            if not isinstance(s, (int, float)) or not isinstance(en, (int, float)):
                continue
            if (s < hi and en > lo) or (s == en and lo <= s < hi):
                timed.append(e)
    timed.sort(key=lambda e: (e['start'], e['end']))
    return allday, timed


def event_line(e, tz, timed):
    loc = f" @ {out_text(e['location'])}" if e.get('location') else ''
    title = out_text(e.get('title') or '(no title)')
    if timed:
        return f"{fmt_hm(e['start'], tz)}–{fmt_hm(e['end'], tz)} {title}{loc}"
    return f'all day {title}{loc}'


def usable(b):
    return isinstance(b, dict) and not b.get('error')


def num(v):
    return isinstance(v, (int, float)) and not isinstance(v, bool)


def weather_line(w):
    u = w.get('unit') if w.get('unit') in ('C', 'F') else 'C'
    parts = []
    if num(w.get('temp')):
        parts.append(f"{w['temp']}{u}")
    if num(w.get('hi')) and num(w.get('lo')):
        parts.append(f"hi {w['hi']} lo {w['lo']}")
    if w.get('label'):
        parts.append(out_text(w['label']))
    r = w.get('rain')
    if isinstance(r, dict) and num(r.get('fromHour')):
        pct = f" ({r['pct']}%)" if num(r.get('pct')) else ''
        parts.append(f"rain from {int(r['fromHour']):02d}:00{pct}")
    if w.get('stale'):
        parts.append('stale')
    return 'weather: ' + ', '.join(parts) if parts else None


def sleep_line(o):
    n = o.get('night')
    if not isinstance(n, dict):
        return None
    parts = []
    if num(n.get('asleepMin')):
        m = int(n['asleepMin'])
        parts.append(f'{m // 60}h {m % 60:02d}m')
    if num(n.get('hrv')):
        parts.append(f"hrv {n['hrv']}")
    if num(n.get('rhr')):
        parts.append(f"rhr {n['rhr']}")
    if not parts:
        return None
    label = 'sleep' if o.get('fresh') is not False else f"sleep ({out_text(n.get('ymd', 'older'))})"
    return f'{label}: ' + ', '.join(parts)


def cmd_day(args, env, out):
    if len(args) > 1:
        raise Usage('day takes at most one argument')
    which = args[0] if args else 'today'
    if which not in ('today', 'tomorrow', 'week'):
        day_arg(which)
    home, now = home_dir(env), now_ms(env)
    try:
        with open(os.path.join(home, 'day.json'), 'rb') as f:
            day = json.loads(f.read().decode('utf-8'))
    except FileNotFoundError:
        out.write('no day data received yet\n')
        return 0
    except (OSError, ValueError):
        raise Invalid('day.json is unreadable')
    if not isinstance(day, dict):
        raise Invalid('day.json is unreadable')
    try:
        tz = ZoneInfo(day.get('zone'))
    except Exception:
        raise Invalid('day.json has an invalid zone')
    today = datetime.fromtimestamp(now / 1000, tz).date()
    if which == 'today':
        days = [today]
    elif which == 'tomorrow':
        days = [today + timedelta(days=1)]
    elif which == 'week':
        days = [today + timedelta(days=i) for i in range(7)]
    else:
        days = [date.fromisoformat(which)]

    gen = day.get('generatedAt')
    out.write(f"data as of {fmt_hm(gen, tz) if num(gen) else '?'} ({out_text(day['zone'])})\n")
    cu = day.get('calendarUpdatedAt')
    if num(cu) and now - cu > CAL_STALE_MIN * 60_000:
        out.write(f'warning: calendar data is {int((now - cu) // 60_000)} min old\n')
    if num(gen) and now - gen > PUSH_STALE_MIN * 60_000:
        out.write(f'warning: no update from the dashboard for {int((now - gen) // 60_000)} min\n')
    failed = day.get('failedCalendars')
    for name in failed if isinstance(failed, list) else []:
        out.write(f'warning: {out_text(name)} is not updating\n')

    # [lo, hi) the dashboard queried; older files lack it: yesterday .. today+14 around generatedAt
    ws, we = day.get('windowStart'), day.get('windowEnd')
    if not (num(ws) and num(we)) and num(gen):
        g = datetime.fromtimestamp(gen / 1000, tz).date()
        ws, we = day_bounds(g - timedelta(days=1), tz)[0], day_bounds(g + timedelta(days=14), tz)[1]
    have = None
    if num(ws) and num(we):
        have = (datetime.fromtimestamp(ws / 1000, tz).date(), datetime.fromtimestamp((we - 1) / 1000, tz).date())

    events = day.get('events') if isinstance(day.get('events'), list) else []
    brief = day.get('brief') if isinstance(day.get('brief'), dict) else {}
    for d in days:
        out.write(f'\n{WEEKDAYS[d.weekday()]} {d.day} {MONTHS[d.month - 1]}\n')
        if have and (day_bounds(d, tz)[0] < ws or day_bounds(d, tz)[1] > we):
            out.write(f'  no calendar data for {d.isoformat()} (have {have[0].isoformat()} to {have[1].isoformat()})\n')
            continue
        if d == today:
            lines = []
            if usable(brief.get('weather')):
                lines.append(weather_line(brief['weather']))
            if usable(brief.get('oura')):
                lines.append(sleep_line(brief['oura']))
            for ln in lines:
                if ln:
                    out.write(f'  {ln}\n')
        allday, timed = events_on(events, d, tz)
        for e in allday:
            out.write(f'  {event_line(e, tz, False)}\n')
        for e in timed:
            out.write(f'  {event_line(e, tz, True)}\n')
        if not allday and not timed:
            out.write('  nothing scheduled\n')
    return 0


# receive (forced command)

def cmd_receive(env, stdin, out, err):
    cmd = (env.get('SSH_ORIGINAL_COMMAND') or '').strip()
    home = home_dir(env)
    if cmd == 'tasks':
        try:
            with open(os.path.join(home, 'tasks.json'), 'rb') as f:  # rename is atomic: no lock needed
                data = f.read()
        except FileNotFoundError:
            data = json.dumps({'version': 1, 'tasks': []}).encode()
        except OSError:
            err.write('unreadable\n')
            return 1
        buf = getattr(out, 'buffer', None)  # raw bytes: a non-UTF-8 locale must not break the reply
        if buf is not None:
            out.flush()
            buf.write(data)
            buf.flush()
        else:
            out.write(data.decode('utf-8', 'replace'))
        return 0
    if cmd == 'day':
        raw = read_bytes(stdin, MAX_DAY_BYTES + 1)
        if len(raw) > MAX_DAY_BYTES:
            err.write('too large\n')
            return 1
        try:
            doc = json.loads(raw.decode('utf-8'))
        except ValueError:
            err.write('malformed day\n')
            return 1
        if not isinstance(doc, dict) or doc.get('version') != 1:
            err.write('unsupported day version\n')
            return 1
        with Locked(home):
            atomic_write(os.path.join(home, 'day.json'), raw)
        return 0
    err.write('denied\n')
    return 1


def main(argv, env=None, stdin=None, stdout=None, stderr=None):
    env = os.environ if env is None else env
    stdin = stdin if stdin is not None else getattr(sys.stdin, 'buffer', sys.stdin)
    out = stdout if stdout is not None else sys.stdout
    err = stderr if stderr is not None else sys.stderr
    try:
        if not argv:
            raise Usage('missing command')
        cmd, rest = argv[0], argv[1:]
        if cmd == 'receive':
            if rest:
                raise Usage('receive takes no arguments')
            return cmd_receive(env, stdin, out, err)
        if cmd == 'day':
            return cmd_day(rest, env, out)
        if cmd == 'tasks':
            return cmd_tasks(rest, env, out)
        raise Usage(f'unknown command {out_text(cmd)[:40]}')
    except Usage as e:
        err.write(f'{e}\n{USAGE}\n')
        return 2
    except Invalid as e:
        err.write(f'{e}\n')
        return 1
    except OSError as e:
        err.write(f'error: {e.strerror or "i/o failure"}\n')
        return 1


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
