# Oura pipeline (Mac side)

Ring → Mac (only host that talks to the ring) → Dashboard LXC `/srv/oura/` → `/oura` page (`lib/oura.js`, `private/oura.html`).

## Pieces

- `launchd/wtf.burkii.oura-sync.plist`: hourly `open_oura` `sync` into `~/.oura/oura.db`. Runs the binary directly so the Bluetooth grant belongs to `oura`; log `~/.oura/sync.log`. Failed syncs (ring out of range, phone connected) just retry next hour.
- `launchd/wtf.burkii.oura-push.plist`: `WatchPaths ~/.oura/oura.db`, `ThrottleInterval 300`, runs `push.sh`; log `~/.oura/push.log`. No Bluetooth.
- `push.sh` (installed at `~/.oura/push.sh`, config `~/.oura/push.env`: `OURA_PUSH_HOST`, `OURA_PUSH_USER`, `OURA_PUSH_KEY`):
  1. waits for any running sync to exit and `oura.db` to be quiet 5 s (WatchPaths fires when a sync opens the DB, before rows commit)
  2. `.backup` snapshot → `journal_mode=DELETE` (read-only readers need no -shm/-wal) → `integrity_check`
  3. `oura-stager` → per-bedtime stages JSON
  4. open_health `oura dashboard` on 127.0.0.1:18091 against the snapshot, no key file → `/api/summary`
  5. `jq`: drop `profile`, `device.mac`; attach stager output as `nights[].stager` (match `start_ds`)
  6. `rsync` both files into `.incoming/`, `ssh … commit` renames them into `/srv/oura/`; reruns if `oura.db` changed meanwhile (max 2)
- `oura-stager/`: Rust, `oura-analysis` @ open_oura `ef5d6c3` (same rev open_health pins). Stages each latest `bedtime_period` with open_oura's bundled GBT stager (Rust port of Oura's NSSA pipeline; trained on simulated nights; 92.6% epoch agreement with the official app on one user's 14 nights, not validated for this user). Build: `cargo build --release`.
- `merge-phone.sh [--dry-run] <export.db> [target.db]`: after time away from the Mac, merge an open_health iOS raw export (AirDropped to ~/Downloads) into `~/.oura/oura.db`. Refuses while a sync runs, if the export lacks the `events` table, or holds another ring's serial. Backs up the target (`oura.db.pre-merge-<stamp>`), `INSERT OR IGNORE` events + `phone_anchors` in one transaction, open_oura `redecode`, `integrity_check`. `sync_state`/`device`/`readings` untouched. The push agent picks up the change. Tested by splitting a snapshot into overlapping Mac/phone halves: merged events and stager output identical to the unsplit DB. Not yet tested on a real phone export.
- `lxc/oura-push-receive`: forced command for the push key. Allows `rsync --server` via `rrsync -wo /srv/oura/.incoming` or `commit`; everything else denied.

## Staging precedence (`lib/oura.js` `pickStaging`)

Oura's own (`ring` firmware 0x5a / `nssa`) → `stager` → open_health `signals` estimate. Ring 5 fw 2.2.2 emits no 0x5a even with `sleep-analyze --force` (only `bedtime_period`), so `stager` is the live source.

## Sleep score (`lib/oura_sleep_score.js`)

Estimate of Oura's Sleep Score, computed on the `pickStaging` hypnogram (replaces open_health's norms `sleep_score`, which used its own `signals` staging and disagreed with the cards). Fit 2026-12-16 to the owner's official Oura export, 144 `long_sleep` nights 2026-07-16..2026-12-08 (`sleepmodel.csv` ↔ `dailysleep.csv`): weights exact (total .35, restfulness .15, efficiency/rem/deep/latency/timing .10); each contributor piecewise-linear in one input (total h, efficiency %, rem/deep min, latency min, local midpoint of the staged window, wake bouts ≥1 min). Timing fit from 2026-09-15 only (Oura still learning chronotype before). Restfulness has no exportable input, wake bouts are a proxy (MAE ~5). Held-out (≥2026-11-08) error on Oura's hypnograms: MAE ~1, max 4. On stager staging the error is unknown: the Oura app and open_oura can't share the ring, so no night has both. Local time comes from summary `tz`.

## Readiness (`lib/oura_readiness.js`)

Estimate of Oura's Readiness Score, fit 2026-12-16 to 145 days of the same export (`dailyreadiness.csv`). Score = weighted mean of available contributors (Oura renormalizes over missing ones): HRV balance, previous night, resting HR, sleep balance .15; regularity, recovery index, previous-day activity, activity balance .10. Body temperature is not weighted: penalty ≈0.32 pts per contributor point below 81. Inputs: previous night ← our Sleep Score; sleep balance ← mean total sleep 7 nights; regularity ← sd bedtime + sd wake 14 nights; HRV balance ← mean HRV 7 / 90 nights; resting HR ← lowest HR − 90-night mean; recovery ← h from lowest 5-min HR to end of night; previous-day activity ← yesterday's active kcal / 30-day mean; activity balance ← active kcal 7d / 60d; temperature ← skin temp − mean of prior 90 nights. Calendar-day windows; parts wait for history (HRV 10 nights, resting HR and temperature 5, activity 10 days); no score under half the weight. Held-out error on Oura's inputs (non-fever days): MAE ~2.6, max 7; fever days under-penalized. Baselines only from open_oura nights: open_health HRV reads ~10 ms higher and lowest HR ~2 bpm lower than Oura's; activity uses ratios because open_health active kcal runs ~1.5x Oura's.

## LXC setup (root, Debian)

- `apt-get install rsync python3` (`rrsync` ships with rsync ≥ 3.2.4)
- `useradd --system --create-home --home-dir /var/lib/oura-push --shell /bin/sh oura-push`; `passwd -l oura-push`
- `/srv/oura` `oura-push:dashboard 750`; `/srv/oura/.incoming` `oura-push:dashboard 2700` (setgid → uploads get group `dashboard`)
- `/usr/local/bin/oura-push-receive` 755 from `lxc/`
- `/var/lib/oura-push/.ssh/authorized_keys` (600): `restrict,command="/usr/local/bin/oura-push-receive",from="<mac ip>" ssh-ed25519 … oura-push@mac`
- dashboard `config.js`: `oura: { dbPath: "/srv/oura/oura.db", summaryPath: "/srv/oura/summary.json" }`. `ProtectSystem=strict` leaves `/srv` readable; no unit change.

## Never

`oura factory-reset`, `pair`, DFU/firmware commands; homelab talking to the ring; committing `*.db`, `*.key`, snapshots, `summary.json` (health data). `~/.oura/oura.key` stays on the Mac.

# Calendar pipeline (Mac side)

Calendar app (every account: iCloud, Google, Exchange, subscriptions) → `calendar-export` (EventKit) → Dashboard LXC `/srv/calendar/events.json` → `/calendar` + Today card (`lib/modules/calendar.js` `MacExportSource`). No published iCal links.

## Pieces

- `calendar-export/`: Swift package, macOS 14+. Full Calendars access (`requestFullAccessToEvents`); `Info.plist` embedded via `-sectcreate __TEXT __info_plist` (bundle id `wtf.burkii.calendar-export`, `NSCalendarsFullAccessUsageDescription`). Run from a terminal it respawns itself with TCC responsibility disclaimed, so the grant belongs to the binary, not the terminal app. Exports occurrences from 7 days back to 90 ahead (`predicateForEvents` expands repeats), cancelled ones dropped. Fields: uid, title, location, url, allDay, start/end (epoch ms), date/endDate (all-day, Mac's zone, endDate exclusive), busy (from availability: only `free` is not busy), calendar, color. Never notes, attendees, organiser, alarms. Logs counts only. Atomic write (temp + rename, 600).
  - Flags: `--out PATH` (default `~/.calendar-export/events.json`), `--stdout`, `--list-calendars` (account, title, shown name, colour, id, exported?), `--config PATH`, `--days-back N`, `--days-ahead N`, `--then CMD ARGS…` (exec after a successful write, `CALENDAR_EXPORT_FILE` set), `--watch`.
  - `--watch` (not with `--stdout`/`--list-calendars`, exit 64): export, then stay running. Re-export on `EKEventStoreChanged` (a notice within 3 s after its own run, which its refresh can post, is an echo: ignored if a run is already waiting, else scheduled 30 s out; a self-trigger loop is at most one local export per ~30 s, and an edit made during a run still lands within ~35 s), on wake (`NSWorkspace.didWakeNotification`), and on a one-shot 20 min heartbeat re-armed at startup, after each successful push and when it fires. Requests coalesce: a change waits 5 s (a burst of edits → one run), at most one run waits and a request only replaces it if it fires sooner (never postpones it), one run at a time, a request during a run queues one more. `--then` is spawned and waited on, not exec'd. Changed output (compared with `generatedAt` 0) is written + pushed at once; unchanged output is skipped, except the heartbeat always pushes, so while the Mac is awake `events.json` mtime is at most ~20.5 min old (20 min + 5 s wait + export/push), under the dashboard's `maxAgeMinutes` 30. A failed push (non-zero exit) gets one retry after 60 s (collapses with other requests); a failed retry waits for the next change or heartbeat. Other runs (echo, wake) don't re-push output whose push just failed (`unchanged (last push failed)`), and the heartbeat's force is used by one run, so with the host down each genuine change or heartbeat costs one push + one retry. Config and calendar list re-read each run. Log: timestamp + `N events, pushed|unchanged|unchanged (last push failed)|written` (no `--then`; `unchanged` once per streak), `push failed (exit N)`, `export failed: <reason>` (keeps running); never titles. A sleeping Mac sends nothing: the dashboard shows Mac calendars "not updating" after 30 min asleep; wake triggers a run.
  - Config `~/.calendar-export/config.json` (optional): `{"include": [...], "exclude": [...], "rename": {"<match>": "<shown name>"}}`. A match is a calendar identifier, a title, or `account/title`. `include` empty/absent = all. Names repeated across accounts get ` (account)`.
- `launchd/wtf.burkii.calendar-push.plist`: `--watch`, `RunAtLoad`, `KeepAlive` (relaunched if it exits, e.g. no Calendars access), `ThrottleInterval 30`. Runs the exporter directly (the Calendars grant is the binary's, same reason as the oura sync agent), which spawns `push.sh` per changed export; log `~/.calendar-export/push.log`.
- `calendar-push.sh` (installed at `~/.calendar-export/push.sh`, config `~/.calendar-export/push.env`: `CAL_PUSH_HOST`, `CAL_PUSH_USER` (default `calendar-push`), `CAL_PUSH_KEY` (default `~/.ssh/calendar_push_ed25519`), optional `CAL_EXPORTER`): exports first unless `CALENDAR_EXPORT_FILE` is set, `rsync` into `.incoming/`, `ssh … commit` (ssh: `ConnectTimeout=10`, `ServerAliveInterval=10`, `ServerAliveCountMax=3`, so a dead link fails in ~30 s instead of hanging the watcher). No `CAL_PUSH_HOST` → builds the file only.
- `lxc/calendar-push-receive`: forced command. Allows `rsync --server` via `rrsync -wo /srv/calendar/.incoming` or `commit` (renames `events.json` into `/srv/calendar/`); everything else denied.

## Mac setup

- Build: `cd mac/calendar-export && swift build -c release`; `install -d -m 700 ~/.calendar-export`; `install -m 755 .build/release/calendar-export ~/.calendar-export/`; `install -m 755 ../calendar-push.sh ~/.calendar-export/push.sh`
- Grant: `~/.calendar-export/calendar-export --list-calendars` → allow the "calendar-export" Calendars prompt (System Settings → Privacy & Security → Calendars). The grant is tied to the binary's ad-hoc signature: after a rebuild + reinstall, allow it again (run `--list-calendars` once by hand before reloading the agent).
- Check: `--list-calendars`, then `--stdout | jq '.events | length'`. Optional `config.json` to drop or rename calendars.
- Key: `ssh-keygen -t ed25519 -N '' -C calendar-push@mac -f ~/.ssh/calendar_push_ed25519`
- `~/.calendar-export/push.env` (600): `CAL_PUSH_HOST=<lxc ip>` (user and key default as above)
- launchd: `cp mac/launchd/wtf.burkii.calendar-push.plist ~/Library/LaunchAgents/`; `launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/wtf.burkii.calendar-push.plist`; `tail ~/.calendar-export/push.log`. Reload after changes (plist or binary; the watcher keeps running the old binary until then): `launchctl bootout gui/$(id -u)/wtf.burkii.calendar-push` then bootstrap again. After a rebuild: bootout, reinstall, re-grant via `--list-calendars`, bootstrap. A rebuild without re-granting leaves the agent relaunching every 30 s (`ThrottleInterval`, `KeepAlive`) with a Calendars access error in `push.log` until granted. Check: edit an event → one `pushed` line in `push.log` within ~10 s.

## LXC setup (root, Debian)

- `rsync` ≥ 3.2.4 (for `rrsync`), already there for oura
- `useradd --system --create-home --home-dir /var/lib/calendar-push --shell /bin/sh calendar-push`; `passwd -l calendar-push`
- `/srv/calendar` `calendar-push:dashboard 750`; `/srv/calendar/.incoming` `calendar-push:dashboard 2700`
- `/usr/local/bin/calendar-push-receive` 755 from `lxc/`
- `/var/lib/calendar-push/.ssh/authorized_keys` (600): `restrict,command="/usr/local/bin/calendar-push-receive",from="<mac ip>" ssh-ed25519 … calendar-push@mac`
- dashboard `config.js`: `calendar: { macExport: { path: "/srv/calendar/events.json", maxAgeMinutes: 30 }, cfAccessEmails: [...] }` (ICS `calendars` optional alongside). Restart the service.

## Never

Committing `events.json` or anything under `~/.calendar-export/`; logging event titles; exporting notes, attendees, organiser or alarms.
