# Hidden calendars, on every device

## Why

The /calendar toggles hide a calendar only in that browser (`localStorage` `calendar.hidden`), and the Today brief shows every calendar. The owner wants one choice that applies on every device and also on the home page.

## Approaches

- Picked: the server stores the hidden list and filters it out of the brief and the Today card.
- Rejected: filtering in the browser on the home page. The choice would be per device, the server would still send hidden events, and the count and tomorrow row would be worked out twice.
- Rejected: the exporter's `exclude`. It also removes the calendar from /calendar, so it can't be turned back on there.

## Design

- Storage: `<dataDir>/calendar-hidden.json`, a JSON array of calendar names. A missing or corrupt file reads as `[]`. Writes go to a temp file, then a rename.
- Validation: an array of at most 100 strings, each 1–200 characters. Duplicates are dropped. Anything else gets a 400.
- Routes (calendar access gate): `GET /api/calendar/hidden` → `{ hidden }`; `PUT /api/calendar/hidden` with `{ hidden }` → `{ hidden }`. The origin guard covers CSRF.
- Filtering: `withoutHidden(state, hidden)` drops the events and `failed` entries of hidden calendars before `calendarBrief` and `calendarGlance` run. `/api/calendar/events` is unfiltered, so the legend can still turn them back on.
- /calendar page: loads the list from the server. A toggle PUTs the new list and redraws once the server confirms; on failure it shows a notice and nothing changes. The first time, if the server list is empty and this browser has a local `calendar.hidden`, that list is uploaded once and the local key is removed.
- dev.js serves /calendar, the events API from its mock (2 calendars), and the real hidden-list routes, so the page can be checked.
