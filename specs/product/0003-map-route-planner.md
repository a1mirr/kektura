# 0003: Map lines, the route planner and the comparison map

Status: Done
Owner code: `src/lib/route-geometry.ts`, `src/lib/route-stats.ts`, `src/components/TrailMap.tsx`, `src/components/trail-map/`, `src/lib/map-*.ts`,
`src/lib/compare-map.ts`, `src/components/CompareMap.tsx`, `src/lib/stamp-moves.ts`, `src/lib/trail-meta.ts`, `src/app/globals.css` (`.map-box`, the dashboard map's height)

## Goal

Draw walked and not-yet-walked parts of the trail, and let the user pick two stamps to see the
stretch between them with its distance, ascent, descent and walking time. On a friend's page the same map
shows who of the two walked which stretch.

## Behaviour

### Geometry

The route files (`public/data/okt-route.json`, `okt-route-detail.json` at zoom >= 9) are
`[lng, lat, km]` points sorted by km.

- **AC-1**: Cutting the route from km A to km B interpolates both ends between the neighbouring
  vertices and keeps every vertex in between; distances past the end are clamped to the last point.
- **AC-2**: The walked ranges (0001 AC-3) are drawn as blue lines; everything else, i.e. the gaps
  between the (sorted, possibly overlapping) ranges and the ends, is drawn grey dashed. With
  "Walked stretches" switched off the whole trail is grey.
- **AC-3**: With both route ends chosen, the stretch between them is highlighted (amber) and the map
  fits it; without a pair there is no highlight.

### Route planner numbers

From `public/data/okt-hops.json`: 160 hops between neighbouring places, from the MTSZ table.

- **AC-4**: Places are ordered along the hop chain. Walking west -> east sums the hops' km, ascent,
  descent and forward times.
- **AC-5**: Walking east -> west swaps ascent and descent and uses the "back" times.
- **AC-6**: The Visegrád -> Nagymaros ferry hop adds distance but no time; the result is flagged so
  the panel says "+ ferry" (or "ferry (no time in the table)" when it is the only hop).
- **AC-7**: Choosing the same place twice, or a place not on the chain, gives no numbers.
- **AC-8**: Times are shown as `h:mm` (e.g. 347:45 for the whole trail).

### Map UI

- **AC-9**: The map draws the route from `okt-route.json` (~30 m simplification) and swaps to
  `okt-route-detail.json` (~3 m) at zoom >= 9, loading it on first need; if loading fails it stays on
  the overview and retries on the next zoom change. Tiles: OpenStreetMap, with attribution whose links are underlined.
- **AC-10**: Layer toggles under the map: walked stretches and official stamps (on by default), extra
  stamps (with their count) and restaurants (off by default; shown once their data has loaded). Each
  choice persists in localStorage.
- **AC-11**: The fullscreen button uses the native Fullscreen API with a CSS overlay fallback; Esc or
  the button leaves it and the page scrolls normally again. In the dashboard's two columns (spec 0001 AC-28) the overlay is still the
  topmost thing on the page, above the positioned controls of the stage list (the date fields' calendar buttons) as well.
- **AC-12**: Hovering a stamp shows its name. Clicking one opens a popup: route from here, route to
  here, mark/unmark walked (official places and extra stamps; same results as 0002 AC-10, AC-11), and
  show in list. "Show in list" leaves fullscreen, opens the stamp's stage if collapsed, scrolls to its
  row (`place-<key>` / `extra-<id>`) and flashes it. In the two columns of spec 0001 AC-28 the row is in the other column, so
  the map stays where it is, in view.
- **AC-13**: The 📍 button in a list row flies the map to that stamp (zoom >= 12) and labels it, and scrolls the map into view unless it is fully in view already, in the window and in the sticky block that scrolls inside itself (so in the two columns, with the map in view, the page does not move; when the sticky block is scrolled so that the map is cut off, only the block scrolls back, and the label takes no focus, which would jump the page); for an
  extra stamp it also switches the extra-stamps layer on.
- **AC-14**: Restaurants (`public/data/restaurants.json`: within 5 km of the trail, built by
  `scripts/build-restaurants.mjs` from an etteremhet.hu results page): hover shows name and distance,
  click pins a popup with a link to the restaurant's page. If the data cannot be loaded the layer simply stays
  unavailable (no checkbox, no error).
- **AC-15**: Popup contents are built from DOM text nodes, never `innerHTML`, so names in the data can't
  inject markup; restaurant links are only emitted for `https:` URLs.
- **AC-16**: Updating stamps keeps the map's position and zoom (new data is pushed into the existing
  map, not a new one).
- **AC-21**: The restaurants layer (AC-10, AC-14) is the feature flag `restaurants` (spec 0035). While it is off for the
  viewer the dashboard's map has no restaurants checkbox, never requests `restaurants.json` and its layer stays empty
  (the file itself is public data and stays reachable by its address); the About page does not credit etteremhet.hu for
  restaurants it does not show (spec 0015 AC-4). A page that is open when the flag is switched off loses the layer
  with its next refresh of the page's data.

### Comparison map

The map of a friend's page (spec 0024 AC-22): the trail as two people have walked it. It shares the base map, the
geometry (AC-9) and the layer code with the dashboard's map, and is read-only. It needs JavaScript: until it has loaded
(or without JavaScript) a grey placeholder stands in its place, and the cards and the stage list around it do not need it.

- **AC-18**: The trail is drawn by who walked each stretch, in a line style as well as a colour so that colour alone is
  not needed: both solid (green), only me dashed (blue), only them dotted (orange), nobody a thin faint grey line. The
  places are marked the same way (filled in the colour of their state, hollow for nobody), and a legend under the map names
  the four.
- **AC-19**: A switch picks the view: "both" (the default, AC-18), "mine" or "theirs". In "mine" and "theirs" the map is
  the one the owner sees on their dashboard (AC-2): their walked stretches blue and solid, the rest grey dashed, their
  stamped places filled. The legend follows the view.
- **AC-20**: Hovering a place names it with its number in the list, its name and its state ("4.2 Lokó-pihenő · Only
  them"; on a touch screen the legend and the cards carry the meaning, since there is no hover). Clicking or tapping a place
  brings its row in the stage list of the page into view and flashes it, opening its stage first if it is collapsed, as "Show
  in list" does on the dashboard's map (AC-12). The map opens no menu and nothing can be stamped, routed or planned from
  it. The detailed route takes over at zoom 9 as on the dashboard (AC-9).

### Size

- **AC-24**: The dashboard's map is 24 rem (384 px) tall in a window narrower than 1024 px. From 1024 px it stands in the sticky block of
  spec 0001 AC-28 and its height follows the window: the window's height minus 16 rem, at least 24 rem (a popup needs the room) and at
  most 32 rem, and never more than 70 % of the window (which wins in a window under about 34 rem tall). The cap is chosen so that the block
  (title, map, legend and toggles) normally fits the window, in English at 1280 x 720, 1440 x 900 and 1024 x 768. That is not a promise
  for every case: the block is never taller than the window and keeps its own scroll (`overflow-y: auto`), so when its content is taller
  (the route panel under the map, a very short window, a language whose text wraps more) it scrolls inside itself, and everything in it
  stays reachable, with no sideways overflow. Fullscreen (AC-11) is unchanged.
- **AC-25**: The map fits its box at any width and follows it when the window is resized: the canvas is as wide and as tall as the map's
  container after a resize in either direction, and the container is as wide as the card around it.

### Structure

- **AC-22**: The popup of a place that has a `requiredFrom` (spec 0001 AC-16) adds under its km "Stamp required from <date>" and, when
  the user walked it before then (spec 0001 AC-17), "Not required for your walk", in the page's language. A place that was always
  required has no such line.
- **AC-23**: A retired stamp (spec 0001 AC-22) is never a marker of the map, a start or end of a route or a hop, even if its row has coordinates: the
  dashboard builds the map's points from current stamps only.
- **AC-26**: A stamp that moved in the last 180 days (spec 0001 AC-29) is marked on the map: its marker has a ring around it (an empty circle wider than the
  dot, so the sign is a shape and not a colour), and its popup carries, in a paragraph of its own under the km, the note of spec 0001 AC-29 ("Moved on
  <date>." the data's description of where it is now, and the advice to check the new place). The ring follows the "Stamps" toggle (AC-10) and is on a
  friend's map (AC-18) too, around the places that moved there, which has no popup. The marker, the popup, the route from and to the stamp and the "locate me"
  distance all use the stamp's current coordinates, the only ones the data holds; the map and the list show no old location. Every other marker has
  no ring and its popup no such paragraph.
- **AC-27**: Every stamp's popup ends with a link "Report a wrong location" to the feedback form for that stamp (spec 0017 AC-11): `/<language>/feedback?stamp=<code>`,
  opening in a new tab (`target="_blank"`, `rel="noopener noreferrer"`), so the map and its state stay where they are. Only the stamp's own code travels in the
  address, never free text. The link is a target of at least 44 x 44 px, the whole row of the popup, also at 375 px; only a path of this site or an
  `https:` address ever becomes a link (AC-15). A friend's map has no popup and so no link.
- **AC-28**: The page says how fresh its trail data is under the dashboard's map and under a friend's map: "Trail data: MTSZ file of <date>." in the page's
  language, the date being that of the older of the two MTSZ files the data was last generated from (`public/data/okt-meta.json`, spec 0004 AC-17); the About page says
  the same (spec 0015 AC-9).
- **AC-29**: Every official and extra stamp's popup includes a link "Open in Google Maps" (before "Report a wrong location", when present) pointing to
  `https://www.google.com/maps/search/?api=1&query=<lat>,<lng>` for the stamp's coordinates, opening in a new tab (`target="_blank"`, `rel="noopener noreferrer"`),
  as a target of at least 44 x 44 px.
- **AC-17**: `TrailMap.tsx` is a composition of focused hooks and modules (`src/components/trail-map/`: map
  creation with its sources and layers, stamp and restaurant popups, route planner state, fullscreen, layer
  toggles with persistence, data and focus listeners) and of pure helpers in `src/lib/map-*.ts` (popup DOM builders,
  storage helpers, layer definitions, GeoJSON builders, row reveal), and no file of them is over about 300 lines.
  The pure helpers have unit tests.

## Out of scope

Routing off the trail; replacing MapLibre; the old location of a stamp that moved (nothing draws it); temporary warnings, detours and closures (the MTSZ's warnings page covers them).

## Notes

- The map is not React state: `TrailMap` keeps one mutable handle (`map`, `ready`, `route`) in a ref and the hooks
  update the map in place, which is what keeps position and zoom when a stamp changes (AC-16). Hooks and map
  event handlers read other changing values through `useLatest` refs.
- The route-planner E2E test needs no test hook in production code: it uses the 📍 button to fly the map to a
  stamp, which centres it, then clicks the canvas centre to open the stamp's popup.
- What E2E cannot see (canvas pixels and hover) is checked with the checklist below: layer visibility and the line
  colours, the amber highlight and map fit, hover names, restaurant popups, the look of the detailed route.

## Coverage

| AC | Test |
| --- | --- |
| AC-1, AC-2, AC-3 (line) | `src/lib/route-geometry.test.ts` |
| AC-2 (line colours, toggle), AC-3 (amber highlight, fit) | manual (the map is WebGL pixels that E2E cannot read): see the checklist below. Last checked: never recorded. |
| AC-4 ... AC-8 | `src/lib/route-stats.test.ts` |
| Table totals | `tests/trail-data.test.ts` (0004 AC-6) |
| AC-14, AC-21 | `src/components/trail-map/useRestaurants.test.tsx` (fetched once while the flag is on, nothing while it is off), `e2e/feature-flags.spec.ts` (the checkbox, the request and the About credit in each state) |
| AC-9, AC-10, AC-11, AC-13, AC-16 | `src/lib/map-focus.test.ts` (the 📍 button scrolls the map only when it is not fully in view, the window and the scrolling block both counted), `e2e/map.spec.ts` (a map cut off by its scrolled block comes back into view on 📍; "Show in list" in a stamp's popup, in one column and in two: the row ends in view and flashes, the sticky map stays in view; the detailed route is requested once on first need and again after a failed load on the next zoom change; the attribution and its underlined links; toggles and their persistence; fullscreen, also in two columns over a stamped row's date controls, with the native Fullscreen API switched off so that only the CSS overlay's stacking decides; 📍 on a place (in one column the map scrolls into view, in two it is in view already) and on an extra stamp, which switches that layer on; stamping from the list keeps the stamp's label where it was on the map) |
| AC-18, AC-19, AC-20 | `src/lib/compare-map.test.ts` (the lines and points of each view), `src/lib/map-layers.test.ts` (the layers: a style per state), `e2e/friends-compare.spec.ts` (the switch and the legend; a click on a place, aimed from the map's fit to the trail, opens its stage, flashes a row of the list and opens no popup); the hover text and the point's key and number: `src/lib/compare-map.test.ts`, `src/lib/friends-compare.test.ts`; the row reveal itself: `src/lib/map-reveal.test.ts` (AC-12) |
| AC-18, AC-19, AC-20 (colours and line styles on the canvas, hover, the detailed route) | manual (the map is WebGL pixels that E2E cannot read): see the checklist below. Last checked: never recorded. |
| AC-24, AC-25 | `e2e/layout.spec.ts` (the height from 1024 px at five window sizes, never over 70 %; the map's block fits the window at 1280 x 720, 1440 x 900 and 1024 x 768 in English, to within 4 px; the canvas follows its container through four window sizes), `e2e/map.spec.ts` (with the route panel shown at 1280 x 720 the block scrolls inside itself, stays in the window and its last control can be reached; in English, Hungarian, German and Russian at 1280 x 720 and 1024 x 768 the block has no sideways overflow, stays in the window and its end can be reached) |
| AC-17 | `src/lib/map-storage.test.ts`, `map-data.test.ts`, `map-layers.test.ts`, `map-popups.test.ts`, `map-reveal.test.ts` (the pure helpers); `tests/map-structure.test.ts` (no file of the map code is over 300 lines) |
| AC-23 | `src/lib/map-data.test.ts` (a retired row with coordinates is no point), `src/lib/progress.test.ts` (a retired row is no place; the hops and the route planner are built from places) |
| AC-26 | `src/lib/map-data.test.ts` (a moved point carries its note and the `moved` flag on its feature, every other has it off), `src/lib/map-layers.test.ts` (the ring: an empty circle with a stroke, from the stamps' source, for the moved points only, wider than the dot at every zoom, under the dots, following the stamps' toggle; the same ring on a friend's map), `src/lib/compare-map.test.ts` (a friend's point carries the flag), `src/lib/friends-compare.test.ts` (a place that moved in the last 180 days has a ring, no other has), `src/components/trail-map/stampPopups.test.ts` and `src/lib/map-popups.test.ts` (the paragraph in the popup, as text, none without a note) |
| AC-26 (the ring on the canvas) | manual (the map is WebGL pixels that E2E cannot read, and the shared reference data is cached for 24 hours, so a test cannot change a row under a running test server): see the checklist below. Last checked: 2026-10-07 (production build of the test server with two stamps moved three days earlier: on the dashboard's map the ring around one of them, at one zoom level, gone with the "Stamps" toggle; two rings on a friend's map at the zoom it opens at; the popup's paragraph. Not looked at: other zoom levels, a phone, that no other dot on the dashboard's map has a ring). |
| AC-27 | `src/lib/map-popups.test.ts` (the link: new tab, `noopener`, at least 44 x 44 px, the whole row; only a path of this site or an `https:` address becomes one; its place in the popup), `src/components/trail-map/stampPopups.test.ts` (every stamp's popup has it with only the stamp's code in the address; a row without a code has none), `e2e/map.spec.ts` (the real popup: the address, a new tab, 44 x 44 px), `e2e/mobile.spec.ts` (375 px: the popup fits and the link is a 44 px target) |
| AC-28 | `e2e/map.spec.ts` (under the dashboard's map, from the file's date), `tests/stamp-moves.test.ts` and `tests/trail-data.test.ts` (the generated file) |
| AC-29 | `src/lib/map-popups.test.ts` (`googleMapsHref`, link order, new tab, `noopener`, at least 44 x 44 px), `src/components/trail-map/stampPopups.test.ts` (official and extra stamp popups emit the link for their exact coordinates before the report link), `e2e/map.spec.ts` (the real popup: Google Maps address, new tab, 44 x 44 px), `e2e/mobile.spec.ts` (375 px: the popup fits and the Google Maps link is a 44 px target) |
| AC-22 | `src/components/trail-map/stampPopups.test.ts` (a fake map: the popup of a new stamp carries the note, one that was always required does not), `src/lib/new-stamps.test.ts` (the note: the date, the waiver, nothing for an always required place) |
| AC-4, AC-8, AC-12 (route from / to, mark and unmark) | `e2e/map.spec.ts`: two stamps picked through their popups show the stretch's numbers; a failed save keeps the popup open, the next save marks the stamp, and the popup of a marked stamp unmarks it |
| AC-14 (restaurants), AC-12 (hover names, "Show in list" in a collapsed stage), AC-13 (the flight to zoom 12 or more), AC-9 (the line looks more detailed) | manual (canvas hover, click and pixels): see the checklist below; AC-15 popup builders: `src/lib/map-popups.test.ts`; the reveal of a list row: `src/lib/map-reveal.test.ts`. Last checked: never recorded. |

Manual checklist (dashboard, `npm run dev:test`, canvas interactions):

- AC-2 visibility: untick "Stamps" and "Walked stretches" (the whole trail turns grey dashed), tick "Show extra stamps" and "Show restaurants"; dots and lines appear and disappear at once, without a reload.
- AC-3: pick a start and an end through the popups: the stretch between them is highlighted amber and the map fits it; clearing removes it.
- AC-12, in one column (a window narrower than 1024 px): "Show in list" in a collapsed stage opens the stage, scrolls to the row and flashes it; in fullscreen it leaves fullscreen first.
- AC-12, in two columns (1024 px or wider): the same, but the stage list is in the other column: the map stays where it is, in view, while the row scrolls into view beside it and flashes; from fullscreen it still leaves fullscreen first.
- AC-9: zoom in past level 9: the line looks visibly more detailed; zoom out and it looks as before (the requests for the detailed file are E2E-tested). Check it in both layouts (one column below 1024 px, two columns from it): the map's size differs, not its behaviour.
- AC-12: hovering a stamp shows its name.
- AC-13: press 📍 on a row: the map flies there at zoom 12 or more; in one column the page scrolls the map into view first, in two columns it is in view already.
- AC-14: with restaurants on, hover one (name and distance) and click it (pinned popup with an "Open on etteremhet.hu" link that opens in a new tab).
- AC-18, AC-19: on a friend's page with both of you stamped, the map shows green solid, blue dashed, orange dotted and faint grey stretches; "Mine" and "Theirs" show blue solid and grey dashed, and the dots follow.
- AC-20: hovering a place on that map shows its number, name and state (the click to the list is E2E-tested); zoom in past level 9 and the line gets more detailed.
- AC-26: in the local test database `update public.checkpoints set moved_on = current_date - 3 where code = 'OKTPH_142'`, restart `npm run dev:test` (the reference data is cached), zoom to Nagy-nyugodó and look at a few zoom levels: its dot has an amber ring around it and no other dot has one; untick "Stamps": the ring goes with the dots; click the dot: the popup has the "Moved on …" paragraph and "Report a wrong location".
