# Tellwind server — database

Moved out of CLAUDE.md. Tables, columns and the rules behind them. The hard invariants (hidden ranges, position outliers, BOAT_DATA) are in CLAUDE.md.

## Database
- `boats` (`signalk_id` unique, NULL until the first upload for boats set up in the web app; `user_id` owner, NULL =
  nobody's, ON DELETE SET NULL; migration 0011 gave existing boats to the only user; `source` signalk | phone, migration 0015; `engine_battery` + `engine_threshold` for engine detection, migration 0016), `api_keys` (`token_hash`, `prefix`, `revoked_at`, `last_used_at`;
  `kind` signalk | phone | routes | widget | mcp (the last three one active per user and boat, migrations 0029, 0049, 0079), phones with `user_id`, `app`, `last_fix`; `boat clear` resets `last_fix`),
  `ingest_batches` (every accepted request: `sent_at` vs `received_at` = clock skew, counts),
  `records` (PK `(boat_id, ts)`, `ts` = **end** of the interval, `schema_version` = 2 (CHECK),
  `interval_seconds`, `samples`, `data` jsonb = `values` verbatim, extracted `position geography(Point)`
  (the fix at the interval's end), `sog` = SOG **avg**, `sog_max` = SOG max, `batch_id`). Migration 0010
  wiped all v1 data (owner's decision). Readers of `data` use `src/records.ts` (`central` = avg/mean,
  `avgOf`, `maxOf`, `meanOf`, `positionOf`); never assume numbers.
- Track DTOs (`trackSelect`/`trackDto` in api/queries.ts) carry `trueWind {min, max}` (TWS m/s over the
  track's visible snapshots, LATERAL over `records`), null without wind data.
- `tracks`: derived, inclusive `[start_ts, end_ts]`, never overlapping per boat (deferred exclusion
  constraint), `geom` LineString, `distance_m` (PostGIS spheroid), `ended` (an unended track is
  also finished once `end_ts < now - 30 min`), `start_place`/`end_place` `{name, state?, country}`
  with `*_place_key` (rounded coords looked up), `locked` (user-edited: detection keeps its range,
  only refreshes stats; merge/delete in phase 5 will set it).
- `hidden_ranges` + SQL function `is_hidden(boat_id, ts)`: time ranges hidden everywhere (a deleted
  track's range; late data inside stays hidden). **Every read of `records` or `weather_observations`
  must filter `NOT is_hidden(...)`**; track detection loads hidden points as protected (they split
  tracks and never join one). Records stay stored (undo possible later).
- `records.position_outlier`: GPS glitch (jump > MAX_SPEED_KN + 200 m that a later fix contradicts: reachable
  from the last good fix but not from the jump; within 5 fixes). Newest fixes: impossible jumps are marked until
  later fixes decide. **Every reader of positions must filter `NOT position_outlier`** (tracks, status, latest
  position, weather); getLatest nulls an outlier's `navigation.position`; GPX/TXT skip, CSV/JSON mark. Checked
  in `storeBatch` and `runImport` (same transaction) over the new range plus the 5 fixes before it.
- `tracks.start_place_edited` / `end_place_edited`: user-set names; geocoding skips them.
- `boats.moored_from` / `moored_position` / `moored_set_at` / `moored_track_id` (migration 0021): the "moored" mark, see `tracks/moored.ts`.
- `boats.stop_from` / `stop_waits` (migration 0081): whether the boat may be waiting for a lock or bridge at the stop that began after the fix at `stop_from`, see `tracks/stop.ts`.
- `tracks.description` (migration 0020; owner's decision: one free text per track for now, a timed log may
  come later next to it): `PATCH …/tracks/{id}` `{description}` (owner and crew, trimmed, ≤ 10,000); kept by
  rebuilds (`writeTrack` never touches it; a stale track hands its text to the track now covering its time,
  `handOverDescriptions` + `joinDescriptions` in rebuild.ts), merges join the texts, both split parts keep it;
  searched by `searchTracks`; in GPX `<desc>`, TXT and JSON exports; shown on share pages. Web:
  `tracks/TrackDescription.tsx` (pencil → `Dialog`; "Add a description" when empty; read-only without
  `boatId`) on TrackPage, the dashboard's track summary, SharePage (single track) and SharedTrackPage.
- `trip_legs` (migration 0048, owner's decisions 2026-12-23): a trip's planned routes, `position` for the order only (a deleted
  route takes its legs along and leaves a hole), `reverse`; what was sailed is worked out from the tracks, never stored. In `BOAT_DATA`.
- `trips` (required start/end, end > start), `share_links` (trip_id XOR track_id, `expires_at` NULL =
  never; `show_plan` (default false, migration 0048, trips only): visitors see the planned legs until the trip is over; `track_details` (default true, migration 0012): visitors may open each track, i.e. public
  `GET /shared/{token}/tracks/{id}` (+ `/records`, exactly the track's time, no `electrical.*`) for tracks
  the shared view shows (`sharedTrack` in shares.ts), else 404; one link per trip/track: `createShare` locks the target row and answers 409 when one exists,
  `PATCH /shares/{id}` changes the expiry; `created_by` = the user who made it (migration 0031); not a unique index, since merges may move two links onto one track). Track share links move to the replacing track on merges and automatic rebuilds.
- Sizes (checked with 5 seasons: 255 tracks, 60 trips, 94k records): tracks load per month, other lists stay small, so
  no paging. `getTrip` has **no weather** (a season trip had 5,000 observations = 2.3 MB, unused); a shared trip's
  `weather` is only the newest observation in its window (`latestWeatherIn`), a shared track's the whole list.
- Shared views: only the window (trip [start, end] / the track), no `electrical.*` values (the sailed/motored split derived from them is shown), live data
  (status, latest) only while live, latest/position only if inside the window; finished tracks are
  sent once (simplified for trips), only the current track/latest/status/weather change while live.
  Share tokens are masked in request logs (`maskShareTokens` in app.ts).
- `geocode_cache`: by `round(lat,2),round(lon,2)`; `result` NULL = nothing found.
- `weather_observations`: one per (boat, `record_ts` = snapshot it was fetched for), `observed_at`
  (the model's time), `position`, extracted columns in Signal K units (K, Pa, ratio, m/s, rad, m; rain/snow
  mm per hour), raw response in `data`. Linked to tracks by time only (survives track rebuilds).
  Migration 0022: `source` (openweathermap for old rows \| open-meteo \| simulated), `kind` live (fresh data) \|
  history (late data, imports, backfill; `weather/history.ts`), `wave_height` / `wave_direction` / `wave_period`,
  `swell_*`, `sea_temperature` (null on land or without marine data); `ingest_batches.weather_processed_at`
  (NULL = history still to do). Migration 0023 (0.13.1): `current_drift`, `current_set`, `sea_level` (Open-Meteo marine `ocean_current_*`, `sea_level_height_msl`; MeteoFrance SMOC ~8 km). Migration 0024: `marine_checked_at` (NULL = still to fill, rows before 2022 or with values marked) and every batch's `weather_processed_at` reset once (owner's decision: refill gaps of missed live weather). Migration 0033 (0.18): `ingest_batches.weather_attempts` (smallint, default 0) and `weather_retry_at` (timestamptz): a batch with points that got no weather stays pending until `weather_retry_at` and is asked again after `RETRY_HOURS` 6, 12, 24 and 48 h (`weather/history.ts`), then given up; it also deleted Open-Meteo rows with every weather value empty (only waves and current: some days the forecast API answered empty while the marine one had data) and reset their batches once. Migration 0034 (0.20): `wave_peak_period` (s, Open-Meteo `wave_peak_period`) for live, history and the marine backfill, so a track's rating can judge short chop like a route's; older rows NULL (the rule skips them). It adds a tenth of a call to each marine request (11 variables). Web: `WeatherCredit` (components/) credits Open-Meteo (CC BY 4.0, a link)
  wherever its weather shows, old rows "OpenWeatherMap", none for simulated.
- `tide_squares`, `tide_levels` (migration 0062, 0.36.0): the tide gauges in and around a degree square, and a gauge's predicted levels (m above mean sea
  level, every 10 minutes) in blocks of 8 days since 1970. No `boat_id`. The migration also emptied `harbour_sea_levels` and set
  `marine_checked_at` to NULL where there was a sea level, so that both are asked for again.
  Migration 0067 emptied `tide_squares`: the gauges have names since.
- `tide_means` (migration 0064, 0.36.0): Open-Meteo's mean sea level over a year in a square of 0.2° (NULL = none there), renewed after 180 days: what its daily average is
  compared with for the wind's part of the water level. No `boat_id`.
- `current_squares` (migration 0070): the forecast of the currents in a square of 0.2° by 0.1° (`currents/forecast.ts`): `grid` its shape and first hour, `data` deflated int16
  (mm/s, 32767 = none), towards the east for every hour, then towards the north; NULL = no water there. Replaced when older than 6 hours and asked for, deleted after 14 days. No `boat_id`.
- `current_constants` (migration 0070): a region's tidal constants (`names`; `data` deflated float32, a row per point as in `currents/ready-made.ts`), renewed after 30 days. No `boat_id`.
  Migration 0071 set `marine_checked_at` to NULL for stored currents within those regions, so that they are asked for again.
- `harbour_sea_levels` (migration 0035, release 0.20, owner's decision: asked once, then stored): the hourly sea
  level Open-Meteo gave around a track's departure or arrival (± `TIDE_WINDOW_HOURS`), raw (`times`, `levels`), so
  `harbourTide` works the turns out again on every look and a change to it reaches old tracks. Key (boat, place to
  3 decimals, moment to the minute); an answer without a tide (all NULL) is kept, a failed request is not. In
  `BOAT_DATA`. `TrackTides` (tracks/weather.ts) reads it before asking.
- `track_levels` (migration 0036, release 0.20, owner's wish: the level badge in every track list): a finished
  track's level 1–5 (NULL: no weather), worked out by the worker (`tracks/levels.ts`, as the Weather tab does) and
  valid for `track_updated_at` = `tracks.updated_at` only, so `trackSelect` leaves out a level from before a rebuild,
  merge or trim; weather fetched or filled after `computed_at` makes it due again. No `boat_id` (cascades with its
  track), so not in `BOAT_DATA`. Migration 0042 (owner's decision 2026-12-20): `sail_index` 0..1, `upwind_m` and
  `light_wind_m` beside the level (NULL without a level or any wind), and `sail_rated` (false for rows from before:
  the worker works them out again, the lists keep their level meanwhile).
- `route_features` (migration 0037, release 0.22; `harbour` added by 0038, which also set every route pending again): a
  planned route's bridges and locks and the harbours at its ends, from Open Waters Seamap tiles
  (OpenStreetMap data): `kind` bridge | lock | harbour, `osm_id` (bridges, harbours), `name`, `position` (the point
  nearest the line; a harbour's own point, else a point inside it), `distance_m` along the line from the start (a
  harbour: 0 or the line's length), `details` jsonb (a bridge's category, `opens`, clearances, width, VHF, opening
  hours, note, `osmType`; a harbour's `category`, `end` start | end, `osmType`, and with 0069 on planned routes `within`: how much of the line from that end lies in it, m). Worked out by the worker (seamap/features.ts) and replaced as a whole; no verdict
  stored (it depends on the air height, read on every look). No `boat_id` (cascades with its route), so not in
  `BOAT_DATA`. `planned_routes.features_checked_at`: NULL = still to be looked at (new routes, a changed line,
  every route from before 0.22).
  0039 (release 0.23) adds `kind` border (`details {from, to}`, ISO 3166-1 alpha-2, where the line enters `to`) and set
  every route pending again.
  0052 (release 0.33) adds `kind` rock (rocks, wrecks and obstructions near the line, obstructions stored but not shown, one row each: `details {type, depth, waterLevel, off}`)
  and set every route pending again.
  0053 (release 0.33) adds `kind` land (where a planned route crosses land: `details {length, line}`, the position is its middle), pending again.
  `area` (0055, release 0.33): details {entry closed | limited, categories, length, line}, as `land`.
  `lanes` (0076, release 0.38): where a planned route lies in the traffic lanes of a separation scheme, one row for each scheme; details {length, line}, as `land`, pending again.
  `fairway` (0085, 2027-01-02): the named fairways a planned route goes along; `name`, details {length (without gaps), line}, pending again.
  0077 (2026-12-30): `lanes` also for deep-water routes, with `name` (a scheme's, where sure) and details.route (scheme | shipping | deep | null = only OpenStreetMap knows it), pending again.
  `breakwater` (0059): one row where a planned route crosses one, `osm_id`, `name`, no details, pending again.
- `route_depths` (migration 0052, release 0.33): a planned route's depths evenly along its line (`depths` cm at the lowest tide, NULL = not
  known; `uncertainty` cm; `length_m`), for the line with `geom_hash`: no row or another hash = still to be worked out by the worker. No
  verdict stored (it depends on the draft). No `boat_id` (cascades with its route), so not in `BOAT_DATA`.
  `marked` (0054, release 0.33): per sample, between the marks of a channel the survey is too coarse to show, or shows beside them (0.36.0); empty = nowhere.
  `sounded` (0074, 0.37): per sample, from an official sounding; empty = not known.
  `retry_at` (0063, 0.36.0): worth another look then, as official soundings could not be had (0066 asks for it once for the Dutch ones); NULL = never.
- Signal K (migration 0043, release 0.26): `planned_routes.signalk_id` (the route's id in Signal K, unique per boat) and
  `signalk_provider` (NULL = served by Tellwind's plugin, else the Signal K provider that holds it); source `signalk`. Migration 0051: source `drawn` (drawn on the map).
  `planned_routes.through` (0060): the points a suggested route has to pass, `[[lon, lat], …]` in order, each a point of the line; NULL = none. Goes when
  a file or the boat brings another line.
  `planned_routes.temporary` (0082): made by changing the destination under way; in no list or export, deleted by the worker once it is neither the destination nor followed by the instruments. Keeping, renaming, changing, drawing or importing it again, and using it in a trip, clear it.
  `route_deletions` (in `BOAT_DATA`): routes deleted in Tellwind; `confirmed_at` NULL = still to be deleted on board, and
  until then the boat can't send the route again. `boat_course` (in `BOAT_DATA`), one row per boat: when the plugin was
  last seen, its last course report, the open or last command and its result.
- `track_requests`, `track_request_points` (migrations 0044 and 0045, release 0.29; both in `BOAT_DATA`): the last search for tracks in
  the boat's Signal K, one per boat (`gaps` asked for, `done_at` NULL = still to be answered, `problem`), and the positions it
  brought. Never read as records; only an import (`imports.format` signalk) makes records of them. Deleted after 7 days.
  `boat_course.tracks_seen_at`: when a plugin that answers such searches was last heard (`seen_at`: one that shares routes).
- `track_features` (migration 0039, release 0.23, owner's decisions 2026-12-18): what a finished track passed, as
  `route_features` (bridges, locks, the harbours at its ends, borders), worked out by the worker for the line it has
  now: `tracks.features_key` = `md5(ST_AsBinary(geom))` when looked at (NULL: never; `start:` and the md5 of the start while under way: only the harbour there), so a rebuild, trim, split or
  merge makes it due again; readers (the track's `onTheWay`, `TrackEnd.harbour`) use the rows only while the key
  matches. No `boat_id` (cascades with its track), so not in `BOAT_DATA`.
- `way_corrections` (migration 0041, owner's decisions 2026-12-18): bridges and locks renamed (`name`, NULL = as
  mapped) or removed (`hidden`) by the owner or crew, for the whole boat (`boat_id`, in `BOAT_DATA`). Matched when
  `route_features` / `track_features` are read (seamap/corrections.ts): `osm_id` for bridges with one, else `kind` and
  `position` (a lock's: its chamber point, `details.anchor`). A row with no name and not hidden is deleted. 0041 also
  made every route and track with a lock due again, for lock names from the canal, gates or bridge and for the anchor.
- `boat_alerts.country`, `border_notified_at` (migration 0040, release 0.23): the country the boat was last in (the
  latest fix; international waters keep it) and when a `borderCrossed` notification was last sent (30 min of quiet).
- `boat_alerts.bound` (0083): where the boat was last said to be bound for on this passage, `{place: {place, position} | null}`; NULL while not under way.
- `boat_alerts.offline_since` (migration 0050): the last upload before the "offline" that was sent, for "was offline for 3 hours"; NULL while online.
- `boat_alerts.passage` (migration 0047): what was told about the passage under way, `{routeId, reverse, level, kinds, peaks}`
  (the highest level, every alert and the strongest wind and gusts told, m/s; `peaks` missing in older states); NULL once the boat has arrived or has no destination. `boat_alerts.weather`
  also holds `withheld`: warnings not sent to those who get `passageWorse`, sent to them once the passage is no longer watched; and `gust`: the strongest gust told in this spell (m/s).
- `seamap_tiles` (migration 0037): the Seamap z14 tiles fetched for routes and (0.23) tracks, shared by all boats
  (overlapping lines reuse them), fetched again after 30 days; `data` NULL = no such tile. Holds no boat data.
- `waterway_objects`, `waterway_closures`, `waterway_sources` (migration 0057, 0.34): official registers of bridges and locks (registers/),
  what of them is out of service (`part`: one opening or chamber, '' = all; `until_ts` NULL = until further notice) and when each was fetched. The same for all boats, no boat data.
- `ship_routes` (migration 0078): ships' routes the server fetches itself, one row for each source (so far `helcom`, the Baltic), `data` as `ShipRoutes` in `seamap/ship-routes.ts`. The same for all boats, no boat data.
- `waterway_schedules` (migration 0073, 0.37): a register's opening times by its own number (`waterway_objects.details.hours` names it), `hours` as in
  `registers/hours.ts`, in local time of `zone`; `waterway_sources.schedules_at` = when they were fetched.
- `seascape_tiles`, `seascape_coverage` (migration 0052): Seascape's depth tiles (zoom 11 and 8, and 13 for a second look, 0075) and which survey they come from (zoom 8), the same
  way, fetched again after 180 days; an old one is used when that fails.
- `sounding_tiles` (migration 0063, 0.36.0): official soundings in a depth tile (soundings/): the length of the first part (uint32), 512 × 512 deflated int16, the shallowest of each pixel, then 1536 × 1536 with its 3 × 3 looks (0069), cm below the national level, 32767 = none; `data` NULL = none in
  the tile; fetched again after 30 days, an old one is used when that fails.
- Track rebuild rules: grow the window until it contains every unlocked track it touches and no
  moving snapshot within 30 min of either edge; match detected tracks to existing ones by overlap
  (ids stay stable for URLs); delete leftovers. Worker = one transaction per boat with an advisory lock.
- Error bodies use the mock's codes: `unauthorized`, `forbidden`, `too_large`, `invalid`,
  `bad_json`, `bad_gzip`, `unsupported_encoding`, `unsupported_media_type`, `rate_limited`,
  `unavailable`, `internal`.

Migrations are append-only: never edit an applied migration, add a new file.

