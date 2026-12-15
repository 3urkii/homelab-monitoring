# Today page and module registry

## Why

The dashboard grew from Proxmox monitoring into a personal hub: Oura sleep, a fitness log, lights, TV, camera, a Spanish trainer and Minecraft. The landing page still showed four tiles (monitoring, network, lights, chat); Oura, fitness and español were reachable only by bookmark. `server.js` registered each feature in its own `if (config.x)` block, so a feature's routes, its landing tile and its nav entry lived in three different places.

## What changed

### Modules (`lib/modules/`)

Every feature is one module file:

```js
{
  id, title,
  area: 'me' | 'home' | 'learn' | 'lab',
  enabled(config),          // usually !!config.<block>
  setup(ctx) -> {           // mounts routes on ctx.app
    nav?:    [{ href, label?, external? }],
    glance?: async (req) -> Glance | null,
    access?: [email, ...],  // personal data: cards and menu entries follow lib/access.js
  },
}
```

`ctx` carries the shared services built in `server.js`: `app, config, rootDir, dataDir, storage, poller, alertManager, vmStore, haClient, haBroker, tvBroker, RANGE_PRESETS`.

Each module also exports its glance builder as a pure function (`lightsGlance(snapshot)`, `fitnessGlance(log, day)`, …). The real server feeds it live data; `dev.js` feeds it mocks; the tests feed it fixtures.

Route code moved from `server.js` unchanged. `server.js` keeps config validation, the shared services, `/api/landing-config` (used by the header chips on every page) and the rollup job.

### Registry (`lib/registry.js`)

- `setupModules(defs, ctx)` mounts the enabled modules in `lib/modules/index.js` order.
- `GET /api/modules`: the menu, grouped by area.
- `GET /api/today?day=YYYY-MM-DD`: one card per module, grouped by area. The page sends its local date so "today" is the viewer's day. Each glance runs with a 3 s timeout; one that throws or times out becomes a red "unavailable" card instead of failing the page.
- Modules with `access` are left out of both responses for Cloudflare Access users not on the list (LAN requests carry no Access header and see everything, as with the pages themselves).

Glance shape: `{ status: up|degraded|down|active|idle, lines: [[part…]…], foot?, summary?, href?, external?, action? }`. A part is a string or `{strong}`, `{dim}` or `{alert}`. The page escapes everything, so modules never build HTML.

### Today page (`public/index.html` + `public/today.js`)

- Greeting and date, then sections in area order: me, home, learn, lab.
- **The lab folds** into one line ("all systems up · 3 machines up · 9 guests running · …", built from the cards' `summary`) while no lab card is `down` or `degraded`. It opens by itself when one is, and is titled "needs attention". It can also be opened by hand; that choice is kept in `localStorage`.
- Cards with an `action` open a header sheet instead of navigating: `tv` (remote), `camera` (feed), `weather` (forecast panel), `unifi` (the UniFi app on phones, the controller page on desktop).
- Refreshes every 10 s and when the tab becomes visible. While the set of cards is unchanged, cards update in place so the entry animation doesn't replay.
- Card accents follow the area: me green, home pink, learn orange, lab cyan.

### Shared menu (`public/shell.js`)

A menu button is added to the `.page-header .header-chrome` of every page. It opens a sheet listing Today and each area's pages from `/api/modules`, with the current page marked. Styles are in `theme.css`.

## Not in this change

- **Visual refresh.** Layout, type and colour stay as they were, apart from per-area accents. A sidebar or bottom tab bar, a ⌘K command bar and a calmer style for the personal areas are for a later design pass.
- **Config validation** is still central in `server.js`. A module could own its `validate(config)` later.
- **G2 glasses** still show only lab data; they could render the same glances.
- **Cross-area insights** (e.g. sleep against training) and a daily timeline.
- **The repo name.** The app is branded burkii.home; renaming the repository is left to the owner.
