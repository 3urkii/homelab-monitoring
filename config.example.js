module.exports = {
  // Optional: your name, shown in Today's greeting ("Good evening, burkii."). Leave out for none.
  ownerName: 'burkii',

  server: {
    port: 3000,
    pollIntervalMs: 10_000,
    serviceTimeoutMs: 2_000,
    proxmoxTimeoutMs: 5_000,
    nodeExporterTimeoutMs: 5_000,
    // Optional: extra hostnames the dashboard may be opened by. IPs, single-label names and
    // .local/.lan/.home.arpa/.internal/.ts.net names are always allowed; anything else
    // (a real domain pointed at the LAN IP) must be listed, or requests get 403.
    // allowedHosts: ["dashboard.example.com"],
  },

  machines: [
    {
      // `name` MUST be the actual Proxmox node hostname (used in API paths + /cluster/resources filtering).
      // `label` is optional — a friendlier display name for the dashboard card and ntfy titles. Defaults to `name`.
      name: "REPLACE_ME",        // e.g. "pve01" — the PVE node hostname
      label: "proxmox-dmz",      // e.g. "proxmox-dmz" — shown on the card
      type: "proxmox",
      host: "REPLACE_ME",        // e.g. "10.0.20.10"
      port: 8006,
      tokenId: "dashboard@pve!readonly",
      tokenSecret: "REPLACE_ME", // paste from PVE UI
      rejectUnauthorized: false,
      primaryUrl: "https://REPLACE_ME:8006", // click the card name to open the PVE web UI
    },
    {
      name: "REPLACE_ME",
      label: "proxmox-internal",
      type: "proxmox",
      host: "REPLACE_ME",
      port: 8006,
      tokenId: "dashboard@pve!readonly",
      tokenSecret: "REPLACE_ME",
      rejectUnauthorized: false,
      primaryUrl: "https://REPLACE_ME:8006",
    },
    // TrueNAS SCALE (25.04+): live pool health/usage and critical TrueNAS alerts
    // via its JSON-RPC API. Pools show up as rows on the card. Use an API key for a
    // read-only user — see deploy/metrics/README.md step 4.
    // {
    //   name: "truenas",
    //   label: "nas",
    //   type: "truenas",
    //   host: "REPLACE_ME",          // e.g. "10.0.20.5"
    //   apiKey: "REPLACE_ME",
    //   rejectUnauthorized: false,   // self-signed cert
    //   primaryUrl: "https://REPLACE_ME",
    //   // CPU %, memory in use and network rates come from the TrueNAS Graphite
    //   // export in VictoriaMetrics (needs `metrics.victoria` below). They're
    //   // looked up under the NAS hostname; set this if the exporter's Namespace differs.
    //   // graphiteNamespace: "truenas",
    // },
  ],

  // Metrics stack (optional) — see deploy/metrics/README.md.
  // - victoria: Proxmox pushes to VictoriaMetrics via its built-in Metric Server;
  //   Proxmox chart history is then read from there (1y retention) instead of SQLite.
  // - grafana: adds a "grafana ↗" link to every chart modal. Dashboard UIDs default
  //   to the provisioned ones (homelab-proxmox, homelab-truenas).
  // metrics: {
  //   victoria: { url: "http://REPLACE_ME:8428" },
  //   grafana:  { url: "http://REPLACE_ME:3001" },
  // },

  // Overlay clickable metadata onto auto-discovered guests. Each entry attaches a URL,
  // icon, and display label to a guest by (machine, guest name). Matched guests become
  // clickable rows in the UI that open the URL in a new tab.
  guestLinks: [
    // { machine: "proxmox-dmz",      guest: "mealie-lxc", url: "http://REPLACE_ME:9000",      icon: "mealie-light.svg" },
    // { machine: "proxmox-internal", guest: "plex-lxc",   url: "http://REPLACE_ME:32400/web", icon: "plex-light.svg"   },
    // { machine: "proxmox-internal", guest: "dashboard",  url: "http://REPLACE_ME:3000",      icon: "dashboard.svg"    },
  ],

  // Home Assistant integration — powers the /lights and /chat pages.
  // Token: HA Profile → Long-lived Access Tokens → Create Token. Paste below.
  // /chat hits HA's /api/conversation/process which uses the same Assist pipeline
  // (and conversation agent, e.g. Ollama) as your voice assistant.
  // Optional: conversationAgentId pins a specific agent (e.g. an Ollama agent's
  //   entity id like "conversation.llama3"). Omit to use HA's default.
  // Optional: conversationLanguage defaults to "en".
  // homeAssistant: {
  //   url: "http://homeassistant.local:8123",
  //   token: "REPLACE_ME",
  //   conversationAgentId: undefined,
  //   conversationLanguage: "en",
  // },

  // TV remote — adds a tv-icon button to the top bar of /landing and /lights.
  // Drives Home Assistant media_player entities. Requires homeAssistant above.
  // - powerEntity: which media_player handles turn_on / turn_off
  // - volumeEntity: which media_player handles volume_up / volume_down / volume_mute
  // - shortcuts: 2x2 grid of one-tap source buttons. `source` is the literal
  //   string from the entity's source_list attribute. `icon` is a filename in
  //   public/icons/ (currently ship: plex.svg, scenes.svg, pc.svg, switch.svg).
  // tv: {
  //   powerEntity:  "media_player.REPLACE_ME",
  //   volumeEntity: "media_player.REPLACE_ME",
  //   shortcuts: [
  //     { id: "plex",   label: "plex",   icon: "plex.svg",   entity: "media_player.REPLACE_ME", source: "Plex" },
  //     { id: "scenes", label: "scenes", icon: "scenes.svg", entity: "media_player.REPLACE_ME", source: "scenescapes" },
  //     { id: "pc",     label: "pc",     icon: "pc.svg",     entity: "media_player.REPLACE_ME", source: "win-pc" },
  //     { id: "switch", label: "switch", icon: "switch.svg", entity: "media_player.REPLACE_ME", source: "Nintendo Switch" },
  //   ],
  // },

  // Camera feed — adds a camera-icon button next to the tv button on / and
  // /lights that opens a live view of a webcam. View-only: nothing is recorded.
  // Needs ffmpeg in the dashboard LXC (`apt install ffmpeg`) and the webcam
  // passed through from the Proxmox host — see "Camera feed" in README.md and
  // tools/camera-passthrough/setup-lxc-camera.sh. All fields optional.
  // - device:      V4L2 device node inside the LXC (default "/dev/video0")
  // - label:       title on the viewer (default "camera")
  // - width:       max output width in px; never upscales (default 1280)
  // - fps:         frames per second sent to browsers, 1–30 (default 10)
  // - quality:     JPEG quality, 2 (best) – 31 (worst) (default 7)
  // - inputFormat: ask the camera for a specific format, e.g. "mjpeg" — most
  //                USB webcams only reach 720p/1080p at decent fps in MJPEG
  //                (list with: v4l2-ctl -d /dev/video0 --list-formats-ext)
  // camera: {
  //   device: "/dev/video0",
  //   label: "living room",
  //   inputFormat: "mjpeg",
  // },

  // Spanish trainer — adds an "ES" button to /chat linking to /espanol, a B1–B2
  // Spanish conversation tutor. Talks directly to your Ollama server (the same one
  // Home Assistant uses, on its own machine) with a tutor system prompt — independent
  // of the nabu home-control agent. Voice: replies have a tap-to-hear speaker button
  // (browser speech synthesis); for speaking input, use the iPhone keyboard's Spanish
  // dictation (add a Spanish keyboard — iOS dictation follows the keyboard language).
  // - ollamaUrl: http://<ollama-host>:11434 (must be reachable from the dashboard host)
  // - model: a model pulled on that Ollama (e.g. "llama3.1")
  // - systemPrompt: optional override of the default tutor prompt
  // - voice: optional TTS BCP-47 hint (default "es-ES")
  // - temperature: optional (default 0.7)
  // spanishTrainer: {
  //   ollamaUrl: "http://OLLAMA_HOST:11434",
  //   model: "llama3.1",
  //   // voice: "es-ES",
  //   // temperature: 0.7,
  // },

  // Oura ring page at /oura ("sleep" under "me" on Today and in the menu). Reads the files the Mac pushes
  // (see mac/README.md), opened read-only and reopened when replaced.
  // - cfAccessEmails: optional. Requests arriving through Cloudflare Access are allowed only
  //   for these emails; LAN/Tailscale requests (no Access header) are unaffected.
  // oura: {
  //   dbPath: "/srv/oura/oura.db",
  //   summaryPath: "/srv/oura/summary.json",
  //   // cfAccessEmails: ["you@example.com"],
  // },

  // Training and nutrition log at /fitness (under "me" on Today and in the menu). Sets and
  // food entries are stored in SQLite on this host.
  // - dbPath: optional, defaults to data/fitness.db.
  // - cfAccessEmails: optional, same meaning as in the oura block.
  // - barcodeLookup: optional, default true. Scanned barcodes not yet in "my foods" are looked
  //   up on Open Food Facts (world.openfoodfacts.org); only the barcode number is sent.
  //   Set false to keep the page fully offline (you then enter label values by hand).
  // fitness: {
  //   // dbPath: "/opt/homelab-monitoring/data/fitness.db",
  //   // cfAccessEmails: ["you@example.com"],
  //   // barcodeLookup: true,
  // },

  // Calendars at /calendar ("calendar" under "me" on Today and in the menu). Read-only, from
  // each calendar's private iCal (ICS) link; no account login or OAuth. Where to find the link:
  // - Google:  calendar.google.com → Settings → (your calendar) → Integrate calendar →
  //            "Secret address in iCal format".
  // - iCloud:  Calendar app → right-click the calendar → Share Calendar → Public Calendar →
  //            copy the webcal:// link (anyone with the link can read it).
  // - Outlook: outlook.com / Outlook on the web → Settings → Calendar → Shared calendars →
  //            Publish a calendar → "Can view all details" → copy the ICS link.
  // - Fastmail, Proton, Nextcloud: each calendar has an "export"/"share" ICS link.
  // These links are secrets (anyone holding one can read the calendar). They stay in this
  // file and on the server; browsers only receive the events.
  // - calendars[]: name (shown on the page), url (https:// or webcal://), color (optional:
  //   a theme colour name — cyan, pink, green, orange, purple, yellow, red — or "#rrggbb").
  // - timezone: optional IANA zone for "today" and all-day events; defaults to this host's.
  // - refreshMinutes: optional, how often each feed is re-downloaded (default 10).
  //   Google's secret address itself only updates every few hours on Google's side.
  // - cfAccessEmails: optional, same meaning as in the oura block.
  // - macExport: optional, instead of or alongside ICS links: every calendar the Mac's
  //   Calendar app has (iCloud, Google, Exchange, subscriptions), pushed every 10 minutes by
  //   mac/calendar-export (see mac/README.md "Calendar pipeline"). path: the pushed file;
  //   maxAgeMinutes (default 30): older than this, its calendars show as "not updating" and
  //   the last copy keeps serving. Covers 7 days back to 90 days ahead. With macExport set,
  //   calendars[] may be left out.
  // calendar: {
  //   // macExport: { path: "/srv/calendar/events.json", maxAgeMinutes: 30 },
  //   calendars: [
  //     { name: "personal", url: "https://calendar.google.com/calendar/ical/REPLACE_ME/basic.ics", color: "cyan" },
  //     { name: "family",   url: "webcal://p01-caldav.icloud.com/published/2/REPLACE_ME",       color: "pink" },
  //     { name: "work",     url: "https://outlook.office365.com/owa/calendar/REPLACE_ME/calendar.ics", color: "orange" },
  //   ],
  //   // timezone: "Europe/Berlin",
  //   // refreshMinutes: 10,
  //   // cfAccessEmails: ["you@example.com"],
  // },

  // Hermes: pushes your day to the Hermes machine (the "Air", isolated VLAN) and shows its
  // tasks on Today. Only two ssh verbs are used ("day", "tasks"); a forced command on the Air
  // enforces that. The service runs with ProtectHome=true, so the key and known_hosts live
  // under /etc/homelab-dashboard/hermes/, not a home dir. Air-side setup: hermes/README.md.
  // - host, user: ssh target (user is normally "hermes"). Host key must already be in knownHostsPath.
  // - keyPath, knownHostsPath: absolute paths, readable by the dashboard user.
  // - pushMinutes (default 5): how often the day is pushed.
  // - cfAccessEmails: optional, same meaning as in oura/calendar.
  // hermes: {
  //   host: "air.lan",
  //   user: "hermes",
  //   keyPath: "/etc/homelab-dashboard/hermes/id_ed25519",
  //   knownHostsPath: "/etc/homelab-dashboard/hermes/known_hosts",
  //   // pushMinutes: 5,
  //   // cfAccessEmails: ["you@example.com"],
  // },

  // Weather widget on the landing page. Powered by Open-Meteo (no API key).
  // Omit this block to hide the weather chip entirely. Coords don't need to be
  // exact — the nearest grid cell is used. unit defaults to "celsius".
  // weather: {
  //   latitude: 40.7128,
  //   longitude: -74.0060,
  //   label: "home",        // shown in the dropdown panel
  //   unit: "fahrenheit",   // "celsius" | "fahrenheit"
  // },

  // Minecraft servers — each entry gets its own analytics + admin page at
  // /plan/<id> (charts, RCON console, whitelist manager, live logs). Any
  // number of servers is supported; they render as tabs on each /plan page
  // and as per-server "<label> analytics →" links on the matching guest rows
  // of /monitoring.
  //
  // Per entry:
  // - id      — URL-safe slug (lowercase letters, digits, '_', '-'), unique;
  //             becomes the route path: /plan/<id>
  // - label   — display name shown in the UI
  // - machine — optional; machines[].name of the Proxmox host running this
  //             server. With `guest`, links the page to its /monitoring row.
  // - guest   — optional; guest name of the Minecraft VM/LXC
  // - plan    — optional. Plan Player Analytics web-server URL, for the full
  //             analytics page (playerbase, players table, world metrics).
  //             Plan runs on Paper/Spigot/Folia, Fabric, and Sponge — there
  //             is NO native Forge build, so omit `plan` for Forge packs.
  // - minecraft — optional admin block (console/whitelist/logs on the page):
  //     rcon: enable in server.properties (enable-rcon, rcon.port, rcon.password).
  //           Servers sharing a host need distinct RCON ports.
  //     logAgent: optional; run one tools/mc-log-agent instance per server on
  //           the Minecraft host (distinct ports), see its README.
  //     commandAllowlist: optional; REPLACES the default allowed console
  //           first-words (whitelist, list, say, msg, tell, kick, tps, seed,
  //           banlist, difficulty, time, weather, save-all). Never add op,
  //           stop, ban, gamemode, or execute — see SECURITY.md.
  //     sampler: charts fallback for servers without `plan`. When an entry
  //           has rcon but no plan, the dashboard polls `list` and
  //           `forge tps`/`tps` over RCON every 30s and charts players
  //           online + TPS + tick time. On by default in that case; set
  //           `sampler: false` to disable, or tune with
  //           `sampler: { intervalMs: 30000, tpsCommand: "forge tps" }`
  //           (tpsCommand is auto-detected when omitted).
  //
  // Each entry needs `plan` and/or `minecraft`.
  //
  // Legacy note: the old top-level `plan:` + `minecraft:` blocks still work —
  // they auto-migrate at startup to a one-element servers array with
  // id "default" (page at /plan/default).
  servers: [
    {
      id: 'vanilla',
      label: 'Vanilla SMP',
      machine: 'REPLACE_ME',   // machines[].name of the Proxmox host
      guest: 'REPLACE_ME',     // guest name of the Minecraft VM/LXC
      plan: {
        url: 'http://REPLACE_ME:8804',  // e.g. "http://10.0.20.87:8804"
      },
      // minecraft: {
      //   rcon: { host: "REPLACE_ME", port: 25575, password: "REPLACE_ME" },
      //   logAgent: { url: "http://REPLACE_ME:8127" },
      //   // commandAllowlist: ["whitelist", "list", "say", "tps"],
      // },
    },
    // A Forge modded server (e.g. Soulrend): no Plan — the RCON sampler
    // provides the players/TPS/tick-time charts instead.
    // {
    //   id: 'soulrend',
    //   label: 'Soulrend',
    //   machine: 'REPLACE_ME',
    //   guest: 'REPLACE_ME',
    //   minecraft: {
    //     rcon: { host: "REPLACE_ME", port: 25576, password: "REPLACE_ME" },
    //     logAgent: { url: "http://REPLACE_ME:8128" },
    //     commandAllowlist: ["whitelist", "list", "say", "tps", "forge"],
    //   },
    // },
  ],

  // Network tile on the landing page — clickable card that deep-links to the
  // UniFi mobile app on iOS/Android, falling back to the controller URL on desktop.
  // Omit this block to hide the network tile entirely.
  // network: {
  //   url: "https://192.168.1.1",  // UniFi controller / gateway URL
  //   label: "unifi controller",
  //   gateway: "192.168.1.1",      // shown on the tile
  // },

  // Even Realities G2 glasses plugin (public/g2/, see README "G2 glasses").
  // Dev-mode sideloading needs nothing here. Only a packaged .ehpk loads from
  // outside this origin, so only it needs CORS on /api/g2/pages (read-only
  // status). '*' also lets any web page your browser opens read that status.
  // The plugin's first pages are the daily brief (calendar, weather, sleep) from
  // /api/g2/brief. That is personal data, so it has its own setting and no '*'
  // advice: list the origin the installed plugin runs at (the plugin's
  // diagnostics log it as "origin: ..."). Unset, the installed plugin shows
  // only the homelab pages; dev-mode sideloading works either way.
  // g2: {
  //   corsOrigin: "*",
  //   briefCorsOrigin: ["<the plugin's origin>"],
  //   // The dashboard widget's data URL is normally this server as the Even app
  //   // reached it. Set this if that address differs (e.g. a reverse proxy):
  //   publicUrl: "https://dashboard.example.lan",
  // },

  // Alerting via ntfy. Remove this block (or leave it out) to disable alerts.
  // ntfy topics are their own auth — keep the URL private.
  alerts: {
    ntfy: {
      url: "https://ntfy.sh/REPLACE_ME",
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
      // { machine: "proxmox-internal", guest: "plex-lxc", cpuPct: 95 },
      // Dedicated-RAM guests: silence memory alerts (they're always near 100%)
      // { machine: "REPLACE_ME", guest: "REPLACE_ME_SURF",      memPct: 100 },
      // { machine: "REPLACE_ME", guest: "REPLACE_ME_MINECRAFT", memPct: 100 },
      // Mute all alerts (cpu/mem/disk/reachability) for guests you spin up on demand.
      // Any currently-firing alerts auto-resolve the next eval after `mute: true` is added.
      // { machine: "proxmox-internal", guest: "test-vm", mute: true },
      // Machine-level mute disables alerts for the host AND every guest on it:
      // { machine: "proxmox-dmz", mute: true },
    ],
  },
};
