# Hermes: Day and Tasks Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Hermes (Linux Air, VLAN30) answers "what's my day" from data the dashboard pushes on every change, and owns a task list the dashboard fetches and shows read-only.

**Architecture:** VLAN1 → Air only, over SSH with one forced-command key. Mac exporter goes change-driven (`--watch`, EventKit change notices) → dashboard sees the new `events.json` (fs.watch) → builds `day.json` → `ssh hermes@air day`. Dashboard's tasks module runs `ssh hermes@air tasks` (cached 60 s). On the Air, one Python stdlib script is both the Hermes CLI (`assistant day|tasks …`) and the forced command (`assistant receive`). A Hermes skill tells the agent to use the CLI.

**Tech Stack:** Node ≥20 (`node --test`, `child_process.spawn`, `fs.watch`), Swift (EventKit, AppKit), Python 3 stdlib (`zoneinfo`, `fcntl`, `unittest`), OpenSSH.

**Spec:** `docs/superpowers/specs/2026-12-17-hermes-day-and-tasks-design.md`

## Global Constraints

- Air never opens a connection into VLAN1; no credential on the Air opens anything in VLAN1.
- Task text never run, interpreted, or rendered as HTML; always `esc()`/text parts/`ascii()`.
- No event titles or task text in any log (counts, timings, host, exit codes only).
- Day file: `version: 1`; events from start of yesterday to +14 days (owner zone); hidden calendars removed; no colours; brief allowlist `weather`, `oura` only.
- Receiver: stdin cap 2 MB; `day` and `tasks` only, anything else `denied` exit 1.
- Tasks: title 1–200 chars, notes ≤ 2000, ≤ 500 open, control chars stripped, id 6 chars, done kept 30 days.
- Staleness: CLI warns when `calendarUpdatedAt` > 30 min old; dashboard sends at least every 30 min; tasks glance `degraded` when last good fetch > 10 min.
- Timeouts: tasks fetch 3 s (= `GLANCE_TIMEOUT_MS`), ssh `ConnectTimeout=5`; tasks cache 60 s.
- Exporter debounce 5 s, fallback 60 min, launchd `ThrottleInterval` 30; dashboard debounce 2 s, brief timer 5 min.
- `config.hermes` absent → whole feature off, nothing spawned.
- No new npm dependencies; Python stdlib only.

## Review Focus

1. Hostile/garbage tasks output from the Air (HTML, control chars, 10k tasks, non-JSON, wrong types) → dashboard drops bad entries, never throws, never renders markup. Test in Task 1.
2. Air down or ssh hanging → Today still renders within 3 s, tasks card shows last good copy or "unavailable"; pusher retries on next trigger, no pile-up of ssh processes. Tests in Tasks 2 and 4.
3. Burst of calendar edits / renames → one push per burst; a change during a send queues exactly one more. Tests in Task 3 (dashboard) and Task 7 (exporter, by hand).
4. All-day and cross-midnight events, DST, owner zone ≠ Air zone → `assistant day` lists each event on the right day(s) in the day file's zone. Test in Task 5.
5. Concurrent CLI writes, and `receive tasks` reading while a write runs → no lost task, no half-written JSON served. Test in Task 5.

---

### Task 1: Tasks data: parse, validate, glance, brief

**Files:**
- Create: `lib/tasks.js`
- Test: `test/tasks.test.js`

**Interfaces:**
- Produces: `parseTasks(text: string, { now: number }) -> { tasks: Task[] }` where `Task = { id, title, notes: string|null, due: 'YYYY-MM-DD'|null, createdAt: number, doneAt: number|null }`; throws `Error('malformed tasks')` on non-JSON or wrong top-level shape. `tasksGlance(state: { tasks, fetchedAt, error }, { day, now }) -> Glance`. `tasksBrief(state, { day }) -> { open: number, overdue: Task[], dueToday: Task[], fetchedAt, stale: boolean }`. Constants `MAX_TASKS_BYTES = 1_000_000`, `STALE_MS = 10 * 60_000`.

- [ ] **Step 1: Write failing tests** in `test/tasks.test.js` (node:test, `assert/strict`, style of `test/brief.test.js`):
  - `parseTasks keeps valid tasks`: input `{"version":1,"tasks":[{id:'a1b2c3',title:'Buy milk',createdAt:1,due:'2026-12-17'}]}` → one task, `notes:null`, `doneAt:null`.
  - `parseTasks drops bad entries`: entries with title `''`, title 201 chars, `due:'tomorrow'`, `id:42`, notes 2001 chars are dropped; title `'a\u0007b\nc'` becomes `'ab c'` (control chars stripped, newline/tab → space).
  - `parseTasks caps count`: 600 open entries → 500 kept.
  - `parseTasks rejects`: `'<html>'`, `'[]'`, `'{"version":2,"tasks":[]}'` throw `/malformed tasks/`.
  - `tasksGlance`: 3 open (one overdue `due:'2026-12-16'`, one due `'2026-12-17'`, one undated older) on day `2026-12-17` → `hero.value === 3`, lines order overdue, due today, undated; status `up`. Empty → `status:'idle'`, `lines[0][0].dim === 'no tasks yet'`. `fetchedAt` 11 min before `now` → `status:'degraded'`, foot `'not updated for 11 min'`. `error` with no tasks → `status:'down'`.
  - `tasksBrief`: same fixture → `open:3`, `overdue` titles, `dueToday` titles; done tasks excluded from all.
- [ ] **Step 2: Run** `node --test test/tasks.test.js` → FAIL (`Cannot find module '../lib/tasks.js'`).
- [ ] **Step 3: Implement `lib/tasks.js`.** Glance parts are plain strings / `{strong}` / `{dim}` / `{alert}` only (overdue line uses `{alert}`); up to 3 task lines; titles truncated to 60 chars with `…`.
- [ ] **Step 4: Run** `node --test test/tasks.test.js` → PASS.
- [ ] **Step 5: Commit** `git add lib/tasks.js test/tasks.test.js && git commit -m "Tasks: parse and summarise the Air's task list"`

### Task 2: SSH link to the Air and config validation

**Files:**
- Create: `lib/hermes_link.js`
- Modify: `server.js` (validateConfig: add `cfg.hermes` block next to `cfg.calendar`)
- Modify: `config.example.js` (documented `hermes` block)
- Test: `test/hermes_link.test.js`

**Interfaces:**
- Produces: `validateHermesConfig(h) -> string[]` (errors). `class HermesLink({ host, user, keyPath, knownHostsPath }, { spawnImpl = child_process.spawn, timeoutMs = 3000 })` with `sendDay(json: string) -> Promise<void>` and `fetchTasks() -> Promise<string>`. Both reject with `Error('ssh exit N')` / `Error('timed out')` / `Error('output too large')`.
- Config shape: `hermes: { host, user: 'hermes', keyPath, knownHostsPath, cfAccessEmails?: [], pushMinutes?: 5 }`.

- [ ] **Step 1: Write failing tests** with a fake `spawnImpl` returning an EventEmitter child (stdin/stdout/stderr streams):
  - `args`: spawned `ssh` with exactly `['-i', keyPath, '-o', 'BatchMode=yes', '-o', 'IdentitiesOnly=yes', '-o', 'ConnectTimeout=5', '-o', 'StrictHostKeyChecking=yes', '-o', `UserKnownHostsFile=${knownHostsPath}`, `${user}@${host}`, 'day']` for `sendDay`, last arg `'tasks'` for `fetchTasks`.
  - `sendDay` writes the JSON to stdin and resolves on exit 0; rejects `/ssh exit 255/` on exit 255.
  - `fetchTasks` resolves stdout text; rejects `/output too large/` past 1 MB and kills the child.
  - `timeout`: child never exits → rejects `/timed out/` after `timeoutMs` (use 50 ms) and `kill('SIGKILL')` was called.
  - `validateHermesConfig`: `{}` → errors for host, user, keyPath, knownHostsPath; valid object → `[]`; `pushMinutes: 0` → error; `cfAccessEmails: ['x']` → error.
- [ ] **Step 2: Run** `node --test test/hermes_link.test.js` → FAIL.
- [ ] **Step 3: Implement `lib/hermes_link.js`**, wire `validateHermesConfig` into `server.js` `validateConfig`, add commented `hermes` block to `config.example.js` (paths suggested `/etc/homelab-dashboard/hermes/id_ed25519` and `.../known_hosts`; the service runs with `ProtectHome=true`, so not under a home dir).
- [ ] **Step 4: Run** `node --test` → all PASS.
- [ ] **Step 5: Commit** `git commit -m "Hermes: SSH link to the Air and config"`

### Task 3: Build and push the day

**Files:**
- Create: `lib/hermes_day.js`
- Modify: `lib/modules/calendar.js` (setup: publish `ctx.services.calendar`)
- Modify: `server.js` (`services: {}` in the setupModules ctx; after setup, `startDaySync(...)` when `config.hermes`)
- Test: `test/hermes_day.test.js`

**Interfaces:**
- Consumes: `HermesLink.sendDay` (Task 2); calendar store + `withoutHidden`.
- Produces:
  - `ctx.services.calendar = { zone, exportPath: string|null, events(fromMs, toMs) -> Promise<{ events, failed }> }` (hidden calendars already removed).
  - `buildDay({ events, failed }, { zone, briefs: { weather?, oura? }, calendarUpdatedAt: number|null, now }) -> { version: 1, generatedAt, zone, calendarUpdatedAt, failedCalendars: string[], events: DayEvent[], brief }` where `DayEvent` has exactly `title, location, url, allDay, start, end, date, endDate, busy, calendar`.
  - `dayKey(day) -> string` (stable JSON without `generatedAt`).
  - `class DaySync({ collect: () => Promise<Day>, send: (json) => Promise<void>, now, debounceMs = 2000, heartbeatMs = 30 * 60_000, log })` with `trigger()`, `tick()` (send if key changed or heartbeat due), `stop()`.
  - `startDaySync({ config, instances, services, link }) -> DaySync`: watches `dirname(exportPath)` for `events.json`, timer every `pushMinutes` calls `tick()`, `trigger()` once at start.

- [ ] **Step 1: Write failing tests:**
  - `buildDay` strips `color`, `uid` and any unknown field; keeps `busy`; `failedCalendars` copied; `brief` contains only `weather`/`oura` keys even if `monitoring`/`tasks` are passed.
  - `dayKey` equal for two builds differing only in `generatedAt`; differs when an event title changes.
  - `DaySync` with fake timers (`test.mock.timers`): 5 `trigger()` calls within 1 s → one `send` after 2 s. `send` pending + `trigger()` → exactly one more `send` after it resolves. `tick()` with unchanged key → no send; after `heartbeatMs` → send. `send` rejects → logged via `log` (message has no event title), next `trigger()` sends again.
  - `calendar services`: calendar module setup with a hidden calendar → `services.calendar.events()` omits its events.
- [ ] **Step 2: Run** `node --test test/hermes_day.test.js` → FAIL.
- [ ] **Step 3: Implement.** `collect` in `startDaySync`: owner day via `localDay()` in `services.calendar.zone`; range = `cal.startOfDayMs(d - 1)` to `cal.startOfDayMs(d + 15)`; briefs from `instances` `weather`/`oura` `brief({ query: { day }, get: () => undefined })` with 3 s timeout each, failures → `{ error }`; `calendarUpdatedAt` = `fs.promises.stat(exportPath).mtimeMs` or null. `fs.watch` errors are logged once and fall back to the timer.
- [ ] **Step 4: Run** `node --test` → PASS.
- [ ] **Step 5: Commit** `git commit -m "Hermes: build the day and push it to the Air on change"`

### Task 4: Tasks module, G2 page, dev mock

**Files:**
- Create: `lib/modules/tasks.js`
- Modify: `lib/modules/index.js` (add `require('./tasks.js')` after calendar, area `me`)
- Modify: `lib/g2_brief.js` (`tasksPages(t)` appended after the agenda)
- Modify: `dev.js` (mock tasks module: 3 tasks incl. one with `<b>x</b>` title)
- Test: `test/tasks.test.js` (module), `test/g2_brief.test.js` (page)

**Interfaces:**
- Consumes: `parseTasks`, `tasksGlance`, `tasksBrief` (Task 1); `HermesLink.fetchTasks` (Task 2).
- Produces: module `{ id: 'tasks', title: 'tasks', area: 'me', enabled: (c) => !!c.hermes }`; setup returns `{ access: config.hermes.cfAccessEmails || [], glance, brief }`, no nav. Exposes `TasksSource({ link, now, ttlMs = 60_000 })` with `get() -> Promise<{ tasks, fetchedAt, error }>`. `buildG2BriefPages` adds a `Tasks` page when `modules.tasks` has overdue or dueToday items: `columns ['TASK', 'DUE']`, rows overdue first (`DUE` = `late`) then due today (`today`), titles `ascii()` + `trunc`.

- [ ] **Step 1: Write failing tests:**
  - `TasksSource`: second `get()` within 60 s doesn't call `fetchTasks`; fetch rejects after a good one → returns last tasks with `error` set and original `fetchedAt`; never-succeeded + reject → `{ tasks: [], error }`. Concurrent `get()` calls share one in-flight fetch.
  - Glance via registry: with `fetchTasks` never resolving, `buildToday` returns within 3.2 s and the tasks card is `status:'down'` (existing `runGlance` timeout).
  - G2: `modules.tasks = { overdue:[{title:'Café <b>'}], dueToday:[{title:'Call mum'}] }` → last page title `Tasks`, rows `[['Cafe <b>','late'],['Call mum','today']]`; no tasks due → no `Tasks` page.
- [ ] **Step 2: Run** `node --test test/tasks.test.js test/g2_brief.test.js` → FAIL.
- [ ] **Step 3: Implement**, add dev mock; check `public/today.js` renders glance parts through `esc()` (it does for strings in `cardInner`; confirm, don't change).
- [ ] **Step 4: Run** `node --test` → PASS; `npm run dev`, open Today, confirm the tasks card shows `<b>x</b>` as literal text (screenshot).
- [ ] **Step 5: Commit** `git commit -m "Tasks: Today card and G2 page from the Air's list"`

### Task 5: Air CLI and receiver

**Files:**
- Create: `hermes/assistant/assistant.py` (executable, `#!/usr/bin/env python3`)
- Test: `hermes/assistant/test_assistant.py` (`unittest`)

**Interfaces:**
- Home: `ASSISTANT_HOME` env, default `~/assistant`; files `day.json`, `tasks.json`, `.lock`.
- CLI: `assistant day [today|tomorrow|week|YYYY-MM-DD]`; `assistant tasks list [--all]`; `tasks add TITLE [--due YYYY-MM-DD] [--notes TEXT]`; `tasks done|undo|remove ID`; `tasks edit ID [--title T] [--due D|--no-due] [--notes N]`; `assistant receive` (reads `SSH_ORIGINAL_COMMAND`).
- Exit codes: 0 ok, 1 denied/invalid, 2 usage.

- [ ] **Step 1: Write failing tests** (temp `ASSISTANT_HOME`, call `main(argv, env, stdin, stdout)`):
  - `test_add_list_done`: add → id matches `^[a-z0-9]{6}$`; list shows it; done → hidden from list, in `--all`; undo restores.
  - `test_limits`: title `''`/201 chars → exit 1; 501st open add → exit 1; `'a\x07b'` stored as `'ab'`.
  - `test_prune`: done task with `doneAt` 31 days ago removed on next write; 29 days kept.
  - `test_concurrent_adds`: 20 processes (`multiprocessing`) each add one task → 20 tasks in file, valid JSON.
  - `test_receive_day`: `SSH_ORIGINAL_COMMAND=day`, stdin valid `{"version":1,...}` → file written; stdin 2 MB + 1 byte → exit 1, old file unchanged; `{"version":2}` → exit 1.
  - `test_receive_tasks`: no file → prints `{"version": 1, "tasks": []}`; with tasks → prints file content.
  - `test_receive_denied`: `rm -rf /`, empty, `tasks; ls` → stdout empty, stderr `denied`, exit 1.
  - `test_day_render`: day file zone `America/New_York`, all-day `date 2026-12-17 endDate 2026-12-19` appears on 17th and 18th not 19th; timed event 23:30–00:30 local appears on 17th with `23:30–00:30`; `calendarUpdatedAt` 31 min old → output contains `warning: calendar data is 31 min old`; `failedCalendars ['Work']` → `Work is not updating`.
  - `test_day_missing`: no day.json → exit 0, prints `no day data received yet`.
- [ ] **Step 2: Run** `python3 -m unittest hermes/assistant/test_assistant.py` → FAIL.
- [ ] **Step 3: Implement.** Writes: `fcntl.flock(LOCK_EX)` on `.lock`, temp in same dir + `os.replace`; `receive tasks` reads without lock (rename is atomic). Files 600, dir 700. `day` output: header `data as of HH:MM (zone)`, then per day `Weekday D Mon`, all-day first, then `HH:MM–HH:MM title @ location`; brief lines for weather/sleep only for today.
- [ ] **Step 4: Run** tests → PASS.
- [ ] **Step 5: Commit** `git commit -m "Hermes: assistant CLI and SSH receiver for the Air"`

### Task 6: Hermes skill and Air setup docs

**Files:**
- Create: `hermes/skills/assistant/SKILL.md`
- Create: `hermes/README.md`

- [ ] **Step 1: Check Hermes docs** (`https://hermes-agent.nousresearch.com/docs`, skills + plugins pages) for SKILL.md frontmatter and the skills directory; record the doc URL in README. If skills can't run shell commands with the local terminal backend, stop and report (fallback: plugin with `ctx.register_tool`, separate task).
- [ ] **Step 2: Write SKILL.md:** when to use `assistant day` (schedule, availability, today/tomorrow/week, "am I free"), `assistant tasks` (to-dos, remember to, done); always run the CLI, never read/edit JSON files; repeat warning lines to the user; confirm before `remove`; task ids are for the agent, show titles to the user.
- [ ] **Step 3: Write README (dense, house style of `mac/README.md`):** install (`install -d -m 700 /home/hermes/assistant/bin`, copy `assistant.py` → `bin/assistant`), `authorized_keys` line with `command="/home/hermes/assistant/bin/assistant receive"`, `restrict`, `from=`; sshd `PasswordAuthentication no`, `AllowUsers hermes@<dashboard ip>` + admin; host firewall 22 from dashboard + admin only; UniFi rule Internal → Agents tcp/22 from dashboard host; LXC key/known_hosts in `/etc/homelab-dashboard/hermes/` (600, `dashboard`), `ssh-keyscan` the Air once; checks: from LXC `ssh … tasks` returns JSON, `ssh … ls` → `denied`; from the Air rerun the isolation tests; Never: Air keys into VLAN1, task text in logs.
- [ ] **Step 4: Verify** skill is picked up: on the Air `hermes` lists the skill (command per docs); ask Hermes "what's on my calendar today" and "add a task: test" via the web UI, check `assistant tasks list`.
- [ ] **Step 5: Commit** `git commit -m "Hermes: skill and Air setup docs"`

### Task 7: Exporter change-driven (`--watch`)

**Files:**
- Modify: `mac/calendar-export/Sources/calendar-export/main.swift`
- Modify: `mac/launchd/wtf.burkii.calendar-push.plist`
- Modify: `mac/README.md` (Calendar pipeline section)

**Interfaces:**
- `--watch`: incompatible with `--stdout` and `--list-calendars` (exit 64). Requires `--out`.
- Refactor top-level export into `func exportOnce() -> (data: Data, key: Data)?` (re-reads config and calendars each run; `key` = encoding with `generatedAt` 0) and `func runThen() -> Int32` (`posix_spawnp` + `waitpid`, env `CALENDAR_EXPORT_FILE`). Without `--watch`, behaviour unchanged (still `execvp`).

- [ ] **Step 1: Implement** watch loop: export + `runThen()` once; observe `.EKEventStoreChanged` (object: store) and `NSWorkspace.shared.notificationCenter` `didWakeNotification`; each schedules a 5 s debounced run on the main queue; a 60 min `Timer` schedules one too; while a run is busy, further requests set one pending flag. Skip `runThen()` when `key` equals the last successfully pushed key. Keep alive with `dispatchMain()`/`RunLoop.main.run()`. Log lines: timestamp, event count, `pushed`/`unchanged`/`push failed (exit N)`.
- [ ] **Step 2: Build** `cd mac/calendar-export && swift build -c release` → no errors; `--help` lists `--watch`.
- [ ] **Step 3: Verify by hand:** install, re-grant (`--list-calendars`), run `~/.calendar-export/calendar-export --watch --out ~/.calendar-export/events.json --then /bin/zsh ~/.calendar-export/push.sh` in a terminal; edit an event in Calendar.app → one `pushed` line within ~10 s; edit 3 events quickly → one or two runs, not three-plus; no edit for a minute → no runs; `--watch --stdout` → exit 64.
- [ ] **Step 4: plist:** add `--watch` to `ProgramArguments`, remove `StartInterval`, add `KeepAlive` true and `ThrottleInterval` 30; README: watch mode, reload commands, the 60 min fallback, sleeping Mac = no updates.
- [ ] **Step 5: Commit** `git commit -m "Calendar export: push on change instead of every 10 minutes"`

### Task 8: Deploy and end-to-end check

- [ ] **Step 1:** Full `node --test` and `python3 -m unittest hermes/assistant/test_assistant.py` → all PASS.
- [ ] **Step 2:** Air setup per `hermes/README.md` (owner runs privileged steps); UniFi rule added.
- [ ] **Step 3:** Prod deploy per memory `deploy.md` (pull, `npm ci --omit=dev` as `dashboard`, restart); `config.js` `hermes` block; logs show `[hermes] sent day` with counts only.
- [ ] **Step 4:** Reload Mac launchd agent. Edit a calendar event → within ~15 s `assistant day` on the Air shows it. Add a task via Signal → Today card shows it within 60 s; G2 brief shows a due-today task.
- [ ] **Step 5:** From the Air rerun isolation tests (dashboard:3000, VLAN1 hosts, VLAN20, gateway admin) → all time out.
