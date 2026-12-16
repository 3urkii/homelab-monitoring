# Calm pages with character

Follows `2026-12-15-design-refresh-design.md`. Mockup: artifact "Today: character directions" (https://claude.ai/artifact/2mbJncmEyCnsHBcXHJL7e6), version "Faint glow".

## Why

The refresh made Today, me, home and learn calm (Inter, flat, terminal marks hidden). It reads like any SaaS app; the old dashboard felt personal. Bring that back without the full lab look. Reference: the lab pages (monitoring, plan), unchanged since the refresh.

## Goals, non-goals

- Goals: calm pages look like part of the same hand-built shell as the lab; Today stays readable at a glance.
- Non-goals: changing layout, data or navigation; changing the lab; G2 pages.
- Anti-goals: scanlines or full-strength glow on calm pages (that's the lab's); anything that makes Today slower to read.

## Approaches considered

- A. Signature: calm layout + Inter body, brand mark, mono labels/times, Rajdhani numbers, area-coloured card edge. Too close to a branded product.
- B. Home shell: mono throughout, `$` prompt, Rajdhani headline, `>` section labels, tinted numbers, glow on dark themes.
- C. Lab everywhere: lab look incl. scanlines, uppercase Rajdhani, status strip. Too dense; the lab stops standing out.
- Picked: B's styling with A's cards.

## Decisions

- **Type.** Calm pages use JetBrains Mono for UI (`--font-ui`), Rajdhani for display (`--font-display`): headlines, hero numbers, room names. Inter no longer used on calm pages.
- **Brand.** `[burkii.home]` brackets and blinking cursor shown again (cursor static under reduced motion).
- **Terminal marks.** `$` prompts and `>` before section names shown again on calm pages. Today: `$ today --<date> · <time>` line above the headline; footer `$ …`.
- **Headline.** Rajdhani; greeting includes the owner's name ("Good evening, burkii."); the meeting count is in purple.
- **Cards (from A).** Surface background, 1px border, 3px left edge in the card's accent, 8px radius, label inside the card in the accent with a `> ` prefix, lowercase. Rain stays a bar chart.
- **Accent colour.** Hero numbers are in the card's accent. Today brief: weather cyan, sleep green, agenda purple (as mocked). Today tiles and sub-page cards: their area colour (me green, home pink, learn orange, lab cyan); a card in an off/idle state (e.g. a room with all lights off) uses the comment colour.
- **Glow.** Calm pages get a faint glow, 0.15 on dark themes (Dracula, Nord, Tokyo Night); none on Latte. The lab keeps each theme's full strength. One calm token, not per theme.
- **Scanlines.** Stay off on calm pages.
- **Lights (sub-page pattern).** `$ lights --home` line, "4 of 11 on" headline, room cards with A's edge, Rajdhani room names, power button outlined and faintly glowing when on, thin brightness bar, scene chips prefixed `~`.

## How it is built

- `theme.css` "Calm style": stop overriding `--font-ui` / `--font-display` and the brand/prompt/`>` hiding; set `--glow-strength` from a new `--calm-glow` (0.15, 0 on Latte); keep `--scanline-color: transparent`. Add a shared calm card rule (edge, label) keyed off an accent custom property.
- `public/brief.js` / Today styles in `public/index.html`: date prompt line, card labels, accent per brief card, tile edges by `data-area`.
- Greeting name: `public/brief-text.js` `greeting()` takes an optional name; the name comes from config (my call: an optional `ownerName` in `config.js`, exposed with the brief; no name → today's greeting unchanged).
- `public/lights.html`: room card treatment above; drop the current radial `.glow` blob in favour of the edge + power-button glow.
- Other calm pages (calendar, sleep, fitness, chat, español) follow via the shared tokens and card rule; per-page polish limited to swapping their section headers/cards to the shared pattern.

## Left to the builder

- Exact sizes/spacing within the mocked proportions; mobile/tab-bar and Duo cover layouts must still fit (mono is wider than Inter: check agenda rows and tile text at 360px).
- Which secondary text stays lowercase vs. as written (event titles and names keep their case).
