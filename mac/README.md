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

## LXC setup (root, Debian)

- `apt-get install rsync python3` (`rrsync` ships with rsync ≥ 3.2.4)
- `useradd --system --create-home --home-dir /var/lib/oura-push --shell /bin/sh oura-push`; `passwd -l oura-push`
- `/srv/oura` `oura-push:dashboard 750`; `/srv/oura/.incoming` `oura-push:dashboard 2700` (setgid → uploads get group `dashboard`)
- `/usr/local/bin/oura-push-receive` 755 from `lxc/`
- `/var/lib/oura-push/.ssh/authorized_keys` (600): `restrict,command="/usr/local/bin/oura-push-receive",from="<mac ip>" ssh-ed25519 … oura-push@mac`
- dashboard `config.js`: `oura: { dbPath: "/srv/oura/oura.db", summaryPath: "/srv/oura/summary.json" }`. `ProtectSystem=strict` leaves `/srv` readable; no unit change.

## Never

`oura factory-reset`, `pair`, DFU/firmware commands; homelab talking to the ring; committing `*.db`, `*.key`, snapshots, `summary.json` (health data). `~/.oura/oura.key` stays on the Mac.
