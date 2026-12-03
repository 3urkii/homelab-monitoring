#!/usr/bin/env python3
"""Generate the provisioned Grafana dashboards in ./dashboards/.

    python3 deploy/metrics/grafana/build-dashboards.py

Edit this file, not the JSON: the JSON is overwritten on every run. To apply on
the metrics host, rerun deploy/metrics/install-native.sh (it re-copies the
dashboards); Grafana reloads provisioned files within ~10 s.
"""
import json
import os

OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "dashboards")
DS = {"type": "prometheus", "uid": "victoriametrics"}

# Friendly names for TrueNAS disks, keyed by serial number (Storage → Disks in
# TrueNAS). Disks not listed here show by serial.
#   DISK_NAMES = {"ZJV0JCD3": "tank-1", "ZJV1YV74": "tank-2", "194588806385": "ssd"}
DISK_NAMES = {}


# ── Building blocks ──────────────────────────────────────────────────────────

def var(name, query, label, multi=False, include_all=False, regex=""):
    return {"name": name, "label": label, "type": "query", "datasource": DS,
            "query": {"query": query, "refId": name}, "definition": query,
            "refresh": 2, "sort": 1, "multi": multi, "includeAll": include_all,
            "allValue": ".*" if include_all else None, "regex": regex,
            "current": {}, "options": [], "hide": 0}


pid = [0]


def panel(title, targets, unit, x, y, w=12, h=8, maxv=None, repeat=None,
          thresholds=None, negative_refs=(), bold=(), description=None):
    """Timeseries panel. thresholds=[(value, color), ...] draws dashed lines;
    negative_refs plots those query refIds below the zero line; bold makes the
    named series thicker."""
    pid[0] += 1
    p = {"id": pid[0], "type": "timeseries", "title": title, "datasource": DS,
         "gridPos": {"x": x, "y": y, "w": w, "h": h},
         "fieldConfig": {"defaults": {"unit": unit, "min": 0,
                                       "custom": {"lineWidth": 1, "fillOpacity": 10, "showPoints": "never"}},
                         "overrides": []},
         "options": {"legend": {"displayMode": "list", "placement": "bottom"}, "tooltip": {"mode": "multi"}},
         "targets": [{"datasource": DS, "expr": e, "legendFormat": l, "refId": chr(65 + i)} for i, (e, l) in enumerate(targets)]}
    if maxv is not None:
        p["fieldConfig"]["defaults"]["max"] = maxv
    if repeat:
        p["repeat"] = repeat
        p["repeatDirection"] = "h"
    if description:
        p["description"] = description
    if thresholds:
        p["fieldConfig"]["defaults"]["thresholds"] = steps(thresholds)
        p["fieldConfig"]["defaults"]["custom"]["thresholdsStyle"] = {"mode": "dashed"}
    if negative_refs:
        # Writes / sent below the axis; the minimum has to go so it can go negative.
        del p["fieldConfig"]["defaults"]["min"]
        for ref in negative_refs:
            p["fieldConfig"]["overrides"].append({
                "matcher": {"id": "byFrameRefID", "options": ref},
                "properties": [{"id": "custom.transform", "value": "negative-Y"}]})
    for name in bold:
        p["fieldConfig"]["overrides"].append({
            "matcher": {"id": "byName", "options": name},
            "properties": [{"id": "custom.lineWidth", "value": 2}, {"id": "custom.fillOpacity", "value": 0}]})
    return p


def stat(title, expr, unit, x, y, w, h=4, thresholds=None, kind="stat", maxv=None, decimals=None):
    pid[0] += 1
    defaults = {"unit": unit, "thresholds": steps(thresholds or [(None, "text")]),
                "color": {"mode": "thresholds"}}
    if maxv is not None:
        defaults["min"], defaults["max"] = 0, maxv
    if decimals is not None:
        defaults["decimals"] = decimals
    p = {"id": pid[0], "type": kind, "title": title, "datasource": DS,
         "gridPos": {"x": x, "y": y, "w": w, "h": h},
         "fieldConfig": {"defaults": defaults, "overrides": []},
         "options": {"reduceOptions": {"calcs": ["lastNotNull"], "fields": "", "values": False},
                     "colorMode": "value", "graphMode": "area", "textMode": "value"},
         "targets": [{"datasource": DS, "expr": expr, "refId": "A", "instant": False}]}
    return p


def steps(pairs):
    return {"mode": "absolute", "steps": [{"value": v, "color": c} for v, c in pairs]}


def row(title, y, collapsed=False, panels=None):
    pid[0] += 1
    return {"id": pid[0], "type": "row", "title": title, "collapsed": collapsed,
            "gridPos": {"x": 0, "y": y, "w": 24, "h": 1}, "panels": panels or []}


def dash(uid, title, variables, panels):
    return {"uid": uid, "title": title, "tags": ["homelab"], "timezone": "browser",
            "schemaVersion": 39, "version": 1, "refresh": "30s", "time": {"from": "now-24h", "to": "now"},
            "templating": {"list": variables}, "panels": panels, "editable": True}


# ── Proxmox (InfluxDB push from the PVE Metric Server) ───────────────────────
# Labels (checked against a live PVE 8/9 push):
#   nodes:    cpustat_*, memory_*, nics_*      {object="nodes", host=<node>, instance=<nic>}
#   guests:   system_*                         {object="qemu"|"lxc", host=<guest>, nodename=<node>, vmid}
#   storages: system_used/total/avail          {object="storages", host=<storage>, nodename=<node>, type}

def bargauge(title, expr, legend, unit, x, y, w, h, thresholds, maxv=None):
    pid[0] += 1
    defaults = {"unit": unit, "min": 0, "thresholds": steps(thresholds), "color": {"mode": "thresholds"}}
    if maxv is not None:
        defaults["max"] = maxv
    return {"id": pid[0], "type": "bargauge", "title": title, "datasource": DS,
            "gridPos": {"x": x, "y": y, "w": w, "h": h},
            "fieldConfig": {"defaults": defaults, "overrides": []},
            "options": {"orientation": "horizontal", "displayMode": "gradient", "showUnfilled": True,
                        "reduceOptions": {"calcs": ["lastNotNull"], "fields": "", "values": False}},
            "targets": [{"datasource": DS, "expr": expr, "legendFormat": legend, "refId": "A"}]}


def stat_multi(title, expr, legend, unit, x, y, w, h=4, thresholds=None, decimals=None):
    """Stat panel with one value per series (e.g. per node), labelled by `legend`."""
    p = stat(title, expr, unit, x, y, w, h=h, thresholds=thresholds, decimals=decimals)
    p["targets"][0]["legendFormat"] = legend
    p["options"]["textMode"] = "value_and_name"
    return p


def guest_table(title, columns, x, y, w, h):
    """Instant table, one row per guest. columns: [(header, expr, unit, thresholds|None), ...]."""
    pid[0] += 1
    targets, overrides, rename = [], [], {"host": "guest", "object": "type"}
    for i, (header, expr, unit, th) in enumerate(columns):
        ref = chr(65 + i)
        targets.append({"datasource": DS, "expr": expr, "refId": ref, "format": "table", "instant": True, "range": False})
        rename[f"Value #{ref}"] = header
        props = [{"id": "unit", "value": unit}]
        if th:
            props += [{"id": "thresholds", "value": steps(th)},
                      {"id": "custom.cellOptions", "value": {"type": "color-text"}}]
        overrides.append({"matcher": {"id": "byName", "options": header}, "properties": props})
    return {"id": pid[0], "type": "table", "title": title, "datasource": DS,
            "gridPos": {"x": x, "y": y, "w": w, "h": h},
            "fieldConfig": {"defaults": {"custom": {"align": "auto"}}, "overrides": overrides},
            "options": {"showHeader": True, "sortBy": [{"displayName": columns[0][0], "desc": True}]},
            "transformations": [
                {"id": "merge", "options": {}},
                {"id": "organize", "options": {
                    "excludeByName": {"Time": True, "nodename": True, "__name__": True},
                    "indexByName": {"host": 0, "object": 1, "vmid": 2},
                    "renameByName": rename}},
            ],
            "targets": targets}


NIC = 'instance!~"lo|veth.*|tap.*|fwbr.*|fwpr.*|fwln.*|vmbr.*"'
N = 'object="nodes",host="$node"'
G = 'object=~"qemu|lxc",nodename="$node",host=~"$guest"'
ST = 'object="storages",nodename="$node"'
TOP = 5
PCT_LOAD = [(None, "green"), (70, "yellow"), (90, "red")]
PCT_FULL = [(None, "green"), (80, "yellow"), (90, "red")]


def running(expr):
    """Keep only guests that are running (stopped guests report uptime 0)."""
    return f'({expr}) and on(vmid) (system_uptime{{{G}}} > 0)'


def top(expr, by="avg"):
    """The TOP running guests by their average over the selected time range, drawn
    over time. Picking by range average keeps the same guests on the chart."""
    e = running(expr)
    return f'{e} and on(vmid) topk({TOP}, {by}_over_time(({e})[$__range:]))'


def rate(m):
    return f'rate({m}{{{G}}}[$__rate_interval])'


prox = dash("homelab-proxmox", "Proxmox", [
    var("node", 'label_values(cpustat_cpu{object="nodes"}, host)', "node"),
    # Running guests on the node only: query_result + regex pulls `host` out of each result line.
    var("guest", 'query_result(system_uptime{object=~"qemu|lxc",nodename="$node"} > 0)', "guest",
        multi=True, include_all=True, regex='/\\bhost="([^"]+)"/'),
], [
    row("All nodes", 0),
    stat_multi("CPU", 'cpustat_cpu{object="nodes"} * 100', "{{host}}", "percent", 0, 1, 6, thresholds=PCT_LOAD, decimals=0),
    stat_multi("Memory", '100 * memory_memused{object="nodes"} / memory_memtotal{object="nodes"}', "{{host}}", "percent", 6, 1, 6,
               thresholds=PCT_LOAD, decimals=0),
    stat_multi("Running guests", 'count by (nodename) (system_uptime{object=~"qemu|lxc"} > 0)', "{{nodename}}", "none", 12, 1, 6),
    stat_multi("Fullest storage", 'max by (nodename) (100 * system_used{object="storages"} / (system_total{object="storages"} > 0))',
               "{{nodename}}", "percent", 18, 1, 6, thresholds=PCT_FULL, decimals=0),

    row("Node $node", 5),
    panel("CPU", [(f'cpustat_cpu{{{N}}} * 100', "cpu"), (f'cpustat_iowait{{{N}}} * 100', "iowait")], "percent", 0, 6, maxv=100,
          thresholds=PCT_LOAD, bold=("cpu",),
          description="iowait: time the CPU sat idle waiting on disk. Sustained iowait points at slow storage."),
    panel("Memory", [(f'memory_memused{{{N}}}', "used"), (f'memory_arcsize{{{N}}}', "ZFS ARC"),
                     (f'memory_swapused{{{N}}}', "swap used"), (f'memory_memtotal{{{N}}}', "total")], "bytes", 12, 6,
          bold=("total",),
          description="ZFS ARC is cache: it counts as used but is released when guests need memory."),
    panel("Network (in ↑ out ↓)", [(f'rate(nics_receive{{{N},{NIC}}}[$__rate_interval])', "{{instance}} in"),
                                   (f'rate(nics_transmit{{{N},{NIC}}}[$__rate_interval])', "{{instance}} out")],
          "Bps", 0, 14, negative_refs=("B",)),
    panel("Load average", [(f'cpustat_avg1{{{N}}}', "1m"), (f'cpustat_avg5{{{N}}}', "5m"), (f'cpustat_avg15{{{N}}}', "15m"),
                           (f'cpustat_cpus{{{N}}}', "cores")], "short", 12, 14, bold=("cores",),
          description="Load above the core count means work is queueing."),
    bargauge("Storage used", f'100 * system_used{{{ST}}} / (system_total{{{ST}}} > 0)', "{{host}} ({{type}})", "percent",
             0, 22, 12, 8, PCT_FULL, maxv=100),
    panel("Storage used over time", [(f'100 * system_used{{{ST}}} / (system_total{{{ST}}} > 0)', "{{host}}")], "percent", 12, 22,
          maxv=100, thresholds=PCT_FULL),

    row("Running guests on $node", 30),
    guest_table("Running guests (now)", [
        ("CPU", running(f'system_cpu{{{G}}} * 100'), "percent", PCT_LOAD),
        ("Memory", running(f'100 * system_mem{{{G}}} / (system_maxmem{{{G}}} > 0)'), "percent", PCT_LOAD),
        ("Disk", running(f'100 * system_disk{{{G}}} / (system_maxdisk{{{G}}} > 0)'), "percent", PCT_FULL),
        ("Net in", running(rate("system_netin")), "Bps", None),
        ("Net out", running(rate("system_netout")), "Bps", None),
        ("Uptime", running(f'system_uptime{{{G}}} * 1'), "s", None),
    ], 0, 31, 24, 10),
    panel(f"Top {TOP} guests: CPU", [(top(f'system_cpu{{{G}}} * 100'), "{{host}}")], "percent", 0, 41),
    panel(f"Top {TOP} guests: memory", [(top(f'system_mem{{{G}}}'), "{{host}}")], "bytes", 12, 41),
    panel(f"Top {TOP} guests: network (in + out)", [(top(f'({rate("system_netin")} + {rate("system_netout")})'), "{{host}}")],
          "Bps", 0, 49),
    panel(f"Top {TOP} guests: disk I/O (read + write)", [(top(f'({rate("system_diskread")} + {rate("system_diskwrite")})'), "{{host}}")],
          "Bps", 12, 49),
    panel(f"Top {TOP} guests: CPU pressure", [(top(f'system_pressurecpusome{{{G}}}', by="max"), "{{host}}")], "percent", 0, 57,
          description="Share of time the guest had work waiting for CPU. Above ~10% sustained, it is short on CPU."),
    panel(f"Top {TOP} guests: I/O pressure", [(top(f'system_pressureiosome{{{G}}}', by="max"), "{{host}}")], "percent", 12, 57,
          description="Share of time the guest was stalled waiting on disk."),
])


# ── TrueNAS SCALE (Graphite export) ──────────────────────────────────────────
# Names look like truenas.<namespace>.<chart>[.<sub>].<dimension>, e.g.
#   truenas.nas.truenas_disk_temp._serial_lunid_ZJV0JCD3_5000c500b05b986e.temp
# Values are already per-second (netdata exports averages), so no rate().
# Netdata stores "outgoing" dimensions (net sent, disk writes) as negative
# numbers; abs() them and let the panel's negative-Y override place them.

def tn(path):
    """Selector for metric names under the TrueNAS prefix. `path` is a PromQL regex
    with dots written as \\\\. (escaped once for PromQL, once for the regex)."""
    return '{__name__=~"truenas\\\\.$ns\\\\.' + path + '"}'


def tn1(path):
    """Selector for one exact metric name (no regex)."""
    return '{__name__="truenas.$ns.' + path + '"}'


def by_name(expr, label, regex):
    """Copy a capture group from the metric name into a label, for legends."""
    return f'label_replace({expr}, "{label}", "$1", "__name__", "{regex}")'


def ab(expr):
    return f"abs({expr})"


def disk(expr):
    e = by_name(expr, "disk", ".*_serial_lunid_([^_]+)_.*")
    for serial, name in DISK_NAMES.items():
        e = f'label_replace({e}, "disk", "{name}", "disk", "{serial}")'
    return e


TEMP_DISK = [(None, "green"), (45, "yellow"), (55, "red")]
TEMP_CPU = [(None, "green"), (70, "yellow"), (85, "red")]
NET_EXCLUDE = '__name__!~".*\\\\.net\\\\.(br_|veth|docker|lo\\\\.).*"'
net_sel = lambda d: '{__name__=~"truenas\\\\.$ns\\\\.net\\\\.[^.]+\\\\.' + d + '", ' + NET_EXCLUDE + '}'

explore = [panel("$metric", [('{__name__=~"$metric"}', "{{__name__}}")], "short", 0, 49, w=12, h=8, repeat="metric")]

truenas = dash("homelab-truenas", "TrueNAS", [
    var("ns", 'label_values({__name__=~"truenas\\\\..*"}, __name__)', "host", regex="/^truenas\\.([^.]+)\\./"),
    {"name": "filter", "label": "explore filter", "type": "textbox", "query": "", "current": {"text": "", "value": ""}, "hide": 0},
    var("metric", 'label_values({__name__=~"truenas\\\\.$ns\\\\..*$filter.*"}, __name__)', "explore metric", multi=True),
], [
    row("Overview", 0),
    stat("Uptime", tn1("system.uptime.uptime"), "s", 0, 1, 5, decimals=0),
    stat("Pool used", f'100 * {tn1("truenas_pool.usage.used")} / {tn1("truenas_pool.usage.total")}', "percent", 5, 1, 5,
         thresholds=[(None, "green"), (80, "yellow"), (90, "red")], kind="gauge", maxv=100),
    stat("ARC size", tn1("truenas_arcstats.size.size"), "bytes", 10, 1, 5),
    stat("Hottest disk", f'max({tn("truenas_disk_temp\\\\..*\\\\.temp")})', "celsius", 15, 1, 5, thresholds=TEMP_DISK),
    stat("CPU temperature", tn1("cputemp.temperatures.cpu"), "celsius", 20, 1, 4, thresholds=TEMP_CPU),

    row("Disks", 5),
    panel("Disk temperature", [(disk(tn("truenas_disk_temp\\\\..*\\\\.temp")), "{{disk}}")], "celsius", 0, 6,
          thresholds=TEMP_DISK),
    panel("Disk throughput (read ↑ write ↓)", [
        (ab(disk(tn("truenas_disk_stats\\\\._serial_lunid_[^.]+\\\\.reads"))), "{{disk}} read"),
        (ab(disk(tn("truenas_disk_stats\\\\._serial_lunid_[^.]+\\\\.writes"))), "{{disk}} write"),
    ], "KiBs", 12, 6, negative_refs=("B",)),
    panel("Disk busy", [(disk(tn("truenas_disk_stats\\\\.busy\\\\..*\\\\.busy")), "{{disk}}")], "ms", 0, 14,
          description="Milliseconds per second the disk was busy: 1000 ms means 100% busy."),
    panel("Disk IOPS (read ↑ write ↓)", [
        (ab(disk(tn("truenas_disk_stats\\\\.ops\\\\..*\\\\.read_ops"))), "{{disk}} read"),
        (ab(disk(tn("truenas_disk_stats\\\\.ops\\\\..*\\\\.write_ops"))), "{{disk}} write"),
    ], "iops", 12, 14, negative_refs=("B",)),

    row("Pool & memory", 22),
    panel("Pool usage", [(tn1("truenas_pool.usage.used"), "used"), (tn1("truenas_pool.usage.total"), "total")], "bytes", 0, 23, w=8,
          bold=("total",)),
    panel("Memory", [
        (f'{tn1("truenas_meminfo.total.total")} - {tn1("truenas_meminfo.available.available")} - {tn1("truenas_arcstats.size.size")}',
         "services"),
        (tn1("truenas_arcstats.size.size"), "ZFS ARC"),
        (tn1("truenas_meminfo.total.total"), "total"),
    ], "bytes", 8, 23, w=8, bold=("total",),
          description="services: memory used by TrueNAS and apps. ZFS ARC is cache that is given back when services need it. "
                      "(TrueNAS's 'available' leaves the ARC out, so it's subtracted here.)"),
    panel("ARC hit ratio", [
        (tn1("truenas_arcstats.ddh_p.ddh"), "data"),
        (tn1("truenas_arcstats.dmh_p.dmh"), "metadata"),
        (tn1("truenas_arcstats.l2hit_p.l2hit"), "L2ARC"),
    ], "percent", 16, 23, w=8, maxv=100,
          description="Share of reads served from RAM (ARC) or the L2ARC cache device. Higher is better."),

    row("CPU & network", 31),
    panel("CPU usage", [(by_name(tn("truenas_cpu_usage\\\\.cpu\\\\.cpu[0-9]*"), "core", ".*\\\\.(cpu[0-9]*)$"), "{{core}}")],
          "percent", 0, 32, maxv=100, bold=("cpu",),
          description="'cpu' is the whole CPU; cpu0… are individual cores."),
    panel("CPU temperature", [(by_name(tn("cputemp\\\\.temperatures\\\\.cpu[0-9]*"), "core", ".*\\\\.(cpu[0-9]*)$"), "{{core}}")],
          "celsius", 12, 32, thresholds=TEMP_CPU, bold=("cpu",)),
    panel("Load average", [(by_name(tn("system\\\\.load\\\\.load[0-9]+"), "period", ".*\\\\.load([0-9]+)$"), "{{period}}m")],
          "short", 0, 40),
    panel("Network (in ↑ out ↓)", [
        (ab(by_name(net_sel("received"), "iface", ".*\\\\.net\\\\.([^.]+)\\\\..*")), "{{iface}} in"),
        (ab(by_name(net_sel("sent"), "iface", ".*\\\\.net\\\\.([^.]+)\\\\..*")), "{{iface}} out"),
    ], "Kbits", 12, 40, negative_refs=("B",)),

    row("Explore: any TrueNAS metric (set 'explore filter' / 'explore metric' above)", 48, collapsed=True, panels=explore),
])

for d in (prox, truenas):
    with open(os.path.join(OUT, f"{d['uid']}.json"), "w") as f:
        json.dump(d, f, indent=2)
        f.write("\n")
print(f"wrote {OUT}/homelab-proxmox.json and homelab-truenas.json")
