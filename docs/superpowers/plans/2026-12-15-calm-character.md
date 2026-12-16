# Calm pages with character: implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Give the calm pages (Today, me, home, learn) the hand-built shell look again: mono UI, Rajdhani display, `[burkii.home]` mark, `$`/`>` marks, cards with an accent edge and in-card label, faint glow on dark themes.

**Architecture:** Mostly CSS. `theme.css` "Calm style" stops overriding fonts and hiding terminal marks, gains a `--calm-glow` token and two shared card helpers (`.card-edge`, `.card-label`). Today (`index.html`, `brief.js`, `today.js`) and lights (`lights.html`) adopt the helpers. One data change: `/api/brief` carries an optional owner name for the greeting.

**Tech Stack:** Node/Express, vanilla JS + CSS, `node --test`.

**Spec:** `docs/superpowers/specs/2026-12-15-calm-character-design.md`. Mockup: https://claude.ai/artifact/2mbJncmEyCnsHBcXHJL7e6 (version "Faint glow").

## Global constraints

- Lab pages (`data-style="terminal"`: monitoring, plan) look exactly as before.
- Calm glow: 0.15 on dark themes (Dracula = no `data-theme` attribute, Nord, Tokyo Night); 0 on Catppuccin Latte. Scanlines stay off on calm pages.
- Calm card: 1px border, 3px left edge in `--accent`, `--radius` (8px calm), label inside in `--accent`, prefixed `> `, lowercase.
- Today brief accents: weather `--cyan`, sleep `--green`, agenda `--purple`. Tiles and sub-page cards: area colour (me green, home pink, learn orange, lab cyan); idle card → `--comment`.
- Event titles, room names, scene names keep their own case.
- Icons: monochrome currentColor SVG only, never emoji (existing `⏻` glyph on lights stays as-is; not introduced anywhere new).
- G2 output (`lib/g2_brief.js`, widget) unchanged: `summarySentence` without a name must return today's text.
- Reduced motion: blinking cursor static.

## Review focus

1. Phone width 360px and Duo cover screen: mono is ~15% wider than Inter. Agenda rows (`.ev` grid `4.2rem 1fr auto`), tile heros, the `$ today --…` line and the headline must wrap, not overflow. Check in Task 5.
2. Catppuccin Latte: no glow anywhere on calm pages (text-shadow/box-shadow resolve to transparent). Check in Task 1 and Task 5.
3. No owner name configured: greeting identical to current (`Good evening. …`). Test in Task 2.
4. Owner name with HTML characters: rendered as text, not markup (highlighting step escapes first). Test in Task 3 by inspection of the escape order; unit-tested helper.
5. Lab pages unchanged after the shared-rule edits: screenshot `/monitoring` before Task 1 and after Task 5 and compare.

---

### Task 1: Calm tokens, glow and sidebar brand

**Files:**
- Modify: `public/theme.css` (Calm style block ~157-187; `.app-nav-brand` ~1053-1059)
- Modify: `public/shell.js:62`

**Interfaces:**
- Produces: CSS custom property `--calm-glow`; helper classes `.card-edge` (left edge in `var(--accent, var(--current-line))`) and `.card-label` (font-size 0.68rem, colour `var(--accent)`, `::before { content: "> "; opacity: .7 }`, lowercase); helper `.glow-text` = `text-shadow: 0 0 16px color-mix(in srgb, var(--accent, var(--purple)) calc(var(--glow-strength) * 100%), transparent)`. Later tasks use these three classes and `--accent`.

- [ ] **Step 1:** Screenshot `/monitoring` and `/` (dev server, Dracula and Latte) as the before set; save to scratchpad.
- [ ] **Step 2:** In the calm block: delete the `--font-ui`, `--font-display` overrides and the rules hiding `.brand .bracket`, `.brand-cursor`, `.prompt` and the `>` accents; keep `--radius`, `--scanline-color: transparent`. Set `--calm-glow: 0.15; --glow-strength: var(--calm-glow);` and add `html[data-style="calm"][data-theme="catppuccin-latte"] { --calm-glow: 0; }`. Update the file's header comment (lines ~11-14) to describe the new calm style.
- [ ] **Step 3:** Add `.card-edge`, `.card-label`, `.glow-text` (calm-scoped selectors) as in Interfaces.
- [ ] **Step 4:** `shell.js:62`: replace the mark + text with `<span class="bracket">[</span><span class="domain">burkii</span><span class="tld">.home</span><span class="bracket">]</span><span class="brand-cursor" aria-hidden="true"></span>`, keeping `aria-label="burkii.home"` on the link. In `theme.css` drop `.app-nav-mark` rules and style `.app-nav-brand` spans like `.brand` (bracket `--comment`, domain `--purple`, tld `--pink`, glow via `--glow-strength`, font `--font-ui`, weight 700). Confirm `.brand-cursor` blink has a `prefers-reduced-motion` stop; add one if missing.
- [ ] **Step 5:** Run `npm test`. Expected: all pass (no behaviour change).
- [ ] **Step 6:** Reload `/`, `/lights`, `/monitoring` in Dracula and Latte. Expected: calm pages in JetBrains Mono, sidebar shows `[burkii.home]` with cursor on every page, `/monitoring` identical to Step 1 apart from the sidebar brand.
- [ ] **Step 7:** Commit `Calm style: mono, terminal marks and faint glow back; [burkii.home] in the sidebar`.

### Task 2: Owner name in the greeting

**Files:**
- Modify: `public/brief-text.js` (`summarySentence`)
- Modify: `lib/registry.js` (`buildBrief`, `mountShell`, `/api/brief`)
- Modify: `server.js:319`, `config.example.js`
- Test: `test/brief.test.js`, `test/registry.test.js`

**Interfaces:**
- Produces: `summarySentence(cal, now, zone, name?) -> string`; with `name` the greeting part is `${g}, ${name}.`, otherwise unchanged. `buildBrief(instances, req, { timeoutMs, ownerName })` returns `{ generatedAt, modules, owner }` where `owner` is `ownerName` trimmed or `null`. `mountShell(app, instances, { g2, ownerName })`.

- [ ] **Step 1: Failing tests.** In `test/brief.test.js`:
  ```js
  test('summary: owner name in the greeting', () => {
    const events = [day('Standup', '2026-12-15T09:30:00Z', '2026-12-15T09:45:00Z')];
    assert.equal(summarySentence({ events, failed: [] }, morning, undefined, 'burkii'), 'Good morning, burkii. 1 meeting, first at 09:30.');
    assert.equal(summarySentence(null, morning, undefined, 'burkii'), 'Good morning, burkii.');
    assert.equal(summarySentence({ events: [], failed: [] }, morning, undefined, ''), 'Good morning. Clear day.');
  });
  ```
  In `test/registry.test.js`: `buildBrief` with `{ ownerName: ' burkii ' }` → `owner === 'burkii'`; without → `owner === null`.
- [ ] **Step 2:** `npm test`. Expected: the two new tests fail.
- [ ] **Step 3:** Implement per Interfaces. `server.js:319` passes `ownerName: config.ownerName`. `config.example.js`: optional top-level `ownerName: 'burkii'` with a one-line comment (shown in Today's greeting; leave out for none).
- [ ] **Step 4:** `npm test`. Expected: all pass, including existing `summarySentence` and G2 tests unchanged.
- [ ] **Step 5:** Commit `Brief: optional owner name in the greeting`.

### Task 3: Today page

**Files:**
- Modify: `public/index.html` (styles ~35-200, markup ~295-342)
- Modify: `public/brief.js` (`weatherHtml`, `sleepHtml`, `agendaHtml`, `render`, error path)
- Modify: `public/today.js:119` (section title)
- Test: `test/brief.test.js` (highlight helper)

**Interfaces:**
- Consumes: `.card-edge`, `.card-label`, `.glow-text`, `--accent` (Task 1); `last.owner`, `summarySentence(..., name)` (Task 2).
- Produces: `BriefText.highlightCount(text) -> html` in `public/brief-text.js`: escapes `& < > " '`, then wraps the first `/\d+ meetings?/` in `<span class="hl">…</span>`.

- [ ] **Step 1: Failing test** for `highlightCount`: `'Good evening, burkii. 2 meetings left, next at 21:45.'` → contains `<span class="hl">2 meetings</span>`; `'Good evening, <b>. Clear day.'` → `'Good evening, &lt;b&gt;. Clear day.'` (no span).
- [ ] **Step 2:** `npm test`. Expected: FAIL (`highlightCount` not a function).
- [ ] **Step 3:** Implement `highlightCount` in `brief-text.js` and export it.
- [ ] **Step 4:** `npm test`. Expected: PASS.
- [ ] **Step 5: Hero.** Markup: `<p class="today-date"><span class="prompt">$</span><span id="todayDate">today</span></p>`. `brief.js` sets `todayDate` to `today --` + lowercase `ddd d mmm` (`en-GB`, e.g. `tue 15 dec`) + ` · ` + `hm(now)`, both in `render` and in the error path. `render` sets `summaryEl.innerHTML = highlightCount(summarySentence(m.calendar, now, undefined, last.owner))`. Styles: `.today-date` mono, no uppercase, `--comment`, `.prompt` `--green`; `.today-title` `var(--font-display)` 700, ~1.9rem, line-height 1.15; `.today-title .hl` `--purple` + `.glow-text` equivalent with `--accent: var(--purple)`.
- [ ] **Step 6: Brief cards.** Each `.brief-card` gets `card-edge`; `.brief-weather { --accent: var(--cyan) }`, `.brief-sleep { --accent: var(--green) }`, `.brief-agenda { --accent: var(--purple) }`. Every card (including `unavailable(...)`) starts with `<span class="brief-cap card-label">…</span>`: `weather`, `last night`, `agenda`. `.brief-big`: `var(--font-display)` 700, colour `var(--accent)`, glow via `.glow-text` rule. Weather bars keep their current rendering.
- [ ] **Step 7: Tiles and sections.** `.tile` gets `card-edge` in `cardHtml` (accent already set per area at `index.html:69-72`); add `.tile[data-status="idle"] { --accent: var(--comment) }` (statuses in use: `up`, `active`, `degraded`, `down`, `idle`; `down` keeps its area edge, the red dot already flags it). `.tile-hero-value`: display font, `var(--accent)` always. `today.js:119` section title: `<span class="accent">&gt;</span>` before the label, coloured by `data-area`.
- [ ] **Step 8: Footer and clock.** Footer: `<footer><span class="prompt">$</span>burkii.home · home, health and homelab</footer>`; delete `.clock .prompt { display: none; }`.
- [ ] **Step 9:** `npm test` passes; reload `/` in Dracula and Latte. Expected: matches the mockup's Today frames (faint glow on Dracula only), no owner name if `ownerName` unset.
- [ ] **Step 10:** Commit `Today: shell look with edged cards`.

### Task 4: Lights page

**Files:**
- Modify: `public/lights.html` (styles ~39-260, markup ~320-335, `renderRoomCard` ~489-512, `updateRoomCardDom` ~543-555, sheet ~661/770)

**Interfaces:**
- Consumes: `.card-edge`, `.card-label`, `.glow-text`, `--accent` (Task 1); existing `roomAnyOn`, `roomOnCount`, `roomAvgPct`.

- [ ] **Step 1: Hero.** Above the rooms section: `<section class="hero"><p class="today-date"><span class="prompt">$</span>lights --home</p><h1 class="today-title" id="lightsTitle">…</h1></section>`, reusing Today's class names with matching styles in this page. Title text `${on} of ${total} on` (lights reachable and on / all lights), updated wherever `connLabel` counts update.
- [ ] **Step 2: Room card.** Add `card-edge`; `.room-card[data-on="true"] { --accent: var(--pink) }`, otherwise `--comment`. Remove the `.glow` element, `.room-card .glow` CSS and the `--glow-color` sets on cards (keep `glowFor` only if the sheet still uses it; otherwise delete it). `.room-name`: display font 700, no uppercase, no letter-spacing.
- [ ] **Step 3: Power orb.** On state: border and colour `var(--pink)`, `box-shadow: 0 0 14px color-mix(in srgb, var(--pink) calc(var(--glow-strength) * 80%), transparent)` (replaces the fixed green 0.35 shadow).
- [ ] **Step 4: Brightness bar.** After the head: `<div class="room-level" aria-hidden="true"><i style="width:${roomAvgPct(room)}%"></i></div>` (4px, `--current-line` track, `--accent` fill); `updateRoomCardDom` updates the width. Rooms with no lights render no bar.
- [ ] **Step 5: Scene chips.** `--comment` text, no uppercase, `::before { content: "~ "; color: var(--accent) }`; hover border `var(--accent)`.
- [ ] **Step 6:** Reload `/lights` (dev mock) in Dracula and Latte; toggle a room on/off and run a scene. Expected: edge turns pink/grey, bar width follows brightness, sheet still opens, no console errors.
- [ ] **Step 7:** Commit `Lights: shell look with edged room cards and brightness bar`.

### Task 5: Other calm pages, small screens, docs

**Files:**
- Modify only where broken: `private/calendar.html`, `private/oura.html`, `private/fitness.html`, `public/chat.html`, `public/espanol.html`, `public/responsive.css`
- Modify: `README.md` (design section), `docs/superpowers/specs/2026-12-15-design-refresh-design.md` (one line: superseded in part by the calm-character design)

- [ ] **Step 1:** Visit each calm page at desktop, 375×812 (mobile preset) and the Duo cover width used in `responsive.css`, in Dracula and Latte. Fix overflow (long mono strings, agenda rows, tile heros) with `overflow-wrap: anywhere` / `min-width: 0` / smaller display size under the existing breakpoints. Section headers on these pages show `>`; card markup on these pages is not restyled beyond the shared tokens (out of scope per spec).
- [ ] **Step 2:** Compare `/monitoring` against Task 1's before screenshots. Expected: only the sidebar brand differs.
- [ ] **Step 3:** `npm test`. Expected: all pass.
- [ ] **Step 4:** Update README design notes (calm style = mono shell + edged cards, `--calm-glow`, `ownerName`).
- [ ] **Step 5:** Commit `Calm pages: small-screen fixes and docs`.
