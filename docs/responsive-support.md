# Responsive dashboard support

The frontend responds to available CSS viewport and container space. It does not
identify a device, infer a fold from a user-agent string, or divide hardware pixel
counts to choose a breakpoint. All six pages use the existing fonts, palettes,
status indicators, routes, and API contracts.

## Documentation checked on October 23, 2026

- [Apple iPhone Duo technical specifications](https://www.apple.com/iphone-duo/specs/):
  outer display 5.4 inches, 1398 × 2034 physical pixels; inner display 7.6 inches,
  1878 × 2670 physical pixels. These are display specifications, not a promise of
  Safari's usable CSS viewport dimensions.
- [Apple's iPhone Duo developer guidance](https://developer.apple.com/iphone-duo/)
  emphasizes dynamically resizing and adjusting layouts. Its native app guidance
  does not establish the behavior of a particular web page in Safari.
- [WebKit's Safari 27.0 release overview](https://webkit.org/blog/18325/webkit-features-for-safari-27-0/)
  was checked for current browser guidance. No dependency on a Duo-specific browser
  API, Device Posture, Viewport Segments, or a fixed hinge gutter was introduced.
  Their availability on the target device is not asserted by this implementation.
- [WebKit safe-area guidance](https://webkit.org/blog/7929/designing-websites-for-iphone-x/)
  explains `viewport-fit=cover`, `env(safe-area-inset-*)`, and combining insets with
  minimum padding. This implementation applies that pattern to all four edges.
- [WebKit's viewport-unit documentation](https://webkit.org/blog/12445/new-webkit-features-in-safari-15-4/)
  distinguishes small, large, and dynamic viewport heights. Dynamic units handle
  browser chrome; conversation pages additionally observe `visualViewport` for
  keyboard-induced visible-area changes. `dvh` alone is not treated as a software
  keyboard guarantee.

## Implementation

`public/responsive.css` is loaded after each page's existing styles. Card grids
use `minmax(min(100%, minimum-card-width), 1fr)` so a narrow split window cannot
force a desktop minimum width. Wider windows add columns when cards fit. Plan's
console and whitelist share a row at 880 CSS pixels; its chart and player table
retain the full width. Navigation and control groups wrap. The player table has
an independent, keyboard-focusable horizontal scroller.

Dialogs use the visible height and safe-area limits, with internal scrolling in
short landscape windows. Light controls also use the actual dialog container
width to reflow names, sliders, and color controls. Touch controls have a minimum
44 × 44 CSS pixel target on coarse input devices.

`public/responsive.js` uses `ResizeObserver` to size existing uPlot instances to
their content boxes, accounting for padding and wrapped legends. A resize does
not refetch data or recreate a chart. Plan also budgets vertical axis gutters to
leave a readable plotting area in the four-axis ALL preset, retaining units in
the legend when compact tick labels omit them. Range, zoom, hidden series, selected server,
and application state therefore survive layout changes.

Chat and Spanish trainer keep their existing in-memory transcripts and sessions.
Their flex layouts fit the visible viewport and scroll the transcript separately
from the composer. Drafts and text selection survive width changes, draft heights
are remeasured after wrapping, and bottom-following is limited to readers already
at the bottom. Inputs use 16px text, avoid autofocus on touch arrival, and do not
submit an IME composition confirmation as a message. Shift+Enter still inserts a
newline. An asynchronous response does not reclaim focus after the reader moves
away from the composer. Pinch zoom remains enabled.

## Reproducing browser checks

Install Playwright and its Chromium browser in a development environment, or use
an existing installation through `PLAYWRIGHT_MODULE`. This adds no runtime or
production package dependency. Start the repository's existing mock server:

```sh
PORT=3107 npm run dev
```

In another terminal:

```sh
node tools/check-responsive.cjs
# Or: PLAYWRIGHT_MODULE=/absolute/path/to/playwright node tools/check-responsive.cjs
```

The test script only targets `http://localhost:3107`. Use the mock server on that
port. It supplies browser-level Spanish trainer, deterministic monitoring history, and optional landing/TV fixtures
where the mock server lacks those routes; it never uses production credentials.
Screenshots and the machine-readable report are written to `artifacts/responsive`
(or `RESPONSIVE_OUTPUT`).

The viewport matrix uses 320 × 568, 382 × 580, 466 × 678, 626 × 890, 768 × 720,
890 × 626, 1024 × 768, 1440 × 900, 740 × 320, 390 × 320, and 890 × 280 CSS pixels.
These are representative stress cases, **not certified Duo viewport presets**.
The tests check document and element overflow, touch targets, composer visibility,
application state, chart range/zoom/series preservation, container-only resizing,
dialog resizing, table scrolling, and IME input. Synthetic inset overrides test
padding arithmetic. A separate VisualViewport event simulation changes only the
visible height and offset while leaving the layout viewport unchanged.

## Validation result

October 23, 2026: 82 automated layout checks passed in Chromium viewport/touch
emulation, plus chart instance/range/zoom/series, expanded sections, draft/text
selection/session preservation, pending-response focus, container-only resize,
light/TV dialog, table scroll, IME, and synthetic visible-viewport keyboard checks.
Both palettes and the existing fine-pointer desktop sizing/autofocus behavior
were exercised.

December 12, 2026, rebased onto main (camera feed, TrueNAS card, disk series,
Oura page): 106 layout checks passed with Playwright 1.59.1, adding both Oura tabs
at every viewport. `npm test` passed 248 tests; `git diff --check` passed.
Changes found by the re-run:

- Oura page loads `responsive.css`/`responsive.js` and resizes its charts with a
  `ResizeObserver` (the previous 150 ms debounced window listener left charts
  overflowing a narrowed page until it fired).
- The history mock includes `diskUsed`/`diskTotal` for the monitoring disk series.
- Full-page screenshots run in a disposable page: in Playwright 1.59 a full-page
  capture permanently drops touch emulation for the page it runs in, which made
  every later check measure desktop pointer sizes.

Screenshots and `results.json` are written to `artifacts/responsive` (gitignored).
They use mock data except the Oura pages, which show whatever the dev server's
`OURA_DIR` holds: on the Mac that is real ring data, so they stay local.

December 14, 2026, compact landing for the folded Duo cover screen (about 345 CSS px
usable beside the system's right-hand strip): at ≤520px the header shares one row
(brackets dropped ≤400px, wraps below ~334px), hero and section label are hidden, and
tiles drop min-height with the foot line moved into the title row. `.tile-grid` caps at
2 columns (4 tiles → 2×2 on the inner screen and desktop, never 3+1). Measured: all 4
tiles visible at 345×650 (last tile bottom 548px) and 382×580; at 320×568 the last tile
ends 9px below the fold. 106 layout checks passed.

## Device acceptance checks still required

The automated checks use desktop Chromium with viewport/touch emulation and mock
APIs. They do not run iOS Safari, the Xcode Duo simulator, or a physical iPhone Duo.
Synthetic keyboard and safe-area tests cannot validate native keyboard animation,
Safari chrome, hardware cutouts, or fold handoff timing.

On an actual Duo with the target iOS/Safari version:

1. Record `innerWidth`, `innerHeight`, `visualViewport` dimensions/offset/scale,
   and computed safe areas on both displays, both orientations, and split windows.
2. Fold/unfold repeatedly with an open monitoring chart or lights dialog. Verify
   every control remains reachable and chart zoom/range remains selected.
3. Fold/unfold while typing and while an API request is pending in both chat
   pages. Confirm the draft, selection, transcript, session, Spanish auto-speak
   checkbox, selected server, and current navigation remain intact.
4. Open, dismiss, and switch the native/dictation/split keyboards in short
   landscape windows. Check composer visibility and transcript scrolling through
   Safari chrome transitions. Test IME composition and Spanish accents.
5. Verify pinch zoom, large text, VoiceOver, real safe areas, TV controls,
   horizontal table scrolling, and standalone Add to Home Screen mode.
6. Verify normal live monitoring, Home Assistant, chat/trainer responses, and
   Plan/Minecraft data against the deployed frontend. Local mock testing is not
   deployed-target or integration verification.
