# Tellwind server — history and decisions

Moved out of CLAUDE.md. Owner's decisions by phase and release. Settled: do not re-litigate them without the owner.

## Decisions for later phases
- Tracks are derived from records; deleting a track deletes the track and **hides** its records.
- Dates in the UI use the browser's time zone.
- Reverse geocoding: OpenWeatherMap geocoding API (start and end of each track), key from settings.
- Permissions (owner's decision): crew may do everything except the owner's things (boat name, API key,
  imports, crew and invites); the web app hides those for crew (`isOwner` in app/boats.ts), the server answers 403.
- Share links (phase 5, step 2): for trips **and** single tracks. Public read-only page like the
  dashboard. Live updates (SSE) only while current: a trip while now is within [start, end] (or no
  end); a track while the boat is still under way on it. At the end the server sends a final update
  and closes the stream; old trips/tracks load once and get no stream (server refuses it).
  Server-side privacy: only data inside the shared time window, never the position before/after;
  battery/electrical values (`electrical.*`) are never served on shared pages. Expired links = not
  found; deleting a link ends open streams. Tokens random ≥ 128 bit, rate-limited, stored in plain
  text so the owner can copy the link again (read-only access to data the owner chose to share).
- Imports (phase 5, step 5): sources mainly Traccar and Dawarich, but any GPS export. Formats GPX,
  GeoJSON (Dawarich default), KML and CSV (Traccar positions API), Tellwind JSON; not XLSX. Phone
  trackers follow the person, not the boat: import only a chosen time range, preview the resulting
  tracks before storing, each import undoable as a unit. One reader per format converting to Signal K
  units (Traccar speed is knots). Waiting for sample exports from the owner.
- Imports: reported speeds are ignored (units vary; Dawarich ~3.6× off), SOG/COG derived from positions
  (no speed across gaps > max(15 min, 3 × the file's spacing)); one record per point, not grouped into
  intervals (owner's decision: files keep their own timestamps; other users' trackers have other rhythms,
  so limits follow each file's spacing instead of fixed values); `ingest_batches.import_id` links an import's records (undo deletes only
  those); imports don't count for "last seen". Traccar KML/KMZ have no times → 422. Sample exports from
  the owner live in `server/test/fixtures/import/`, anonymized (longitude −25°, which keeps all distances;
  times −1000 days; device names, places and geodata removed). Never commit un-anonymized location data.
- Exports include electrical values (owner only); hidden ranges never. Tellwind JSON is the import
  round-trip format for step 5.
- Phase 5 order: 1 track editing (merge, delete = hide records, edit places) ✅ · 2 trips + share links ✅ ·
  3 settings: boat settings ✅ (web app `/settings`, from the account menu: name, last online, API key
  generate-only, a new key replaces the old one after a warning; first login without a boat = setup, owner's
  decisions); other configuration stays in `.env` · 4 exports ✅ · 5 imports ✅ ·
  6 statistics ✅ (owner's decisions: a year or all years, the current year first; no record count; countries =
  where tracks started or ended; flags bundled (`flag-icons`, MIT), not emoji, since Windows shows letters).

- Phase 6 (web app), owner's decisions: web app before deploying to the boat; React (no preference,
  recommendation taken); MapLibre GL + OpenFreeMap tiles + OpenSeaMap seamarks (hosts in `APP_CSP`); maps always light; English with all texts in `i18n/` so German can follow; **units per user** (migration 0014 `users.units` jsonb, NULL = default kn, nm, m, °C, hPa; `server/src/auth/units.ts`; session carries them, `PUT /api/v1/session/units`; share pages don't use the owner's units: visitors pick a ready-made set, nautical by default (owner's decision); presets + Custom, no Beaufort (owner's decision); exports stay SI / nautical),
  conversions only in `format/units.ts`. Same origin: served by this server from the same image.
  Dashboard layout inspired by sailserver.com's app (owner's wish): own design, no assets taken; follows the
  device's light/dark (owner's decision), with a sun/moon switch in the menu bar to override it (owner's wish). Sea temperature isn't recorded by the plugin: depth takes its slot. Depth = `depthOf` in dashboard/values.ts: below surface, else below transducer, else below keel (owner's decision: label "Depth" like on board, which one in a tooltip via `Short`); the TXT export uses the same order.
  Step 3 (owner's decisions): track outlines first, later map thumbnails (drawn in the browser, stored there, not on the server; line only; the track under way = a small live map, at most one per boat); share buttons wait for step 4; detail
  charts speed + wind only.
  Steps: 1 foundation ✅ · 2 dashboard (live map, status, sailing data, weather; SSE) ✅ · 3 tracks ✅ · 4 trips ✅,
  share links ✅, public `/share/:token` page ✅ · 5 imports ✅ · 6 polish (installable, empty/error/offline
  states, accessibility). Then deploy to blue-haven.de.
- Route weather (release 0.18, owner's decisions 2026-12-14 to 16): a level from 1 to 5 by OhMyWind's method
  (`weather/rating.ts`; same thresholds for every boat, per-boat limits later); the route gust alert is fixed at
  26 kn (the moored gust setting is no longer used for routes); the 0.16 wind-against-current mark (10 kn, 0.5 kn,
  45°) is replaced by the rating's wind against tide (≥ 1.5 kn, ≥ 120°); the route table has at most 12 rows (the
  marker points every 2 h sailed) instead of a row per forecast hour; tiles choose the topic (no topic tabs); no
  wind-angle chart and no "against / with" on routes, the angle as PT / STBD in plain text; rain as one chart (the
  amount as bars, the chance as a line); the route line is coloured by level, never by topic.
- Route weather tuned (release 0.18.1, owner's decisions 2026-12-16, after the role reviews of that day): the
  sailor's thresholds for every boat (wind bands 11 / 17 / 22 / 28 kn, strong-wind alert from 22 kn; wind against
  tide 15 kn over 1 kn or 10 kn over 2 kn; short chop from 1 m and steeper than 0.06 by the peak period only);
  level 2 is "Light"; the level is the worst stretch of the line (a broken sea raises only its own stretch); "Set
  by" names every axis that reaches the level with its worst value, no time; alerts by importance, one short time
  each (the worst moment, to 10 minutes), the minor ones folded into "Also: …" beyond three; a departure before the
  forecast's first hour starts there, one past its end says how far the forecast reaches; a double high water is
  two turns and a tide must repeat; each point takes the forecast between the two hours around it, and the charts
  draw each point's passing time (short peaks show; the line is smooth); an arrival in the twilight is "after
  sunset", past civil dusk "after dark" with the sunrise. Phones: the departure alone pinned, ⇅ beside the
  passage's ends, 44 px targets, only the boat's badge on the map below 600 px, "added" and "made with" under the
  title. The per-point `flags` left the API. Left out: the current's side, the forecast's age, a quick "tomorrow
  morning", tiles in two rows on phones (S8, S9, S11, U6, U7, U10).
- Wind on the course (release 0.19.0, owner's decisions 2026-12-17, after a route rated "Easy" without alerts was a
  dead beat): alerts only, never the level; a beat is the true wind under 45° off the bow, little wind under 6 kn
  sustained (whole knots and degrees), each from 2 nm; lean texts "Upwind for 14 nm" / "Little wind for 6 nm" (a
  tacking estimate and a summary bar by point of sail were tried and dropped); the passing times stay on the
  straight line; a beat is never folded into "Also: …". Both are sailing notes in a calm blue-grey (`--note`), never
  amber, and leave the tiles, table and map badges unwarned; an arrival after dark stays amber. Their hours are
  hatched faintly on the charts, a beat "/", little wind "\", their half-hour margins meeting half way. Hovering
  over any alert (or tapping it while its moment shows) marks its stretches on the map, each run of a merged one,
  never the gaps. Topic tiles are all as tall as the tallest; the tide tile's second turn drops a day equal to the
  first's, and its sub line is smaller below 390 px.
- Gusts in the level (release 0.19.1, owner's decision 2026-12-17: 12 kn gusting 27 is no "Light" day): the wind
  axis is the sustained wind's level or the gusts', whichever is higher, the gusts on bands 1.5 times the wind's
  (17 / 26 / 33 / 42 kn), no cap. On the wind's own bands the simulator raised 96 % of 1,440 passages (a third by two
  levels); on 1.5 times none, as ordinary gusts are 1.3 to 1.45 times the wind. "Set by" names gusts; the gust alert
  (still from 26 kn) counts where the gusts lift a place above its wind and sea. The simulator got a squall every
  two days or so (gusts up to 1.85 times the wind, a heavy shower) so reviews see it.
- Level colours (release 0.19.1, owner's decision 2026-12-17: an orange line sent them looking for an alert that
  was not there): level 3 "Sustained" is a clear yellow (#eab308) instead of ochre, level 5 a deep red (#b91c1c);
  levels 4 and 5 always come with an alert, level 3 never by wind or gusts, so it must not look like the alert amber.
  In dark mode the amber is a yellow, so the alerts left it: their marks are solid in the text colour (square where
  they count, round otherwise), their rows neutral, hover and the picked one blue; the notes a blue-grey ring. On
  the route page colour means the level alone. The tiles, the charts' hours, the table's rows and the map's badges
  carry no alert marks at all (owner's decision: the level's colour and the alert list say it, a tapped alert shows its
  topic, moment and stretches); greyed marks there were tried first and looked like the hours outside the passage.
  The dashboard keeps its amber warnings.
- Alerts only for what the page does not show (release 0.19.1, owner's decision 2026-12-17, after the alert marks went: "Gusts up to
  36 kn" stood under "Set by gusts up to 36 kn"): strong wind, the sea, gusts and heavy rain are no longer listed (the
  level's colour, "Set by" and the tiles say them); wind against tide, short chop, thunder, poor visibility, the
  arrival and the sailing notes stay. Filtered in the web app only (`SHOWN_ELSEWHERE`): the server and the API still
  send every kind, so one can come back without a server release.
  Without any, the list says "Nothing beyond the level." (owner's choice: "No alerts on this passage." under a
  dangerous level read as an all-clear).
- The moment and the route's line (release 0.19.1, owner's wishes 2026-12-18): hovering or tapping the level line on the map shows
  the moment there, as the chart does (not every stretch has a marker; a tap there no longer asks for the weather at
  the point). A moment inside a listed alert's stretch lights its row, marks the runs holding it on the map, and puts
  the alert list's mark on the outlined boat's badge and on the map's markers inside an alert. That brings alert marks
  back onto the map's badges, but as the neutral shape of the list (square where one counts, round, a ring for notes
  alone), never a colour: colour still means the level alone.
- The map's markers beside the line (release 0.19.1, owner's decisions 2026-12-18; their badges sat on the line and hid the level
  colours they explain): a dot on the line at the place, the badge beside it across the route's course there, with
  its tail to the dot; the badge keeps its one line with the angle (the stacked two-line badge was tried in a
  screenshot, `review-screenshots/2026-12-18-marker-placement/`). A badge never covers the line, the start, end, home
  or destination pins (owner's wish), the outlined boat with its badge, or another badge: where it has no free side
  the marker is hidden until zoomed in (the outlined boat's badge and the table have every value). The outlined
  boat's badge by the same logic (owner's wish), on every map that has one (routes, tracks, dashboard History): across
  the boat's course, clear of the line and the pins where it can be (a pin before the line), always shown; the
  markers step aside for it. Before, it always sat to the boat's right.
- Route page tabs (release 0.19.0, owner's decision 2026-12-17): Weather first and open, History second
  (`?tab=history`); 0.16 had History first.
- Tracks like routes (release 0.20.0, owner's decisions 2026-12-18): a track's page keeps its header, ends and
  description; its overview drops the wind line (the Weather tab has it; dashboard and share pages keep it). Two tabs,
  *Boat* first then *Weather*, the one used last open (a stored `history` opens Boat). Boat: tiles Speed (SOG average
  and top, STW average) and Heel (average under way, the most) choose one chart; markers every 2 h sailed and the
  outlined boat carry the chosen value; AWS left out; the measured wind moved to Weather. Weather: like a route's
  without the departs / arrives block: level, alerts, six tiles, the chosen topic's chart and a table at the marker
  places (at most 12; the row per observation went), the line by level with the topic's markers. The boat's wind
  first where it measured one (gust = the highest TWS of the interval, direction from TWD), the model's elsewhere;
  every other topic from Open-Meteo (the plugin records only wind). The same thresholds as routes; the arrival
  alert only on a finished track; the charts span exactly the track. Scope: the track page and shared track pages,
  not the dashboard's current track. A share's track weather is that track's past level and alerts in its window,
  not the boat's weather warnings, so the share-page invariant holds. After trying it (2026-12-18): no source word
  on the wind tile ("measured" went), no wind angle chart (the measured angle is on the badges and in the table),
  the model's wind a faint "Forecast" line whose legend has its name only, so the wind chart's legend stays on one
  line like the other topics'. Hovering the line works on both tabs; where a track passes a place twice, the pass
  nearer the moment already shown wins. `wave_peak_period` is stored with every observation from now on (old rows
  have none; short chop skips them). The tide at a track's harbours is asked from Open-Meteo once and stored
  (`harbour_sea_levels`, raw hourly sea levels; owner's decision: a restart never asks again).
- Levels in the track lists (release 0.20.0, owner's decisions 2026-12-18): every track list shows a finished track's
  level, the Tracks list, a trip's, share pages' (the past weather of tracks in the shared window, not a warning) and a
  route's History, as the full badge ("● Level 3 Sustained", owner's choice over the dot and word). Stored per track by
  the worker (a list never rates its tracks), shown only while it belongs to the track as it is; none while under way
  or without weather.
- Marker badges further out (release 0.20.0, owner's decision 2026-12-18): beside a sloping line a wide badge (a
  track's wind with its angle) covered the line at every side 10 px away, so most markers hid at any zoom. Each
  badge now tries every side at 10 px, then 20, 30 and 42 px, with a thin line from its dot; where it fitted before,
  it stays (routes look as in 0.19.1).
- Trips and route wind (release 0.21.0, owner's decisions 2026-12-18): on a trip's page and a shared trip, the track
  under the mouse in the list (or with keyboard focus) gets a wide blue band on the map and the other tracks fade;
  the map doesn't move; phones unchanged (a tap opens the track); no link from the map back to the list; not on a
  route's History. Track rows in the trip, shared trip and route History lists: the place names wrap on the left,
  flags and level badge together on the right of the first line, so the badges line up (as on the Tracks page); on
  phones the date and the numbers each get a line. A planned route's map has the dashboard's wind button: the overlay
  opens at the departure hour, follows the moment pointed at on the line, charts or table, and its slider reaches as
  far as the route forecast (7 days; the server fetches every wind point for 168 hours, the same Open-Meteo cost;
  the dashboard still asks for 48). One on/off choice for both maps. "Show all" leaves room for the overlay's panel.
- Bridges and locks along routes (release 0.22.0, owner's decisions 2026-12-18): from Open Waters Seamap tiles
  (OpenStreetMap; the step "bridges and locks along any route" of the computed-routes roadmap, for today's imported
  routes too). Markers on the route's map with a pop-up of details, and a route tab "On the way" (Weather · On the
  way · History; not "Info": seamarks may join it later). A fixed bridge lower than the air height: a red warning
  above the tabs, a red marker and row, a warning icon in the routes list; not part of the weather alerts or level.
  On for everyone (the server fetches the tiles along each route once, about 0.4 MB for 50 nm, and keeps them);
  `SEAMAP_ENABLED=false` turns it off (no download, no tab). Distance from the start only, no times at bridges and
  locks (maybe later). Worked out after a route is saved or its line changes, then stored. Bridges count within
  60 m of the line, locks within 100 m (towns have a bridge every 100–200 m); a coarse line drawn past a lock
  misses it.
- Seamark pop-ups (release 0.22.0, owner's decisions 2026-12-18): a click or tap on a seamark opens a pop-up with its
  details (no list of everything in view), from zoom 12, on the Sea chart and on Nautical (OpenSeaMap draws pictures
  there: Seamap's seamarks from the same OpenStreetMap nodes lie under them as invisible hit layers; the two sources
  refresh on their own, so a symbol may now and then have none), not on Standard. Navigation marks only: not
  moorings, shoreline constructions, piles, pontoons, buildings. Planned route pages only in 0.22; the other maps
  next release. A click on a seamark is not the weather at that point; lines and area outlines count within half
  the reach of a point (they run across much of a chart), the inside of an area not at all, nor the edges where the
  tiles cut a large area (the IJsselmeer's nature reserve was "everywhere" before). No source note in the pop-ups
  (as for the bridges, repeated by the owner): the On the way tab says it once. The seamark pointed at (or opened) is
  outlined: a ring, its line, or its area tinted with its outline. Bridges and locks get a small quiet badge with
  their icon from zoom 11, clickable there too (owner's wishes: on the charts they are hard to find, and further out
  than the other seamarks' 12; Seamap thins its tiles further out), every one in view, not only the
  route's; none beside the route's own markers; a click opens the seamark pop-up. Fairways are not clickable (their
  outlines run everywhere in harbours and channels); recommended tracks stay clickable (owner's decision). Ferry
  routes were clickable too until 2026-12-19, when the owner took them out for the same reason as fairways.
- Seamarks everywhere, On the way for tracks, borders (release 0.23.0, owner's decisions 2026-12-18): restricted areas
  (nature reserves among them) are no longer clickable unless entry is prohibited; points are clickable from zoom 9,
  as far as the map draws them (the Sea chart's own rule, mirrored for Nautical), lines and areas from 12; a quiet
  "Loading seamarks…" / "could not be loaded" pill (the owner saw nothing clickable after zooming elsewhere; it did
  not reproduce: the tiles loaded, 0.22's zoom 11–12 gate was the likely cause). Seamark pop-ups, outlines and badges
  on the dashboard, track, trip and share maps, and their start / end pins open the harbour there (the "Harbours at
  track ends" release folded in). The track page gets the On the way tab (bridges and locks passed, the end
  harbours, borders; clearance shown, no verdict: the boat has passed), not share pages; a track under way gets it
  after it ends. Borders on routes and tracks from a bundled Natural Earth map (public domain; at sea the nearest
  coast within 12 nm, further out international waters): "Denmark → Germany" with flags and a marker. A
  notification when the boat enters another country (`borderCrossed`): owner, crew and visitors may choose it; off
  for existing devices and the server channels until chosen.
- Correcting bridges and locks (release 0.24.0, owner's decisions 2026-12-18): many Dutch locks came up as "Lock";
  an unnamed chamber takes its name from the canal through it, its gates or the bridge over it when that name holds a
  lock word (cut at the first comma). Owner and crew rename or remove a bridge or lock on a route's or track's On the
  way tab; a correction is for the whole boat (`way_corrections`, matched by OpenStreetMap id for bridges, else by
  position), also for routes and tracks saved later; removed ones are listed with Restore and no longer count as too
  low. With it (2026-12-19): a quieter second line in the list (only "Too low" stays red), a shorter source note, no
  OpenStreetMap link in map pop-ups, bridges that open get their own icon (both leaves raised; a bridge with fixed
  and opening spans is shown as one that opens), ferry routes are no longer clickable (owner's decision, reversing
  0.22's: their lines run through every harbour, like fairways), and a corrected place name no longer gets a
  "corrected" badge (owner's wish).
- Satellite map (release 0.24.0, owner's decisions 2026-12-19): Esri World Imagery, no key, rather than Google (the Map Tiles API
  needs a key with billing, and its terms may not allow overlays; the unofficial tile URLs break Google's terms). A hybrid: OpenFreeMap's
  place, water and major road names (white with a dark halo) and OpenSeaMap's seamarks with pop-ups, like Nautical.
  The hint says the pictures may be years old and that the map is not for navigation.
- Dragging a route's charts (release 0.24.0, owner's decisions 2026-12-19): dragging the charts sideways moves the departure, the
  curves following the pointer (left = later). Mouse: press and drag, hovering still points. Touch: a sideways swipe
  drags, a tap or a finger held still and then slid points at a moment. While dragging the curves slide in whole hours
  under the fixed departure and arrival lines and the departure reads along; the forecast for the departure under
  the pointer is asked for whenever the drag rests (owner's wish: the curves no longer stop at the loaded hours), and
  the charts stay where they were let go until its answer is in (owner's report: they first jumped back to the old
  departure). The y axis holds its scale while dragging and until that answer is in, growing only where a higher
  value would be cut off; then it settles once (owner's decision: a scale changing under the drag felt strange; a fixed
  scale per topic would flatten light days). Tracks' charts don't drag.
- Best departures (release 0.24.0, owner's decisions 2026-12-19): every whole hour of the forecast rated as a departure (`GET …/routes/{id}/departures`),
  ranked Easy and Light first (they count the same: a sailor prefers force 4), then Sustained and harder (the level
  keeps saying how demanding it is: a beat or a calm makes a worse choice, not a harder passage); within that the
  sail (a good sailing wind of 10–16 kn for half the way or more, light airs, a poor sail where upwind and too little
  wind together cover a third of the way or more; same weight: neither can be sailed properly), then the light at the
  arrival (sunset before dark); two filters (it depends on the route; pills under the title, a checkbox on its own
  line looked lost; kept per route in the browser): "Depart in daylight" (off: any hour counts) and "Arrive in
  daylight" (on) leave the others out of the suggestions (dimmed in the strip); then no wind against tide or short chop,
  then the fewest miles upwind or with too little wind, then the earlier hour; any hour counts, night departures
  included. Closed at first on the Weather tab above the passage, one line, fetched only once opened (owner's wish: it
  takes too much room; how they are ranked behind an ⓘ). Opened: up to three suggested windows (runs of neighbouring hours
  alike in group, sailing, light and broken sea; a tap chooses the best hour) and a strip with every hour coloured by level,
  a row per day (a tap chooses that hour; hours whose passage the forecast doesn't reach are hatched, never
  suggested). Fetched apart from the passage, so stepping or dragging the departure asks nothing new.
- Markers' time and distance (release 0.24.1, owner's decision 2026-12-19): the markers along routes and tracks (Weather tab,
  a track's Boat tab) have a small second row with the time and the distance sailed, as the table's rows (the weekday
  from the second day on): two columns, the time under the value and the distance under the angle, each centred in
  its column, the divider through both rows; the value stays on top (owner's choice over the time on top: running down
  the line the eye looks for the wind) (a first try with "18:00 · 10 nm" as one left-aligned line under it looked ragged, owner's
  verdict); without an angle "18:00 · 10 nm" under the value. Chosen over one long row (too wide: more markers would
  hide) and the time alone. The outlined boat's badge (the moment pointed at) shows the same two rows (owner's wish:
  every badge alike; first planned as one line); the dashboard's wind badge stays one line.
- No alert marks on the map's badges (release 0.24.1, owner's decision 2026-12-19): the square / round / ring marks of 2026-12-18 went
  from the markers and the outlined boat's badge. The highlighted stretch and the lit alert row show where an alert
  lies; the marks were coarse (markers every 2 h miss short alerts) and crowded the two-row badges. The badges' labels
  still name the alerts for screen readers; the alert list keeps its marks.
- Never the same badge twice (release 0.24.1, owner's wish 2026-12-19): while the outlined boat stands at a marker's moment, that
  marker hides (`layoutBadges` `boatTs`) and takes no room; its values are on the boat's badge.
- The outlined boat's badge set apart (release 0.24.1, owner's decision 2026-12-19): a thin ring in the boat's blue around it (as a
  shadow ring, so its size and place stay), on every map; chosen over a blue badge (too loud) and a pale tint.
- Ideal · Sailable · Poor (owner's decisions 2026-12-19, after release 0.24.1): how a passage sails is graded Ideal
  (10–16 kn for half the way or more), Sailable (neither; said lighter or fresher than ideal, by the side most points
  outside the band lie on) and Poor (upwind and too little wind for a third of the way or more). "Light airs" went: it is
  force 1 to a sailor, and it also named 18 kn. The ranking is unchanged. The strip marks only what holds an hour back
  (an ideal hour has no mark, a ring for sailable, a minus for poor; dots on every good hour made the strip busy); the
  passage card says the grade under the level, the strip's hover card says it with the arrival, level and what else
  holds the hour back (the browser's tooltip was one small line). The daylight filter pills show a plus while off (an
  empty gap looked like something missing).
- The share sailed (owner's decision 2026-12-19, after release 0.24.1): one number in place of the miles upwind and
  becalmed: "sails 87 %", the share of the way neither a beat nor too little wind, by the route's points (each counted
  once; stretches shorter than an alert's 2 nm count too: 10 nm becalmed of 100 sails 90 %). Poor below two thirds
  (the old third, now in the one number); ranked by it after the broken sea. The miles stay as its reasons in the
  hover card and the cell's label; the passage card says "sails 92 % of the way" with the ideal wind's share; a beat
  can be sailed, only slower (said behind the ⓘ).
- Ideal and poor by the share sailed (owner's decision 2026-12-19, after release 0.24.1): Ideal also needs 80 % of the way
  sailed ("Ideal · sails 73 %" read as a contradiction), poor is below half (a third on the wind is a normal cruise, not
  a poor one; two thirds was the old rule in one number). A sailable hour held back by the share sailed, not the wind,
  says no "lighter" or "fresher".
- No "lighter" or "fresher" (owner's decision 2026-12-19, after release 0.24.1): the level shows it (over 16 kn is Level 3
  and up; Level 1–2 not in the ideal band can only be lighter), so Sailable is said plainly, with the share sailed and
  the share in 10–16 kn.
- One share on the passage card (owner's decision 2026-12-20): "Sailable · sails 59 % of the way", no longer ", 10–16 kn
  for 34 %" beside it (two shares that don't add up to 100 % confused).
- The Sail index (release 0.25.0, owner's decisions 2026-12-20, after reviewing the above; replaces Ideal · Sailable · Poor and the
  10–16 kn band): the levels stay, and Level 1 and 2 still count the same. Looking at last year's tracks, the owner
  mostly sailed Level 1–2, and Level 3 only when they had to arrive on time. Beyond the level only two things make them
  motor or choose another route: too little wind and a beat. So the one number is the share of the way that is
  neither, "Sail index 87 %": 100 % with neither, 0 % where the whole way is one of them. Too little wind is under
  7 kn everywhere (`LIGHT_WIND_KN`, the alerts and the hatched chart hours too; it was 6). Ranked by level group,
  then the Sail index in 10 % steps (so a broken sea still counts between 91 % and 89 %), then the broken sea, then
  the exact index, then earlier; a window is a run alike in group, step and sea. The strip marks only a Sail index
  under 50 % (a minus; the ring for sailable went). On the level's line (owner's wish 2026-12-20: both are as
  important), on the passage card and in each suggestion, as the wind icon and the share alone ("Sail index" for
  screen readers and on hover); the miles behind it on hover only (the alerts list them).
- The Sail index on tracks (release 0.25.1, owner's decisions 2026-12-20): beside the level on the track's Weather tab and in every
  track list (Tracks, trip, share, a route's History), stored with the level. Upwind on a track is against the course
  made good over 2 nm either side (not each sample's COG: a beat sailed by tacking would read as close-hauled; not the
  start-to-end line: round trips), and the track's upwind alert follows it. Wind only, as on routes: motoring does not
  lower it (sailed and motored stay on the map line), so a planned route and the track sailed compare.
  In the lists it stays the wind icon and the share beside the level, next to the "84 % sailed" of the engine (owner's
  decision 2026-12-20, after seeing both side by side: a word like "Sail 64 %" would not make it clearer).
- The wind instrument like one on board (release 0.25.1, owner's decisions 2026-12-20, from a Raymarine i70 photo): the
  dial about three quarters of the panel wide, the four values in the panel's corners where the round dial leaves room,
  each label above its number. Tried and dropped: a box per value (too busy), the values close beside the dial (looked
  as before), the dial almost full width (too much: on a phone the top values left the screen). The apparent and the
  true wind angle are both triangles on the rim, pointing in, orange and blue, with a small key under the speed (the
  apparent wind's arrow with its shaft went). The top-left value is the speed through the water when the boat sends
  one, else over ground (STW / SOG).
- Routes and course with Signal K (release 0.26.0 with plugin 0.5.0, owner's decisions 2026-12-23): all of the boat's
  Signal K routes come into Tellwind by themselves; deleting one in Tellwind deletes it in Signal K too, after a
  confirmation that says so. The course starts by itself on leaving (destination set, no course active), and with
  "Send to instruments" at any other time. Never engages the pilot, never replaces a plotter's course, switched on in
  the plugin on the boat. A known route started on board becomes the destination; stopping it there keeps it. The
  dashboard shows the next waypoint only (distance, time, 4 of 12, source, marker): no cross-track error or steering
  values. Agreed with the plan: nothing starts or stops while the pilot is in Track mode, commands expire after 2 min, a
  changed or removed destination never changes a running course, share pages show nothing of the course.
  Moving on to the next waypoint (same day, after finding that no released Signal K does it): the plugin does, for
  courses Tellwind started: reached, passed, or missed (owner's idea: away from it and closer to the next; plus "nearer
  to the next leg", else a long tack would skip a mark). An earlier waypoint selected on board
  stands until the boat has been back there (compared with Freeboard-SK). While the pilot's mode is unknown nothing
  starts or moves on (owner's decision), except with a setting for boats without a pilot; leaving waits for the mode. `gps` counts as Track mode (older pypilots follow routes in it; owner's decision). In Track mode only with a setting on the boat, off by default.
  Simplified 2026-12-24 (plugin 0.6.1), when Signal K's development version moved routes on by itself: one setting on the
  boat, "Move on to the next waypoint automatically", off by default; on, in every mode of the pilot. Locked where Signal K
  does it itself. No hold in Track mode any more.
- Forecast like Apple Weather (release 0.27.0, owner's decisions 2026-12-20/23, from his iOS screenshots): symbols for
  Temperature / Rain / Wind / Waves change the hours and the days, Temperature first for everyone (Wind first for owner and
  crew was offered and declined). Kept from ours: 3-hour steps and the wind's direction. The charts open in the list's
  place, all topics at once. Tried and dropped: the charts in a pop-up, a "Charts" link, the symbols above the charts,
  and hours of a different height per topic. Air · Sea · Tide below the forecast.
- Dashboards like routes and tracks (release 0.28.0, owner's decisions 2026-12-19 and 2026-12-23): under way
  Instruments · Boat · Passage · Weather, moored Instruments · Passage · Weather (Passage only with a next destination).
  Boat in place of History (the 6 h / 24 h ranges went). Passage is a tab of its own (first built below the forecast in
  Weather, where it was more than a phone screen down); *So far | On the way | Ahead* inside it, since a fifth tab does
  not fit a phone. Nothing ahead while offline; at the boat's own speed, the planning speed when unknown or below 1 kn.
  Moored Passage has the compact *Next passage* card and the list of what lies on the way, not the route's whole weather;
  Weather still opens first. Above the tabs only the track in a line, the destination and warnings: the track's numbers
  left it (owner's report 2026-12-23: too little room left for the tabs). Boat repeats nothing: speed and heel, then
  sailed and motored. Passage says nothing it need not: the speed only when it is the planning speed, no *Alerts* without
  any (route and track pages still say so), no table (the map's markers and the chart have its values; route and track
  pages keep it), and times on *On the way* under way (planned routes stay distance only).
  The start is under *So far*, the description (written after the passage) and correcting names only on
  the track's page. The warning above the tabs names the nearest bridge too low, with distance and clearance
  (the route page keeps its count), and the ETA is the only arrival time. The course card gives its time ("as of") only once the boat no longer answers. The level stands beside the destination on every tab and opens Passage. Share pages
  unchanged (the weather ahead for visitors maybe later).
- Tracks from Signal K (release 0.29.0 with plugin 0.6.0, owner's decisions 2026-12-23): Tellwind looks for tracks the
  boat's Signal K recorded that it does not have, lists them, and the owner selects which to import; nothing by itself.
  Only gaps are filled: Tellwind's own records always win, half-recorded trips are completed, deleted tracks stay away.
  No setting for it in the plugin: nothing is sent without somebody looking; it works also while routes are not shared.
  From Signal K's Track API (2.33, `@signalk/tracks-plugin`, which can take over a history database itself), not the
  History API. Checked against Signal K 2.38.0 with the tracks plugin 3.10.0: distances within 0.2 %.
- Maps in a page that scrolls (release 0.29.0, owner's decision 2026-12-23): the wheel and one finger scroll the page, ⌘ / Ctrl
  or two fingers move the map: every map on phones, on a computer the import maps only; full screen as before.
- Country borders on all maps (release 0.30.0, owner's decisions 2026-12-20 and 2026-12-23): one quiet dash-dot style on land and at sea; at
  sea from zoom 6 where two countries' waters meet and at the 12 nm limits, where one officially enters a country, with the
  names along the line; not clickable. On the way lists both points of a crossing: leaving the one country, entering the
  other. Tried and removed: the boundaries of the economic zones in mid-sea (they read as the
  border), faint dotted limits. From Marine Regions (CC BY 4.0; they ask not to offer their products for download elsewhere,
  the licence prevails: shipped simplified, with attribution). The server uses the same waters, no longer the nearest coast
  within 12 nm. The Ems is one line, as in the data.

- Passage notifications (release 0.31.0, owner's decisions 2026-12-19 and 2026-12-23): an outlook right after "departed" and one when the
  forecast for the rest of the way gets worse (a level above the highest told, or a new alert; easing stays quiet), owner and
  crew only, with a destination, off until chosen. They open the dashboard's Passage tab on *Ahead*; the route's Weather tab
  does not follow the boat. They replace the weather warning at the boat's position only for those who turned "gets worse"
  on, and only while the passage is watched. Times as "in about 5 hours": the server knows no time zone.
  After the sailor review (2026-12-24): a message names first what raised the level, thunder always gets one of its three
  places, and wind or gusts 8 kn or more above those told are news at the same level too.
- Notification texts (release 0.31.0, owner's decisions 2026-12-24): the title says what happened, the text only what the title doesn't
  ("46 nm in 9 hours", not "Moored in Sønderborg"). Visitors see the distances too, and in "left" also when the boat will be
  there; owner and crew get that from the outlook. Two warnings or two low batteries no longer replace each other on a device.
- Dashboard on phones and tablets (release 0.31.0, owner's decisions 2026-12-23/24): the map takes 40 % of the screen's height; the boat's name
  only in the top bar, status, "Mark as moored" and ⓘ (with the model) in one line, so the tabs are on the first screen.
- The boat at home (release 0.31.0, sailor review, 2026-12-24): offline it is always "last seen yesterday 21:00", with the time; the offline
  message says where the boat lies and at most two batteries (state of charge first); the gust banner says "at the boat" and
  the direction in letters (an arrow there read like "open"); the forecast's wind and wave charts have arrows like a route's.
- Best departures (release 0.31.0, owner's decision 2026-12-24): times are never cut. In a narrow list (phones) the Sail index starts the
  second line, else it stays beside the level; a window over midnight shows the level by number and colour only.
- Planning a trip from routes (release 0.31.0, owner's decisions 2026-12-23): a trip has planned routes as legs, in order only: no day per
  leg, no nights per harbour. Every leg is a planned route in one direction; where one is missing the list says so (no stops
  without a route). One list in sailing order: a sailed leg is replaced by its track, a trip that is over looks like any past trip (no plan), the next one is suggested, and only the next one shows weather
  (its best departure, from 7 days before the trip starts). The leg being sailed says "Under way" with the distance to go
  and ETA instead. On share links the plan is a choice per link, off by default.
- Widget for iPhone and iPad, and the Apple Watch (release 0.31.0, owner's decisions 2026-12-24): no native app (the Apple Developer Program
  costs €99 a year, a free account means reinstalling every week and no push). The widget is a script in the free app Scriptable,
  the watch uses a Shortcut. Visual, by state: moored = the wind and what is coming, under way = the arrival, offline = since when.
  Offline but last seen moored, the weather too (2026-12-25); not when it went silent under way: it may be miles away.
  Moored, a symbol for the weather now (owner, 2026-12-25), beside the title with the temperature, in the small one beside the wind.
  Batteries only when low, always as an option in the script. No map. The small widget has the wind chart instead of the dial.
- Settings, tab Connections (release 0.31.0, owner's decision 2026-12-24): what talks to Tellwind in one place (source, API key or phones, routes from
  other apps, widget); Boat keeps what the boat is. A new boat lands there, for its API key. Notification channels stay in Notifications.
- Choosing a departure (release 0.31.0, owner's decisions 2026-12-23/24, after the reviews): no table under the weather charts on route and
  track pages, on any screen; it stays in the page for screen readers, and the line above the charts says what only the
  table said (the distance, the angle to the course, the waves' period, the sky). Night departures still count in Best
  departures but say that they leave in the dark; the strip has dates and a key of the colours it shows. "Usually about"
  counts sailings of 0.8 to 2 times the route's length (a tacked passage counts, another way between the same ends doesn't);
  the History list keeps them all, each with its distance. An arrival more than 24 hours ahead is a rough hour, "Sat about
  18:00". A route can be saved as GPX.
- Phone and handling (release 0.31.0, 2026-12-24, after the reviews): share pages show a track's level but not the Sail index (owner's decision
  2026-12-23); in the app the ⓘ beside it explains it. Merge and "Save as route" ask first and name the tracks or the routes
  already there. The route page's buttons are never cut: the destination takes a line of its own where the bar is too
  narrow. Another tab never moves the tabs under the pointer.
- Set-up (release 0.31.0, 2026-12-24, after the reviews): until the first data arrives, *Settings → Connections* lists the steps on the boat
  from installing the plugin on, and an empty dashboard leads there. The notifications one can get are listed before turning
  them on, as plain lines; what goes wrong is said in plain words, never in the browser's.
- Drawing and editing routes (release 0.32.0, owner's decisions 2026-12-24): on phones and tablets the map fills the screen, with a bar
  above and below it; on a computer the route page keeps its layout and the panel changes. Save changes the route everywhere (trips, the
  destination, Signal K), "Save as new route" keeps the old one. A route stored on board by another plugin (e.g. from
  Freeboard-SK) can only be saved as a new one, since the boat would send its old line again; changing it on board is to follow
  (ROADMAP). The ends catch on the home harbour and other routes' ends; "Fewer points"; "Start from the boat". Left
  out: adding points before the start. After trying it (same day): a point is deleted with a bin beside it on the map, the panel has no
  list of points (it appears for the keyboard only) and no courses, which matter under way and not while planning; the editor opens
  on the Sea chart (depths, seamarks) without changing the other maps' choice. Bridges, locks and borders of the line are listed while drawing (a low
  bridge changes where one draws), and since 2026-12-25 the harbours at both ends too (owner: missed the start harbour); nothing is said where there are none, a failed check is. On phones one line opens
  the list. The route page's *Sail to …* is an icon that opens the ends by name, so its buttons take one row. A changed route is no longer updated by a newer file, so importing the old file can't undo the change.
- Depths and rocks on the way (owner's decisions 2026-12-24, release 0.33.0): planned as a release before suggested routes, then both in one. Depths
  mark, they never block: orange = tight, red = shallower than the draft at the lowest tide ("simply mark the sections where depth might be
  critical", instead of a fixed margin); the route's line itself is marked, not on the Weather tab, whose line has the levels' colours. On by default
  (`DEPTHS_ENABLED`). No source that covers one country only. Not for tracks, share pages or the dashboard under way. Settled while building: harbours,
  canals and the water beside a shore count as "no depth known" where the survey is too coarse for them, since otherwise nearly every route
  was marked; rocks mapped well below the draft are left out. Added the same day: a warning where a route crosses land (from 50 m).
- Suggested routes (owner's decisions 2026-12-24, release 0.33.0): only when switched on (`ROUTING_ENABLED`). One or two routes like
  Google Maps: the recommended one, and the shortest where it saves 3 nm and 20 %; "Most water" dropped. Rocks are kept 100 m away, less only
  where there is no other way; where nothing is deep enough the way with the least shallow water is shown and marked. Never called safe, never the
  destination by itself. Locks and the tide are later releases. Settled while building: the suggestion goes straight into the drawing, one undo takes
  it back, a click swaps the two; once saved it is a drawn route like any other.
- Marked channels (owner's decision 2026-12-24, after trying Marstal to Skarø): the depth surveys show the bank beside a narrow channel, so the first
  suggestion ran over it. Suggestions now follow red and green marks, but only where the depths show too little water and the survey is too coarse for
  a channel; a detailed survey is believed. Between the marks nothing is called too shallow or tight: it counts as "No depth known" (no entry of its own, owner); outside the
  marks red stays red. The wrong side of a cardinal mark is avoided whatever the depth.
  The marks say where the boat may go, not that it must keep to the middle: the line takes the natural way between them, with few corners.
  It passes cardinal marks at some distance and stays between the marks to the channel's end. Checked against a route of another planner.
- Restricted areas (owner's decision 2026-12-24, after comparing Den Helder to Harlingen: the suggestion crossed a firing range and a seal sanctuary):
  not all of them may not be entered, so only the kind of restriction counts. Entry prohibited: never suggested (but rather than no way at all),
  red on every planned route. Restricted entry: orange; suggestions go round sanctuaries, and through firing ranges, which are wide and
  open when not in use. Anything else (nature reserve, no anchoring, no fishing) is left out.
- After the sailor review of 0.33.0 (2026-12-24): a suggestion rather crosses a little shallow water than passes right by rocks or through a prohibited
  area (Stralsund to Vitte went round Hiddensee); between the red and green rows of a fairway for ships (300 m to 2 km apart) every metre
  costs double, so the line stays outside or crosses it the short way (the Elbe); each card says "entry prohibited" and "close to rocks".
- Cardinal marks count up to 1 km out on their dangerous side, or to land (owner, 2026-12-24: Bonifacio to La Maddalena passed 430 m north of the south
  mark Secca Corsara, between it and Spargi): gone round, not closed, so harbours behind such a mark stay possible; with 250 m of room where there is any.
  Red and green marks get 25 m, on the channel's side. No corners in open water (owner, Split to Vis): the line is made straighter until nothing is gained; a corner must save 100 m.
- Lemmer (owner, 2026-12-24): in deep water too a suggestion now rather goes between a channel's marks than alongside, a
  preference, not a rail; and round wind turbines and platforms (500 m where there is room), not between those of a farm. It had passed a turbine at 7 m.
- Gedser and the Elbe (owner, 2026-12-24): pairs of a red and a green mark (up to 300 m apart) count as a channel to prefer however far the next pair is (up to
  2.5 km), but never open shallow water. Beside a wide fairway like the Elbe a suggestion stays outside, 150 m from its marks where there is room.
- A stretch says its usual depth beside the least one where they differ by half a metre: one shallow spot off Harlingen made miles of channel read 0.1 m.
- "Create" instead of "Draw", and *Manual* or *Automatic* chosen before the first point (owner's wishes 2026-12-24): automatic suggests as soon as
  start and end are set, manual never; remembered in the browser; no choice where `ROUTING_ENABLED` is off.
- A track under way names the harbour it started in at once, on its On the way tab and its start pin (owner, 2026-12-25); bridges, locks,
  borders and the end harbour still when it has ended. Not in the dashboard's Ahead, which lists what is still to come.
- Mapped waterways where the depths show enough water (owner, 2026-12-25: "way too complicated", Krabbersgat): a suggestion that follows a
  mapped line there is drawn over the open water as one, straight where it can be. It had gone from line to water and back in short bits along the
  shore. Tried and left out: a line as dear as the water around it (it dodged sideways in narrow water, Brunsbüttel).
- A suggestion has as many points as it needs, no more (owner, 2026-12-25): thinned as a whole; along canals up to 10 m from the mapped line where there is
  water 10 m on both sides, never at a lock or bridge. A change of course has to be worth 250 m (100 before).
- The editor's buttons (owner, 2026-12-25: they took too much room): Undo, Redo and "Calculate again" are icons in the line with the distance;
  "Fewer points" is gone. "Export all" on the Routes page: every route in one GPX file, for another Tellwind.
- Fewer rules and deeper water (owner, 2026-12-25): five rules of the route search that changed next to nothing were dropped after trying each of 47 without it. A
  suggestion rather stays in deep water when that is within 500 m (off Saint-Malo it cut between the rocks beside the marked channel); measured
  against the water around, so that the IJsselmeer, much the same depth all over, is not gone round.
- The search moves in sixteen directions instead of eight (2026-12-25): Cuxhaven to Helgoland had gone round the Vogelsand bank, 1.4 nm more, because in eight
  directions both ways counted as equally long. It crosses the Elbe off Cuxhaven because a small boat stays out of the fairway for ships.
- A shoal with cardinal marks around it is gone round as a whole (2026-12-25, the owner asked about Saint-Malo to Jersey): the line had crossed the
  Plateau des Minquiers 3 km inside its marks, where the survey (115 m) shows 3.5 m and the map no rock. Tried and dropped: single marks counting
  5 km out, shallow water followed from a mark, water between two marks (all still crossed it and moved most other routes), marks that face each
  other (joined it with Chausey). 35.2 instead of 31.6 nm. A line may also turn
  beside a cardinal mark with room, off the path the search found: with one corner it had passed the buoy at 95 m, now 224.
- Breakwaters (2026-12-25, found by comparing the owner's 14 routes with ours): all nine routes at Lelystad went through 1.8 km of stones
  that the depths show as a few shallow spots, and so did three of the known routes (Gedser with Warnemünde, Kiel, Helgoland). They now close the
  way as the lines they are, not as closed cells (46 m), which would shut harbour entrances; a planned route over one is warned about.
  Breakwaters, moles, groynes and training walls, not piers: berths lie right beside those.
- The Houtribsluizen (2026-12-25): their two chambers are set off, so the rule for sluices beside a lock (Oranjesluizen) closed both. A line
  through any chamber of the register is that chamber's. Lelystad to Urk is 12 nm instead of 26.
- "Route through here" (owner, 2026-12-25: "like in Google Maps"): dragging never calculates, as a search takes seconds and most drags are small
  corrections; only the ring beside the selected point does, and only up to the fixed points on either side. Fixed points are saved with the
  route, so that *Calculate again* keeps them. No second route to choose from with them: the way is chosen already. Not in *Manual*. A fixed point moved since is a paler ring until its way
  is worked out again; ordinary corners moved by hand are not marked (too much on the map).
  Those moved or added by hand stay when the ring is tapped, the new way goes through them (owner, 2026-12-25); *Calculate again* does without them.
- Bridges and locks past the end of a route or track are not on its way (owner, 2026-12-25: Lelystad to Workum listed the sea lock behind
  the harbour where it ends). One the line reaches still counts.
- The tide from tide gauges (0.36.0, owner, 2026-12-25: "start with the right tide times as a small release"): the prototype for the tide on routes showed
  Open-Meteo's high water 1 to 1½ hours early in the Wadden Sea, and a tide in the IJsselmeer. Open Waters' gauges predict without the wind; the correction for it
  (Open-Meteo's daily average follows it well) is left for the tide on routes, as its forecasts are not checked yet.
- Depths older than the channels (0.36.0, 2026-12-25): the tide on routes never found enough water from Den Helder to Lemmer and Harlingen. The owner knew better,
  and Rijkswaterstaat's figures agree: the Boontjes are kept at 3.3 m below NAP (3.8 until 2024), Seascape's Dutch survey ("Vaklodingen") has 1.8 there and the
  Slenk, 10 m deep, falling dry. Two answers (owner: "fine to use additional information for the Netherlands, but in general everything should always work everywhere"):
  - Everywhere: a fairway on the map between its red and green marks is followed whatever the survey says, and where that shows the deep water beside the marks no
    depth is known. A bar shallow all around stays "too shallow": marks lead over tidal flats too (Neuwerk to the Weser). A fairway without marks costs
    more for each metre missing.
  - The Netherlands: Rijkswaterstaat's soundings go before the survey. Too shallow from Harlingen to Enkhuizen: 0.7 km instead of 6.0, nearly all beside the lock.
- Water by departure (0.36.0, 2026-12-25, step 3 of the tide on routes, server only; pictures before any UI). At 5.5 kn and 1.8 m draft, first week of July 2026, tide without
  wind, departures with half a metre to spare (in brackets: with at least the draft): Harlingen to Vlieland all; Den Helder to Lemmer 87 % (all); Den Helder to Harlingen 68 % (all);
  Harlingen to Enkhuizen 67 % (all); Harlingen to Terschelling 47 % (75 %); Lauwersoog to Schiermonnikoog 30 % (54 %); Cuxhaven to the Weser 19 % (28 %); West-Terschelling to Nes 0 % (23 %).
  - The wind counts for the whole forecast: Open-Meteo's own older forecasts, compared with the gauges, halve the tide's error up to 3 days ahead.
  - Too little water beside a lock also where a deeper gap of less than 200 m lies between (the lake side of Kornwerderzand).
  - The gauges' non-commercial licence is fine for a release (owner).
- Enough water on the route page (0.36.0, 2026-12-25; owner's decisions on pictures): a card under the departure instead of the box about the lowest tide; a blue bar
  under each day of the best departures rather than dimming alone; only hours with enough water suggested, not just enough; the marks follow the departure.
  No button with the next times, no "if you leave by …" and no depth and place on the card (owner, 2026-12-27): the bar, the map and "On the way" show it.
  The bar shows 24 hours from now on, not the calendar day (owner, 2026-12-27: at 23:00 it was all past); a later departure is on the 24 hours after them, and so on.
- Too little water on the dashboard's "Leaving now" (0.36.0, owner, 2026-12-25): in words beside the next destination on every tab; how much, where and the next time with enough on
  the Passage tab, where just enough is said too. Enough is not mentioned.
- Never enough water (owner, 2026-12-26: "I might know better that it fits"): the times with the most water are shown and suggested, tide by tide with their depth, still called
  too little. Where it is sometimes just enough but never enough, those times are suggested. No change where there is no tide.
- Tide gauges on the map (0.36.0, 2026-12-25; owner's idea after Navionics, built as in the pictures approved): a symbol with a level bar and an arrow, a click opens
  the day's curve above the lowest tide. No stream arrows. On a route at the chosen departure, on the dashboard now.
- Three suggested routes the owner questioned (0.36.0, 2026-12-25), each a general fault, now in `scripts/routes/routes.json`:
  - Over the breakwater of Cherbourg: the map has it as land only, 15 m wide, and the search's cells are 50 m. The edges of land that narrow, with water the depths show
    on both sides, are walls like breakwaters. Not along canals and in basins: quays and piers there closed the ways to Haarlem and Gouda.
  - Outside red 6 off Helgoland, through the reserve: a prohibited area an end lies in is open, and with it was every one touching it. Now only its own.
  - Along the outside of the green marks of Højestene Løb: red and green stand there by turns, 400 m apart, so they made no pair and the line kept its distance from
    each. By turns on both sides of a fairway, recommended track or leading line on the map they lead between them, where the survey is coarse. With a fine one they
    drew a line across the Markermeer 600 m aside for nothing.
  - A route drawn by hand over such a breakwater is told so (owner): land under 50 m counts where the water is open 100 m before and after it. It also showed
    the suggested route from Gedser crossing the mole of Hohe Düne, where the depths beside are doubtful: water enough for a wall now.
- A click on a row of "On the way" zooms in on it (owner, 2026-12-26): routes, tracks and the dashboard. Only ever closer; a marker clicked on the map doesn't zoom,
  closing the pop-up doesn't zoom back out ("Show all" does). On phones the page scrolls up to the map when it is out of view. It ends "Show all" and "Follow boat", or the next data would pull the map away again.
- No obstructions in "On the way" (owner, 2026-12-26): the word says nothing, and the map hardly ever knows what one is or how deep. Rocks and wrecks stay;
  obstructions stay on the map, and suggested routes still keep clear of them.
- Weather warnings (owner, 2026-12-26): the forecast marks every step with gusts above the limit or a thunderstorm in the 24 hours shown, not only the strongest;
  the dashboard's warning says from when to when and when it is strongest. Still one warning per kind for the next 12 hours; the notifications stay as they are.
- Weather warnings by the hour (owner, 2026-12-26): their times are when the gusts or thunderstorms start and end, no longer the end of a 3-hour step, also in notifications and on the
  widget; the forecast marks every tile a warning touches, the same in every topic: a tile is the 3 hours from its time on. The dashboard's
  warning and its mark name the same hours: a lull inside is marked too, and a spell going on after the 12 hours is told to its end. The widget's gusts still name the strongest in its chart, where the dot is.
- Weather warnings 24 hours ahead instead of 12 (owner, 2027-01-02: the evening's gusts were marked in the forecast, but there was no warning): the dashboard, notifications and the widget.
  As far as the forecast's hourly strip; a night's gale is told in the morning.
- Forecast charts as curves (owner, 2026-12-26): a route's Weather tab, the way ahead and the dashboard's forecast; a monotone curve through every value, so no peak is
  lost or invented. No averaging, and measured values (tracks, history) keep straight lines. The full hours of a route's timeline take the weather between the two points around the boat.
  Between two forecast hours the route's weather follows the same kind of curve, on the server, so the level, alerts and charts agree; it never leaves the two hours' values.
- Rain bars as wide as meant, 80 % of their hour (owner, 2026-12-26): uPlot made them as narrow as the smallest gap between the timeline's points.
- Suggested routes and the tide (owner, 2026-12-26: Harwich to Titchmarsh Marina): the lowest tide counts as long as there is a way. Only a harbour that cannot be reached so is
  worked out for high water, within 5 nm of it, with as much tide as its shallowest place needs, at most about the highest; it says how much. Shallow bars in the middle
  of a route still count at the lowest tide.
- Suggested routes pass close by a safe water buoy (red and white) near the start or end (owner, 2026-12-26: they often mark the entrance into a river or channel): within
  5 nm of it, up to 1 km off the line, at most 10 % longer. Farther out they are left: there they stand in fairways for ships.
- Suggested routes stay on one side of a row of red or green buoys instead of a short hop out and back (owner, 2026-12-26: off Harwich the yachts' way lies outside the ships' channel). Mapped fairways
  are not avoided as such: the map does not say which are for ships, in the Netherlands most are the yachts' way.
- Currents (owner, 2026-12-27, after Navionics): Rijkswaterstaat's data first, Open-Meteo's only where that doesn't reach; proven against measurements before anything was built. The arrows
  on the map: filled by how strong the current is compared with that tide's strongest, always on, none near coasts the Dutch model doesn't cover. No mail to Rijkswaterstaat about
  the terms: its server is called open, but names no licence for the currents.
  From the pictures (owner, same day): the speed beside every arrow; dashed when only the tide is known; stored currents of older tracks asked for again (migration 0071, only where the
  tidal constants reach). The Current chart dashes rough hours: kept.
- Suggested routes in wide buoyed fairways (owner, 2026-12-27, Den Helder to Harlingen): on the starboard side, inside the buoys, rather than outside. This replaces the rule of 0.33 that a small boat
  stays out of the fairway for ships (the Elbe). No short cut through a gully behind a bank, and not behind the first buoy of a channel (BO 1 off Kornwerderzand).
- Depths at harbours (owner, 2026-12-27: any harbour has to be checked anyhow, so no big red warning): a shallow stretch under 100 m within 1 km of the harbour at an end is orange and "Depth in the
  harbour uncertain", without a warning, where only a survey shows it. Found at Harlingen, where Rijkswaterstaat's soundings stop in the entrance at 6 m and the old survey goes on with 1.4 m. An official
  sounding, a longer stretch (a bar before the entrance) and everything further out stay red. Of the 21 routes in the dev database only that mark changed.
- "On the way" of a route (owner, 2026-12-27): no line "Times are rough, for leaving …", the departure stands at the harbour the boat leaves from; no switch to the depths at the
  lowest tide, always those at the chosen departure where they are known; "Depths approximate, check them on a chart" below the list.
  Nowhere in the list and its warnings for how long it is too shallow or tight ("too much information that does not really help me").
- A line being drawn or suggested is judged at an ordinary high water (owner, 2026-12-27, on pictures: "I want to see if I can sail it"): red only where it is too shallow even then or
  where there is no tide; what the tide solves says "Needs 2.0 m of tide", without alarm or mark on the map; tight in tidal water is not said. Ordinary: half as far above mean sea level as
  the lowest tide lies below it, checked against 64 gauges from Portugal to Denmark (their average high water: 0.65 in the middle, 5 of them under 0.47). Suggested routes likewise.
- Too little wind and beats on the wind chart (owner, 2026-12-27: the hatching said neither what nor why): a thin dashed line at 7 kn in the blue of the wind (grey looked like the departure's line), always there, "7 kn to sail", with a light fill down to the
  wind (not the gusts) where it is under it; a beat's hours are a bar along the bottom, "Upwind", as it depends on the angle. No hatching any more. A tap on an alert moves the map to all of
  its stretches and marks them until it is tapped again or another departure or direction is chosen (on phones the map comes into view, not the charts); hovering only marks.
- Depths beside piers (owner, 2026-12-28, Harwich: the Sea chart showed 8 m where Tellwind said "falls dry"): a detailed survey gets a second look in finer tiles, only 10 m either side of
  the line. Compared on 9 passages in England, Germany and Brittany and the known routes: all real shoals stay, their edges shrink. "Details" says that the Sea chart's depths are not
  taken down to the lowest tide.
- The departure's row above the route page's tabs (owner, 2026-12-27), since it also decides the depths and times in "On the way"; also over History, so that the tabs don't jump.
- A switch for tide gauges and current arrows (owner, 2026-12-28: they must not cover important seamarks), one for both; replaces "always on" of 2026-12-27. On until switched off,
  remembered in the browser.
- An end of a route moved while editing (owner, 2026-12-28: it was not calculated again and showed many alerts; "sometimes this impacts only the last mile"): only the part beside it is worked out
  again by itself, for a suggested and a saved route; the rest of the line stays. Points between the ends still calculate nothing until *Route through here*.
- Red while planning, gone once saved (owner, 2026-12-28): the estimate of an ordinary high water was up to 0.9 m lower than what the gauges give the saved route. A line being drawn or suggested is
  now judged by the same gauges, at the highest water of the coming week, and without the 100 m at the berths; the estimate only where no gauge is near.
- Import and Export look the same on Tracks and Routes (owner, 2026-12-28): the short words, on a phone both as icons; "Export all" is gone, it still means all of them.
- Traffic separation schemes in suggested routes (owner, 2026-12-28): gone round where that is at most 10 % longer, no more than 3 nm; else crossed at about a right angle. Never along a lane, not
  even with the traffic, and 1 nm of room beside them and at their ends where there is any. Out of IJmuiden to the west: south of the scheme (owner), by the weight of that margin, not by a rule for the place.
  A line may be some 25° off a right angle rather than zigzag between lanes that do not run parallel. In "On the way" one entry for each scheme, "Traffic lanes" and for how long, nothing more (owner). Before, 6 of 10 trips crossed a lane more than 30° off, IJmuiden to Lowestoft against the traffic.
- Suggested routes all over Europe (owner, 2026-12-28: "does this work properly at least across Europe?"): 15 trips from Finland to Greece added to `scripts/routes/routes.json`; the check names marks a line passes
  against their rule, expected or not. Isolated danger marks count as rocks (Stavanger to Haugesund passed one at 24 m): 0.05 nm longer. A short stretch only a coarse survey shows as too shallow beside land no longer
  sends the boat 15 nm round (Lefkas): the short way first and marked, the way round second. Points: as many as the route needs, not more than required (owner).
- Buoys for pleasure craft (owner, 2026-12-28: "like in the channel of Amsterdam where there are extra buoys for sport"): a route stays inside their row and does not cross it out and back. Before, the line on
  the Buiten-IJ passed three of them at 11 to 13 m. The season is not considered (a route is planned in winter for the summer). Five Dutch trips added to the route test, which names such buoys touched and rows crossed out and back.
- No side of a fairway (owner, 2026-12-28: "we use the routes in both directions … being inside the channel might work for both directions and is good enough for the planning"): replaces the starboard side of
  2026-12-27. Inside the buoys, and the skipper keeps to starboard. There and back a route is the same line, as it is always worked out from its western end (`suggestOn`); only the traffic in a separation scheme
  may tell the two apart. The route test asks five trips both ways.
- A corner cut outside of one red buoy (owner, 2026-12-28, Den Helder to Harlingen): marks of a row count together up to 3200 m apart, 1300 before (`MARK_ROW`); there the next one is 1800 m on. The route test
  records the buoys of wide fairways a line passes on the outside between two on the inside (`outside`) and reports a new one.
- Fairways mapped as areas (owner, 2026-12-28: "fairways are even marked on the maps, can't we make use of those as well?"): "the shortest route using the fairway as much as possible", and one stays on a fairway where that is not
  much longer. Up to about 15 % longer near land and shallows, 5 % in open water: at 8 % Markermeer to Texel went out to a junction of ships' lanes north of Enkhuizen, 0.35 nm longer, too much (owner); at none it ran right beside the
  fairway. A corner cut outside of one and back within 3 nm is taken back where that costs at most 500 m (Roompot, a red buoy passed outside). Off Helsinki the line stays in the fairway all the way (owner: "I would rather stay in
  the fairway"): what kept it out were the zones around its own buoys and cardinal marks, which no longer count inside a fairway near a danger. At Enkhuizen the bend through the Naviduct stays: the straight
  Krabbersgatsluis is for commercial shipping only, at most 6 m high (Dutch register). A row of marks not crossed out and back: up to 1.5 nm (1 before), 500 m longer (250).
- River marks, swimming areas and marine farms (owner, 2026-12-28, "more rules that we should follow"): red and green marks of rivers and harbours, and those mapped without a category, count like the ones at sea.
  Suggested routes go round swimming areas and marine farms where there is a way, but along a channel marked through one; dear, not closed, as the map seldom prohibits anything there.
- Straight before Enkhuizen (owner, 2026-12-28: "could we straighten the route before Enkhuizen when using the fairways?"): two corners in open water become one where the next leg goes on past its corner, here earlier into the
  fairway, and the way costs no more than a corner is worth (`BEND`). Only 1 km or more from marks and not in fairways: everywhere, 50 of the 55 known routes changed, some to the outside of a buoy.
- **In the middle of the fairway, everywhere** (owner, 2026-12-28: "we anyhow decided to plan the routes in the middle of the fairway as they are used in both directions"): with as few turns as possible, in fairways
  mapped as areas and between buoys alone, ships' fairways too (the Elbe, where the line ran along the green buoys). North of the locks at Enkhuizen: one turn, one straight leg to KG 9, then north, as the owner drew it.
  On the finished line the corners in a fairway move to its middle, a sharp turn being dearer than a gentle one, and a leg over 1.5 km may turn once more where that brings it back (`Drawing.throughFairways`, `FAIRWAY_TURNS`);
  the shore, a breakwater and deeper water beside say nothing there, too shallow water, rocks and closed areas as everywhere. At most 3 % or 500 m longer for a stretch. Before and after, off the middle: Den Helder to Harlingen
  39 to 13 %, Lelystad to Urk 36 to 12 %. Of the 55 known routes only 14 use fairways mapped as areas, nearly all Dutch; elsewhere the buoys tell. Tried and dropped: the price of the edge in the search itself (leaving the
  fairway became attractive, Helsinki), and searching once more for it (what the tiles had shown by then led elsewhere at the Marsdiep, 1 km longer). `Search.tidied` keeps the line as it was where the new one is worse or leaves a fairway.
- Hamford Water (owner, 2026-12-28, Harwich to Titchmarsh Marina, "this should not happen"): the line of a river on the map lies on a bank that falls dry, the channel right beside. Too shallow water on a mapped line cost
  more only for fairways, and a bank falling dry counted as deep. Now rivers too where there is water enough right beside (`missingBeside`, `DRIES_M`), and a join over open water is never cheaper than that water.
  Moerdijk to Dordrecht now takes the buoyed Beneden Merwede and not the shallow Wantij.
- A row of buoys for pleasure craft by itself (owner, 2026-12-28, Lelystad to Stavoren, "a bad idea"): the green-white ones from Enkhuizen round to Trintelhaven had no red marks opposite and were left out, and the line cut through behind
  the cardinal mark at their corner. Such a row counts too now, dear to cross (`Lanes`), and goes on round a corner (`roundCorners`). One bend in open water moves in as far as the way allows (`BEND.inwards`): the turn is at the mark.
- Compared with routes the owner made in Navionics (2026-12-28, 17 routes, not in the repository: they are the owner's own): with today's rules most are within 2 % of their length. What made Tellwind's longer or odd was not the buoys but the
  rule "rather in deeper water": on the IJsselmeer and Markermeer 4 m counted as dear because 5.5 m lay near. In open water it now stops mattering sooner (`DEEPER.open`); beside marked channels and on coarse surveys it stays
  as it was, or lines led over banks (Lowestoft, Saint-Malo).
- Round rows of buoys (owner, 2026-12-28, Lelystad to Stavoren, "but this should not happen"): the red and the green row round the Vrouwezand were crossed, once each, which "not out and back" does not catch. Now such a row is gone round where
  that is at most a tenth longer, there by the red-green buoy where both meet. Not rows that are one side of a fairway: then the way to a harbour behind it (Oudeschild) went round outside of the next buoy.
- No detour to a ships' lane in open water (owner, 2026-12-28, north of the Houtribsluis and of Enkhuizen, "too much"): a line is brought back into a mapped fairway only near a danger or beside red or green buoys.
- When to leave with the current (0.39.0, 2026-12-29; owner's idea, after the departure tables for the Wadden Sea; built as in the pictures approved): always one box for water and current,
  two bars where both matter, the lock before the tidal part by name, a filter in the best departures (on at first), and a line on the dashboard. It must work on a route that is tidal only in part (owner: Lelystad to Texel).
  Quicker departures still do not rank higher.
  - The best departure for the current as a button in that box, "Best 17:15" (owner, same day: "I really want to have the best though I know there are other good ones"): the fastest of its tide in the 24 hours shown, also
    beside a good departure, only with enough water where that matters.
  - The box calmer (owner, same day: "too much information on that box"): a place too shallow without a tide is one line that opens it in "On the way", without depth, length and draft; the best
    departure is blue words, no frame.
  - Only the line of the water opens "On the way", no longer the whole box (owner, same day): the rest of it has taps of its own.
  - What the current does to the passage in that box (owner, same day: "then you have all together"): "Current saves 25 min", compared with no current, in place of "40 min longer by the current" there and no longer under the
    arrival too; the arrow's colour says whether the departure is a good one. The whole bar can be tapped, not only its coloured parts (owner: "really strange that only parts are clickable").
  - The dashboard's next passage in one line each for water, current and alerts (owner, 2026-12-29: "pretty messy"): "Leave 21:15 for enough water", "With the current from 11:45",
    the alerts by name. Depth, place, minutes and values are on the route's page.
  - Worked out for the route and the speed, no table: those published are copyrighted and for fixed routes. Compared with one for the Wadden Sea (a week, 5 kn, 31 entries): 27 of its times take at most 15 min longer than the fastest
    here. The others are 27 to 38 min longer, each 2 to 3 h earlier: Den Helder to Harlingen and Kornwerderzand, Terschelling to Harlingen, Vlieland to Den Helder outside. Why is not known; for the
    first two Rijkswaterstaat's forecast gives our times, within a quarter of an hour or so.
- One box for everything the departure decides (0.40.0, 2026-12-30; owner's idea 2026-12-29, "then you have all information together", built as in the pictures approved): level, Sail index, water and
  current as a line each over the same 24 hours, one mark through them. No titles, icons or badges in it (owner: "do we really need to put enough water and current as big as titles?"): a small value
  at the end of each line, a colour only for what is wrong. The current is violet, its green was too near the levels'.
  - "Best" now counts all four and replaces the fastest with the current (decided 2026-12-29): the best hour of these 24 by the ranking and filters of the best departures; none where no hour passes, rather
    than the least bad. With the weekday where it is another day than the chosen one.
  - The level and Sail index stay in the passage card too, with their explanation.
- Currents from the German BSH in the western Baltic (0.40.0, 2026-12-30; owner: "I want arrows everywhere if possible", which replaces "none where the Dutch models don't reach"): only where a comparison with
  measurements holds, so not in the narrow Sound (no arrows, and no current of Open-Meteo's in passage times either: owner, same day). Copernicus passed on open coasts and in the Belts, not at Den Helder or in the Sound: later, with a login in `.env` (owner's idea), behind the national models.
  Released before the forecast's days 2 and 3 were compared with BSH's archive (owner, 2026-12-30); that comparison is possible from 2 January 2027.
- What the "Traffic lanes" really are (0.40.0, 2026-12-30; owner's question whether a scheme was missing from IJmuiden to Lowestoft: none of its four was one): official data names them, for Dutch, British and French waters, the
  Baltic next. One title "Shipping route" for clearways and recommended routes, a scheme by its name, deep-water routes listed ("we have good data"), suggested routes unchanged.
- The Baltic (owner, 2026-12-30): the server fetches HELCOM's list, non-commercial, as nothing open covers the Belts, the Sound and the Kadetrinne. Two-way routes are listed as "Shipping route" too.
  Checked with some 1,200 made-up crossings of every lane from Ireland and Ushant to the German Bight. OpenStreetMap carries North Hinder North and Off Vlieland on beyond their ends; there the official data goes first.
- Shipping routes and deep-water routes by name wherever the official data has one (owner, 2026-12-30: "why not name it in case we know it"; replaces the title alone): clearways by short English names of our own, made from the
  Dutch descriptions. None where the edges disagree, nor at Ushant and Bonifacio, where the data has only the name of all the measures there.
  The name stands smaller on a line of its own below what it is, for schemes too ("Traffic separation scheme", also where the name is not sure; owner, same day).
- AI assistants (owner, 2026-12-30): an MCP connection that reads the status and the tracks; no statistics, nothing that changes anything. Place names only, no coordinates, as they would go to the assistant's
  provider. A key of its own, not the widget's: it reads more. No OAuth: Claude accepts an API key; assistants that insist on a login are left out.
- Clock times in notifications (owner, 2026-12-30; replaces "in about 5 hours" of 0.31.0): a push service may hold a message for hours, and "arrived" and "left" never said when. The server sends the moment and each device
  writes it in its own time zone; ntfy and Apprise need `NOTIFY_TIME_ZONE`, else they keep the relative times. The weekday on another day, never "tomorrow". A weather warning also expires at the push service once its worst time is over.
- Currents from the Channel Islands to Brest and off the English coast west of 2° W from the French Shom's tidal atlas (2026-12-30), kept in the repository (about 4 MB, owner). Compared with ships and drifting buoys first; Biscay did not
  pass and is not in it. The tide alone: no share of the wind added (owner, after seeing passages before and after; Open-Meteo's adds about 2 % of it).
  Arrows by the tide alone are paler with the usual outline, no longer dashed (owner's choice of three): off France all of them are.
- The tide alone along the German coast after the 48-hour forecast (2026-12-30; owner: "could we use the tide everywhere even though wind is not included"): worked out from BSH's archive and compared with a meter, a shore radar and the model first.
  Within 5 nm of the coast only, as Open-Meteo is as good further out. Holland's coast and the eastern Channel are open: Rijkswaterstaat keeps past forecasts for about two weeks only.
- Open-Meteo's current counts in the departure box too, marked "about", and "less certain" on the chart instead of "rough" (owner, 2026-12-31: strange to show it in the graph and the arrival but not in the box; Tellwind must work everywhere).
  Compared with Rijkswaterstaat's model on 13 routes, 18 to 29 December 2026, at 5 kn: on open coasts (Lowestoft to Harwich, Harwich to Ramsgate, Dover to Boulogne, Brighton to Rye, Scheveningen to IJmuiden) 83 to 96 % of the
  departures it calls good are, 95 % cost at most 22 min more than the best of the tide. Poor through the Marsdiep, the Wadden Sea, the Ems, the Jade and the Elbe, where the tide alone replaces it after the forecast. Leaving it out in narrow
  water was tried and dropped: it never helped much, made the Solent and Vlissingen worse, and took it from harbour approaches such as Harwich.
- The hour under the mouse in the departure box (owner, 2026-12-31): the card of the best departures' strip, with "Enough water" and "With the current" too; a click leaves at the hour it shows, a tap on a touch screen still at the quarter.
- Looking for what is on the way is seen (owner, 2026-12-31): a box with a turning ring (`Working`) instead of a grey line, 0.3 s after the check starts instead of 1.5 s.
- Suggested routes up to about 400 nm (owner, 2026-12-31: "can we somehow find a spot automatically?"): split at spots in open water found by a rough search, the parts worked out several at a time, joined and smoothed. One route only, no
  second way; 60 s for each part, no limit for the whole; no partial line on the map, as the smoothing still moves it. Tried on 18 public passages from Norway to Greece (`scripts/routes/long.json`).
- The way so far on the map while a long passage is worked out (owner, 2026-12-31; replaces "no partial line on the map"): the rough way after a few seconds, exact piece by piece as parts are done, pale and dashed,
  to look at only. The box with the boat moves below it. Short passages too (owner, same day, "show the first line early"): each line of the first search, after 3.6 s (median of the 59 check routes, done after 5.3 s; 14 of 43 s to Lowestoft), then only
  those a later step has taken, or it would jump to ways that are only tried. Where only a part is worked out, the rest of the line stays as it is.
- Map data for suggested routes ahead of them (owner, 2026-12-31, "can this be done on the server after the installation?"; the image stays as small as it is): not at the first start, when nobody has said where the boat sails, but in the
  background once a home harbour is set or a route saved. Measured with nothing there before: Den Helder to Harlingen 26 to 11 s, Warnemünde to Klintholm 26 to 9 s; 3 to 4 minutes and 13 to 33 MB for a harbour.
- Search threads are not kept ready for the next route (owner, 2026-12-31: built, measured, dropped): 0.2 to 1.1 s saved on routes of 4 to 14 s, once slower, for up to 400 MB held meanwhile. A new thread started ahead saved 0.1 s; more memory for
  short-lived data (`maxYoungGenerationSizeMb`) made some routes two to three times slower.
- A route being worked out is very visible (owner, 2026-12-31): a small sailing boat, chosen of three drawings, with the step in words and the seconds. Names of seas, "does not need to be fully correct, just nice to read"; no "part 3 of 4", the boat shows it.
- The general protection areas of the German Wadden Sea ("Allgemeines Schutzgebiet") are no longer "Restricted entry" (owner, 2026-12-31, Vlieland to Helgoland: "is this really no entry?"): the regulation (NordSBefV §§ 6, 7)
  forbids drying out and limits the speed, no more. By this legal term only: of 105 reserves in Europe mapped `restricted_entry` 72 are these, and many of the others do limit entry (Hiddensee, Bollen van het Nieuwe Zand, Nørskov Vig, Holnis).
- Out by the buoyed channel past the bar (owner, 2026-12-31, on a suggestion from Vlieland across the Gronden van Stortemelk: "not sure if this shortcut is a great idea"): up to 5 nm longer for it, then past its last buoys, up to 1 nm more
  ("it is correct to stay on the safe side"; the skipper is free to take a short cut, but it is not recommended).
  Vlieland to the German Bight 5.3 nm longer, Ameland to the north 2.8; none of the 57 known routes changed.
- Records of one minute under way, five moored (owner, 2027-01-01; the plugin's part follows in 0.7.0): on by default, also after an update. First the server: a boat has arrived after 5 minutes still, no longer with its first still record.
  Near a lock or opening bridge it is "Waiting", without the place's name (owner: simpler, and the name is not always known), up to 30 minutes: longer would delay "arrived" in every harbour beside a bridge.
- A new route from where one ends (owner, 2027-01-01): an arrow among the buttons on a route's page; the end is the one of the direction looked at. Cancel goes back to that route.
- "Open in Navily" for harbours, anchorages and any point picked on the map (owner, 2027-01-01): Navily's map at the position, `navily.com/carte/place/<lat>/<lon>/<zoom>`; its own pages need a number nobody publishes. Not on share pages.
- Another destination under way (owner, 2027-01-01, on pictures): "Where to?" is one list of the places the boat knows, each once, the current one first, then the nearest, without distances or routes
  (a saved route hardly ever leads on from where one changes one's mind), or any spot on the map. Then always a comparison of distance and arrival with the destination now; one button changes it.
  The route made for it is temporary: gone after arriving or another change, unless kept, and in no list until then. A running course on the instruments is never changed by it, the dashboard says where it still leads.
  Moored the list stays as it was, with "Pick on the map" and "Sail here" too (owner, later the same day): there the comparison shows the distance only, as nobody leaves now, and the route is saved as an ordinary one. The trip's plan is not touched. The comparison also shows how demanding each way is.
  "Now bound for …" is a notification of its own, for visitors too: after two minutes, only for another place, and in one message with the outlook for who gets both.
- Notifications with switches instead of eleven boxes (owner, 2027-01-01: "I am not convinced that we need to toggle every single notification on/off"): visitors turn them on or off, owner and crew have *Passages* and *Boat and
  warnings*, the server channels too. Existing choices: a switch is on where one of its kinds was. A later kind joins one of them, which replaces "off until chosen" (2026-12-18). One that annoys is made better or removed, not given a box.
- After the role review of 2027-01-01 (owner's choice of its findings): a line over land is compared without arrival and level, and its button steps back but stays; a place chosen from the list is not moved by a tap on the map, only by dragging
  its point; "Pick on the map" opens around the boat. Left for later: names for spots at sea, why a level is what it is, "instead of Oslo" for visitors.
- Single red and green buoys on their right side (owner, 2027-01-01, out of Cork: "not following the buoys"; judged on the sea chart): up to 500 m longer. New lines at Lymington, Cork and Nynäshamn; near Warnemünde a line may leave between two gates as before, and the
  buoys of Birkholm's harbour say nothing about the fairway beside it. Never against a lane for pleasure craft or a recommended track on the map, and the same line there and back. Neither depth nor distance tells Cork from Harwich, where yachts are better off outside of the
  ships' buoys: that track is not on the map.
- Round shallows by deep water without buoys as well (owner, 2027-01-01, Morbihan to Belle-Île: "keep off the shallows", judged on the sea chart): at most about 1 m more for each 3 m of shallow water near the open sea it keeps off, and past no more buoys on
  their outside. Orfordness is passed further out too, though Navionics stays closer in (owner: better so). At half a metre for each it undid straight over at high water and no hop round a red buoy.
- In from the safe water buoy before a channel (owner, 2027-01-01, Helgoland to Esbjerg: "I would expect to start the entry at the red/white buoy"): at the open sea also up to 3 nm off the line and with up to 10 nm to the harbour, where the line
  passes the channel's own buoys between it and the harbour; at most 15 % longer. Norderney goes out by the Dovetief and Ameland past its last buoy for it. Not to buoys of other ways: off Kiel, and the end of the Kadetrinne's scheme off Gedser.
  A recommended track on the map (a leading line) is followed close past the marks beside it, which a line otherwise keeps 150 to 250 m off: in between the red and the cardinal one at the entrance, not round the outside.
- The marks before and after one say which way the channel goes, and the odd one out is on its wrong side (owner, 2027-01-01, who drew seven approaches by hand: D 1 off Norderney, Warden in the Needles Channel, both missed before because the nearest mark
  of the other colour stood along the channel, not across it). Harwich to Titchmarsh stays inside the ships' buoys for it. None of the owner's lines breaks the rule.
- The names of the buoys count (owner, 2027-01-02: "follow the right buoys that belong to the fairway"): the letters say which fairway one belongs to, the number where it stands there. A route that passes one of the fairway it follows on the wrong side is put right,
  on the spot where the line passes just behind it (a search cannot move it so little). Only an addition: about a fifth of the buoys have no name. Not where a route leaves the fairway for good (Warnemünde), nor where the water is too shallow for it (the Schlei at 40: 0.9 to 1.8 m).
- Through every pair of buoys of the fairway a route follows (owner, 2027-01-02: "if there are seamarks, better to follow them"; Stralsund to Vitte, the Schlei, Amsterdam), moved on the spot, each at most 200 m longer, and 100 m where a row begins or ends, or the line went on to a pair and back (Warnemünde, Volendam). Not through those of another fairway or a harbour beside it.
- Out of a canal by its sea lock, not over the bank beside it (owner, 2027-01-02: both ends of the Caledonian Canal). The same rule keeps a route from crossing a dike into the Biesbosch (Moerdijk to Dordrecht, 4.7 nm longer by the big rivers).
- "On the way" lists the fairways a route goes along by name and length, "Boontjes, Fairway · 6.4 nm" (owner, 2027-01-02). Only those mapped as an area with a name, most of them Dutch; nothing where there is none; not for tracks. No marker on the map, where the sea chart has the name.
- No way of its own for harbour approaches from the marks alone: a trial on twelve harbours had five right (ten were needed), and the owner's seven corrected lines were nearer to the router's than to the trial's. Kinks are taken out of a finished line only in
  open water, where nothing gets worse for it (`straighter`).
- The detour of half a mile south of Helgoland's Düne stays: the island's cardinal marks count as those of one shoal, deep water between them as well. Leaving deep water out brought the ways from Saint-Malo nearer to or across the Minquiers.
- "Needs tide" on the way into Esbjerg was a fault (owner: "not sure if I really need tide here"): the fairway is dredged to 12.8 m, the coarse survey shows 1.8 m right across it. Such a survey is not believed between pairs of buoys up to 500 m apart with a mapped
  fairway and a recommended track through them; the depth is then unknown, not enough. Buoys and fairway alone are no proof, they lead over real bars too.

- Live on board (owner, 2027-01-02, tested on the iPad first): one app that reads the boat's own Signal K where it can reach it, in place of a page of its own on board with a second icon (plan of 2026-12-23). "On board · live" stands for Online / Offline then, with "no internet" when the server is gone.
  Ships with AIS as grey triangles, a tap says the rest; no names on the map, which would cover the seamarks; those at a berth only close up; a button hides them. Set up per device, most likely on the iPad only. Later: opening without internet, map tiles on the Pi, the plugin making the certificate.
  While live, no "server cannot be reached" banner: "no internet" beside the mark says it. The last forecast, its warnings and the level stay without internet.
- Tellwind on an iPad's home screen (measured on the owner's, 2027-01-02): iPadOS keeps the 32 px under the clock for itself, but `100vh` counts them, so pages are as high as the window by 100 % and flex. It fades the top of the page unless it finds a fixed or sticky bar
  there before the first tap after a page load (WebKit, `canSampleTopFixedContainerEdge`), hence a new page after logging in. Map pages on wide screens don't spring back when pulled.

## Phases
0 scaffold · 1 ingest + key CLI · 2 deployment (Docker, Traefik) · 3 derived tracks/status/geocoding
(+ weather recording) · 4 read API, login, live dashboard events · 5 trips, sharing, settings, merge/delete
tracks, exports + imports (GPX, Tellwind JSON, maybe CSV; undoable per import), statistics · 6 web app.
- Fairways from all their marks, and a network of them laid over every suggested route (owner, 2027-01-02: "The marks are there to be followed"). The rules agreed, the higher one wins: never over land, a breakwater or under a closed bridge; never through a prohibited area or
  against a separation scheme; never on the dangerous side of a cardinal mark; a fairway is one thing from its first buoy to its last, stay inside; never behind a buoy to save distance; about in the middle, close to a buoy is fine; left only in deep open water where that is clearly
  shorter; buoys count more than the charted depth, then it needs tide; without marks enough water, and the shortest way with few turns. Built in although only 5 of the last 10 routes were right without a change (8 were asked for): on 54 routes the owner looked at it misses 143 buoys,
  0.45.0 missed 573; on the owner's own 17 routes 59, not 79. In open water such a fairway draws no line to it: with that the Vrouwezand was crossed again; the line through the lagoon of Venice is the one of 0.45.0 for it. Marks open no prohibited area (off Amsterdam Centraal). Left for later: rows of one colour (Weser W36 to W40, Terneuzen, Waterford), fairways in pieces (Stege).
- Every route created automatically says that it may be wrong and has to be checked on a chart in every part (owner, 2027-01-02: "I really would not trust them at all at the moment"), against the earlier wish for no general words there; and where part of it falls dry.
- The editor does not say how many points a route has (owner, 2027-01-02: "not important for me as a user").
