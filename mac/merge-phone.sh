#!/bin/zsh
# Merge an open_health iOS raw export (Settings → Export raw database) into the Mac's
# oura.db, for nights the phone synced while the Mac was out of range.
#
#   merge-phone.sh [--dry-run] <export.db> [target.db]
#
# Target defaults to ~/.oura/oura.db. Steps: refuse while a sync runs; check the export
# has the events schema and only this ring's serial; back up the target; INSERT OR IGNORE
# events (unique on serial, tag, ring_timestamp, body) and phone_anchors in one
# transaction; open_oura `redecode` (offline, no key) so phone-decoded rows match the
# Mac's decoder; integrity_check. sync_state/device/readings stay the Mac's own.
# The push agent watches oura.db, so the dashboard updates on its own afterwards.
set -euo pipefail

OO_BIN=/Users/burkii/src/open_oura/target/release/oura   # open_oura, not open_health
DRY=0
[[ ${1:-} == --dry-run ]] && { DRY=1; shift; }
SRC=${1:?usage: merge-phone.sh [--dry-run] <export.db> [target.db]}
DST=${2:-$HOME/.oura/oura.db}

die() { print -u2 "merge-phone: $*"; exit 1; }
q() { sqlite3 -bail -cmd '.timeout 30000' "$@"; }

[[ -s $SRC ]] || die "no such export: $SRC"
[[ -s $DST ]] || die "no such target: $DST"
[[ $(realpath "$SRC") != $(realpath "$DST") ]] || die "export and target are the same file"
if pgrep -f '/release/oura .* sync$' >/dev/null; then die "a ring sync is running; retry when it finishes"; fi

SRC_URI="file:$(realpath "$SRC")?mode=ro"
q "$SRC_URI" "pragma quick_check" | grep -qx ok || die "export fails quick_check"
for t in events phone_anchors; do
  [[ $(q "$SRC_URI" "select count(*) from sqlite_master where type='table' and name='$t'") == 1 ]] \
    || die "export has no $t table (not an oura.db export?)"
done

ring=$(q "$DST" "select serial from device" | sort -u)
[[ $(print -l -- $ring | wc -l | tr -d ' ') == 1 ]] || die "target has $(print -l -- $ring | wc -l | tr -d ' ') ring serials; expected 1"
other=$(q "$SRC_URI" "select count(*) from events where serial <> '$ring'")
[[ $other == 0 ]] || die "export has $other events from another ring (target ring: $ring)"

# What the export would add: count rows not already present by the unique keys.
IFS='|' read new_ev new_an first last <<<"$(q -separator '|' "$DST" "
  attach '$SRC_URI' as p;
  select
    (select count(*) from p.events e where not exists (select 1 from main.events m
       where m.serial=e.serial and m.tag=e.tag and m.ring_timestamp=e.ring_timestamp and m.body=e.body)),
    (select count(*) from p.phone_anchors a where not exists (select 1 from main.phone_anchors m
       where m.serial=a.serial and m.ring_timestamp=a.ring_timestamp and m.unix_time=a.unix_time)),
    coalesce((select datetime(min(captured_unix),'unixepoch') from p.events),'-'),
    coalesce((select datetime(max(captured_unix),'unixepoch') from p.events),'-');")"
total=$(q "$SRC_URI" "select count(*) from events")
print "export: $total events captured $first .. $last UTC"
print "new: $new_ev events, $new_an phone time anchors"
(( DRY )) && { print "dry run: target untouched"; exit 0; }
(( new_ev + new_an )) || { print "nothing to merge"; exit 0; }

backup="$DST.pre-merge-$(date +%Y%m%d-%H%M%S)"
q "$DST" ".backup '$backup'"
print "backup: $backup"

q "$DST" "
  attach '$SRC_URI' as p;
  begin immediate;
  insert or ignore into main.events (serial, tag, name, ring_timestamp, body, decoded_json, captured_unix)
    select serial, tag, name, ring_timestamp, body, decoded_json, captured_unix from p.events order by id;
  insert or ignore into main.phone_anchors (serial, ring_timestamp, unix_time, captured_unix)
    select serial, ring_timestamp, unix_time, captured_unix from p.phone_anchors order by id;
  commit;"

"$OO_BIN" redecode --db "$DST" >/dev/null
q "$DST" "pragma integrity_check" | grep -qx ok || die "integrity_check failed after merge; restore from $backup"
print "merged: $(q "$DST" "select count(*) from events") events in $DST"
