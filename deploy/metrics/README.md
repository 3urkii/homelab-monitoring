# Metrics stack: VictoriaMetrics + Grafana

Proxmox and TrueNAS push their metrics here with their built-in exporters, so neither needs an agent installed. The dashboard reads Proxmox history from VictoriaMetrics. Grafana handles detailed charts.

```
Proxmox nodes ── Metric Server (InfluxDB, HTTP) ──▶ VictoriaMetrics :8428
TrueNAS SCALE ── Reporting exporter (Graphite) ───▶ VictoriaMetrics :2003
Grafana :3001 ──── PromQL ───▶ VictoriaMetrics
dashboard /api/history ─────▶ VictoriaMetrics (Proxmox machines only)
```

## 1. Install the stack

### Option A: native, in the dashboard's LXC (recommended)

This needs no Docker and no changes to the container's settings. Run it in the dashboard LXC, from the repo checkout:

```bash
cd /opt/homelab-monitoring && git pull
sudo ./deploy/metrics/install-native.sh
```

The script:

- Installs VictoriaMetrics to `/usr/local/bin` with its data in `/var/lib/victoria-metrics`.
- Installs Grafana from Grafana's apt repository.
- Creates `victoriametrics` and `grafana-server` systemd services.
- Sets up the data source and the dashboards.

Run it again any time to upgrade VictoriaMetrics or re-sync dashboards from the repo. `VM_VERSION`, `VM_RETENTION`, `GRAFANA_PORT` and `GRAFANA_ANONYMOUS` override the defaults (see the top of the script).

**Size the LXC for it.** Add about 512 MB of RAM and 10–20 GB of disk for a year of data: **Resources → Memory / Root Disk → Resize**.

Logs:

```bash
journalctl -u victoriametrics -f
```

```bash
journalctl -u grafana-server -f
```

### Option B: Docker, on a separate host

```bash
cd deploy/metrics
docker compose up -d
```

For Docker in an unprivileged LXC, turn on **Options → Features → nesting, keyctl**.

### Either way

Then open these to check it's running:

- `http://<metrics-host>:8428/vmui`: VictoriaMetrics' query UI
- `http://<metrics-host>:3001`: Grafana. The default login is admin/admin and you'll be asked to change it. Anonymous read-only access is on, so the dashboard's Grafana links open without a login. Turn it off (`GRAFANA_ANONYMOUS=false`, or edit `docker-compose.yml`) if Grafana is reachable from outside your LAN.

Data is kept for 1 year. Expect roughly tens of MB per guest per year.

`<metrics-host>` in the steps below is the dashboard LXC's IP if you chose Option A.

## 2. Point Proxmox at it

Do this once per cluster, or once per standalone node.

**Datacenter → Metric Server → Add → InfluxDB**

| Field | Value |
|---|---|
| Name | `victoriametrics` |
| Server | `<metrics-host>` |
| Port | `8428` |
| Protocol | `HTTP` |
| Organization / Bucket | `proxmox` (VictoriaMetrics ignores these, but the form requires them) |
| Token | anything, e.g. `unused` |

Proxmox pushes node, guest and storage stats every ~10s. Check that they arrive:

```bash
curl -s http://<metrics-host>:8428/api/v1/label/__name__/values | tr ',' '\n' | grep -E 'cpustat_|memory_|system_|nics_' | head
```

You should see `cpustat_cpu`, `memory_memused`, `nics_receive`, `system_cpu`, `system_netin` and similar. If your Proxmox version uses different names, update the `PROXMOX_QUERIES` table in `lib/metrics_store.js` and the queries in `grafana/build-dashboards.py`.

The **Proxmox** Grafana dashboard has these sections:

- **All nodes:** CPU, memory, running guests and the fullest storage, for every node side by side
- **Node** (pick it at the top): CPU and iowait, memory alongside ZFS ARC and swap, network per physical NIC (tap, veth and bridge interfaces are left out), load compared with the core count, and storage used per storage
- **Running guests** on the selected node; stopped guests are hidden everywhere, picker included:
  - a table with current CPU, memory, disk, network and uptime, coloured by threshold
  - top-5 charts for CPU, memory, network, disk I/O, and CPU and I/O pressure, which is how often a guest waits on CPU or disk

The guest picker narrows the guest panels to one guest or a few. The dashboard's **grafana ↗** links set it for you.

## 3. Point TrueNAS SCALE at it

**System → Reporting → Exporters → Add**

| Field | Value |
|---|---|
| Name | `victoriametrics` |
| Type | `GRAPHITE` |
| Destination IP | `<metrics-host>` |
| Destination Port | `2003` |
| Prefix | `truenas` |
| Namespace | your NAS hostname |

The **TrueNAS** Grafana dashboard is built for SCALE 25.x's export. Its panels:

- **Overview:** uptime, pool used %, ARC size, hottest disk and CPU temperature
- **Disks:** temperature (warning lines at 45 °C and 55 °C), throughput, busy time and IOPS, one line per disk
- **Pool & memory:** pool usage, memory used compared with ZFS ARC, and ARC hit ratio
- **CPU & network:** usage per core, temperature, load average, and traffic per interface (Docker bridges are left out)

Disks show by serial number. To give them friendly names, fill in `DISK_NAMES` at the top of `grafana/build-dashboards.py` with serials from **Storage → Disks**. Then regenerate the dashboards:

```bash
python3 deploy/metrics/grafana/build-dashboards.py
```

Then rerun `install-native.sh` to copy the dashboards into Grafana, which reloads them within about 10 s. Don't edit the JSON files directly: the generator overwrites them.

If you edit a dashboard in Grafana's UI, the next reinstall overwrites your changes. Use **Save as** to keep your own copy.

For anything not on a panel, open the collapsed **Explore** row and choose series under **explore metric** at the top of the dashboard. Leave out `cgroup_*` (per-app containers), `services`, `nfsd` and the `net_*` status flags; they're mostly noise.

## 4. Live pool and alert status on the dashboard

The dashboard reads pool health and TrueNAS alerts from the TrueNAS API directly. It doesn't use the Graphite export for this.

1. In TrueNAS: **Credentials → Users → add a user** (for example `dashboard`). Give it the **Read-Only Administrator** role.
2. **Credentials → API Keys → Add** for that user. Copy the key.
3. Add a machine to `config.js`:

```js
{
  name: "truenas",              // any unique name
  label: "nas",
  type: "truenas",
  host: "10.0.20.5",
  apiKey: "paste-key-here",
  rejectUnauthorized: false,    // self-signed cert
  primaryUrl: "https://10.0.20.5",
},
```

This needs TrueNAS SCALE 25.04 or later, which has the `/api/current` JSON-RPC endpoint.

The TrueNAS API doesn't report CPU usage, memory in use or network rates. With `metrics.victoria` set (step 5), the card reads them from the Graphite export in step 3:

- **Memory used** leaves out the ZFS ARC, matching what TrueNAS calls "services". ARC is cache that ZFS gives back when apps need memory, so counting it would show the NAS as almost full all the time.
- **Network** is the total over physical interfaces; Docker bridges are left out.

The card looks these values up under the NAS hostname. If the exporter's **Namespace** is something else, set `graphiteNamespace` on the machine to match. If they stay blank, the dashboard log says what it looked for:

```bash
journalctl -u homelab-dashboard | grep truenas
```

## 5. Turn it on in the dashboard

In `config.js`:

```js
metrics: {
  victoria: { url: "http://<metrics-host>:8428" },
  grafana:  { url: "http://<metrics-host>:3001" },
},
```

Restart the dashboard. After that:

- Proxmox chart modals read from VictoriaMetrics. Proxmox samples are no longer written to SQLite.
- TrueNAS and node_exporter machines still keep their history in SQLite.
- Each chart modal shows a **grafana ↗** link to the matching dashboard, with the node or guest already selected.

Remove the `metrics` block to go back to SQLite-only history.
