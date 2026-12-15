# Daily brief Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Turn the Today page into a one-column daily brief: summary sentence, weather card with hourly rain bars, sleep line, full agenda, then one line for everything else.

**Architecture:** Modules may return a `brief(req)` (structured data) next to `glance`. `lib/registry.js` serves `GET /api/brief` (same timeout, failure and access rules as `/api/today`). `public/brief.js` renders the top of the page from it; `public/today.js` keeps `/api/today` and renders the rest line, attention lines and the folded "More" cards.

**Tech Stack:** Node ≥20, Express 4, `node --test`, vanilla JS/CSS in `public/`.

**Spec:** `docs/superpowers/specs/2026-12-15-daily-brief-design.md`

## Global Constraints

- Glance contract unchanged: `/api/today` cards keep `{status, lines, hero?, foot?, summary?, href?, external?, action?}`.
- Brief failures are per module: one that throws or exceeds 3 s becomes `{ error: message }`, never a failed response.
- Modules with `access` are left out of `/api/brief` for Access users not on the list, as in `buildToday`.
- No new colours: only `theme.css` variables (calm style). Icons: monochrome currentColor SVG, never emoji.
- Escape every server string on the page (`esc()` as in `today.js`); event titles are never logged.
- No optimistic state: "in N min" / "now" is derived each minute from the server's `start`/`end` ms.
- Refresh: 60 s and on `visibilitychange` (both scripts).
- Layout: one column, max ~640px; ≤520px smaller numbers; height ≤480px hides the summary sentence.
- Rain highlight threshold: 50%.

## Review Focus

- Calendar feeds down while Oura and weather are fine: page still renders weather and sleep, agenda shows the alert row (Task 2 test `failed feeds`).
- No Oura night for today (ring not synced): `fresh:false`, page shows "Last synced night: <date>" dimmed (Task 3 test `stale night`).
- Late evening (after 19:00): rain bars still show 12 hours, crossing midnight (Task 4 test `evening window`).
- Weather fetched but no `hourly` block (old cache, API change): `hours: []`, `rain: null`, no throw (Task 4 test `no hourly`).
- Viewer not on the Oura/calendar access list: brief omits those keys and the page skips those cards without errors (Task 1 test, Task 6 manual check).

---

### Task 1: Registry brief endpoint

**Files:**
- Modify: `lib/registry.js` (makeInstance, new `buildBrief`, `mountShell`, header comment)
- Test: `test/registry.test.js`

**Interfaces:**
- Produces: instance field `brief: ((req) => any) | null`; `buildBrief(instances, req, { timeoutMs = 3000 } = {}) -> Promise<{ generatedAt: number, modules: { [id]: any | { error: string } } }>`; route `GET /api/brief` (Cache-Control no-store, 500 `{error}` only if buildBrief itself throws). Export `buildBrief`.

- [ ] **Step 1: Write the failing test** `buildBrief runs briefs, survives failures and slow modules, and gates personal data`: instances `ok` (brief → `{ n: 1 }`), `boom` (throws `kaput`), `slow` (resolves after 200 ms), `none` (brief → null), `noBrief` (glance only), `mine` (brief → `{ x: 1 }`, access `['me@example.com']`). With `timeoutMs: 50`: `modules.ok` deepEqual `{ n: 1 }`; `modules.boom` deepEqual `{ error: 'kaput' }`; `modules.slow` deepEqual `{ error: 'timed out' }`; `'none' in modules` false; `'noBrief' in modules` false; `modules.mine` present for LAN `req()`, absent for `req({ email: 'x@example.com' })`; `typeof generatedAt === 'number'`.
- [ ] **Step 2: Run** `node --test test/registry.test.js` → FAIL (`buildBrief is not a function`).
- [ ] **Step 3: Implement** `brief: parts.brief || null` in `makeInstance`; `buildBrief` reusing `visibleTo` and `withTimeout`; mount the route next to `/api/today`. Document `brief?` in the header comment.
- [ ] **Step 4: Run** `node --test` → all PASS.
- [ ] **Step 5: Commit** `git add lib/registry.js test/registry.test.js && git commit -m "Registry: /api/brief from optional module brief()"`

### Task 2: Calendar brief

**Files:**
- Modify: `lib/modules/calendar.js` (new `calendarBrief`, export it, add `brief` in setup)
- Create: `test/brief.test.js`

**Interfaces:**
- Consumes: `cal.dayNum`, `cal.startOfDayMs`, `overlaps` (same file), `store.events(from, to)` → `{ events, failed, calendars }`.
- Produces: `calendarBrief(state, { day, zone }) -> { allDay: [{ title }], events: [{ start, end, title, location }], tomorrow: { start, end, title, allDay } | null, failed: string[] }`. `events` = today's timed events in start order, past ones included; `tomorrow` = first timed event starting tomorrow, else first all-day tomorrow, else null. `location` null when absent. Setup returns `brief: async (req) => calendarBrief(state, { day, zone: store.zone })` over the same 2-day window as the glance.

- [ ] **Step 1: Write failing tests** in `test/brief.test.js` (header like `glances.test.js`, `M` from `lib/modules/index.js`, zone `'Europe/London'`, day `'2026-12-15'`):
  - `calendar: whole day, past included, tomorrow`: events all-day "Birthday" on 15th, 08:00 Gym, 09:30 Standup (location "Zoom"), 14:00 Review, 09:00 Dentist on 16th → `allDay.map(t)` = `['Birthday']`, `events.map(title)` = `['Gym','Standup','Review']`, `events[1].location` = `'Zoom'`, `tomorrow.title` = `'Dentist'`, `failed` = `[]`.
  - `calendar: failed feeds`: `{ events: [], failed: ['work'], calendars: 1 }` → `failed` deepEqual `['work']`, `events` = `[]`, `tomorrow` = null.
- [ ] **Step 2: Run** `node --test test/brief.test.js` → FAIL.
- [ ] **Step 3: Implement** `calendarBrief` and the `brief` entry in setup.
- [ ] **Step 4: Run** `node --test` → PASS.
- [ ] **Step 5: Commit** `git add lib/modules/calendar.js test/brief.test.js && git commit -m "Calendar: brief with the whole day"`

### Task 3: Oura brief

**Files:**
- Modify: `lib/modules/oura.js`
- Test: `test/brief.test.js`

**Interfaces:**
- Consumes: `store.nights()` → sorted `[{ ymd, startUnix, endUnix, asleepMin, efficiency, hrv, rhr, … }]`, `addDays`.
- Produces: `ouraBrief(nights, day) -> { night: { ymd, startUnix, endUnix, asleepMin, efficiency, hrv, rhr } | null, fresh: boolean, hrvDelta: number | null }`. `fresh` as in `ouraGlance` (ymd is day or day−1). `hrvDelta` = `night.hrv − median(hrv of up to 7 nights before it, nulls skipped)`, rounded; null with fewer than 3 prior values or no `night.hrv`. Setup `brief` mirrors the glance's ENOENT handling (returns `{ night: null, fresh: false, hrvDelta: null }`).

- [ ] **Step 1: Write failing tests**:
  - `oura: last night with hrv delta`: 8 nights 2026-12-08..15, hrv 40,42,44,46,38,41,43,48 → `fresh` true, `night.ymd` `'2026-12-15'`, `hrvDelta` 6 (median of 42,44,46,38,41,43,40 = 42).
  - `oura: stale night`: last night ymd `'2026-12-12'`, day `'2026-12-15'` → `fresh` false, `night.ymd` `'2026-12-12'`.
  - `oura: no nights` → `night` null, `hrvDelta` null.
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** **Step 4: Run** `node --test` → PASS.
- [ ] **Step 5: Commit** `git add lib/modules/oura.js test/brief.test.js && git commit -m "Oura: brief with HRV against the last 7 nights"`

### Task 4: Weather brief with hourly rain

**Files:**
- Modify: `lib/modules/weather.js` (request `hourly=precipitation_probability,weather_code`, keep `hourly` and `utcOffsetS: data.utc_offset_seconds` in the cached object, new `weatherBrief`)
- Test: `test/brief.test.js`

**Interfaces:**
- Produces: `weatherBrief(w, now = Date.now()) -> { temp, feels, code, isDay, label, hi, lo, rain: { fromHour, pct } | null, hours: [{ h, pct }], stale: boolean } | null` (null when no `w.current`). Location-local hour = `new Date(now + utcOffsetS*1000).getUTCHours()`; hourly `time` strings are location-local `YYYY-MM-DDTHH:00`. `hours` start at the current local hour; count = `max(12, 19 − currentHour + 1)`; `h` = hour number 0–23. `rain` = first hour in `hours` with pct ≥ 50 → `fromHour` = its `h`, `pct` = max pct over `hours`; null if none ≥ 50. Temps rounded; `label` from `WMO_LABELS`. Setup adds `brief: async () => weatherBrief(await getWeather())`.

- [ ] **Step 1: Write failing tests** (fixture: utcOffsetS 0, hourly for 2026-12-15T00:00 to 2026-12-16T23:00, pct 70 at 15–18h else 10):
  - `weather: morning window to 19:00`: now `2026-12-15T08:20Z` → `hours.length` 12, `hours[0].h` 8, `hours.at(-1).h` 19, `rain` deepEqual `{ fromHour: 15, pct: 70 }`.
  - `weather: evening window`: now `2026-12-15T21:05Z` → `hours.length` 12, `hours[0].h` 21, `hours.at(-1).h` 8, `rain` null.
  - `weather: no hourly`: no `hourly` key → `hours` `[]`, `rain` null.
  - `weatherBrief({})` → null.
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** **Step 4: Run** `node --test` → PASS (existing `weatherGlance` tests unchanged).
- [ ] **Step 5: Commit** `git add lib/modules/weather.js test/brief.test.js && git commit -m "Weather: hourly rain and a brief"`

### Task 5: Dev mocks

**Files:**
- Modify: `dev.js` (`mockWeather` gains `hourly` + `utc_offset_seconds`-equivalent `utcOffsetS`; new calendar mock events relative to the local day: all-day, 1 past, 1 within the next hour, 2 later, 1 tomorrow; `makeInstance(M.calendar, { nav: [{ href: '/calendar' }], glance, brief })`; `brief` added to oura and weather instances)

- [ ] **Step 1: Implement** the mocks using the production builders (`calendarGlance`, `calendarBrief`, `ouraBrief`, `weatherBrief`).
- [ ] **Step 2: Verify**: start preview `dev`, then `curl -s localhost:3000/api/brief` returns `modules.calendar.events.length ≥ 4`, `modules.weather.hours.length ≥ 12`, `modules.oura` present (or `{ night: null }` without OURA_DIR).
- [ ] **Step 3: Commit** `git add dev.js && git commit -m "dev: mock brief for calendar, weather and Oura"`

### Task 6: Brief page

**Files:**
- Create: `public/brief.js`
- Modify: `public/index.html` (markup and styles), `public/weather.js` (expose `window.weatherIcon = weatherIcon`)

**Interfaces:**
- Consumes: `/api/brief?day=YYYY-MM-DD` (Task 1), shapes from Tasks 2–4, `window.weatherIcon(code, isDay) -> { svg, label }`.
- Produces: DOM `#brief` holding, in order, `#briefSummary` (h1), `.brief-weather` (button, `data-action="weather"`: clicks the weather chip like today.js does), `.brief-sleep` (link `/oura`), `.brief-agenda` (link `/calendar`). Each card is omitted when its key is missing; a `{ error }` key renders a dimmed "unavailable" row in its card.

- [ ] **Step 1: Implement markup/styles** in `index.html`: replace the `.hero` with `#brief` above `#today`; one column `max-width: 640px`; big number size shared by weather temp and sleep (2.1rem, 1.6rem ≤520px); rain bars as a 12+ column grid, height = pct%, `≥50` uses `var(--purple)` else `var(--current-line)`, hour labels every 3rd bar; `@media (max-height: 480px)` hides `#briefSummary`.
- [ ] **Step 2: Implement** `public/brief.js`: fetch every 60 s + on visibilitychange, re-render the agenda's relative labels every 60 s from cached data. Summary sentence (viewer's local time, `en-GB` 24h): greeting by hour as today, then `N meeting(s), first at HH:MM` (timed events not yet ended; "next at" once one has started), `Nothing else today.` when all have ended, `Clear day.` when none. Agenda rows: all-day first; past events (end ≤ now) dimmed; the ongoing event gets `now · until HH:MM`, else the next gets `in N min` (<60) or `in Hh Mm`; location and duration muted; last row `tomorrow HH:MM title`; `failed` → alert row "`<names>` not updating". Sleep: big `Hh MMm`, then `HH:MM to HH:MM` from `startUnix`/`endUnix`, `N% efficient`, `HRV n` + signed delta (green if >0), `RHR n`; when `!fresh` show `Last synced night: <ymd>` dimmed instead. Weather: icon, temp, label, `feels`, `High · low`, right side `Rain from HH:00` / `up to N%`, or `Dry for now`.
- [ ] **Step 3: Verify in preview** (`dev`): read_page shows summary, weather with ≥12 bars, sleep, agenda with one highlighted row; no console errors; resize to 375×812 and to 700×400 (summary hidden); screenshot each.
- [ ] **Step 4: Commit** `git add public/brief.js public/index.html public/weather.js && git commit -m "Today: daily brief with weather, sleep and the day's agenda"`

### Task 7: Rest line, attention and More

**Files:**
- Modify: `public/today.js`, `public/index.html` (styles)

**Interfaces:**
- Consumes: `/api/today` (unchanged).
- Produces: `#rest` line under the brief and the existing area grid in `#today`, folded by default; `localStorage` key `today.moreOpen`.

- [ ] **Step 1: Implement**: `REFRESH_MS = 60_000`; skip cards with id `calendar`, `oura`, `weather` everywhere on this page. Attention lines: every remaining card with status `down`/`degraded` → its own red line `title · first line text`, linking to its href, above the rest line. Rest line: `All systems up` when no lab card needs attention, then for each other non-lab card `summary ?? (hero ? hero.value + ' ' + hero.label : null)`, at most 4 parts joined by ` · `, then a `More` toggle. Folded: `#today` grid hidden; open: grid as today (lab fold rules kept). Remove `renderHero` (brief.js owns the greeting).
- [ ] **Step 2: Verify in preview**: folded by default; More opens the cards and survives reload; set a mock machine down in dev (`mockActiveAlerts` or poller state) and confirm a red line appears; screenshot.
- [ ] **Step 3: Run** `node --test` → PASS.
- [ ] **Step 4: Commit** `git add public/today.js public/index.html && git commit -m "Today: one line for the rest, problems always shown"`

### Task 8: Docs

**Files:**
- Modify: `README.md` (Today section), `docs/superpowers/specs/2026-12-15-today-and-modules-design.md` not touched; add `brief?` to the module shape in `README.md` if it documents it.

- [ ] **Step 1: Update** README's Today description and `/api/brief`.
- [ ] **Step 2: Commit** `git add README.md docs/superpowers && git commit -m "Docs: daily brief"`
