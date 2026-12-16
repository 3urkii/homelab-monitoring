# Design refresh: calm areas, sidebar, command bar

The calm style's look (Inter, hidden terminal marks, no glow) is replaced by `2026-12-15-calm-character-design.md`; navigation, ⌘K and glances below still hold.

Follows `2026-12-15-today-and-modules-design.md`, which left the visual refresh for later. Mockup: the "burkii.home calm style options" design canvas (three phone styles, then the chosen flat style on desktop, the ⌘K bar and the lab).

## Decisions

- **Split by area.** The lab (monitoring, minecraft) keeps the terminal look at full strength: theme palette, JetBrains Mono, Rajdhani, scanlines, glows. Today, me, home and learn use a calm style.
- **Calm style: flat and minimal.** Thin borders, no shadows, no scanlines or glows, Inter, in the theme's own colours (backgrounds, text and accents; area colours: me green, home pink, learn orange, lab cyan). Terminal marks (`$` prompts, `>` before section names) are hidden. (First shipped with its own fixed light and dark palettes; changed so the chosen theme shows everywhere.)
- **Navigation.** Sidebar at ≥ 1000px; below that a bottom tab bar (Today + one tab per area; an area with several pages opens a sheet). Space for both is reserved in CSS before `shell.js` runs, and the last `/api/modules` answer is cached in `localStorage`, so the page does not shift on load.
- **⌘K command bar** (also Ctrl+K and the search button): pages, themes, the page's TV/camera/weather sheets, turn off all lights, toggle each light, activate scenes, TV power.
- **Glanceable cards.** A glance may return `hero: { value, label }`, one big number that stands in for `lines[0]`. Today shows the hero (or `lines[0]` as a headline), then `lines[1]`, and any line with an alert. Lights, weather, sleep, TV and fitness have heroes.
- **Themes.** Dracula and Catppuccin Latte stay; Nord and Tokyo Night are added. A theme's full palette applies to both styles.

## How it is built

- Each page sets `<html data-style="calm|terminal">`. `theme.css` swaps the shared shape tokens (`--font-ui`, `--font-display`, `--radius`, glow and scanline strength) for calm pages, so existing page styles follow without per-page rewrites. Colours stay the theme's. Pages no longer name fonts; they use `var(--font-ui)` / `var(--font-display)`.
- Tuning knobs: `--calm-radius` and `--calm-gap` under "Calm style" in `theme.css`; colours in the theme blocks.
- Conversation pages (chat, español) leave the tab bar its strip and hide it while the composer has focus.

## Not in this change

- Per-page polish of the calm sub-pages beyond the shared tokens (e.g. lights' uppercase room names, fitness tab labels).
- A light variant of the terminal style other than Catppuccin Latte.
- G2 glasses pages are unchanged.
