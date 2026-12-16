# Homelab Dashboard

Personal home dashboard (burkii.home): sleep and training, lights, TV and camera, a Spanish trainer, and the homelab itself — Proxmox hosts with auto-discovered LXCs/VMs, historical graphs, Minecraft servers and ntfy alerting.

## Today and the areas

The landing page is **Today**, a daily brief: a one-line summary of the day ("3 meetings, first at 09:30"), the weather with hourly rain bars to 19:00 (at least 12 hours), last night's sleep (time asleep, bed to wake, efficiency, HRV against the last 7 nights, resting heart rate) and today's agenda with the current or next meeting highlighted. It comes from `/api/brief`, where the calendar, Oura and weather modules each add a `brief()` next to their card. Anything down or degraded gets its own red line; everything else is one summary line, and **More** opens one card per enabled feature, grouped into four areas.

| Area | Cards |
|---|---|
| **me** | sleep (Oura), fitness, calendar |
| **home** | weather, lights, tv, camera, chat |
| **learn** | español |
| **lab** | machines (monitoring), Minecraft servers, network |

The lab folds into a single "all systems up" line while nothing there needs attention, and opens by itself when a machine is down or an alert fires (you can also open it by hand; that choice is remembered in the browser). Each card shows one number or headline; the details are on the page behind it.

**Navigation.** Wide windows have a sidebar with every area and page; phones and the iPhone Duo cover screen have a tab bar (an area with several pages opens a sheet). Press **⌘K** (Ctrl+K), or the search button, for the command bar: jump to a page, switch theme, open the TV remote, camera or weather, and switch lights, scenes and the TV.

**Look.** Every page is the same shell: JetBrains Mono, Rajdhani headlines, `[burkii.home]`, `$` prompts and `>` section marks, in the theme's colours. The lab pages add scanlines and full glows. Today, me, home and learn are calmer: no scanlines, a faint glow on dark themes (none on Latte), and cards with a left edge and a `> label` in their area's colour. Themes: auto, Dracula, Catppuccin Latte, Nord, Tokyo Night. To adjust the calm style, edit the `--calm-*` tokens (`--calm-glow`, `--calm-radius`, `--calm-gap`) in the "Calm style" block of `public/theme.css`; colours come from the theme blocks above it. Set `ownerName` in `config.js` to be greeted by name on Today.

Only features with a block in `config.js` appear. Personal areas (Oura, fitness, calendar) follow their `cfAccessEmails`: through Cloudflare Access, other users see neither the cards nor the menu entries.

## Calendar

`/calendar` shows the next two weeks from any number of calendars, merged and colour-coded, and the Today card shows what's on now, what's next and today's all-day events. Calendars are read from their private iCal (ICS) links, so there is no account login and nothing to authorise: Google ("Secret address in iCal format" in the calendar's settings), iCloud (Share Calendar → Public Calendar), Outlook (Settings → Calendar → Shared calendars → Publish a calendar), Fastmail, Proton, Nextcloud and anything else that exports ICS. Add a `calendar` block to `config.js` (see `config.example.js`).

Read-only. Feeds are fetched by the server every 10 minutes (`refreshMinutes`). Recurring events, time zones, moved or cancelled instances and all-day events are handled. The links are secrets: they stay in `config.js` and never reach the browser. When a feed fails, its last good copy is kept and the Today card says it isn't updating. The toggles on `/calendar` hide a calendar on every device and on Today: the list is kept on the server (`data/calendar-hidden.json`, `GET`/`PUT /api/calendar/hidden`). A hidden calendar is left out of the brief, its card and its "not updating" warnings, and stays in the `/calendar` legend so it can be turned back on. Google refreshes its secret address only every few hours, so new Google events can take that long to show up.

Without published links: `calendar.macExport` reads the file the Mac pushes (`mac/calendar-export`, EventKit), which holds every calendar the Mac's Calendar app shows, Exchange and subscriptions included. It is reread when it changes; when it is missing, malformed or older than `maxAgeMinutes` (default 30), those calendars show as not updating and the last good copy is kept. It covers 7 days back to 90 days ahead; the page's arrows beyond that show an empty range. Notes, attendees, organiser and alarms never leave the Mac. Mac-side setup: `mac/README.md` → "Calendar pipeline (Mac side)". ICS feeds and the Mac export can be mixed; a Mac calendar whose name matches a feed gets " (mac)".

## Prerequisites

- Node.js 20+ (Ubuntu 24: `apt install nodejs npm`)
- Network reachability from this host to every Proxmox node on API port 8006 (HTTPS)

## Install

```bash
git clone <this-repo> /opt/homelab-monitoring
cd /opt/homelab-monitoring
npm install
cp config.example.js config.js
```

`config.js` is gitignored — your secrets stay local. `config.example.js` is the tracked template.

## Create a read-only Proxmox API token

For each Proxmox host you want to monitor:

1. Log into the Proxmox web UI as root.
2. **Datacenter → Permissions → Users → Add** — realm `pve`, user `dashboard`. Submit.
3. **Datacenter → Permissions → API Tokens → Add** — user `dashboard@pve`, token ID `readonly`, **uncheck "Privilege Separation"**. Submit.
4. **Copy the secret** shown in the popup — you will only see it once.
5. **Datacenter → Permissions → Add → User Permission** — path `/`, user `dashboard@pve`, role `PVEAuditor`, propagate checked.

The token's full ID is `dashboard@pve!readonly` and goes in `config.js` as `tokenId`, paired with the secret in `tokenSecret`.

## Configure

Edit `config.js`. Replace every `REPLACE_ME` with actual values:

- `machines[].name` — **must match the Proxmox node hostname exactly** (visible in the Proxmox UI under Datacenter → Summary). Used in the Proxmox API paths and to filter `/cluster/resources`.
- `machines[].label` — optional; friendlier display name shown on the dashboard card and in ntfy alert titles. Defaults to `name`.
- `machines[].host` — IP address or DNS name of the Proxmox node
- `machines[].tokenSecret` — Proxmox API token secret
- `machines[].primaryUrl` — optional; makes the machine card name a clickable link to the web UI
- `guestLinks[]` — optional; overlay a URL + icon onto an auto-discovered LXC/VM so its row becomes clickable. The `guest` field must match the LXC/VM name in Proxmox.

**Guests are auto-discovered.** Every LXC and VM on your Proxmox hosts appears in the dashboard with live stats — no config needed. You only add `guestLinks` entries for guests you want to make clickable.

## Run

```bash
node server.js
```

Open `http://<this-host>:3000/` in a browser.

Test: `npm test` runs the unit tests for the Proxmox parser, poller, storage, and alerts.

## systemd service

```bash
sudo cp homelab-dashboard.service /etc/systemd/system/
sudo useradd --system --home /opt/homelab-monitoring --shell /usr/sbin/nologin dashboard
sudo chown -R dashboard:dashboard /opt/homelab-monitoring
sudo systemctl daemon-reload
sudo systemctl enable --now homelab-dashboard
sudo systemctl status homelab-dashboard
```

Logs: `journalctl -u homelab-dashboard -f`

## Service icons

Drop SVG files into `public/icons/` matching the `icon` filenames in `guestLinks[]` (e.g. `plex-light.svg`). Missing files fall back to a 3-character text label derived from the guest name. Browse `selfh.st/icons/` for an open-source icon pack covering most self-hosted services.

## Historical graphs

Every poll persists CPU / memory / disk / network for every machine **and** every auto-discovered guest into a local SQLite file at `data/dashboard.db`. Click the graph button on any machine card or guest row to open a chart modal with a range picker (1h / 24h / 7d / 30d), overlaid CPU, memory, rx, and tx lines, and drag-to-zoom.

Retention is tiered to keep disk use bounded:

| Tier | Resolution | Retention |
|---|---|---|
| Hot | 10s | 24 hours |
| Warm | 1 minute | 7 days |
| Cold | 10 minutes | 30 days |

A background rollup runs every 5 minutes: data aging out of a tier is averaged into the next tier, then the previous tier is pruned. Expected steady-state disk footprint is roughly **60 MB for 25 entities**, scaling linearly (~100 MB at 40, ~150 MB at 60).

`data/` is in `.gitignore` and backed by SQLite WAL — safe across restarts, no migration needed when the schema is unchanged.

## Metrics stack: VictoriaMetrics, Grafana, TrueNAS (optional)

`deploy/metrics/` sets up VictoriaMetrics and Grafana. Install them natively in the dashboard LXC with `install-native.sh`, or with docker-compose on another host. Proxmox pushes into it with its built-in **Metric Server**, and TrueNAS SCALE with its **Graphite reporting exporter**, so neither needs an agent. Grafana comes with a Proxmox dashboard and a TrueNAS dashboard already set up.

When `config.metrics` is set:

- Proxmox chart history is read from VictoriaMetrics, which keeps 1 year of data. Proxmox samples are no longer written to SQLite.
- Every chart modal gets a **grafana ↗** link.

A `type: "truenas"` machine shows live pool usage and health from the TrueNAS API. It alerts through ntfy when a pool leaves `ONLINE` or TrueNAS raises a critical alert.

Full setup: [`deploy/metrics/README.md`](deploy/metrics/README.md).

## Alerting (ntfy)

Push notifications to an [ntfy](https://ntfy.sh) topic when a rule fires or resolves. Add an `alerts` block to `config.js`:

```js
alerts: {
  ntfy: {
    url: "https://ntfy.sh/your-private-topic",
    firingPriority: "high",
    resolvedPriority: "default",
    firingTags: ["warning"],
    resolvedTags: ["white_check_mark"],
  },
  defaults: {
    cpuPct: 90,
    memPct: 90,
    diskPct: 90,
    forMs: 5 * 60 * 1000,
    reachability: true,
  },
  overrides: [
    { machine: "proxmox-internal", guest: "plex-lxc", cpuPct: 95 },
    // Mute every alert for an on-demand guest you spin up and shut down frequently:
    { machine: "proxmox-internal", guest: "test-vm", mute: true },
    // Machine-level mute silences the host and all its guests:
    // { machine: "proxmox-dmz", mute: true },
  ],
},
```

A threshold must hold continuously for `forMs` before firing. Reachability (scrape failure / machine down) fires immediately. One notification on fire, one on resolve — no re-notify. Events persist to SQLite (`alert_events` table, keeps last 1000 rows or 90 days) and render in the dashboard's **Alerts** section (active list + collapsible history). Omit the `alerts` block entirely to disable.

For machines that report health (TrueNAS), a `health` alert fires immediately when a pool isn't `ONLINE` or TrueNAS has an active CRITICAL alert. Set `health: false` on an override to silence it.

`mute: true` on an override skips all evaluation (cpu/mem/disk/reachability) for that machine/guest. Any alerts already firing for it auto-resolve on the next poll, so they clear from ntfy and the active list. Drop the override to re-enable.

Guests deleted from Proxmox are detected automatically: on the next poll where the host is reachable but the guest is no longer in `/cluster/resources`, any stuck firing alerts for it auto-resolve and its state is forgotten. No manual cleanup needed when you destroy an LXC/VM.

## Weather widget (landing page)

Optional weather chip in the landing-page header showing current temperature + conditions, with a click-to-open dropdown that has feels-like, humidity, wind, sunrise/sunset, and a 7-day forecast. Powered by [Open-Meteo](https://open-meteo.com) — no API key.

Add a `weather` block to `config.js`:

```js
weather: {
  latitude: 40.7128,
  longitude: -74.0060,
  label: "home",        // optional; shown in the dropdown
  unit: "fahrenheit",   // optional; "celsius" (default) | "fahrenheit"
},
```

The server proxies Open-Meteo and caches the response for 10 minutes; if a refresh fails it serves the last good response with a `cached — last fetch failed` notice. Omit the block to hide the chip entirely.

## Hue lights via Home Assistant

Optional `/lights` page that lists, controls, and live-updates Philips Hue (or any HA-managed) lights and scenes through a thin proxy in front of Home Assistant. The dashboard never sees the HA token; the backend holds a single WebSocket to HA and fans events out to all connected browsers via Server-Sent Events.

**Mint a token**

1. Open HA → click your user avatar (bottom-left) → **Long-Lived Access Tokens**.
2. Create Token, name it `dashboard`, copy the value (shown once).

**Configure**

Uncomment the `homeAssistant` block in `config.js`:

```js
homeAssistant: {
  url: "http://homeassistant.local:8123",
  token: "paste-long-lived-token-here",
},
```

Restart the dashboard. A `lights` link appears in the header; `/lights` is also reachable directly. Omit the block entirely to disable.

**How it works**

- Backend opens one WS to `<HA_URL>/api/websocket`, authenticates with the long-lived token, fetches the area / device / entity registries, subscribes to `state_changed` (filtered to `light.*` and `scene.*`), and reconnects with exponential backoff (1s → 30s, jittered) on disconnect.
- REST commands go through `POST /api/lights/:entity_id` (`{ on?, brightness_pct?, rgb_color? }`) and `POST /api/scenes/:entity_id/activate`. Brightness is `0..100` on the wire and converted to HA's `0..255` server-side.
- The frontend subscribes to `GET /api/lights/stream` (SSE). The first event is a full snapshot; subsequent events are per-entity diffs. Multiple tabs share the single upstream WS.
- When HA is unreachable, the page shows a `home-assistant offline — reconnecting…` banner; commands still queue but `GET /api/lights` returns `503 Home Assistant offline` until the WS reconnects.
- Lights/scenes are grouped by HA "area". Anything without an area lands in `Unassigned`. Color picker is shown only for bulbs whose `supported_color_modes` includes `hs`/`rgb`/`rgbw`/`rgbww`/`xy`. Unreachable bulbs (`state == "unavailable"`) render greyed out and disabled.

### TV remote

Set `config.tv` (requires `homeAssistant`) to mount a TV-remote button in the top bar of `/` and `/lights`. The remote drives `media_player.*` entities — power, volume, mute, and a configurable 2×2 grid of one-tap source shortcuts (HDMI inputs, apps). See `config.example.js` for the schema.

### Camera feed

Set `config.camera` to add a camera button next to the TV button on `/` and `/lights`. Tapping it opens a live view of a webcam plugged into the Proxmox host. It is view-only: no recording, nothing written to disk.

**How it works:** `GET /api/camera/stream` serves an MJPEG stream (`multipart/x-mixed-replace`) that a plain `<img>` renders, so it works in every browser including iOS Safari. One `ffmpeg` process reads the V4L2 device and fans frames out to all viewers. It starts when the first viewer opens the feed and stops 5 s after the last one closes it, so the camera sits idle otherwise. If ffmpeg fails (device missing, permission denied, camera unplugged), the viewer shows the error and a retry button. `GET /api/camera/status` returns `{ running, viewers, lastError }`.

**1. Pass the webcam into the dashboard LXC** (on the Proxmox host, as root):

```bash
ls -l /dev/video*                 # a webcam usually makes 2 nodes; the first (video0) is the picture,
v4l2-ctl --list-devices           #   the second is metadata (apt install v4l-utils for v4l2-ctl)
./tools/camera-passthrough/setup-lxc-camera.sh <ctid> /dev/video0
pct reboot <ctid>
```

On Proxmox VE 8.1+ the script adds a native device passthrough entry, which is the same as **Container → Resources → Add → Device Passthrough** in the UI with path `/dev/video0` and GID in CT `44`. It works for unprivileged containers. On older versions it appends the raw `lxc.cgroup2.devices.allow: c 81:* rwm` + `lxc.mount.entry` lines instead.

If you have more than one video device, the `/dev/videoN` numbering can change between host reboots. Check `ls -l /dev/v4l/by-id/` to see which node is your webcam.

**2. Inside the LXC:**

```bash
apt install ffmpeg
ls -l /dev/video0                         # should be crw-rw---- root video
usermod -aG video dashboard               # the service user needs the video group
sudo cp homelab-dashboard.service /etc/systemd/system/   # now includes SupplementaryGroups=video
systemctl daemon-reload && systemctl restart homelab-dashboard
```

Quick test without the dashboard: `sudo -u dashboard ffmpeg -f v4l2 -i /dev/video0 -frames:v 1 /tmp/test.jpg`.

**3. Configure** (see `config.example.js`; every field is optional):

```js
camera: {
  device: "/dev/video0",
  label: "living room",
  inputFormat: "mjpeg",   // most USB webcams only reach 720p+ at a usable fps in MJPEG
},
```

Other knobs: `width` (max output width, default 1280), `fps` (default 10), `quality` (JPEG q 2–31, default 7). Bandwidth is roughly 50–150 KB per frame at 720p, so about 0.5–1.5 MB/s per viewer at 10 fps. Lower `fps`/`width` if it's choppy on Wi-Fi. `npm run dev` shows the viewer with an ffmpeg test pattern in place of a real camera.

### Spanish trainer

Set `config.spanishTrainer` to mount a B1–B2 Spanish conversation tutor at `/espanol`. An "ES" button appears on `/chat` only when the block is present; remove it to hide the page entirely.

The tutor corrects mistakes, stays mostly in Spanish, and translates or explains on request. It talks directly to your Ollama server using a built-in tutor system prompt — completely independent of the nabu home-control conversation agent.

**Prerequisite — Ollama reachable from the dashboard host**

Ollama runs on its own machine; Home Assistant already reaches it across the network, which means it is normally already bound to all interfaces (`OLLAMA_HOST=0.0.0.0`). Point `ollamaUrl` at it (`http://<ollama-host>:11434`) and confirm the dashboard host has a route and firewall allowance to that port. `model` must match a model you have pulled on that Ollama instance.

**Voice**

Replies include a tap-to-hear speaker button that uses browser speech synthesis (iOS ships good Spanish voices). For speaking practice, add a Spanish keyboard on your iPhone and use the keyboard's dictation mic — iOS dictation language follows the active keyboard, not the page language.

**Config** (see `config.example.js` for the commented template):

- `ollamaUrl` — required; `http://<ollama-host>:11434`
- `model` — required; a model pulled on that Ollama (e.g. `"llama3.1"`)
- `systemPrompt` — optional; overrides the default tutor prompt
- `voice` — optional TTS BCP-47 hint (default `"es-ES"`)
- `temperature` — optional (default `0.7`)

## Minecraft servers (analytics, console, whitelist, live logs)

The `servers` array in `config.js` mounts one analytics + admin page per
Minecraft server at `/plan/<id>` — charts, and optionally an allowlisted
RCON console, a whitelist manager, and a live server-log tail. Any number of
servers is supported; each page shows a small nav to switch between them,
and `/monitoring` renders a "`<label>` analytics →" link on each server's
guest row. RCON passwords stay server-side; the browser only ever talks to
the dashboard.

Charts come from one of two sources per server:

- **Plan Player Analytics** (`plan` block) — full analytics: playerbase
  groups, per-player playtime/sessions table, world metrics. Plan runs on
  **Paper/Spigot/Folia, Fabric, and Sponge** — there is **no native Forge
  build** ([supported platforms](https://github.com/plan-player-analytics/Plan)),
  so Forge modpacks can't use this.
- **Built-in RCON sampler** (no `plan` block) — the dashboard polls the
  server over its existing RCON connection every 30s (`list` for players
  online, `forge tps` or `tps` for TPS/tick time — auto-detected) and stores
  the samples in its own SQLite, charting players online, TPS, and tick time
  with the usual range picker. Works on any server with RCON, including
  Forge packs; no mods added. No per-player analytics.

```js
servers: [
  {
    id: 'vanilla',              // URL-safe slug → /plan/vanilla
    label: 'Vanilla SMP',
    machine: 'proxmox-dmz',     // optional — links the page to the
    guest: 'mc-server',         //   matching /monitoring guest row
    plan: { url: 'http://10.0.20.87:8804' },
    minecraft: {                // optional — console/whitelist/logs
      rcon: { host: '10.0.20.87', port: 25575, password: '...' },
      logAgent: { url: 'http://10.0.20.87:8127' },   // optional — live logs
    },
  },
  {
    id: 'soulrend',             // a Forge modded pack — no Plan:
    label: 'Soulrend',          //   charts come from the RCON sampler
    machine: 'proxmox-dmz',
    guest: 'soulrend-srv',
    minecraft: {
      rcon: { host: '10.0.20.88', port: 25576, password: '...' },
      logAgent: { url: 'http://10.0.20.88:8128' },
      commandAllowlist: ['whitelist', 'list', 'say', 'tps', 'forge'],
      // sampler: { intervalMs: 30000, tpsCommand: 'forge tps' },  // optional tuning
      // sampler: false,                                           // opt out
    },
  },
],
```

Each entry needs `plan` and/or `minecraft`. The sampler runs automatically
for entries that have `minecraft.rcon` but no `plan`; set
`minecraft.sampler: false` to disable it. Sampler history follows the same
30-day retention as the machine metrics.

**Legacy config**: the old single-server top-level `plan:` + `minecraft:`
blocks auto-migrate at startup into a one-element `servers` array with id
`default` (page at `/plan/default`). No action needed, but new installs
should use `servers`.

### Per-server setup

**1. Charts: install Plan — or rely on the RCON sampler**

- **Paper/Spigot/Folia**: drop the [Plan](https://github.com/plan-player-analytics/Plan)
  plugin jar into `plugins/`. **Fabric/Sponge**: use the matching Plan
  platform jar.
- **Forge packs** (e.g. Soulrend): Plan has no Forge build — omit the `plan`
  block and the dashboard's RCON sampler provides the charts instead
  (players online + TPS + tick time; TPS via Forge's built-in `forge tps`
  command). Nothing to install on the server beyond RCON.

If using Plan: note the web-server port in Plan's config (default 8804) and
set `plan.url` accordingly. If two Minecraft servers run on the **same
host**, give each Plan instance a distinct port. `machine`/`guest` on the
entry are the Proxmox `machines[].name` and guest name of the VM/LXC running
that server — they link the analytics page to its `/monitoring` guest row.

**2. Enable RCON on the Minecraft server**

In the server's `server.properties` (Forge servers use the same file):

```properties
enable-rcon=true
rcon.port=25575
rcon.password=<long random string>
```

Servers sharing a host need distinct `rcon.port` values (e.g. 25575 and
25576). Restart the Minecraft server, then verify the dashboard host can
reach the port: `nc -z <mc-host> 25575`.

**3. (Optional) Install the log agent for live logs**

RCON cannot stream logs, so the live-log section is fed by a tiny
zero-dependency agent that runs on the Minecraft host and tails
`logs/latest.log` (it survives log rotation). Install steps in
`tools/mc-log-agent/README.md`; verify with `curl http://<mc-host>:8127/healthz`.
Run **one agent instance per server**: copy the systemd unit, point each at
its server's log directory, and give each a distinct port (e.g. 8127 and
8128). The dashboard holds a single connection per agent and fans lines out
to all open tabs.

**4. Add the entry to `servers` in `config.js`** and restart the dashboard.
The new page appears at `/plan/<id>` and in the nav of every other server
page.

**Console notes**

- Only the first word of a command is checked against the per-server
  allowlist (default: `whitelist, list, say, msg, tell, kick, tps, seed,
  banlist, difficulty, time, weather, save-all`). Everything else is
  rejected server-side — see SECURITY.md before extending the list.
- `tps` is Paper/Spigot-only; vanilla replies `Unknown command`. On Forge,
  add `forge` to that server's `commandAllowlist` and use `forge tps`.
- Vanilla truncates RCON responses at 4096 bytes, so a very long
  `whitelist list` may be cut short.
- Commands to the same server are serialized (vanilla's RCON misbehaves
  under concurrency); different servers execute independently.

## G2 glasses (Even Realities plugin)

`public/g2/` is an [Even Hub](https://hub.evenrealities.com/) plugin that puts the dashboard on Even Realities G2 glasses. The plugin runs in the Even app on your phone, fetches `/api/g2/brief` and `/api/g2/pages` from this server, and shows one text page at a time on the glasses. First comes the Today page's daily brief, in the phone's own day and time zone:

1. **Today:** date, the same summary sentence as the Today page, the weather (now, high/low, next rain), and last night's sleep (time asleep, HRV against the 7-night median, RHR, efficiency, bed to wake). A night that isn't last night shows only its date.
2. **Agenda:** all-day events, then what's on now or still to come, with start, end, and "now" / "in 20m" for the next one, plus tomorrow's first event. Past events are counted in the subtitle, not listed. A calendar that isn't updating is named in the subtitle.

Then the homelab pages:

3. **Overview:** overall status, then CPU / memory / disk per machine and the number of firing alerts.
4. **Alerts:** shown only while some are firing; oldest first, with how long each has been firing.
5. **One page per machine:** host stats, uptime and load, network, then running guests by CPU (TrueNAS: pools with health). Long guest lists continue on the next page.

On the glasses: **swipe** to change page, **tap** to refresh, **double tap** to close. It refreshes every 15 s on its own. If one of the two sources fails, its last pages stay up, marked STALE. Personal modules keep their access lists (`cfAccessEmails`), as on the Today page. The phone shows a mirror of the current page with the same controls.

**Try it (dev mode, nothing to build).** The dashboard serves the plugin itself at `http://<this-host>:3000/g2/`. Your phone must be on the same network. On any machine with Node:

```bash
npx @evenrealities/evenhub-cli qr --url http://<this-host>:3000/g2/
```

Scan the QR code from the Even app's developer mode. Run `npm install` first so the server can serve the SDK at `/g2/even_hub_sdk.js`. With `npm run dev` the plugin shows mock data.

**Dashboard widget.** The plugin also provides a widget for the glasses Dashboard (Even app 2.5.0+). It shows today's meetings and a small homelab status; weather is left to the stock Dashboard. **Card** view: the greeting (or `2 alerts firing`) with a homelab icon and the up count (`3/3`); the icon is a server stack, or a bell with the alert count. Below it, a ring for the next meeting with its title, time and the meeting after it (`then 23:05 1:1 with Sam`): the ring counts down the last hour before a meeting, shows the start time when it is further off, the share elapsed during one, and a check once the day is done. Then up to 4 rows of the rest of today. The ring and icon are PNGs drawn by the server (`lib/g2_widget_art.js`, SVG rendered with `@resvg/resvg-js`, no fonts needed). **Expanded** view: the greeting and `Homelab 3/3`, a dim line on what's next (`next in 20m` under an hour, `next at 13:30` beyond), then up to 6 rows with longer titles and an end-time column (`to 10:30`, `tomorrow`). Text has no borders, since the Dashboard draws none. Lines are measured in the glasses' font (`@evenrealities/pretext`), cut at a word where one fits, and boxes are whole 28 px widget lines. To check the layout in the Even Hub simulator, open `/g2/widget-preview.html?view=card` (or `expanded`; `&alerts=2` shows the alert title; `&data=<same-origin URL>` draws saved widget JSON). The simulator draws plugin pages, whose lines are 27 px, so the widget's spacing differs slightly on the glasses. The Even app sends no time zone, so the widget uses the server's. The Even app fetches `/api/g2/widget` itself every 60 s while the widget is on the Dashboard. The widget definition is `public/g2/widget/layout.json`, and `/g2/widget/manifest.json` is generated per request so that it points at this server. If the Even app reaches the dashboard at a different address than its data should come from (e.g. behind a reverse proxy), set `g2.publicUrl`. To preview it, open **Even Hub → profile → Developer hub → Widget preview** and scan the same QR code (`http://<this-host>:3000/g2/`, keep the trailing slash). Check both views, then use **Add to Dashboard**.

**Permanent install (`.ehpk`).** Dev mode replaces the glasses' normal functions with the test plugin. For everyday use, install a packaged build:

1. **HTTPS address.** The packager only accepts an `https://` widget data URL. Your phone makes all requests (nothing comes from Even's servers), so a LAN-only domain with a real certificate, or Tailscale, is enough. The dashboard does not need to be public.
2. **`config.js`.** Add `g2: { corsOrigin: "*", publicUrl: "https://<your-domain>" }` and restart. The installed plugin is not served from this origin, so it needs CORS. That also makes `/api/g2/pages` (read-only status) readable by any web page your browsers open. The brief (`/api/g2/brief`: calendar and sleep) has its own setting, `briefCorsOrigin`, which takes exact origins only. After installing, open the plugin on the phone: its diagnostics log `origin: ...`. Add that, e.g. `briefCorsOrigin: ["<that origin>"]`, and restart. Until then the installed plugin shows only the homelab pages.
3. **Package ID.** Set `package_id` in `tools/g2-plugin/app.template.json` to a unique reverse-domain ID. It can't be changed once uploaded.
4. **Build.** Run `tools/g2-plugin/build.sh https://<your-domain>`. It writes `tools/g2-plugin/homelab-g2.ehpk` with that URL built in and allowed.
5. **Upload.** In the Even Hub developer portal, upload it under **Builds**. Alternatively, run `evenhub login`, then `evenhub create homelab-g2.ehpk --name Homelab` the first time and `evenhub upload homelab-g2.ehpk -m "..."` after that.
6. **Glasses menu.** A **Private** build only starts from the phone (**Even Hub → Me → Apps**). For the glasses menu, promote it to **Beta**:
   - **Testing group** tab: invite your own account, then accept the email, so Status reads *Active*.
   - **Builds** tab: click the build's grey *Private* tag and choose **Beta**.
   - On the phone: install it from **Me → Beta tester**.

**Versions.** Every build gets a new version, because Even Hub refuses one it already has. `build.sh` raises the patch number of the last build, which it records in `tools/g2-plugin/last-version` (git-ignored). To jump a major or minor version, edit `version` in the template, e.g. to `0.2.0`; the next build is then `0.2.1`. To set one build's version exactly, run `VERSION=1.0.0 tools/g2-plugin/build.sh ...`.

Changes to what the pages and widget *show* (`lib/g2_brief.js`, `lib/g2_pages.js`, `lib/g2_widget.js`) need no new build: the installed app fetches them from this server, so restarting the dashboard is enough. Changes to `public/g2/app.js` or the widget's fields and layout (`FIELDS`, `layout.json`) do need a new build.

## Fitness log (training and nutrition)

`/fitness` is a private log for calisthenics training and food, with a nutrient-gap report. Its Today card shows today's calories, protein (against 1.6 g/kg when body weight is set) and sets.

- **Training:** log sets as reps or timed holds, with a progression level (tuck, straddle, full…), assistance or load, and a note. A chart shows the best set per session for each exercise.
- **Food:** search about 8,400 foods from USDA SR Legacy (public domain) and log amounts in grams or household measures. Each entry stores its nutrient totals, so exports stand on their own.
- **My foods:** save any USDA food under your own name and portion, enter a product from its label, or scan its barcode. A scan photographs the barcode with the phone camera, reads it in the browser, and looks the number up on Open Food Facts through the dashboard server. Only the barcode number leaves the homelab. Scanned values have to be confirmed against the package before saving: values far from a similar USDA food, above anything in the USDA table, or calories that don't match the macros are marked. Nutrients a label doesn't list are filled from a USDA food you pick. Set `barcodeLookup: false` to keep the page fully offline.
- **Nutrient gaps:** average intake over 7–90 days against US recommended daily amounts for the chosen sex and age, with likely gaps and borderline nutrients flagged.
- **Data:** a JSON backup (log and saved foods) and CSV exports, plus an import that restores a backup (including one from the earlier Claude artifact version).

Enable it with a `fitness` block in `config.js` (see `config.example.js`). The log lives in SQLite at `data/fitness.db` unless `dbPath` says otherwise, so the LXC's normal backups cover it. `cfAccessEmails` works as it does for Oura: requests through Cloudflare Access are allowed only for the listed emails.

The food table ships as `private/fitness-foods.json.gz` (about 0.5 MB) and is served only through the gated route. To rebuild it from the SR28 files, see `tools/usda-foods/build.py`. `node dev.js` mounts the page against a separate `data/fitness-dev.db`.

## Known limitations

- **QEMU VM disk usage** reports as `0 B / 0 B` unless `qemu-guest-agent` is installed inside the guest. LXC containers report correctly.
- **First poll after startup** shows `—` for network rates and node_exporter CPU% because rate calculation needs two samples.
- **No authentication** — deploy only on an internal network.
- **HTTP only** — no TLS termination; put it behind a reverse proxy if you need HTTPS.
- **uPlot is loaded from a CDN** on first chart open (jsDelivr). The dashboard runs fine without internet, but clicking a chart button on an offline host will show a load error.

## Architecture

See `docs/superpowers/specs/2026-04-15-homelab-dashboard-design.md` for the design document.

- `server.js` — config validation, shared services (storage, poller, alerts, Home Assistant client), rollup job, and the module registry
- `lib/registry.js` — module registry: mounts each module, serves the menu (`/api/modules`), the Today cards (`/api/today`) and the daily brief (`/api/brief`)
- `lib/modules/` — one file per feature (routes + menu entries + Today card, optional brief); `index.js` lists them. To add a feature, add a file there and a line in `index.js`
- `lib/access.js` — Cloudflare Access email gate for personal pages and their cards
- `public/brief.js` — the daily brief at the top of Today (weather, sleep, agenda)
- `public/today.js` — the Today page's red problem lines, rest line and cards behind More
- `public/shell.js` — sidebar, tab bar and ⌘K command bar on every page
- `public/theme.css`, `public/theme.js` — themes, the calm and terminal styles (`<html data-style>`), shared components
- `lib/poller.js` — interval loop, in-memory cache, rate calculation, error isolation, persistence
- `lib/storage.js` — SQLite time-series store with tiered retention
- `lib/proxmox.js` — Proxmox API client (`/cluster/resources` + `/nodes/<name>/status`)
- `lib/node_exporter.js` — Prometheus text parser + HTTP fetch
- `lib/home_assistant.js` — Home Assistant WebSocket client + light/scene parsers (optional, enabled when `homeAssistant` block is in config)
- `lib/sse_broker.js` — generic Server-Sent Events fan-out used to push HA state to browser clients
- `public/index.html` — the Today page (brief by `public/brief.js`, cards by `public/today.js`)
- `public/monitoring.html` — machines, guests and charts (Dracula palette, JetBrains Mono, Rajdhani, uPlot modal)
- `public/lights.html` — lights & scenes UI (optional)
