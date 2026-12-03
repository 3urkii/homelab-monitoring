# Metrics stack: VictoriaMetrics + Grafana

Proxmox and TrueNAS push their metrics here with their built-in exporters, so neither needs an agent installed. The dashboard reads Proxmox history from VictoriaMetrics. Grafana handles detailed charts.

```
Proxmox nodes ── Metric Server (InfluxDB, HTTP) ──▶ VictoriaMetrics :8428
TrueNAS SCALE ── Reporting exporter (Graphite) ───▶ VictoriaMetrics :2003
Grafana :3001 ──── PromQL ───▶ VictoriaMetrics
dashboard /api/history ─────▶ VictoriaMetrics (Proxmox machines only)
```

## 1. Start the stack

On a Docker host or a dedicated LXC. For Docker in an unprivileged LXC, set **Options → Features → nesting, keyctl**.

```bash
cd deploy/metrics
docker compose up -d
```

Then open these to check it's running:

- `http://<metrics-host>:8428/vmui`: VictoriaMetrics' query UI
- `http://<metrics-host>:3001`: Grafana. The default login is admin/admin and you'll be asked to change it. Anonymous read-only access is on, so the dashboard's Grafana links open without a login. Turn it off in `docker-compose.yml` if Grafana is reachable from outside your LAN.

Data is kept for 1 year (`-retentionPeriod`). Expect roughly tens of MB per guest per year.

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

You should see `cpustat_cpu`, `memory_memused`, `nics_receive`, `system_cpu`, `system_netin` and similar. If your Proxmox version uses different names, update the `PROXMOX_QUERIES` table in `lib/metrics_store.js` and the queries in `grafana/dashboards/homelab-proxmox.json`.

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

The exported metric names differ between SCALE releases. The **TrueNAS** Grafana dashboard therefore has a metric picker. It lists every `truenas.*` series, and the `filter` box narrows the list, for example to a pool name. Pick the series you want, rearrange the panels, and save.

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
