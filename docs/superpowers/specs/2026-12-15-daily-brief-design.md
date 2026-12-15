# Daily brief: Today page redesign

## Why

Today (`public/index.html` + `public/today.js`) shows about 10 cards of equal weight in 4 areas. To be briefed you have to scan all of them and put the picture together yourself. The owner opens it to learn 2 things: what meetings are on today and how they slept. Weather should also stand out. Everything else is secondary.

## Goals, non-goals

- Goal: readable in a few seconds on desktop, phone and the Duo cover screen. Order: meetings, sleep, weather. The rest is one line.
- Non-goal: new data sources, sleep/readiness scores (score fitting is deferred, see the Oura plan), changes to the other pages, G2.
- Anti-goal: faked or optimistic state; a page that is busier than today's.

## Approaches

Layouts considered (mockup shown in conversation):
- A: one column. Summary sentence, sleep line, full agenda, then a line for the rest. Picked by the owner.
- B: agenda and sleep side by side. Sleep has more room, but each list is shorter and it collapses to one column on phones anyway.

Data path (my call, no realistic alternative):
- New `GET /api/brief?day=YYYY-MM-DD` from `lib/registry.js`. A module can return an optional `brief(req)` next to `glance`, which gives structured data rather than lines. Chosen because the calendar glance only carries the next 2 events and the page needs the whole day.
- Rejected: widening `/api/today` cards (breaks the "lines only" glance contract) and fetching `/api/calendar/events` + `/api/weather` + Oura routes from the page (3 gated routes, 3 failure modes, logic moved to the client).

## Design (layout A)

Order from top to bottom:
1. Date (small), then a summary sentence built on the page from the calendar brief, so it stays correct as the day passes and times are shown in the viewer's own zone, e.g. "Good morning. 3 meetings, first at 09:30." With nothing left today: "Nothing else today." With nothing at all: "Clear day." The greeting follows the hour, as it does now.
2. Weather strip, more prominent than in the mockup as the owner asked. A full-width card with the condition icon (existing `weatherIcon` from `public/weather.js`), current temperature at the same size as the sleep number, condition, high/low, and the next rain window from hourly data ("rain from 15:00, 70%"), or "dry all day". Below that, a row of hourly rain bars from now to 19:00, or the next 12 hours if that is longer. Bar height is the rain chance; bars at or above 50% use the accent colour; hour labels sit below. Approved by the owner with the mockup. Clicking it opens the existing weather panel (`action: 'weather'`).
3. Sleep line: card with time asleep (large), bed to wake time (`startUnix`/`endUnix`), efficiency, HRV with the change against the 7-night median, RHR. Clicking it opens /oura. If last night isn't synced: "Last synced night: <date>", dimmed, no numbers given as if they were tonight's. Hidden for Access users not on the Oura list.
4. Agenda card: all-day events first, then timed events in order. Past events are dimmed but kept. The ongoing or next event is highlighted with "now · until 10:00" or "in 20 min". Location and duration are muted. The last row is the first event tomorrow. Clicking opens /calendar. A broken calendar feed shows an alert row, as the glance does now.
5. Rest line: one short line built from the other cards' `summary` (lab "all systems up", lights, fitness, …), plus "More". "More" expands the current area cards below, with the choice kept in localStorage like the lab fold. Any card that is `down`/`degraded` is shown on its own line in red above "More" (the lab's needs-attention rule, applied everywhere).

Widths: one column, max about 640px, centred. Below 520px: same order, with smaller numbers. Below 480px of height (Duo in landscape): no summary sentence. The theme follows `theme.css` (calm style), with no new colours.

Refresh: every 60 s and on visibilitychange. The "in N min" text is recalculated each minute on the client from the event start times the server sends, with no fake state.

## Changes

- `lib/modules/calendar.js`: `calendarBrief(state, {day, now, zone})` returns `{ allDay, events:[{start,end,title,location}], tomorrow, failed }`.
- `lib/modules/oura.js`: `ouraBrief(nights, day)` returns `{ night, fresh, hrvDelta }`.
- `lib/modules/weather.js`: add `hourly=precipitation_probability,weather_code` to the Open-Meteo request. `weatherBrief(w, now)` returns `{ temp, code, isDay, label, hi, lo, rain:{fromHour,pct}|null, hours:[{h,pct}] }`.
- `lib/registry.js`: `brief` part, `buildBrief`, `/api/brief`, the same 3 s timeout and per-module failure as glances, and the same access filtering.
- `public/index.html` + `public/today.js`: new layout. The existing card renderer stays for "More".
- `dev.js`: mock brief. Tests: pure brief builders against fixtures, in the style of `test/glances.test.js`.

## Left to the builder

The exact copy of the summary sentence, whether the agenda shows fewer than 6 events with the rest behind "+N more", and the icon sizes.
