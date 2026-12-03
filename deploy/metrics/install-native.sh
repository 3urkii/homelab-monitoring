#!/usr/bin/env bash
# Install VictoriaMetrics + Grafana as systemd services, without Docker. Meant to
# run in the same Debian/Ubuntu LXC as the dashboard; works on any apt-based host.
#
#   sudo ./deploy/metrics/install-native.sh
#
# It's idempotent: run it again to upgrade VictoriaMetrics or re-sync the Grafana
# dashboards from the repo. Settings match docker-compose.yml:
#   VictoriaMetrics :8428 (HTTP, Proxmox push, PromQL)  :2003 (Graphite, TrueNAS)
#   Grafana         :3001 (3000 belongs to the dashboard)
#
# Optional environment overrides:
#   VM_VERSION=v1.xx.x      pin a VictoriaMetrics release (default: latest)
#   VM_RETENTION=1y         how long to keep data
#   GRAFANA_PORT=3001
#   GRAFANA_ANONYMOUS=true  read-only access without login, so the dashboard's
#                           "grafana ↗" links just open. Set false if Grafana is
#                           reachable from outside your LAN.
set -euo pipefail

VM_RETENTION="${VM_RETENTION:-1y}"
GRAFANA_PORT="${GRAFANA_PORT:-3001}"
GRAFANA_ANONYMOUS="${GRAFANA_ANONYMOUS:-true}"
SRC_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

log() { printf '\n==> %s\n' "$*"; }

[[ $EUID -eq 0 ]] || { echo "run as root (sudo $0)" >&2; exit 1; }
command -v apt-get >/dev/null || { echo "this script needs an apt-based distro (Debian/Ubuntu)" >&2; exit 1; }

case "$(uname -m)" in
  x86_64)  ARCH=amd64 ;;
  aarch64) ARCH=arm64 ;;
  *) echo "unsupported architecture: $(uname -m)" >&2; exit 1 ;;
esac

log "Installing prerequisites"
apt-get update -qq
apt-get install -y -qq curl ca-certificates gnupg tar >/dev/null

# ── VictoriaMetrics ──────────────────────────────────────────────────────────
if [[ -z "${VM_VERSION:-}" ]]; then
  # Read the whole response before parsing it. Piping curl into something that
  # exits early (grep -m1) makes curl fail with "(23) Failure writing output",
  # which pipefail turns into a script failure.
  RELEASE_JSON="$(curl -fsSL https://api.github.com/repos/VictoriaMetrics/VictoriaMetrics/releases/latest)"
  VM_VERSION="$(printf '%s\n' "$RELEASE_JSON" | sed -nE 's/.*"tag_name": *"([^"]+)".*/\1/p' | head -n1)"
  [[ -n "$VM_VERSION" ]] || { echo "could not look up the latest VictoriaMetrics release; set VM_VERSION" >&2; exit 1; }
fi

INSTALLED_VM=""
if [[ -x /usr/local/bin/victoria-metrics-prod ]]; then
  INSTALLED_VM="$(/usr/local/bin/victoria-metrics-prod -version 2>/dev/null | grep -oE 'v[0-9]+\.[0-9]+\.[0-9]+' | head -1 || true)"
fi

if [[ "$INSTALLED_VM" == "$VM_VERSION" ]]; then
  log "VictoriaMetrics $VM_VERSION already installed"
else
  log "Installing VictoriaMetrics $VM_VERSION ($ARCH)"
  TMP="$(mktemp -d)"
  trap 'rm -rf "$TMP"' EXIT
  curl -fsSL -o "$TMP/vm.tar.gz" \
    "https://github.com/VictoriaMetrics/VictoriaMetrics/releases/download/${VM_VERSION}/victoria-metrics-linux-${ARCH}-${VM_VERSION}.tar.gz"
  tar -xzf "$TMP/vm.tar.gz" -C "$TMP"
  install -m 0755 "$TMP/victoria-metrics-prod" /usr/local/bin/victoria-metrics-prod
fi

id victoriametrics >/dev/null 2>&1 || useradd --system --no-create-home --shell /usr/sbin/nologin victoriametrics
install -d -o victoriametrics -g victoriametrics -m 0750 /var/lib/victoria-metrics

cat > /etc/systemd/system/victoriametrics.service <<EOF
[Unit]
Description=VictoriaMetrics (homelab metrics store)
After=network-online.target
Wants=network-online.target

[Service]
User=victoriametrics
Group=victoriametrics
ExecStart=/usr/local/bin/victoria-metrics-prod \\
  -storageDataPath=/var/lib/victoria-metrics \\
  -retentionPeriod=${VM_RETENTION} \\
  -httpListenAddr=:8428 \\
  -graphiteListenAddr=:2003
Restart=always
RestartSec=5
LimitNOFILE=65536

[Install]
WantedBy=multi-user.target
EOF

# ── Grafana ──────────────────────────────────────────────────────────────────
if ! dpkg -s grafana >/dev/null 2>&1; then
  log "Installing Grafana from apt.grafana.com"
  install -d -m 0755 /etc/apt/keyrings
  curl -fsSL https://apt.grafana.com/gpg.key | gpg --dearmor --yes -o /etc/apt/keyrings/grafana.gpg
  echo "deb [signed-by=/etc/apt/keyrings/grafana.gpg] https://apt.grafana.com stable main" \
    > /etc/apt/sources.list.d/grafana.list
  apt-get update -qq
  apt-get install -y -qq grafana >/dev/null
else
  log "Grafana already installed (upgrade it with: apt-get install --only-upgrade grafana)"
fi

log "Configuring Grafana (port ${GRAFANA_PORT}, anonymous viewer: ${GRAFANA_ANONYMOUS})"
install -d /etc/systemd/system/grafana-server.service.d
cat > /etc/systemd/system/grafana-server.service.d/homelab.conf <<EOF
[Service]
Environment=GF_SERVER_HTTP_PORT=${GRAFANA_PORT}
Environment=GF_AUTH_ANONYMOUS_ENABLED=${GRAFANA_ANONYMOUS}
Environment=GF_AUTH_ANONYMOUS_ORG_ROLE=Viewer
EOF

# Same provisioning as the Docker stack, except VictoriaMetrics is on localhost.
install -d /etc/grafana/provisioning/datasources /etc/grafana/provisioning/dashboards
sed 's#http://victoriametrics:8428#http://localhost:8428#' \
  "$SRC_DIR/grafana/provisioning/datasources/victoriametrics.yml" \
  > /etc/grafana/provisioning/datasources/victoriametrics.yml
install -m 0644 "$SRC_DIR/grafana/provisioning/dashboards/homelab.yml" /etc/grafana/provisioning/dashboards/homelab.yml
install -d -o grafana -g grafana /var/lib/grafana/dashboards
install -m 0644 -o grafana -g grafana "$SRC_DIR"/grafana/dashboards/*.json /var/lib/grafana/dashboards/
chown root:grafana /etc/grafana/provisioning/datasources/victoriametrics.yml /etc/grafana/provisioning/dashboards/homelab.yml

# ── Start ────────────────────────────────────────────────────────────────────
log "Starting services"
systemctl daemon-reload
systemctl enable victoriametrics grafana-server >/dev/null 2>&1
systemctl restart victoriametrics grafana-server

for _ in $(seq 1 30); do
  curl -fsS http://localhost:8428/health >/dev/null 2>&1 && break
  sleep 1
done
if curl -fsS http://localhost:8428/health >/dev/null 2>&1; then
  echo "VictoriaMetrics: up   http://$(hostname -I | awk '{print $1}'):8428/vmui"
else
  echo "VictoriaMetrics: not answering yet — check: journalctl -u victoriametrics -n 50" >&2
fi
echo "Grafana:         http://$(hostname -I | awk '{print $1}'):${GRAFANA_PORT}  (first login admin/admin)"
