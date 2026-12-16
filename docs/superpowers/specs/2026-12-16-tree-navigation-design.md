# Tree navigation: desktop sidebar and mobile sibling strip

Replaces the navigation part of `2026-12-15-design-refresh-design.md`. ⌘K command bar, nav cache, and reserved-space-on-load behaviour still hold.

## Why

- Desktop sidebar (≥ 1000px) feels bland and unfinished: rows are text only, there are no area icons, there's no status, and the bottom half is empty.
- Mobile tab bar (< 1000px): tabs look alike but behave differently. Today and learn navigate; me, home and lab open a modal sheet with a backdrop, centred above the bar rather than coming from the tab. That sheet is the surprise.

## Goals / non-goals

- Goals: one navigation model on both sizes (a tree of areas and their pages); desktop sidebar carries live per-page values and fills its height; every mobile tab navigates.
- Non-goals: new pages or hub pages; changes to ⌘K; changes to the modules registry contract.
- Anti-goals: values that make the nav jump or block drawing; optimistic or fake values (see no-optimistic-UI rule); emoji glyphs (tree glyphs `├─ │ └─ ▸` are box-drawing text in the mono font, icons stay currentColor SVG).

## Approaches considered

- Desktop: A live sidebar (values + icons + footer), B icon rail + area panel, C terminal tree. Picked: C (the tree) with A's live values and footer. B hides other areas behind a click and was the weakest of the three.
- Mobile: 1 area hub pages (/home etc.), 2 sibling strip under the header, 3 menu anchored to the tapped tab. Picked: 2. Option 1 adds four pages that mostly repeat Today. Option 3 keeps a tab that doesn't navigate.
- Mobile tab target: area's first page (user's choice), not last visited.

## Design

Desktop sidebar (`.app-nav`, width `--nav-w` 232px, full height):
- Top: `[burkii.home]` brand, then a prompt line `~/<area>/<page>$ ▮` showing the current location (Today → `~$`).
- Search row: `/ search pages, lights, scenes  ⌘K`, opens the command bar (`data-cmdk-open`).
- Tree: `* today`, then per area `├─ <area>/` in its area colour (me green, home pink, learn orange, lab cyan), pages as `│  ├─ <title>` / `└─` with the last child. The current page gets `▸` in the area colour and the `--current-line` background. External links keep `↗`.
- Right gutter value per page, in `--comment`: from `/api/today` glances (`hero.value`, otherwise nothing; status dot ● coloured for up / degraded / down where the module reports status).
- Bottom status line (tmux-like) pinned with `margin-top: auto`: theme name and clock. HA latency only if an existing endpoint exposes it; otherwise left out.

Mobile (< 1000px):
- Tab bar is unchanged visually (Today + one tab per area, icons). Every tab is a link: Today → `/`, an area → its first page. Active tab takes its area colour.
- Area sheet (`openAreaSheet`, `.app-sheet`) is removed.
- Sibling strip, shown under the page header when the current page's area has more than one page: a path line `~/<area>/` and a row of underlined text tabs `▸ lights 3 | chat`. The underline and `▸` take the area colour. The strip scrolls sideways if it overflows. It carries the same gutter values as the desktop tree.
- No strip on Today or single-page areas (learn).

Data:
- `/api/modules` gives the tree (cached in localStorage as now). Glance values come from one `/api/today` fetch after mount. The tree draws immediately without values and fills them in place when they arrive. Row heights must not change.
- Glance → row mapping: glance `id` is the module id, and nav items carry `id` (module id). The value goes on that module's first nav row only (e.g. minecraft's glance goes on the first server row).
- If `/api/today` fails, rows show no values; nothing else changes.

## Files

- `public/shell.js`: `sidebarHtml` → tree renderer + prompt + status line; `tabbarHtml` → links only; remove `openAreaSheet`; add sibling strip mount (inserted after `.page-header`); add today fetch + value fill.
- `public/theme.css` "App shell" section: tree rows, gutter, status line, strip; remove `.app-sheet*` rules (keep the `.cmdk::backdrop` rule it shares).
- Docs: update the shell comment headers in both files.

## Left to the builder

- Exact copy of the prompt line for external or nested pages.
- Whether page `.brand` / title in the header stays next to the strip, or the strip's path line replaces it on mobile.
- Keyboard/focus: tree rows are plain links in DOM order; strip is a `nav` with `aria-current`.
