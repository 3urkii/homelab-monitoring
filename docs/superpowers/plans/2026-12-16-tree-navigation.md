# Tree Navigation Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the desktop sidebar with a terminal-style tree that shows live per-page values, and replace the mobile area sheet with tabs that always navigate plus a sibling strip under the header.

**Architecture:** Pure nav logic (rows, current location, prompt path, tab targets, siblings, glance values) moves into a new UMD module `public/nav-tree.js`. It's loaded as `window.NavTree` in the browser and through `require` in `node --test`, following the same pattern as `public/brief-text.js`. `public/shell.js` stays the DOM layer: it renders from NavTree output, mounts the strip, and fills values from one `/api/today` fetch. Styles live in the "App shell" section of `public/theme.css`.

**Tech Stack:** Vanilla JS (no build), CSS custom properties, Node 20 `node:test`, Express dev server (`node dev.js`, launch config `dev`, port 3000).

**Spec:** `docs/superpowers/specs/2026-12-16-tree-navigation-design.md`

## Global Constraints

- Breakpoints unchanged: sidebar at `min-width: 1000px`, tab bar and strip at `max-width: 999.98px`.
- Area colours: me `--green`, home `--pink`, learn `--orange`, lab `--cyan`. Today marker `*` in `--yellow` if defined, otherwise `--orange`.
- Tree glyphs are text in `--font-mono`: `├─ `, `│  `, `└─ `, `   `, current marker `▸ `. No emoji anywhere. Icons stay the existing currentColor SVGs in `shell.js` `ICONS`.
- No optimistic values: a row shows a value only once `/api/today` has returned it. Nothing is invented while it loads or after it fails.
- Nothing jumps: tree rows and strip tabs have fixed heights, and filling in values never changes them. The nav cache (`homelab.nav` in localStorage) still draws the tree before `/api/modules` returns.
- Area tab target: the area's first page that isn't external.
- The sibling strip shows only when the current page's area has more than one page. Today and single-page areas get no strip.
- `.app-sheet*` CSS and `openAreaSheet` are removed. The `.cmdk::backdrop` rule survives (it's currently declared together with `.app-sheet::backdrop`).

## Review Focus

1. A guest who can't see personal modules: `/api/today` and `/api/modules` already filter, but a glance for a module with no nav row must be ignored without errors. Test in Task 1 (`glanceValues` + rows).
2. An area whose first item is external (for example, if network were ordered first in lab): the tab must go to the first internal page. Test in Task 1 (`tabHref`).
3. Nested routes such as `/plan/survival/console` or a trailing slash: the right row is still current and the prompt shows that page. Test in Task 1 (`locate`).
4. Chat page (`body.conversation-page`, fixed height): the strip adds height under the header, but the composer must stay fully visible above the tab bar, including with the keyboard up. Browser check in Task 3.
5. A slow or failed `/api/today` (glances take up to 3s): the tree draws at once and only the gutter fills in later. A failure leaves the gutter empty with no console error spam beyond one `console.warn`. Browser check in Task 4.

---

### Task 1: `public/nav-tree.js` pure nav logic

**Files:**
- Create: `public/nav-tree.js`
- Test: `test/nav_tree.test.js`

**Interfaces:**
- Consumes: the nav shape from `/api/modules`, which is `{ areas: [{ id, label, items: [{ id /*module id*/, title, href, external }] }] }`, and the today shape from `/api/today`, which is `{ areas: [{ id, cards: [{ id /*module id*/, status, hero?: { value } }] }] }`.
- Produces (UMD, `module.exports` / `window.NavTree`):
  - `isCurrent(href: string, pathname: string) -> boolean`: the same rule as today's `shell.js` `isCurrent`, but with the pathname passed in.
  - `locate(nav, pathname) -> { area, item } | null`
  - `treeRows(nav, pathname) -> Row[]`, where `Row = { kind: 'today'|'area'|'page', prefix: string, title: string, href?: string, external?: boolean, current: boolean, areaId?: string, moduleId?: string, firstOfModule?: boolean }`
  - `promptPath(nav, pathname) -> string`: `'~'` on Today or an unknown path, otherwise `'~/<areaId>/<title>'` with spaces in the title replaced by `-`.
  - `tabHref(area) -> string | null`: the first item with `!external`, otherwise null.
  - `siblings(nav, pathname) -> { area, items } | null`: null when there's no current area or the area has fewer than 2 items.
  - `glanceValues(today) -> Object<moduleId, { value: string|null, status: string }>`

- [ ] **Step 1: Write the failing tests** in `test/nav_tree.test.js` (`node:test` + `node:assert/strict`). Use this fixture: `nav` with areas me [sleep `/oura` (id oura), fitness `/fitness`], home [lights `/lights`, chat `/chat`], learn [español `/espanol`], lab [network `https://net.example` external (id network), machines `/monitoring` (id monitoring), survival `/plan/survival` (id minecraft), creative `/plan/creative` (id minecraft)].
  - `treeRows(nav, '/lights')`: the first row is `{ kind:'today', current:false }`. Area rows have prefixes `'├─ '` for me, home, learn and `'└─ '` for lab. Page rows under me are `'│  ├─ '` then `'│  └─ '`, and under lab `'   ├─ '` …`'   └─ '`. The lights row has `current:true`. Exactly one row is current.
  - `treeRows(nav, '/')`: only the today row is current.
  - In `treeRows`, the survival row has `firstOfModule:true` and creative has `firstOfModule:false`.
  - `locate(nav, '/plan/survival/console').item.title === 'survival'`, `locate(nav, '/lights/').item.title === 'lights'`, `locate(nav, '/nope') === null`.
  - `promptPath(nav, '/lights') === '~/home/lights'`, `promptPath(nav, '/') === '~'`, `promptPath(nav, '/nope') === '~'`.
  - `tabHref(labArea) === '/monitoring'` (skips the external network). An area with only external items returns `null`.
  - `siblings(nav, '/chat').items.map(i => i.title)` deep-equals `['lights','chat']`. `siblings(nav, '/espanol') === null` and `siblings(nav, '/') === null`.
  - `glanceValues({ areas:[{ id:'home', cards:[{ id:'lights', status:'active', hero:{ value:'3' } }, { id:'ghost', status:'up' }] }] })` deep-equals `{ lights:{ value:'3', status:'active' }, ghost:{ value:null, status:'up' } }`. `glanceValues(null)` deep-equals `{}`.

- [ ] **Step 2: Run the tests to verify they fail**
  Run: `node --test test/nav_tree.test.js`
  Expected: FAIL with `Cannot find module '../public/nav-tree.js'`.

- [ ] **Step 3: Implement `public/nav-tree.js`** with the same UMD wrapper as `public/brief-text.js`, root name `NavTree`. `hero.value` is coerced with `String()`.

- [ ] **Step 4: Run the tests to verify they pass**
  Run: `node --test test/nav_tree.test.js`, then `npm test`
  Expected: all pass.

- [ ] **Step 5: Commit**
  ```bash
  git add public/nav-tree.js test/nav_tree.test.js
  git commit -m "Nav: pure tree, location and glance-value helpers"
  ```

### Task 2: Desktop tree sidebar

**Files:**
- Modify: `public/shell.js` (`sidebarHtml`, `isCurrent` and its helpers, `mount`, header comment)
- Modify: `public/theme.css` App shell section, `/* ---------- Sidebar ---------- */` block
- Modify: `public/{index,chat,espanol,lights,monitoring,plan}.html`: add `<script src="/nav-tree.js" defer></script>` immediately before each `<script src="/shell.js" defer>`.

**Interfaces:**
- Consumes: `NavTree.treeRows`, `NavTree.promptPath`, `NavTree.isCurrent` (Task 1).
- Produces: sidebar DOM that Task 4 fills in. Every row with `firstOfModule` carries `<span class="app-tree-val" data-value-for="<moduleId>"></span>`. The footer is `<div class="app-nav-status">` containing `<span class="app-status-theme">` and `<span class="app-status-clock">`.

- [ ] **Step 1: Replace `sidebarHtml(nav)`**. The order is: brand (unchanged markup); `<div class="app-nav-prompt">` with `~` in `--green` and the rest of `promptPath()` in `--purple`, then `$` in `--comment` and the existing `.brand-cursor`; the search button (keep `data-cmdk-open`, `kbd`; placeholder text `search pages, lights, scenes`); one `<a class="app-tree-row">` per page row, or `<div class="app-tree-row app-tree-area" data-area>` per area row; then the status footer. Each row is `<span class="app-tree-pre">{prefix}</span>`, then `▸ ` (in the area colour) when current, then `<span class="app-tree-title">`, then the value span. Keep `aria-current="page"`, `extAttr`, `extMark`. Delete the local `isCurrent` and make `currentAttr` call `NavTree.isCurrent(href, location.pathname)`.
- [ ] **Step 2: Restyle in `theme.css`.** `.app-tree-row` is flex with fixed `height: 26px`, `white-space: pre`, and `font-size: 0.78rem`. `.app-tree-pre` uses `--comment`. `.app-tree-title` uses `min-width: 0` with an ellipsis. `.app-tree-val` uses `margin-left: auto`, `--comment`, `nowrap`, and `font-size: 0.72rem`. A current row gets `--current-line` as its background. Area rows show the area label coloured through `[data-area]` (reuse the existing per-area selectors). `.app-nav-status` uses `margin-top: auto` with a top border and `--bg` background, and is full width (negative inline margin equal to the nav padding). Remove the now-unused `.app-nav-group`, `.app-nav-label` and `.app-nav-sub` rules only if nothing else uses them (check with `grep -n "app-nav-label\|app-nav-group\|app-nav-sub" public/`). The strip in Task 3 may reuse `.app-nav-label`, so keep it if Task 3 does.
- [ ] **Step 3: Verify in the browser.** Run `preview_start {name:"dev"}` at 1280×800. On `/lights`: the lights row is highlighted with `▸`, the prompt reads `~/home/lights`, the footer sits at the bottom, the search row opens ⌘K, there are no console errors, and the gutter glyphs line up in one column. Repeat on `/` and `/plan/<first server>`. Check the catppuccin-latte theme too (⌘K → Theme).
- [ ] **Step 4: Commit**
  ```bash
  git add public/shell.js public/theme.css public/*.html
  git commit -m "Shell: terminal-tree sidebar with prompt line and status footer"
  ```

### Task 3: Mobile tabs always navigate, sibling strip

**Files:**
- Modify: `public/shell.js` (`tabbarHtml`, delete `openAreaSheet` and the tab click listener, add `stripHtml` and mount it)
- Modify: `public/theme.css` (Tab bar block; delete the Area sheet block apart from `.cmdk::backdrop`; add a Sibling strip block)

**Interfaces:**
- Consumes: `NavTree.tabHref`, `NavTree.locate`, `NavTree.siblings` (Task 1).
- Produces: `<nav class="app-strip" id="appStrip" data-area="<areaId>" aria-label="<area label> pages">`, inserted directly after the first `.page-header` (or prepended to `<body>` if there's no header), and only below 1000px through CSS (`display:none` at ≥1000px). Each strip tab is `<a class="app-strip-tab">`, carrying `aria-current="page"` when current and a `data-value-for` span (same contract as Task 2).

- [ ] **Step 1: Rewrite `tabbarHtml(nav)`.** Every area tab is an `<a href="${NavTree.tabHref(a)}">` (skip the area if `tabHref` is null). Keep `aria-current` when `locate()` puts you in that area. Remove `aria-haspopup`/`data-area-sheet`. Active-tab CSS: `.app-tab[aria-current="page"]` takes its area colour through the `[data-area]` selectors.
- [ ] **Step 2: Add `stripHtml(nav)`** returning `''` when `siblings()` is null. Otherwise return a path line (`~` green, `/<area>/` in the area colour) and then one tab per item: `▸ ` + title for the current one, title + value span for the rest, and `↗` for external ones. `draw()` re-renders the strip together with the sidebar and tabs.
- [ ] **Step 3: Style the strip.** Tabs are 40px tall, with a horizontal flex row `overflow-x: auto` and `scrollbar-width: none`. The current tab gets a 2px bottom border in the area colour. The bottom hairline is `--current-line`, and the strip uses the page's own background and horizontal padding to line up with `.page-header`. For conversation pages: make sure `body.conversation-page`'s flex/grid layout treats the strip as a fixed-height row (inspect `chat.html`'s layout CSS and add the strip to it if the body is a grid with named rows).
- [ ] **Step 4: Verify in the browser** at the `mobile` preset. On `/lights`, the strip shows `▸ lights` and `chat`, the home tab is pink, and tapping home goes to `/lights` with no dialog. On `/chat`, focus the composer and confirm it stays visible and the tab bar hides as before (Review Focus 4). On `/espanol` and `/` there's no strip. On `/monitoring` the strip shows three lab tabs and scrolls sideways at 320px wide. Check there are no `dialog#areaSheet` elements (`document.getElementById('areaSheet') === null`). Reset with preset `desktop`.
- [ ] **Step 5: Commit**
  ```bash
  git add public/shell.js public/theme.css
  git commit -m "Shell: tabs always navigate; sibling strip replaces the area sheet"
  ```

### Task 4: Live values and status footer

**Files:**
- Modify: `public/shell.js` (`mount`; add `fillValues(values)` and `startStatus()`; header comment)
- Modify: `public/theme.css` (status dot class)

**Interfaces:**
- Consumes: `NavTree.glanceValues` (Task 1), `[data-value-for]` spans (Tasks 2 and 3), `window.homelabTheme.current()`.
- Produces: nothing used by other tasks.

- [ ] **Step 1: Add `fillValues(values)`.** For every `[data-value-for]` in `#appNav` and `#appStrip`: set the text to the `value`, or leave it empty when the value is null or the module is missing. For `status` values of `up`, `degraded` or `down`, prepend `<span class="app-tree-dot" data-status>●</span>` coloured `--green`, `--orange` or `--red` respectively. Keep the last values in a closure variable and call `fillValues` again after every `draw()`, so a later `/api/modules` redraw doesn't wipe them.
- [ ] **Step 2: In `mount`, fetch `/api/today`** (`cache: 'no-store'`) after the shell is drawn, then `fillValues(NavTree.glanceValues(json))`. On failure, log one `console.warn('[shell] couldn't load values: …')` and fill nothing.
- [ ] **Step 3: Add `startStatus()`.** `.app-status-theme` shows `homelabTheme.current()`, refreshed when the theme changes. Use the event `theme.js` dispatches if it has one (grep `dispatchEvent` in `public/theme.js`); otherwise refresh after the ⌘K theme commands run. `.app-status-clock` shows `HH:MM` (`en-GB`, `hourCycle: 'h23'`), updated every 30s.
- [ ] **Step 4: Verify in the browser** at 1280×800 on `/lights`. Gutter values match the Today cards' hero values, the minecraft value appears only on the first server row, and the row heights don't change between before and after the fill (compare `getBoundingClientRect().height` for `.app-tree-row`). With DevTools offline for `/api/today` (or by temporarily throwing in the fetch), the tree still renders, the gutter stays empty and there's exactly one warning (Review Focus 5). Switching theme updates the footer. At the `mobile` preset the strip shows the same values.
- [ ] **Step 5: Update the header comments** in `shell.js` (the Sidebar, Tab bar and Strip descriptions) and the "App shell" comment in `theme.css` to describe the new model. Run `npm test`.
- [ ] **Step 6: Commit**
  ```bash
  git add public/shell.js public/theme.css
  git commit -m "Shell: live glance values in the tree and strip, status footer"
  ```
