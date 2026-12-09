#!/bin/zsh
# Build oura.db snapshot + summary.json (with Rust-stager sleep stages) and push them to
# the Dashboard LXC. Run by the wtf.burkii.oura-push LaunchAgent; never touches the ring.
#
# Config: ~/.oura/push.env (OURA_PUSH_HOST, OURA_PUSH_USER, OURA_PUSH_KEY). With no
# OURA_PUSH_HOST the files are built in ~/.oura/push/ and the upload is skipped.
set -euo pipefail
setopt null_glob

OURA=/Users/burkii/.oura
WORK=$OURA/push
OH_BIN=/Users/burkii/src/open_health/target/release/oura
STAGER=/Users/burkii/homelab-monitoring/mac/oura-stager/target/release/oura-stager
PORT=18091

log() { print -r -- "$(date '+%Y-%m-%d %H:%M:%S') $*"; }

[[ -f $OURA/push.env ]] && source $OURA/push.env
OURA_PUSH_USER=${OURA_PUSH_USER:-oura-push}
OURA_PUSH_KEY=${OURA_PUSH_KEY:-/Users/burkii/.ssh/oura_push_ed25519}

db_mtime() { stat -f %m $OURA/oura.db; }

# WatchPaths fires as soon as a sync opens oura.db, before its rows are committed: wait for
# any running sync to exit and for oura.db to stay unchanged for 5 s (max ~5 min).
wait_quiet() {
  local i m
  for i in {1..60}; do
    if pgrep -f '/release/oura .* sync$' >/dev/null; then sleep 5; continue; fi
    m=$(db_mtime); sleep 5
    [[ $m == $(db_mtime) ]] && ! pgrep -f '/release/oura .* sync$' >/dev/null && return 0
  done
  return 1
}
wait_quiet || { log "oura.db never went quiet; skipping this push"; exit 1; }
snap_mtime=$(db_mtime)

mkdir -p $WORK
chmod 700 $WORK
rm -f $WORK/*.tmp $WORK/*.tmp-* $WORK/oura.db-wal $WORK/oura.db-shm

# 1. Consistent snapshot even while a sync is writing; drop WAL mode so a read-only
#    reader needs no -shm/-wal side files.
/usr/bin/sqlite3 $OURA/oura.db ".backup '$WORK/oura.db.tmp'"
/usr/bin/sqlite3 $WORK/oura.db.tmp "PRAGMA journal_mode=DELETE;" >/dev/null
/usr/bin/sqlite3 $WORK/oura.db.tmp "PRAGMA integrity_check;" | grep -qx ok
mv -f $WORK/oura.db.tmp $WORK/oura.db
rm -f $WORK/oura.db.tmp-*
cp $OURA/profile.json $WORK/profile.json   # open_health reads profile.json next to the DB

# 2. Sleep stages from the Rust stager (open_oura bundled classifier).
$STAGER $WORK/oura.db $WORK/profile.json > $WORK/stages.json.tmp

# 3. open_health summary: ephemeral local dashboard on the snapshot, no key file.
tz=$(date +%z)                                   # e.g. -0500
tzh=$(( ${tz[1,3]} + ${tz[1]}1 * ${tz[4,5]#0} / 60.0 ))
$OH_BIN --db $WORK/oura.db dashboard --port $PORT --tz-offset $tzh >$WORK/dashboard.log 2>&1 &
dash=$!
trap 'kill $dash 2>/dev/null || true' EXIT
for i in {1..30}; do
  curl -s -o /dev/null http://127.0.0.1:$PORT/ && break
  sleep 1
done
curl -sf --max-time 180 http://127.0.0.1:$PORT/api/summary > $WORK/summary.raw.tmp
kill $dash 2>/dev/null || true
wait $dash 2>/dev/null || true
trap - EXIT
if jq -e 'has("error")' $WORK/summary.raw.tmp >/dev/null; then
  log "summary error: $(jq -r .error $WORK/summary.raw.tmp)"
  exit 1
fi

# 4. Strip personal details, attach stager output per night (matched on bedtime start).
jq --slurpfile st $WORK/stages.json.tmp '
  del(.profile) | del(.device.mac)
  | .stager = {classifier: $st[0].classifier, generated_at: $st[0].generated_at,
               stage_codes: $st[0].stage_codes, errors: $st[0].errors}
  | .nights |= map(. as $n
      | . + {stager: (first($st[0].nights[] | select(.start_ds == $n.start_ds)) // null)})
' $WORK/summary.raw.tmp > $WORK/summary.json.tmp
mv -f $WORK/summary.json.tmp $WORK/summary.json
rm -f $WORK/summary.raw.tmp $WORK/stages.json.tmp
chmod 600 $WORK/oura.db $WORK/summary.json $WORK/profile.json

nights=$(jq '.nights | length' $WORK/summary.json)
staged=$(jq '[.nights[] | select(.stager != null)] | length' $WORK/summary.json)
events=$(/usr/bin/sqlite3 "file:$WORK/oura.db?mode=ro" "select count(*) || ' events, newest ' || datetime(max(captured_unix),'unixepoch') || 'Z' from events")
log "built snapshot: $events; summary: $nights night(s), $staged staged"

# 5. Upload: stage into incoming/, then commit (server-side rename into /srv/oura/).
if [[ -z ${OURA_PUSH_HOST:-} ]]; then
  log "OURA_PUSH_HOST not set; skipping upload"
  exit 0
fi
SSH="ssh -i $OURA_PUSH_KEY -o IdentitiesOnly=yes -o BatchMode=yes -o ConnectTimeout=10"
rsync -t -e "$SSH" $WORK/oura.db $WORK/summary.json "$OURA_PUSH_USER@$OURA_PUSH_HOST:"
${=SSH} "$OURA_PUSH_USER@$OURA_PUSH_HOST" commit
log "pushed to $OURA_PUSH_HOST"

# A sync that landed during this push would otherwise wait for the next WatchPaths event.
if (( $(db_mtime) > snap_mtime && ${PUSH_RERUN:-0} < 2 )); then
  log "oura.db changed during push; rerunning"
  PUSH_RERUN=$(( ${PUSH_RERUN:-0} + 1 )) exec /bin/zsh $0
fi
