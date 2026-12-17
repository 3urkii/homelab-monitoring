// Tasks: the Air's task list (JSON written by Hermes), fetched over SSH and treated as untrusted.
// parseTasks validates and sanitises; tasksGlance/tasksBrief summarise for Today and /api/brief.
// `day` is the viewer's local 'YYYY-MM-DD' (due strings compare lexically against it); now/fetchedAt are epoch ms.
const MAX_TASKS_BYTES = 1_000_000;
const STALE_MS = 10 * 60_000;
const MAX_OPEN = 500;
const MAX_TITLE = 200;
const MAX_NOTES = 2000;
const GLANCE_LINES = 3;
const GLANCE_TITLE = 60;

// \n \r \t -> space; other C0/C1 controls removed; trimmed.
function clean(s) {
  return s.replace(/[\n\r\t]/g, ' ').replace(/[\u0000-\u001f\u007f-\u009f]/g, '').trim();
}

const isDay = (v) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v));
const isTime = (v) => typeof v === 'number' && Number.isFinite(v);

// One entry -> Task, or null when invalid (unknown fields dropped).
function sanitise(e) {
  if (!e || typeof e !== 'object' || Array.isArray(e)) return null;
  if (typeof e.id !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(e.id)) return null;
  if (typeof e.title !== 'string') return null;
  const title = clean(e.title);
  if (!title || title.length > MAX_TITLE) return null;
  let notes = null;
  if (e.notes != null) {
    if (typeof e.notes !== 'string' || e.notes.length > MAX_NOTES) return null;
    notes = clean(e.notes) || null;
  }
  if (e.due != null && !isDay(e.due)) return null;
  if (!isTime(e.createdAt)) return null;
  if (e.doneAt != null && !isTime(e.doneAt)) return null;
  return { id: e.id, title, notes, due: e.due ?? null, createdAt: e.createdAt, doneAt: e.doneAt ?? null };
}

// `now` is accepted for interface symmetry with the other builders; parsing is time-independent.
function parseTasks(text, { now } = {}) {
  let data;
  try {
    if (typeof text !== 'string' || Buffer.byteLength(text) > MAX_TASKS_BYTES) throw new Error();
    data = JSON.parse(text);
  } catch {
    throw new Error('malformed tasks');
  }
  if (!data || typeof data !== 'object' || data.version !== 1 || !Array.isArray(data.tasks)) throw new Error('malformed tasks');
  const tasks = [];
  let open = 0;
  for (const e of data.tasks) {
    const task = sanitise(e);
    if (!task) continue;
    if (task.doneAt === null) {
      if (open >= MAX_OPEN) continue;
      open++;
    }
    tasks.push(task);
  }
  return { tasks };
}

const openTasks = (tasks) => (tasks || []).filter((x) => x.doneAt === null);
const isOverdue = (x, day) => x.due !== null && x.due < day;
const isToday = (x, day) => x.due === day;
const short = (s) => (s.length > GLANCE_TITLE ? s.slice(0, GLANCE_TITLE) + '…' : s);

function tasksGlance({ tasks, fetchedAt, error }, { day, now }) {
  const all = tasks || [];
  if (!all.length) {
    if (error) return { status: 'down', lines: [[{ alert: 'tasks unavailable' }]], foot: String(error).slice(0, 80) };
    return { status: 'idle', lines: [[{ dim: 'no tasks yet' }]] };
  }
  const open = openTasks(all);
  const overdue = open.filter((x) => isOverdue(x, day));
  const today = open.filter((x) => isToday(x, day));
  const undated = open.filter((x) => x.due === null);
  const later = open.filter((x) => x.due !== null && x.due > day);
  // lines[0] mirrors the hero (Today shows hero then lines[1]); task lines follow.
  const summary = [{ strong: String(open.length) }, ' open'];
  if (overdue.length) summary.push(' · ', { alert: `${overdue.length} overdue` });
  const taskLines = [
    ...overdue.map((x) => [{ alert: short(x.title) }, { dim: ` · due ${x.due}` }]),
    ...today.map((x) => [{ strong: short(x.title) }, { dim: ' · today' }]),
    ...undated.map((x) => [short(x.title)]),
    ...later.map((x) => [short(x.title), { dim: ` · due ${x.due}` }]),
  ].slice(0, GLANCE_LINES);
  const lines = [summary, ...taskLines];
  const stale = fetchedAt == null || now - fetchedAt > STALE_MS;
  let foot;
  if (error) foot = 'fetch failed, showing last list';
  else if (stale && fetchedAt != null) foot = `not updated for ${Math.floor((now - fetchedAt) / 60_000)} min`;
  const g = { status: error || stale ? 'degraded' : 'up', hero: { value: open.length, label: 'open' }, lines };
  if (foot) g.foot = foot;
  return g;
}

// `now` is optional (defaults to the clock) so the brief can mark an old fetch as stale.
function tasksBrief({ tasks, fetchedAt }, { day, now = Date.now() }) {
  const open = openTasks(tasks);
  return {
    open: open.length,
    overdue: open.filter((x) => isOverdue(x, day)),
    dueToday: open.filter((x) => isToday(x, day)),
    fetchedAt: fetchedAt ?? null,
    stale: fetchedAt == null || now - fetchedAt > STALE_MS,
  };
}

module.exports = { parseTasks, tasksGlance, tasksBrief, MAX_TASKS_BYTES, STALE_MS };
