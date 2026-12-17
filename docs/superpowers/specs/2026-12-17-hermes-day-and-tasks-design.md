# Hermes: your day and a task list

## Why

Hermes (Nous Research Hermes Agent) is meant to become a self-contained personal assistant, reached over Signal, the G2 glasses (OcuClaw) and its web UI. First step: it can answer "what's my day" from the same data the dashboard has, and it keeps a list of outstanding tasks. Calendar access without an iCloud app-specific password or Outlook `.ics` links (employer restriction); the Mac EventKit exporter already solves that for the dashboard.

## Network constraints

- Dashboard LXC: VLAN1, trusted, Internal zone, no public access.
- Hermes: its own MacBook Air ("the Air") running Linux, Hermes under a dedicated `hermes` user, alone in VLAN30, custom UniFi zone "Agents". Internet only; isolation tested 2026-12-17 (no reach to VLAN1, VLAN20 DMZ, IoT, gateway admin; not on Tailscale; IPv6 and mDNS checked).
- Hermes takes untrusted input (anyone who can message it on Signal, web pages, documents), so treat it as steerable.
- Rule: VLAN1 → Air only. The Air never opens a connection into VLAN1.

## Goals

- Ask Hermes about today, tomorrow, the week ahead; it answers from current calendar + brief data.
- Calendar changes reach Hermes within seconds of the Mac's Calendar app seeing them (no 10-minute poll).
- Hermes owns a task list: add, list, complete, edit, remove, optional due date and notes.
- Dashboard shows open tasks on Today and in the G2 brief/widget, read-only.
- Hermes knows how old its data is and says so when it's stale.

## Non-goals

- Hermes creating or changing calendar events (calendar stays read-only).
- Completing or editing tasks from the dashboard.
- Any other Hermes capability (lights, reminders, email). Each later gets its own narrow interface.
- Notes, attendees, organiser, alarms of events (the exporter never exports them).

## Anti-goals (failure even if it works)

- Any path for the Air to start a connection into VLAN1, or any credential on the Air that opens something in VLAN1.
- Task text from the Air run, interpreted, or rendered as HTML anywhere on the dashboard.
- Event titles or task text in logs.
- The Air signed into iCloud or the work Exchange account.

## Approaches

- Picked: VLAN1 sends, the Air receives. The dashboard pushes a "day" file to the Air on every change; Hermes keeps tasks on the Air; the dashboard pulls tasks from the Air. One firewall allow: dashboard host → Air tcp/22.
- Rejected: Hermes reads the dashboard API through a pinhole. Always current, but opens VLAN30 → VLAN1, which the Agents zone exists to prevent.
- Rejected: exporter on the Air with iCloud and Exchange signed in. Puts the owner's accounts on the machine strangers can message; the employer may forbid it.
- Rejected: Microsoft Graph for Outlook (needs employer IT consent), iCloud CalDAV app password (owner declined).
- Freshness: change-driven pushes chosen over a 10-minute timer (owner's call). Fully on-demand reads would need the rejected pinhole.
- Tasks home: on the Air, owned by Hermes (survives dashboard downtime, travels with Hermes); the dashboard only displays. Chosen over tasks stored in the dashboard, which would need Hermes to write into VLAN1.

## Design

### 1. Mac exporter: change-driven

- `calendar-export --watch`: export once, then stay running. Observe `EKEventStoreChanged`; debounce 5 s (coalesce bursts); re-export and run the `--then` command. Also re-export on wake (`NSWorkspace.didWakeNotification`) and every 60 min as a fallback.
- In watch mode `--then` is spawned and waited on (today it `exec`s, which would end the process). One run at a time; a change during a run queues exactly one more.
- Skip the push when the exported events are identical to the last pushed file (compare content without `generatedAt`), so the hourly fallback costs nothing.
- launchd `wtf.burkii.calendar-push.plist`: drop `StartInterval`, add `KeepAlive` true, keep `RunAtLoad`, `ThrottleInterval` 30. Still runs the binary directly so the Calendars grant stays the binary's.
- Logs: counts and timings only, as today.

### 2. Dashboard: build and push the day

- New `lib/hermes.js` (or a `hermes` module with no nav, builder's call), enabled by `config.hermes`.
- Triggers: `fs.watch` on `/srv/calendar/` for `events.json` being renamed in (the push commit); debounce 2 s. Plus every 5 min for the non-calendar parts (weather, sleep). Plus once at startup.
- Content (`day.json`): `{ version: 1, generatedAt, zone, calendarUpdatedAt, events: [...], brief: {...} }`.
  - `events`: occurrences from start of yesterday to +14 days, hidden calendars removed (`withoutHidden`, same choice as Today; my call). Fields as the export: title, location, url, allDay, start/end, date/endDate, busy, calendar. No colour.
  - `events` comes from `CalendarStore`, so ICS feeds, if any are configured, are included; they change on their own poll and reach the Air on the 5-min timer, not within seconds (my call).
  - `brief`: allowlist only, `weather` and `oura` briefs as the owner sees them (synthetic request with no Access header), owner's local day. Not `monitoring` (lab state has no place on the Air; its `lastPoll` would also defeat change detection), not `tasks` (they come from the Air), not `calendar` (`events` covers it). My call.
  - `calendarUpdatedAt`: mtime of `/srv/calendar/events.json`. `failedCalendars`: the store's `failed` list (names and error only), so the CLI can say which calendars are out of date.
- Send only when content (minus `generatedAt`) changed since the last successful send, or at least every 30 min so Hermes can tell the pipeline is alive.
- Transport: `ssh -i <key> -o BatchMode=yes -o ConnectTimeout=5 <user>@<air> day < day.json`. Failures log host and exit code only; retry on the next trigger.
- Key: ed25519 on the LXC, readable only by the `dashboard` user, outside the repo.

### 3. The Air: receive, store, CLI

- Directory `/home/hermes/assistant/` (mode 700, owned by `hermes`): `day.json`, `tasks.json`, `bin/assistant` (one script: the CLI, and `assistant receive` as the forced command).
- `/home/hermes/.ssh/authorized_keys`: `restrict,command="/home/hermes/assistant/bin/assistant receive",from="<dashboard ip>" ssh-ed25519 … dashboard@lxc`. The forced command runs as `hermes`, same user as the agent (my call: a steered Hermes could alter the receiver, but it can already write tasks, the dashboard validates everything it fetches, and the key never leaves the LXC).
- `assistant receive` on `$SSH_ORIGINAL_COMMAND`:
  - `day`: read stdin, cap 2 MB, must parse as JSON with `version` 1, write temp + rename into `day.json`.
  - `tasks`: print `tasks.json` (or `{"version":1,"tasks":[]}`) to stdout.
  - anything else: `denied`, exit 1.
- sshd on the Air: key auth only (`PasswordAuthentication no`), `AllowUsers hermes@<dashboard ip>` plus whatever admin login the owner already uses. Host firewall (nftables/ufw, whichever the Air has): tcp/22 only from the dashboard IP and the owner's admin source. UniFi: one rule Internal → Agents, source = dashboard host, tcp/22; everything else stays blocked.
- `assistant` CLI: Python 3 stdlib only (`/usr/bin/python3`, or Hermes's own interpreter if the distro has none).
  - `day [today|tomorrow|week|YYYY-MM-DD]`: compact plain-text agenda from `day.json` plus brief lines (weather, sleep), with a `data as of …` line; prints a warning line when `calendarUpdatedAt` is older than 30 min.
  - `tasks list [--all]`, `tasks add "<title>" [--due YYYY-MM-DD] [--notes "…"]`, `tasks done <id>`, `tasks undo <id>`, `tasks edit <id> …`, `tasks remove <id>`.
  - Writes: `fcntl.flock` on a lock file, temp + rename. Limits: title 1–200 chars, notes ≤ 2000, ≤ 500 open tasks, control characters stripped.
- `tasks.json`: `{ version: 1, tasks: [{ id, title, notes?, due?, createdAt, doneAt? }] }`. `id`: short random string (6 chars), stable. Completed tasks kept 30 days, then pruned on write.

### 4. Hermes integration

- A Hermes skill (`/home/hermes/.hermes/skills/assistant/SKILL.md`, or wherever `$HERMES_HOME/skills` resolves) telling Hermes: use `assistant day …` for anything about schedule, availability, today/tomorrow/week; `assistant tasks …` for anything to do, remember to do, done; read the CLI output, never edit the JSON files directly; mention staleness warnings; ask before removing tasks.
- Needs Hermes's terminal tool enabled with the local backend (commands run as `hermes` on the Air). Assumed; if it runs in Docker or another sandbox, `/home/hermes/assistant` must be mounted in, or go the plugin route. If skill + shell proves unreliable, the fallback is a Hermes plugin that registers the same commands as tools (`ctx.register_tool`). Builder confirms against the Hermes docs (skills and plugins pages) before choosing.
- Same behaviour across Signal, G2/OcuClaw and the web UI, since all go through the same agent.

### 5. Dashboard: show tasks

- New module `lib/modules/tasks.js`, area `me`, enabled by `config.hermes`, `access` = `config.hermes.cfAccessEmails` (personal data). No nav page in v1.
- Fetch: `ssh … tasks`, 3 s timeout, cached 60 s, last good copy kept. Validate shape and limits again on the dashboard; drop anything that doesn't fit.
- Glance: open count as hero; up to 3 lines: overdue/due today first, then oldest. Status `up`; `degraded` with "not updated for N min" when the last good fetch is older than 10 min; `idle` "no tasks yet" when empty.
- Brief: `{ open, dueToday: [...], overdue: [...], fetchedAt }`. G2 brief: a Tasks page after the agenda when anything is due or overdue. G2 widget: open count if there's room (builder's call).
- Rendering: task text always through the existing `esc()` / text-only parts in `public/today.js`, `brief-text.js`, `g2_brief.js` (ASCII-folded there as today).

### Config

`hermes: { host, user, keyPath, cfAccessEmails, pushMinutes?: 5 }` in `config.js`; validation like other blocks; `config.example.js` documents it. Missing block → feature off.

### Docs and tests

- `mac/README.md`: watch mode, launchd change. New `hermes/README.md`: Air setup (Linux, `hermes` user, sshd settings, host firewall, `authorized_keys`, install paths), UniFi rule, verifying with `ssh … tasks` from the LXC and checking that the Air still can't reach VLAN1 (rerun the isolation tests).
- Tests (node `test/`): day.json builder (range, hidden calendars, no colours), change detection, tasks module glance/brief, validation of hostile task text (HTML, control chars, oversize). Python CLI: unit tests for add/done/prune/limits and the receiver's command parsing. Exporter: debounce/queue logic factored so it can be checked by hand with `--watch` and `log stream`.

## Left to the builder

- Module vs plain lib for the pusher; exact debounce numbers within the stated ranges.
- Plain-text layout of `assistant day` output.
- Skill wording; skill vs plugin after checking Hermes docs.
- Whether the G2 widget has room for a task count.
- dev.js mock for the tasks module.
