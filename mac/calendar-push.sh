#!/bin/zsh
# Export every Calendar-app calendar (calendar-export, EventKit) and push events.json to the
# Dashboard LXC. Run by the wtf.burkii.calendar-push LaunchAgent via `calendar-export --then`,
# so the export has already happened (CALENDAR_EXPORT_FILE set); run by hand, it exports first.
#
# Config: ~/.calendar-export/push.env (CAL_PUSH_HOST, CAL_PUSH_USER, CAL_PUSH_KEY, optional
# CAL_EXPORTER). With no CAL_PUSH_HOST the file is built in ~/.calendar-export/ and the
# upload is skipped. Never logs event content.
set -euo pipefail

CAL=$HOME/.calendar-export

log() { print -r -- "$(date '+%Y-%m-%d %H:%M:%S') $*"; }

[[ -f $CAL/push.env ]] && source $CAL/push.env
CAL_PUSH_USER=${CAL_PUSH_USER:-calendar-push}
CAL_PUSH_KEY=${CAL_PUSH_KEY:-$HOME/.ssh/calendar_push_ed25519}
CAL_EXPORTER=${CAL_EXPORTER:-$CAL/calendar-export}

# 1. Export (atomic write; prints counts only).
if [[ -z ${CALENDAR_EXPORT_FILE:-} ]]; then
  $CAL_EXPORTER --out $CAL/events.json
  CALENDAR_EXPORT_FILE=$CAL/events.json
fi
[[ -s $CALENDAR_EXPORT_FILE ]] || { log "no export at $CALENDAR_EXPORT_FILE"; exit 1; }

# 2. Upload: stage into incoming/, then commit (server-side rename into /srv/calendar/).
if [[ -z ${CAL_PUSH_HOST:-} ]]; then
  log "CAL_PUSH_HOST not set; skipping upload"
  exit 0
fi
[[ ${CALENDAR_EXPORT_FILE:t} == events.json ]] || { log "export must be named events.json"; exit 1; }
SSH="ssh -i $CAL_PUSH_KEY -o IdentitiesOnly=yes -o BatchMode=yes -o ConnectTimeout=10 -o ServerAliveInterval=10 -o ServerAliveCountMax=3"
rsync -t -e "$SSH" $CALENDAR_EXPORT_FILE "$CAL_PUSH_USER@$CAL_PUSH_HOST:"
${=SSH} "$CAL_PUSH_USER@$CAL_PUSH_HOST" commit
log "pushed to $CAL_PUSH_HOST"
