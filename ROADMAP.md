# Roadmap

## Goal - Plan the trip

Every trip starts with two questions: where to go, and what the conditions will be on the way. Tellwind should help the owner answer both on one set of screens, with the planned route as the common thread. Today that means piecing together charts, forecasts, tides and currents by hand, which gets hard on longer passages.

Use this goal to judge new features and to review the app:

- Does the feature help choose a route, a stop, a departure time, or check a plan made for one? Features that only show the boat now or a past trip serve other goals first.
- Plan routes that are safe and comfortable for the boat and crew: they keep clear of shallow water and known hazards, avoid wind and tide against each other where possible, stay within what the boat and crew can take in wind and waves, and leave time to reach a safe place before dark. Show the conditions that make a route safe or uncomfortable, so the owner can compare routes and departure times.
- Read weather, tides and currents along the route, not only at the boat or one point. Compare points along the passage and several departure times.
- A feature must work for a long passage as well as a day sail: more days, more places, more data to keep in view.
- Show where a number is a forecast or an estimate, and say "not for navigation" where a sailor might take it as a fix.

Roles: the sailor review checks whether a planning flow makes sense aboard and at home, and the maintainer review ranks planning work by its cost on the next releases.

## Boat data - Release 0.9.0 (tellwind-server)

Released.

The owner can maintain the boat data in the settings. These come either from SignalK or are entered manually. The data is then shown to any user on the dashboards (owner/crew and shared).

- In the settings, we should show the values from SignalK in case they differ from the one entered in the application. And in those cases offer to take this value over.
- As already mentioned, we show the boat information on the dashboards as well. The boat type (and year build) could be mentioned next to the boat name. An additional information icon could show the full details about the boat.
- We can add information about the home harbour so that we can mark this different on the maps and the start/end of the tracks (different icon or different colour). Additionally, we are able to switch to mooring status earlier when the current location is the home harbour.

## Plugin improvements - Release 0.4.0 (signalk-tellwind)

Released (first record about 15 s after a start, uploaded at once).

- When configuring the plugin, after you entered the url and the API key and save, the first data should be submitted immediately so that you can see if the connection works. Otherwise you need to wait until the end of the first interval.

## Small changes to be done next - Release 0.10.0 (tellwind-server)

Released: track descriptions, "Export all" (all four formats, streamed; Tellwind JSON v3
adds trips and descriptions), Open Waters Seamap as a third map ("Sea chart"), Settings that refresh by
themselves.

- Export all tracks at once for full backup or to import those to another tool.
- Add a note/description to tracks. Could be done on the dashboard or later on the track details. Make a proposal how this can be done and how it could look like.
- Adding another charts/maps from Open Waters that you can select beside the 2 existing ones: [Seamap](https://openwaters.io/charts/seamap/)
- Auto refresh settings page to see if SignalK connection was established and to update the last upload / last used information automatically without the need to refresh the page.

## Align track details and dashboards - Release 0.11.0 (tellwind-server)

Released. Also changed with it: the replay shows the same instruments (no tiles, no conditions row); the "Motoring" status and "Engine on" use the rose red too.

Layout agreed on 2026-12-09 with an HTML mockup (review-screenshots/2026-12-09-0.11-mockup/):

- Motored stretches in rose red (#e11d48), dashed, instead of the blue line (not on top of it); on the dashboard map too.
- Track page: previous / next arrows next to the title; under the title "date, start – end time", no status
  (first planned, then dropped).
- Start and end compact, one line each (pin, flag, name, pencil, date/time); the home harbour only by its
  pin, without the words "home harbour".
- Dashboard: the label "Current track ›" / "Last track ›" links to the track page (no Details link).
- Instruments: SOG, Depth, TWS, HDG around the dial; all six tiles and the Air / True wind / Depth row are
  dropped. Dashboard Weather tab: current weather, then the weather along the track.
- Share pages use the same panels (no pencils, no batteries).

Let’s try to make the side panel almost look the same for the dashboards and the track details. Main difference is on the title and the missing instrument on the track details.

- Dashboard: we keep the header with the boat information and the status (everything above air, true wind, and depth)
- Track details: we the return link, the date, and the status
  - Let's add icons to go to the previous or next track if exists.
- Both: below we show the track overview as we have it on the track details. There is no need to show a link to open the details on the dashboard anymore:
  - duration, distance, average and top speed.
  - wind, gusts
  - sailed, motored (as bar with distance and duration)
- Both: start and end with icons, flags, date/time and edit
- Both: below the tabs
  - Track details: tabs with history and weather history
  - Dashboard: tabs with instruments, history, and weather (current & history)
  - Both on the history tab: when available show it as well for the heel below the 2 already existing ones.
- Dashboard: we keep the big instrument but we extend the information left and right:
  - top left: SOG
  - top right: Depth
  - bottom left: true wind speed (TWS)
  - bottom right: HDG
  - Batterie information as today below the big instrument
- Both on the map: the track line on the map in different colours for motoring and sailing (same as on the track details). But change the colour for motoring as the difference is hard to see.

## Mooring / anchor mode - Release 0.12.0 (tellwind-server)

Released. Decided with it: one state "Moored" (no "at anchor"); weather from OpenWeatherMap only (current with sunrise and sunset, the free 5-day forecast, fetched on demand, not stored; waves with Open-Meteo in 0.13, tides later); "Mark as moored" ends the track where the boat stopped and keeps the status until it really leaves. Also added: chance of rain and the pressure trend over 3 hours in the current weather.

The idea is to have 2 different layouts being shown on the dashboards (owners version or shared version):

1. When you are under way, we show what we have today.
2. When you are moored or anchored (online and offline): do not show any track information and instead focus on the current position: where is the boat, when did it arrive and how are the current (weather) conditions at this position. The weather should be fetched when opening the page and there is no need to save this. This is the mooring / anchor mode.
    - On the map:
        - The location of the boat is shown on the map.
        - Zoom in to the current place (0.1 nm).  
    - Current information is shown on the side panel:
        - The header shows the boat information including the status. We don’t need to show anymore that the values are from a given date, because the values shown will be from now.
        - Instead of information about the last track we show the name of the current location with a link to the last track. If the last track ended at the current location we show when the boat has arrived on his current location.
        - Instruments and history are not required when in mooring / anchor mode.
        - Weather (and the forecast). Even if the boat is offline we can show all weather information (current, forecast, tides, waves, sunrise / sunset).

    **Behaviour**

    - Turn this mode/layout on when you are moored or anchored (online and offline).
    - As soon as the boat moves back to motoring/sailing, then we switch to the moving layout.
    - When switched to offline while sailing/motoring then we are still on a current track and show the track on the dashboard. When switched to offline while being moored we are in mooring / anchor mode.
    - We might need a manual action for the owner/crew to mark the boat as anchored/moored in case the system hasn’t detected this properly (before going offline). When you manually switch to moored/anchored then the last track should end at the time/position where it does not move anymore afterwards.

## Weather improvements - Release 0.13.0 (tellwind-server)

Released. 0.13.1 added water current and tide (Open-Meteo's ocean model, stored with the weather, also filled in for older weather from 2022), the weather along a track as a table, and fixed the history weather that had skipped the plugin's one-record uploads.

0.13.0: Decided with it: Open-Meteo for all weather (current, 7-day forecast, history, waves, wind), OpenWeatherMap only for place names; `WEATHER_SERVICE=open-meteo|off`, no switch back to OpenWeatherMap weather (the free Open-Meteo API is for non-commercial use, a paid plan's key can be set); late uploads, imports and all existing data get weather from Open-Meteo's history (hourly or after 5 km); moving mode shows the moored mode's weather card and forecast; waves, swell and water temperature are shown and stored; the wind overlay is animated particles with a 48-hour slider, on owner and crew dashboards only (not share pages).

- Using [Open-Meteo](https://open-meteo.com/) as an alternative or replacement for OpenWeatherMap to fetch weather data. OpenWeatherMap would still be required for the reverse geo-coding. There could be a setting (in the env) which one to use.
- It is possible to fetch historical data using Open-Meteo. Therefore, we can even fetch weather data for incoming records that are not live because of missing internet connection. That should work for weather and waves.
- Dashboards (moored mode)
  - Add information about waves in case it is available
- Dashboards (moving mode)
  - Show the current weather the same way as in the moored mode in the weather tab
  - Add information about waves and store it together with the current weather
  - Furthermore we show the following without storing:
    - Forecasted weather
- On all dashboards:
  - Show map overlay for current wind. Maybe even with a slider for the forecasted data.

## Notifications - Release 0.14.0 (tellwind-server)

Released as 0.14.1 (0.14.0 has no image: its CI failed because the new bell made pages too wide on some phones). Also in it: every map full screen (phones above all), and the notification bell in the top bar for owner and crew like on share pages.

0.14.0: Decided with it: Web Push is the main channel (a service worker for push only, nothing cached), in Settings → Notifications per device and person: leaves, arrives, offline / back online, low battery (below 30 %), weather warning (gusts from a threshold, default 25 kn, and thunderstorms in the next 12 hours; also shown on the owner's and crew's dashboard, never on share pages). No engine started / stopped. Visitors of a live share link get leaves / arrives only, each visitor decides with a bell (no switch for the owner). Server channels slim: `NOTIFY_URLS` in `.env` with ntfy and an Apprise API (Telegram, e-mail, …); links only with `PUBLIC_URL`. Offline for Signal K boats after one upload interval plus another (at least 5 min); phones keep 30 min.

- We should know how often we receive new information (at least when using SignalK) based on the settings in the plugin. Using this we could detect much better when the boat goes offline. Do we know this for the mobile apps as well?
- When the app is opened in a browser then we could send browser notifications in those cases. This should work for owners/crew members and visitors on shared pages.
  - Boat goes offline or online
  - Boat start moving (from mooring to sailing/motoring)
  - Boat stopped (from sailing/motoring to mooring)
  - Low battery
  - Weather warning (to be defined what this could mean). We would need to fetch weather data in the background.
- Every notification can be enabled/disabled in the settings.
- Using a library on the server to send messages from the server. I personally use ntfy but we should offer as much possible as the library can offer (e.g. telegram). This is mainly to be used for the owner/crew having a login while the browser notification would work for the owner/crew and the visitors. We should support the same cases as for the browser notifications, but could think about adding more, like engine started/stopped, … Configuration can be done in the env file.

## Planned routes - Release 0.15.0 (tellwind-server)

Released. Decided with it: a destination is always an end of a planned route (either way), chosen by the user, never set by Tellwind; while moored it is the "next destination" (owner and crew only); share pages show it only under way, with the line still ahead. Routes are named by their ends like tracks. Also in it: route history (the tracks that sailed a route, how long it usually takes), sending routes from Navionics with a self-built iOS Shortcut (address and key in Settings), a reminder when under way with a live share link but no destination, motored stretches solid in a lighter blue (dashes only for the way ahead). Locks and bridges moved to a later release.

I want to show the destination on the live dashboards (owner/crew version and the shared). The track to the destination can be shown on the map as a dashed line (same like on the replay). The route can be shown on the map when the boat is online or offline. Furthermore, these information can be shown on the panel:

- Estimated time of arrival
- Time until arrival
- Distance to arrival (only when online)

The name (country) of the destination could then already being shown as the end point (still together with an indication that you are not there yet). The required information comes from routes that are planned within Tellwind:

- We add a new page “Routes” where you can import planned routes that you have created with other tools. These will be same formats as for tracks and have a start and end. Even the list page could look pretty much the same as for tracks. Beside importing new routes you can delete existing ones. Opening a planned route will only give you very few information. So the side panel can only show very basic information.
- When importing a route we should store & show the creator of the route (e.g. Navionics Boating).
- When you are under way you can select the next destination. But even when being moored there should be a possibility to enter the next destination planned. This destination is then set once you start moving again. While being moored there could be a hind: next destination planned.
- The name of the destination should be selected by typing in the name of the location. This name is checked for all planned routes (start and end as routes work in both directions). While typing you already get proposals. The system knows where you are or come from and then easily can select a planned route between start and destination.
- When you have a track open, there should be a possibility to store a this track as a planned route.
- We could send a notification to the owner/crew to enter a destination once started to move and not having a destination yet. But that would only make sense if the track is shared and notifications are already possible.
- When knowing the destination we could handle situations at locks and bridges better where the track usually would stop and start again.
- As a next step (not now) we could think about creating future trips with planned routes. So you can plan your next holiday that exists of multiple routes planned. (Released in 0.31.0: see "Planning a trip from routes".)
- It would be great to find a really simple way to get the routes planned on Navionics Boating App into Tellwind. Using/create “Shortcuts” could be an option on the iPad at least.

## Weather on the map - Release 0.15.1 (tellwind-server)

Decided with it: a click or tap on the map shows the weather now at that point, on the owner's and crew's dashboard and on a planned route's page; not on tracks, trips, replays or statistics (they show the past) and never on share pages (anyone could ask for any point). A short summary at the point (on phones at the map's bottom) with the distance from the boat: wind with gusts, waves and the chance of rain as three small readings; "Forecast" opens the whole weather card with the forecast. Always the weather now, even while the wind slider shows a later hour.

- Click on the map to show current weather information at the selected point.
- Select home harbour on the map (or by selecting a track start/end). Decided: only from the map's weather popup (owner only), as a small link that always asks first, and only while no home harbour is set (hardly ever changed: to move it, remove it in Settings first); not from track ends.
- The weather card (moored dashboard, Weather tab, share pages) made less dense: wind, waves and rain as three readings like the popup; the rest in three columns Air / Sea / Tide (a column stays empty where there is no data, e.g. no tide); clear sections Location / Weather now / Forecast; the credit at the very bottom.

## Wave overlay on the map

Discussed with 0.15.1, a candidate for a later release (about the size of the wind overlay in 0.13):

- Show the waves on the dashboard's map like the wind: Open-Meteo's marine forecast (height, direction, period per hour) on the same kind of grid as the wind, behind a route like `…/weather/waves` (owner and crew only, never share pages), with the wind overlay's hour slider, scale and caching.
- Drawn as a colour field by wave height (in the user's units) with marks for where the waves come from, maybe a slow drift along them; not particles like the wind.
- Only at sea: the marine model has no values on land and is coarse near the coast (about 5–25 km), so in a harbour or at the moored dashboard's zoom it shows almost nothing; useful once zoomed out to open water.
- Open-Meteo calls (worked out on 2026-12-11, free plan: 10,000 a day, 5,000 an hour, 600 a minute):
  - Built like the wind, a map view costs up to 256 calls (16 × 16 points; usually 50–256 depending on zoom and map shape). Three variables count as one call per point, and points on land cost a call too, although they come back empty.
  - The cache is per point and hour, so every visible point is fetched again each full hour, although one fetch holds 48 hours.
  - The wind may use 2,500 calls a day, 1,750 an hour and 540 a minute (since 2026-12-28), i.e. about 10–20 fresh full views a day. If someone keeps an overlay open all day, waves would add about 1,500–4,500 calls a day on top of the wind's. Live weather is small next to that (about 200 a day per boat).
  - Every use has a share of its own (weather/budget.ts, 2026-12-28) and together they fill the day: waves need one too, taken from the others.
  - Cheaper: a coarser grid for waves (8 × 8 = 64 points, enough for a 5–25 km model: a quarter of the calls); remember points that came back empty (land stays land) and never ask again; reuse a point's 48 hours for about 3 hours instead of refetching hourly (for the wind too: about a third of the calls). With the coarser grid and the 3-hour reuse, waves would cost about 20–60 calls per view and hour instead of 256.
  - Fetched in chunks of 50 that are kept as they arrive, with the web app retrying a 503 after a minute, like the wind since the fix of 2026-12-11.
- One overlay at a time: the wind button becomes a small choice off / wind / waves.

## Weather along a planned route - Release 0.16.0 (tellwind-server)

Released. Decided with it (2026-12-11): a chart of wind, gusts and waves linked to the map (pointing at it moves an outlined boat along the route) with the table below; the charts reach 6 hours before departure and after arrival; wind against current marked (wind from within 45° of where the current flows, ≥ 10 kn over ≥ 0.5 kn); the planning speed only (no "as usual" from the route's history), set by the owner in the boat details (5 kn while unset), with the boat's average speed under way shown as a hint wherever it is entered. Left for later: under way with this route as destination, the forecast following the boat's real position and the line still ahead.

Discussed on 2026-12-11:

- On a route's page: a departure time, now by default, changeable within the 7-day forecast; see the forecast at the hour the boat passes each point of the route, in both directions the route can be sailed.
- Speed: a default planning speed in the boat's settings (like Navionics), in the user's speed unit; changeable on the route page for one look without saving. Open: whether the route's history (how long it usually takes) should be offered as well where the route was sailed before.
- Points every few nm along the route (at most 50, so one or two Open-Meteo calls per look), each with its passing time from `locate` / the planning speed; the forecast's hour at that time.
- Shown as a table like the weather along a track (time, distance, wind with gusts, waves, rain) and on the map along the line; where gusts or thunderstorms reach the weather warning settings of 0.14, marked on both.
- Owner and crew only, never share pages (like the wind overlay); not for navigation. No "best time to leave" for now.
- Ideas to be discussed (seen in Orca's weather along a route, 2026-12-11):
  - Instead of (or next to) the table: a chart of wind, gusts and waves over the passage, linked to the map by time: scrubbing the chart moves the boat's expected position along the route and shows the forecast there (like `TimeChart`'s shared crosshair and the replay's boat).
  - Wind against current: Open-Meteo's water current is already there; mark the stretches where wind and current run against each other (steep waves).
  - The chart reaching some hours before departure and after arrival, so leaving earlier or later can be judged without a "best time to leave".
  - Under way with this route as destination: the forecast follows the boat's real position and the line still ahead.

## Maintainance Release - Release 0.17.0 (tellwind-server)

Released. Decided with it (2026-12-13): the status says in a pill what the boat does (*Under way* while offline and moving, *Moored* also offline) with *Online* / *Offline* as a label of its own, on the dashboard and share pages. Air, sea and tide sit behind a plain disclosure, always closed at first. The forecast has a List / Chart switch, remembered. Mooring mode got tabs like under way, *Instruments* and *Weather* in a fixed order, Weather open first while moored; the batteries moved into Instruments (share pages: Instruments, Weather, Tracks). A track's weather looks like a route's (tiles, charts, table by day with the distance sailed); pointing at any chart (History or Weather) shows the boat on the map. The wind's angle to the course: on a route from the forecast wind and the route's direction, on a track only from the boat's own true wind angle in its History tab (never from the weather); 0 in the middle, starboard above, port below; no angle column in the route table (too narrow on phones). Smaller: no share of the records in Settings → Instruments, a taller phone tab bar, weather errors with *Try again*, a route's duration in its History tab instead of the header. Whether a route can be sailed (polar) stays for later.

### Dashboard

- Show on the dashboard on a label if the boat is online/offline.
- I would not show the information about Air, Sea and Tides as we do today. Maybe hide them first and show only wants needed?
- I would like to show a graph for Wind, Waves, Rain and temperature. But only on a click action.
- When the boat is online and moored, it would be cool to see the wind information from the instruments somewhere.

### Weather on track and planned routes

- The weather on a track could look like the weather on the route planning
  - 3 tiles: wind min/max, max gusts, max waves
  - Graphs for wind & waves
  - Show point on map when hovering over the graphs
  - Table with conditions (grouped by day)
    - Time
    - Distance
    - Weather icon (condition)
    - Temperature
    - Wind & gusts
    - Waves (if available)
    - Current (if available)
    - Rain
  - Maybe adding another graph for the wind direction. It is pretty important to know the wind angle in relation to the boat. Maybe in a later release we could use the polar diagram to even see if the route is possible to sail.
  - The charts (speed, heel) on the history of the track could also show a point on the map on hovering

### Other

- In the settings on the instruments. I would drop the information about percentage of the records.
- The bottom bar on mobile seem to be too small for the buttons
- In case the weather information can’t be loaded, I would show a nice error and give the possibility to try again.
- We show a duration in the header based on the history and another duration based on the planned average speed. That is a bit confusing.

## Improved weather planning - Release 0.18.0 (tellwind-server)

Released. Decided with it (2026-12-16): a level from 1 (easy) to 5 (dangerous) for the chosen departure, by OhMyWind's method (strongest wind and highest waves in bands, one more for wind against tide or short chop), with an ⓘ that explains it; alerts under it, one line each (the level's warnings plus gusts from 26 kn, thunderstorms, heavy rain, poor visibility, arriving after dark), a tap shows the topic and the moment; six tiles (wind, temperature, rain / waves, current, tide) choose the topic, the selected one with a blue bar; charts with an arrow every hour, from an hour before departure (or the forecast's first hour) to 6 hours after arrival, rain as bars with the chance as a line, the tide with the harbours' high and low water; a table of at most 12 rows at the map's markers; markers every 2 hours sailed with the topic's values and PT / STBD in plain text. The route line is coloured by level, never by topic (the colour-by-topic idea below is dropped); no weather model choice yet; the best departure time and per-boat comfort limits later.

### Route planning weather

The idea is, to plan a route which is safe and comfortable.

- While planning a route, I am interested in those things:
  - Wind: Is it good to sail on this route? Speed and direction matters!
  - Waves: How big are the waves. Big waves can quickly turn a nice trip into a bad one. Height and direction matters.
  - Current: In some regions, the current plays a big role. In others it doesn't matter at all. I want to see/check if there is a strong current agains me. Speed and direction matters!
  - Rain: Will it rain and how much?
  - Tides: In places where there is a bigger tide, this is important to plan.
  - Temperature: how to I need to dress up?
- I like how [Orca Navigation](https://getorca.com/blog/introducing-a-brand-new-weather-experience/) is doing this. When doing the weather planning for a route, you can focus on each above at a time. Not as we, try to do everything at the same time. Maybe we should follow a similar approach. But the graphs seem to start and end with the planned route. There is nothing shown before and after.
- I have seen on [OhMyWind](https://ohmywind.fr/) that they show a list of warnings (Strong wind, moderate sea, Short chop, strong currents, ...): 5 alerts: wind, sea, current. Maybe we could something similar.
- I still like our overview about the planned trip with wind, gusts and waves. Maybe we can add rain and current (min/max if available) as well? So you have an overview but you can dive into each one if necessary. Maybe we can mark those that have a alert.
- Maybe we can skip the table completely and simply show somehow all the data when hovering over the chart: see the conditions at that point of time and not listed all together.
- I really like the idea of showing the direction (wind, waves, current, ...) above the chart with the speed. So you can easily see speed and direction together (as an arrow). Furthermore, show on top the day and the hour. Below you can use for extra information, like the wave period.
- We could show multiple markers on the map along the track with information about the selected topic (wind, waves, ..) without hovering. We could still off the hover experience when there are more points than shown on the map.
- Are we able to add a weather model selection: Auto by default, doing what we do today?
- Show an arrow and the value on the map (depends on the focus: wind, waves, ...)? Would be great to additionally see the angle to the boat. Maybe with a shortcut: PT and STBD.
- ~~Maybe we could even color coding the track for the route? It shows the colors of the selected/focus topic (wind, waves, ...).~~ Dropped: the line is coloured by level.

## Route weather, tuned - Release 0.18.1 (tellwind-server)

Decided with it (2026-12-16, after the role reviews of that day): a cruiser's thresholds for every boat (strong wind from 22 kn; wind against tide 15 kn over 1 kn or 10 kn over 2 kn; short chop by the peak period), level 2 called "Light", and the badge is the worst stretch of the coloured line. "Set by" says what sets the level ("wind up to 20 kn and waves up to 1.4 m"). Alerts come by importance with one time each (to 10 minutes); beyond three, the minor ones fold into one "Also: …" line. An arrival in the twilight is "after sunset", later "after dark" with the sunrise. The tide tile never shows a turn twice and gives the day where it is not today; a departure past the forecast says how far it reaches. The charts are taller (200 px), smooth between the hours, and show short peaks the tiles and alerts name. On phones the departure alone stays pinned (⇅ to swap the direction sits beside the passage's harbours), targets are 44 px, the map shows only the boat's badge, and "added" / "made with" moved under the title. Left for later: the side a current comes from, the forecast's age, a quick "tomorrow morning". The weather pieces (topic panel, tiles, table, timeline) now sit in `weather/`, ready for weather on tracks.

## Wind on the course - Release 0.19.0 (tellwind-server)

Decided with it (2026-12-17, after a route rated "Easy" without alerts turned out to be a dead beat): route weather has alerts for a beat ("Upwind for 14 nm": the wind under 45° off the bow) and for little wind (under 6 kn), each from 2 nm, lean on owner's wish; a summary bar by point of sail was tried and dropped. Both are sailing notes in a calm blue-grey, never the warning colour (a green line next to amber confused); on the charts their hours are hatched faintly, a beat "/", little wind "\". An arrival after dark stays a warning. A beat is never folded away; hovering over an alert (or a tap) marks its stretches on the map, each run of a merged one. It never changes the level, which stays about how strong the wind and sea are, and the passing times stay on the straight line. The route page opens on its Weather tab, History second. A boat's own tacking angle (its polar) is for later.

## Route weather, clearer - Release 0.19.1 (tellwind-server)

Decided with it (2026-12-17 and 18): gusts count in the level on bands 1.5 times the wind's (12 kn gusting 27 is no "Light" day). Colour on the route page means the level alone: level 3 is a clear yellow, level 5 a deep red, and alerts carry no colour, only the list's neutral marks. The alert list leaves out what the level, "Set by" and the tiles already say (strong wind, sea, gusts, heavy rain). Hovering or tapping the route's line on the map shows that moment on the charts and the table; a moment inside an alert lights its row and puts the alert's mark on the boat's badge and the markers. The markers sit beside the line with a dot on it, never over the line, the pins or each other; the outlined boat's badge follows the same logic on every map. The departure has its own picker with "Done", and the weather loads with stand-ins instead of an empty panel.

## Tracks like routes - Release 0.20.0 (tellwind-server)

Decided with it (2026-12-18): a track's page keeps its header and gets two tabs. *Boat* (first) has tiles for speed and heel that choose a chart, with the values on markers along the line. *Weather* is like a route's without the departure block: the level, the alerts, six tiles, the chosen topic's chart and a table at the markers' places, and the line coloured by level. The wind is what the boat measured where it measured one, Open-Meteo's elsewhere and as a faint *Forecast* line beside it; the rest comes from Open-Meteo. Hovering the line works on both tabs, also where a track passes a place twice. Shared track pages get the same; the dashboard's current track keeps its tabs. Map badges that would cover a sloping line move further out with a thin line to their dot. The wave peak period is now stored with every observation, so tracks get short chop too. Every track list shows each track's level as a badge, to compare days; the tide at a track's harbours is fetched once and stored.

## Trips and route wind - Release 0.21.0 (tellwind-server)

Decided with it (2026-12-18): pointing at a track in a trip's list (also on a shared trip) marks it on the map with a wide band and fades the others. Track rows in a trip's list, a shared trip's and a route's History keep the flags and the level badge together on the right, so the badges line up. A planned route's map has the wind overlay: it opens at the departure hour, follows the moment pointed at, and its slider reaches as far as the route forecast (7 days).

- When showing the tracks for a trip: on hovering over a track, let's highlight/mark that track on the map
- On the track list for a trip: depending on the length of the city names, the badge breaks into the next line. Maybe we can find a solution that makes that look more cleaner. The badges anyhow are not aligned which is not nice as well
- On the history of a track I would align the flag and the badge to the right. Same as on the track list page
- Offer the wind overlay on the route planning

## Bridges and locks along routes - Release 0.22.0 (tellwind-server)

Decided with it (2026-12-18): the step "bridges and locks along any route" from the computed routes below, for today's imported routes. They come from Open Waters Seamap tiles, which the server fetches along a route once it is saved and keeps. Markers on the route's map open a pop-up with the details, and a route tab *On the way* lists them in route order. It is not called "Info", because seamarks may join it later. Each bridge's clearance is checked against the air height: fits, must open (with its VHF channel) or too low. A fixed bridge that is too low gets a red warning above the tabs and a sign in the routes list. It is not part of the weather level. The tab gives the distance from the start only, no times. It is on for everyone, and `SEAMAP_ENABLED=false` turns it off. The harbours at the route's start and end come from the same tiles and are listed first and last with their name and kind; the route's own pins mark them on the map (a marker beside each pin was too crowded) and open their pop-up when clicked. The list has no summary line, a bridge that must open shows an amber badge on its icon instead of the words, and the pop-ups leave out the source note, which the tab shows once. Harbours passed on the way, their facilities, and a check of the boat's draft and beam against the harbour's limits are left out.

- Show bridges and locks along the route: a marker on the map with a pop-up of details, and another tab
- Show information about the seamarks on the map when zoomed in (asked for and decided 2026-12-18): a click or tap on a seamark opens a pop-up with its details, from zoom 12, on the Sea chart and on Nautical (Seamap's seamarks as invisible hit layers under OpenSeaMap's pictures), not on Standard; navigation marks only (no moorings, shoreline constructions, piles); planned route pages only in this release. With it (owner's wishes the same day): the seamark pointed at is outlined (ring, line, or the area tinted), no source note in the pop-ups, and every bridge and lock in view gets a small badge with its icon from zoom 11; fairways are not clickable.

## Seamarks everywhere, On the way for tracks, borders - Release 0.23.0 (tellwind-server)

Decided with it (2026-12-18): the release "Harbours at track ends" folded into the owner's feedback on 0.22. Restricted areas and nature reserves are no longer clickable unless entry is prohibited. Seamarks are clickable from zoom 9, as far as the map draws them, and a quiet pill says when they are still loading or could not be loaded. Seamark pop-ups and badges are on every map, and the start and end pins open the harbour there (its name and kind, as on routes). Tracks get the *On the way* tab: bridges and locks passed, the end harbours and borders, with clearances but no verdict. Share pages don't get the tab. Routes and tracks list the borders they cross, from a bundled Natural Earth map: at sea the nearest coast within 12 nm, further out international waters. The boat entering another country is a notification that owner, crew and visitors may choose. It is off until chosen.

- Remove from clickable: Restricted area, nature reserve, but keep the ones with "no entry"
- Show when the seamarks are loading (after zooming into a different area nothing seemed clickable)
- Clickable from a lower zoom, best the seamarks already visible at that zoom
- The tab "On the way" for tracks as well
- On the way: crossing a country border
- A notification when crossing a border
- Harbours at track ends (planned as its own release): the start and end pins on the dashboard, track and trip pages and on share pages open a pop-up with the harbour there; looked up again when a track's line changes; share pages only the shared tracks' own ends
- Seamark pop-ups, outlines and bridge and lock badges on all maps (decided 2026-12-18 with 0.22)

## Best departures, satellite map, correcting bridges and locks - Release 0.24.0 (tellwind-server)

### Correcting bridges and locks

Decided with it (2026-12-18): many Dutch locks came up as "Lock". An unnamed chamber now takes its name from the canal through it, its gates or the bridge over it, where that name contains a lock word ("Grote Sluis, Harlingen, brug over binnenhoofd" → "Grote Sluis"). Bridges and locks can be renamed or removed (wrong, or listed twice) on a route's and a track's *On the way* tab, by owner and crew. A correction is for the whole boat: every route and track that passes the same bridge or lock, also those saved later. Removed ones are listed under "2 removed · Show", each with Restore, and a removed bridge no longer counts as too low.

- Lock names where the chamber has none
- Rename and remove bridges and locks on the way, restore removed ones

### Satellite map

Decided 2026-12-19: a fourth map style, *Satellite*: aerial pictures from Esri World Imagery (no key) with OpenFreeMap's place, water and road names and OpenSeaMap's seamarks on top, seamark pop-ups like Nautical. Google's pictures were considered and set aside: the official Map Tiles API needs a key with billing, its terms may not allow seamarks or names on top, and the unofficial tile URLs break Google's terms.

- Satellite map style with names and seamarks, on every map

### Best departures

Decided 2026-12-19 (the best departure time left for later in 0.16 and 0.18): the route's Weather tab rates every whole hour of the forecast as a departure, at the planning speed and in the direction chosen, and suggests up to three windows. The level keeps saying how demanding a passage is; how well it sails is a choice of its own. Easy and Light passages come first and count the same (a sailor prefers force 4 to force 2), then Sustained and harder ones. Within that the sail decides: a good sailing wind (10–16 kn for half the way or more), then light airs, then a poor sail (upwind and too little wind, under 6 kn, together for a third of the way or more: the same weight, neither can be sailed properly). Then arriving in daylight (after sunset before after dark), no wind against tide or short chop, then the fewest miles upwind or with too little wind, then the earlier hour. Any hour counts, night departures too. Whether the boat must leave or arrive in daylight depends on the route, so two filters under the title, "Depart in daylight" (off by default) and "Arrive in daylight" (on), remembered per route in the browser, leave the others out of the suggestions; the strip dims them, still a tap away. A window is a run of neighbouring hours alike in group, sailing, light at the arrival and broken sea. Left for later: the good sailing wind per boat and crew (comfort limits). The section starts closed, one line above the passage, and is fetched only once opened (it takes too much room otherwise). A strip below shows every departure hour coloured by level, a row per day; hours the forecast doesn't reach to the arrival are hatched and never suggested. A tap on a window (its best hour) or a cell sets the departure. It uses the forecast the route already has: no further calls.

Changed in release 0.25.0: how it sails is one number, the Sail index (see there).

- Every departure hour rated, up to three suggested windows, a strip by level

### Smaller changes

Decided 2026-12-18 and 2026-12-19, with the owner's feedback on 0.23.

- Drag a route's charts sideways to move the departure (left is later); the forecast loads whenever the drag rests
- Bridges that open get their own icon (both leaves raised)
- Ferry routes are no longer clickable on the map (their lines run through every harbour, like fairways)
- On the way: a quieter second line, a shorter source note, no OpenStreetMap link in the map pop-ups
- A corrected place name no longer gets a "corrected" badge

## Map badges, clearer - Release 0.24.1 (tellwind-server)

Decided with it (2026-12-19, with the owner's feedback on 0.24.0): the badges along a route's and a track's line get a second row with the time and the distance sailed, as the table's rows, the weekday from the second day on: the time under the value and the distance under the angle, each centred in its column (a single value such as the air temperature centred over both). The badge at the moment pointed at shows the same, ringed in the boat's blue, and the marker at that moment hides so a badge never shows twice. The badges no longer carry the alert marks: the highlighted stretch and the lit alert row show where an alert lies. Best departures count every upwind and light-wind run of a passage (they read the first only), and the light at the arrival matters only through the "Arrive in daylight" filter. On phones the tab bar's icons sit centred above the home indicator, and a route's action bar scrolls with the page.

- Time and distance on the map's badges; the badge pointed at ringed in blue and never shown twice
- No alert marks on the map's badges
- Best departures: every upwind and light-wind run counts; daylight at the arrival only through its filter
- Phones: tab bar centred above the home indicator; a route's action bar scrolls with the page

## Sail index - Release 0.25.0 (tellwind-server)

Decided with it (2026-12-19 and 2026-12-20, with the owner's review of 0.24.1 and of last year's tracks): the levels stay, and Easy and Light still count the same. Beyond the level, only two things make the owner motor or choose another route: a beat and too little wind. So how a passage sails is one number, the Sail index: the share of the way neither upwind nor with too little wind, 100 % with neither, 0 % where the whole way is one of them. It replaces the good sailing wind (10–16 kn), light airs and poor sail. Too little wind is now under 7 kn everywhere (alerts and chart hatching too; it was 6). Best departures rank by level group, then the Sail index in 10 % steps, then no wind against tide or short chop, then the earlier hour. The Sail index sits beside the level, as important as it, as a wind icon with the percentage, on the passage card and in each suggestion; the miles upwind and with little wind behind it show on hover (the alerts list them too). The strip marks an hour with a Sail index under 50 % with a minus; on a computer, the pointer over an hour shows a card with its arrival, level, Sail index and why. The daylight filters show a plus while off.

- The Sail index: the share of the way neither upwind nor under 7 kn, beside the level
- Best departures ranked by level group, then the Sail index in 10 % steps
- Too little wind is under 7 kn (was 6), alerts too
- A hover card over each hour of the departure strip; a minus for a Sail index under 50 %

## Sail index on tracks, instruments like on board - Release 0.25.1 (tellwind-server)

Decided with it (2026-12-20): a track's Sail index sits beside its level on the track's Weather tab and in every track list, as for a planned route; upwind on a track is against the course made good over 2 nm either side, so a beat sailed by tacking counts as one. The wind instrument looks more like one on board: a larger dial, the four values in the panel's corners with the label above the number, the apparent and the true wind angle as triangles on the rim, and the speed through the water instead of over ground when the boat sends one. A seamark on a bridge named otherwise is the same bridge, and submarine cables and pipelines are no longer clickable.

- The Sail index on tracks, beside the level, in every track list
- The wind instrument: values in the corners, label above the number, AWA and TWA as triangles on the rim
- STW instead of SOG when the boat sends it
- Bridges: one badge for a seamark on a bridge named otherwise; cables and pipelines not clickable

## Choosing what the Sea chart shows (tellwind-server)

Planned for a later release, decided 2026-12-18. These switches are for the Sea chart only. Nautical draws OpenSeaMap's seamarks as fixed pictures, so it stays as it is, and so does Standard. The switches form a two-level tree: Sea and Land, then groups, each with a checkbox of its own, then the items in each group. They sit in their own "Chart layers" panel: a side panel on wide screens, a bottom sheet on phones. The choices are saved in the browser, like the map style. Everything is on at first, apart from the depth data sources, which Open Waters hides too.

- Sea: lights (lights, light sectors, light descriptions, fog signals), buoys and beacons, depths (shading, seabed relief, contours, soundings, data sources), areas and routes (restricted areas, anchorages, traffic separation, ferry routes, leading lines, cables), harbours, hazards, harbour details (piles, pontoons, shoreline constructions), other marks, Tellwind's bridge and lock badges
- Land: roads and paths, railways and transport, buildings and land use, labels (places, streets, addresses, water names, points of interest), borders

## Passage notifications - Release 0.31.0 (tellwind-server)

Released. Decided 2026-12-19 and 2026-12-23. These notifications are for owner and crew only, never visitors, and they need a destination. Like other notification kinds added later, they are off until chosen.

- An outlook right after *departed*: the level, the main alerts and the ETA for the passage to the destination.
- While under way, a notification when the forecast for the rest of the way gets worse: the level rises above the highest one sent on this passage, a new alert appears that counts (wind, sea, gusts, thunder, wind against tide, short chop, poor visibility, arrival after dark), or wind or gusts are at least 8 kn above those told (decided 2026-12-24). Otherwise each alert is sent once per passage. Conditions easing stay quiet.
- The rest of the way is checked every 30 minutes from the boat's position, at the boat's own speed (as the destination's ETA). The planning speed is used when the boat's speed is unknown or below 1 kn. The route forecast is shared with the route page (at most about 2 weather calls an hour per boat). Nothing is checked while the boat is offline.
- Under way with a destination, these alerts replace the gust and thunder warning at the boat's position, but only for people who have turned on the notification about the forecast getting worse (decided 2026-12-23); everyone else keeps that warning. While the passage can't be watched (offline, no forecast) and after arriving, a warning that still stands reaches everyone. Without a destination, and while moored, that warning stays as it is.
- Both notifications open the dashboard's Passage tab on *Ahead* (decided 2026-12-23), which has shown the forecast from the boat's position since 0.28.0. The route's Weather tab stays as it is.

## Planning a trip from routes - Release 0.31.0 (tellwind-server)

Released. Decided 2026-12-23. A trip can be planned from routes, for example next summer's sail.

- A trip has legs: planned routes in the order to be sailed, each in one direction. Order only, no days and no nights per harbour.
- Where no route leads from one leg to the next, the list says so.
- Under way, sailed legs are ticked off from the tracks and the next one is suggested as the destination, never set by itself.
- Weather for the next leg only: its best departure in the coming 7 days, from a week before the trip starts until it ends.
- Share links show the plan only where chosen, off by default.

Ideas left out for now: a day or nights per leg, stops without a route, notifications about the next leg, the plan in the JSON export.

## Widget for iPhone and iPad, and the Apple Watch - Release 0.31.0 (tellwind-server)

Released. Decided 2026-12-24. The boat at a glance without opening Tellwind, and without a native app.

- A script for the free app Scriptable, copied from Settings with the address and a personal key filled in.
- Moored: the wind now and the next 24 hours. Under way: arrival, distance to go, progress. Offline: since when and where.
- Warnings for gusts, thunderstorms and a low battery.
- An Apple Shortcut shows or speaks the same on the watch.
- Still to be tried on real devices with real data: the Lock Screen sizes and the Shortcut on the watch.

Ideas left out for now: a map or the track's shape, a large widget, a real watch complication (needs a native app).

## Country borders on the maps - Release 0.30.0 (tellwind-server)

Decided 2026-12-20 and 2026-12-23. Before it the maps showed hardly any borders: faint on land, none at sea.

- One quiet dash-dot line on all four map styles, the same on land and at sea. On land from each style's own tiles, disputed lines included (OpenFreeMap's tiles mark the whole Dutch border so).
- At sea from zoom 6, where one officially enters a country: where two countries' waters meet (Flensburg Fjord, Ems, Westerschelde, Øresund, Strait of Dover), else at the end of a country's own waters, 12 nm off the coast in most places. The names stand along the line; it is not clickable. No line in mid-sea between economic zones. From Marine Regions' territorial seas and internal waters (Flanders Marine Institute, CC BY 4.0).
- The server uses the same waters, no longer the nearest coast within 12 nm, so the *On the way* rows, the markers and the *entered Germany* notification match the map. The Ems is one line, as in the data.
- Across international waters *On the way* shows two points: leaving the Netherlands, entering the United Kingdom.

## Live on board, also without internet (tellwind-server + signalk-tellwind)

Planned for a later release, decided 2027-01-02. It replaces the plan of 2026-12-21/23 with a separate on-board page and a second Home Screen icon. There is one Tellwind app. When it can reach the boat's Signal K, it shows live values and the ships around the boat, with or without internet. Safari only allows this when Signal K uses https with a certificate the device trusts. A test on the owner's iPad on 2027-01-02, with a small stand-in page and simulated ships, showed that it works. Without that setup, Tellwind stays as it is today.

**Setup, once**
- The plugin creates the certificate for the Pi and renews it by itself (off by default). It works only for the Pi's own name, and never replaces a certificate that is already there.
- SSL is switched on in Signal K.
- On each device that should be live on board: install and trust the certificate, then enter the boat's address in Tellwind's settings. Other devices never look for the boat.

**Step 1: live values and ships on the dashboard** (built 2027-01-02, not released yet; the certificate by hand until the plugin makes it)
- Position, wind, speed, depth and heading second by second from Signal K. Away from the boat, the dashboard shows the uploaded records as today.
- A mark "On board · live" beside the boat's status while the values come straight from Signal K. Without the Tellwind server it says "On board · live, no internet" instead of "Offline" or "Reconnecting…". When the connection to the boat is lost, the mark goes at once and the values show their time.
- Ships with AIS on the map: name, type, course, speed, distance, and how old the position is. No collision alarms. Not for navigation.
- Ships are shown to the owner and crew on board only. They are never sent to the server and never appear on share pages.

**Step 2: opening without internet**
- The app is kept on the device and opens without the server.
- The last forecast and warnings, the destination with its route, and the track so far, each with "as of HH:MM". Distance and ETA to go come from the live position and speed.
- The map areas already viewed stay on the device too, in the style used (not Satellite), up to a size limit; the oldest go first.
- Signing out deletes everything kept on the device.

**Step 3: the map without internet**
- Kept on the device itself, not on the Pi (decided 2027-01-02): nothing more to set up on board, and it also works out of reach of the Pi.
- "Keep map on this device" on a route saves the Sea chart (Open Waters, with depths and seamarks) a few miles to each side: about 45 MB for a week from Kiel around Funen, about 115 MB for Kiel to Oslo. Only when tapped, never by itself. It says how large it is and whether the map for the route is there.
- Without internet, the map changes to the Sea chart where the chosen style is missing. It always says "Not for navigation".

**Step 4, later: the bought o-charts on board**
- The o-charts on the Pi as one more map style, drawn by AvNav there, while the device is on the boat's Wi-Fi. Never kept on the device, never through the Tellwind server, never on share pages. Not for navigation.
- First to be clarified with AvNav's developer and o-charts: their agreement covers AvNav, not other apps. Without a yes: a button that opens AvNav.

Still to be tested: the connection from a Tellwind server on the internet (with step 1, before its release), a Wi-Fi without internet, and whether the iPad keeps the app after weeks without use.

## Routes and course with Signal K - Release 0.26.0 (tellwind-server), 0.5.0 (signalk-tellwind)

Decided 2026-12-23. Tellwind's routes and the boat's Signal K routes are kept the same on both sides, a destination can be started on the instruments, and the dashboard shows what the boat is following. Not for navigation.

- Every Signal K route comes into Tellwind, and Tellwind's routes are listed in Signal K (e.g. in Freeboard-SK). Deleting one in Tellwind also deletes it on the boat, after a confirmation that says so.
- With a destination set, the plugin starts its route as Signal K's course when the boat leaves, if no course is active. A "Send to instruments" button does it at any other time. `signalk-to-nmea2000` passes the course on to the plotter and pilot.
- Tellwind never engages the pilot, never replaces a course set on the plotter, and starts nothing while the pilot is in Track mode. It must be switched on in the plugin's settings on the boat.
- A known route started on board becomes the destination. Stopping the course on board keeps the destination.
- The dashboard shows the next waypoint: distance, time, its number and where the course came from. No cross-track error or steering values. Share pages show nothing of the course.
- Not possible: a Raymarine Axiom follows the course but does not save routes, and the plotter's own routes can't be read; it only sends its next waypoints.
- Released before it was tried on the boat with the owner's plotter and pilot (owner's decision); that test is still to come. Starting a course is off by default.

## Forecast like Apple Weather - Release 0.27.0 (tellwind-server)

Decided 2026-12-20 and 2026-12-23. The forecast in the Weather tab (dashboard, share pages and a point picked on the map) is calmer, after Apple Weather's card: one open hourly strip and small drawings per day, in place of the dense 3-hour boxes and the day table.

- A switch of symbols at the top: Temperature · Rain · Wind · Waves. It changes both the hourly strip and the day rows, and the browser remembers it; Temperature on the first visit. Waves appears only where the forecast has waves (at sea), and a remembered Waves falls back to Temperature inland.
- Each topic has its own design, as in Apple. Temperature: the weather icon, with the chance of rain from 20 %, and a range bar per day. Rain: columns, amount and chance. Wind: direction arrow, speed and gusts, with a small curve and a gust band. Waves like Wind: direction, height and period. All days share one scale. The strip and the rows are as high for every topic.
- The List / Chart switch goes: tapping an hour or a day shows the charts of all topics in the list's place, no pop-up.
- Air · Sea · Tide moves below the forecast.
- The server adds the waves' direction and period to forecast steps.

## Dashboards like routes and tracks - Release 0.28.0 (tellwind-server)

Decided 2026-12-19 and 2026-12-23. Everything built on routes and track pages since 0.18 comes to the owner's and crew's dashboard; share pages stay as they are for now (they already have the track page's tabs under way; visitors may get the weather ahead later).

- Under way the tabs are Instruments · Boat · Passage · Weather. The Boat tab replaces History: the track page's Speed and Heel tiles, chart and markers for the current or last track (the 6 h / 24 h ranges go), then sailed and motored; nothing the dashboard says elsewhere.
- Passage (a tab of its own since 2026-12-23) switches *So far | On the way | Ahead*. Ahead (with a destination): the rest of the route from the boat's position at the boat's own speed (the planning speed when unknown or below 1 kn), rated like a route: level, alerts, tiles, charts (no table: the markers say the same), the dashed line ahead coloured by level, markers, hovering, the wind overlay following the moment. Not while the boat is offline. On the way: the bridges, locks and borders still ahead with the distance to go and about when, at the ETA's speed; a too-low bridge ahead gets the red warning above the tabs. So far: the track's start, then its weather like on the track page.
- Moored with a next destination: the Passage tab has a compact *Next passage* card (the level and main alerts for leaving now, the best window, a link to plan the departure on the route page) and what lies on the way; the map shows the whole way.
- The level (ahead, or for leaving now) stands beside the destination on every tab.
- The forecast for the rest of the way (`GET /destination/weather`) is the server piece *Passage notifications* above needs too.

## Tracks from Signal K - Release 0.29.0 (tellwind-server), 0.6.0 (signalk-tellwind)

Decided 2026-12-23. The boat's Signal K may hold tracks from before Tellwind was installed or while its plugin was not running.

- On the Imports page, *Look for tracks* asks the boat for times Tellwind has no records for, and lists the tracks found by month and on a map. The owner selects the ones to import; an import can be undone.
- No duplicates: Tellwind's own records always win, only gaps of more than 30 minutes are filled, and deleted tracks are not offered again.
- Needs Signal K 2.33 with the tracks plugin (`@signalk/tracks-plugin`). Position, speed and course only.
- Released with it: pages scroll past their maps (all on phones, the import maps on a computer), and the wind instrument shows arrows marked A and T.

## Drawing and editing routes - Release 0.32.0 (tellwind-server)

Decided and built 2026-12-24.

- Draw a route on the map, or change the line of any route of Tellwind's own: add, move, insert and delete points, undo and redo.
- The ends catch on the home harbour and the ends of other routes, so that a trip's legs join. "Fewer points" thins out a route saved from a track. "Start from the boat".
- On phones and tablets the map fills the screen while drawing.
- The map is the Sea chart while drawing, for its depths and seamarks. The selected point has a bin beside it; the panel shows the distance, no courses and no list of points.
- Bridges, locks and borders along the line while it is drawn, checked a second after each change; harbours at the ends only once saved.
- Save changes the route everywhere, or keeps the old one and adds a new one.

Next: changing routes on board. A route stored in Signal K by another plugin (Freeboard-SK) can only be saved as a new one today, because the boat would send its old line again.

- The boat's plan lists the changed routes of other providers, the Signal K plugin writes them there and confirms.
- Until it has, the server ignores the boat's old line, as it does for deleted routes.
- Contract change, plugin first. The server alone decides whether a line can be changed (`lineEditable`), so the web app needs no change.

Ideas left out for now: a seamark's details while drawing (once a few routes have shown whether they are missed), adding points before the start, typing coordinates.

## Depths on the way and suggested routes - Release 0.33.0 (tellwind-server)

Decided and built 2026-12-24.

- *On the way* of a planned route lists where the water is tight or too shallow for the boat's draft at the lowest tide, mapped rocks near the line, where it crosses land, and areas with entry prohibited or restricted; also while drawing.
- The route's line is marked there: orange, and red dashes.
- Depths from Open Waters Seascape, corrected to the lowest tide; on by default, `DEPTHS_ENABLED=false` switches it off.
- Suggested routes on open water (*Create*, *Automatic*): off by default, `ROUTING_ENABLED=true` switches them on. By depths, channels, cardinal marks, rocks, restricted areas and wind farms; one line, or two to choose from.

Next, in this order: bridges and locks for suggested routes (0.34.0, below), then the tide. Not in it: depths under way, removing a wrong rock or depth, traffic separation schemes, passages over about 100 nm.

## Bridges and locks in suggested routes - Release 0.34.0 (tellwind-server)

Decided and built 2026-12-24 and 2026-12-25.

- Suggested routes go through locks, along canals and under bridges the boat fits or that open; the page counts them, and names the bridge or lock that closes the way.
- The official Dutch register of bridges and locks (Rijkswaterstaat) adds missing bridges, heights, phone numbers and what is out of service; on by default, `REGISTERS_ENABLED=false` switches it off. An exception to "no source for one country": it only adds to the map, and other countries can follow.
- *Calculate again* suggests a new line for a route that is there; *Export all* puts every route in one GPX file.
- Fewer points and changes of course, deep water rather than shoals and rocks beside it, and the straight way past a bank.

## Route through here - Release 0.35.0 (tellwind-server)

Decided and built 2026-12-25.

- A point on a suggested route that it has to pass: drag the line there, then tap the ring beside the point. Only the part beside it is worked out again.
- These points are saved with the route, and *Calculate again* goes through them.
- Places too far apart for one suggestion can be joined through a point between them. Since 0.42.0 the server splits such passages by itself, up to about 400 nm.

Next: the tide. Open: opening hours, a register for Germany, traffic separation schemes.

## Route through here and breakwaters - Release 0.35.0 (tellwind-server)

Decided and built 2026-12-25.

- *Route through here*: a suggested route can be sent through a point of its line, saved with the route.
- Suggested routes go round breakwaters, and round a shoal with cardinal marks around it; planned routes over a breakwater are warned about.
- *On the way* lists the harbours at both ends while a route is drawn or changed, too.
- The widget shows a symbol for the weather now when the boat is moored.

## The tide on planned routes - Release 0.36.0 (tellwind-server)

Decided and built 2026-12-25.

- Whether there is enough water at the chosen departure, and when there is, by tide gauges and the wind forecast; the best departures leave out hours with too little. The dashboard warns when there is too little to leave now.
- Tide gauges on the map, each with the day's curve.
- High and low water come from tide gauges nearby (Open Waters) instead of Open-Meteo's ocean model, which was 1 to 1½ hours early in the Wadden Sea.
- No tide any more in lakes beside tidal water, such as the IJsselmeer.
- Newer depths in Dutch waters: Rijkswaterstaat's own soundings of the channels go before the older survey (the Boontjes, the Slenk).
- Everywhere: a buoyed fairway is trusted over a survey that shows the channel beside it.

Open: suggested routes that take the tide into account all the way (since 0.36.2 only near a harbour too shallow at the lowest tide).

## Clearer forecast and warnings - Release 0.36.1 (tellwind-server)

Decided and built 2026-12-26.

- Forecast charts as curves through every value; a route's weather between two forecast hours follows the same curve.
- Today's row in the forecast is the whole day, its past dimmed.
- The forecast marks every step above the warning limit, and the warning says from when to when.
- Failed notifications are tried again; a gust warning comes again when the forecast gets much worse.
- *On the way*: a click on a row zooms in on it; obstructions are no longer listed.

## Harbours reached at high water - Release 0.36.2 (tellwind-server)

Decided and built 2026-12-26.

- Too little water all week: a planned route shows the times with the most water, with the depth at each tide, and the best departures suggest them.
- Suggested routes to a harbour too shallow at the lowest tide: worked out for high water, with how much tide they need, instead of ending in deep water elsewhere.
- Suggested routes lead past safe water buoys near the start and the end, which often mark a channel's entrance, and stay on one side of a row of buoys.
- *On the way*: depths read "For 1.5 nm, mostly 1.1 m, dry in places"; a road's two carriageways are one bridge.
- Weather warnings give the hours when gusts or thunderstorms really start and end, no longer up to 3 hours late; the forecast marks every tile they touch.

## Currents and passage times - Release 0.37.0 (tellwind-server)

Decided and built 2026-12-27.

- Currents from Rijkswaterstaat's model on the Dutch coast, the east coast of the UK, in the German Bight and the Channel, elsewhere still the ocean model.
- Arrows on the map of the dashboard and planned routes, after Navionics: filled by how strong the current is compared with that tide's strongest, dashed by the tide alone, a click opens the day.
- The Current chart dashes the hours for which only the rough ocean model is left.
- Older tracks in the Wadden Sea and the Zeeland delta get the tidal current instead of the ocean model's.
- Passage times count the current, locks and opening bridges, in the Netherlands also their opening times; the ETA under way counts the locks and bridges.
- Suggested routes: the way round a bridge or lock out of service beside the short way, the time of each, inside wide buoyed fairways on the starboard side.
- A route being drawn is judged at high water; the departure stands above the route page's tabs and counts for *On the way* too.
- The wind chart has a line at the least wind to sail with and a bar for the hours upwind; a tap on an alert shows its stretches on the map.
- The wind on the map in seven colours from blue to purple.

## Better suggested routes - Release 0.38.0 (tellwind-server)

Decided and built 2026-12-28.

- Suggested routes keep to the middle of fairways, marked on the map or by buoys, with few turns, and are the same line there and back. The starboard side of 0.37 is gone.
- They go round traffic separation schemes, or cross them at a right angle; *On the way* lists traffic lanes.
- They go round rows of buoys that mark off a shoal, swimming areas and marine farms, and use the lanes for pleasure craft beside a fairway.
- River and harbour marks count like those at sea; isolated danger marks are kept clear of.
- 57 known routes all over Europe are checked after every change.
- A switch on the map for tide gauges and current arrows.
- Route editor: a moved start or end is worked out again by itself.

Later: small buoys very close together (the Schlei), signs at locks, the Kiel Canal's daytime rule for pleasure craft.

## When to leave with the current - Release 0.39.0 (tellwind-server)

Decided and built 2026-12-29.

- A planned route shows when to leave to have the current with the boat, and how much longer it takes at another time; also where only part of the way is tidal, with the time to be at the lock.
- One box for water and current, a filter *With the current* in the best departures, and a line on the dashboard for leaving now.

Later: the same for any date weeks ahead, for planning trips (the tidal constants allow it in the Wadden Sea and the Zeeland delta).

## Everything for the departure, currents in the Baltic - Release 0.40.0 (tellwind-server)

Decided and built 2026-12-29 and 2026-12-30.

- One box under a route's departure: level, Sail index, water and current as four lines over the next 24 hours, and the best of these hours for all of them.
- Currents in the western Baltic, the Belts and the southern Kattegat from the German BSH, three days ahead; none in the narrow Sound.
- *On the way* says what ships' lanes are: a scheme by its name, a shipping route or a deep-water route, in Dutch, British and French waters and the Baltic.
- A website.

## Ask an AI about the boat, currents in France and for a week in Germany - Release 0.41.0 (tellwind-server)

Decided and built 2026-12-30.

- An MCP connection for Claude and other assistants: the boat's status and its tracks, read-only, place names only.
- Tidal currents for any day from the Channel Islands to Brest and off the English coast west of 2° W (Shom's atlas), and along the German North Sea coast after the 48-hour forecast.
- Shipping routes and deep-water routes by name; clock times in notifications.

Open: Holland's coast and the eastern Channel after 48 hours, the waters around Sylt.

Later, if wanted: statistics per year, planned routes with their weather, a login with OAuth for assistants that don't take a key.

## Long passages in one go - Release 0.42.0 (tellwind-server)

Decided and built 2026-12-31.

- Suggested routes up to about 400 nm: the server splits a long passage by itself and joins the parts.
- While a route is worked out, a small boat shows how far it is, with the step in words, the time and *Stop*.
- The departure box shows the hour under the mouse, and Open-Meteo's current counts there too.
- A page left open over a server update loads the new version by itself.

Open: a second way for long passages, locks and bridges in the rough search.

## Faster suggested routes - Release 0.43.0 (tellwind-server)

Decided and built 2026-12-31.

- The first line of a suggested route is on the map while the rest is worked out, on long passages too.
- The map data around the home harbour and planned routes is fetched ahead, in the background.
- The search repeats less work; its lines stay the same.
- Out of an inlet by the buoyed channel, not over the bar beside it.

Later, if a real route is annoyingly slow: the search in faster code, or fewer rounds.

## Short stops and "Waiting" - Release 0.44.0 (tellwind-server) and 0.7.0 (signalk-tellwind)

Decided and built 2027-01-01.

- The plugin makes one record per minute while the boat is under way, and one per interval (5 minutes) while it lies still. Tracks follow tacks and harbour entrances more closely.
- A short stop is not an arrival: the boat is moored after 5 minutes still. Near a lock or a bridge that has to open it is "Waiting" first, for up to 30 minutes.

To check with the first sails in spring 2027: the distance (300 m) and the 30 minutes.

## Another destination under way - Release 0.45.0 (tellwind-server)

Decided and built 2027-01-01.

- "Where to?" under way: a place the boat knows or any spot on the map, compared with the way sailed now before anything changes. The route made for it is temporary unless kept.
- "Now bound for …" tells owner, crew and visitors.
- Notifications: two switches for owner and crew (*Passages*, *Boat and warnings*) instead of eleven boxes, on or off for visitors.
- Suggested routes pass single red and green buoys on their right side and go round shallows by deep water.
- "Open in Navily", and a new route from where one ends.

Later: names for spots at sea instead of coordinates, why a level is what it is in the comparison, "instead of Oslo" for visitors.

## Computed routes

Assessed and prototyped 2026-12-18; open water is in 0.33.0, locks and canals in 0.34.0, enough water by departure in 0.36.0. You pick a start and an end, and Tellwind suggests a route that keeps clear of land and of water shallower than the boat's draft plus a margin. Seamarks would be a bonus. Like everything in Tellwind it is not for navigation: always "suggested route, check it on a chart", never "safe".

Decided with the assessment:

- No API or data source that covers only one country, because Tellwind is built for everyone.
  - No public API suits this:
    - Commercial ship-routing APIs follow shipping lanes and need contracts.
    - Yacht apps with auto-routing (Navionics, savvy navvy, Orca, PredictWind) offer no API.
    - [signalk-routeiq](https://github.com/marcelrv/signalk-routeiq) covers the Netherlands only.
  - Tellwind therefore routes itself, on open data.
- Depth: [Open Waters Seascape](https://openwaters.io/charts/seascape/), worldwide depth tiles from the provider of the Sea chart.
  - Seascape is a mosaic: GEBCO as a base, EMODnet, and national surveys such as the Dutch Vaklodingen (20 m), the German WSV tidal reaches (2 m) and the Danish depth model (50 m).
  - Its tiles mark land, drying areas and water of unknown depth, so they also give the land/water mask.
  - We use it without asking Open Waters first, because Tellwind is a private open-source project that says "not for navigation" throughout.
  - Required alongside:
    - attribution ("© Open Waters: Seascape", "© OpenStreetMap contributors"; Seamap the same)
    - a User-Agent naming Tellwind (from 2027)
    - a correction per source for the depth reference (some sources measure from lowest astronomical tide, others from about mean sea level; the Dutch NAP lies 1–2 m above it in the Wadden Sea)
- Bridges, locks and seamarks: [Open Waters Seamap](https://openwaters.io/charts/seamap/) vector tiles (owner's decision 2026-12-18; they replace the Geofabrik extracts decided earlier). Seamap is OpenStreetMap's seamarks and waterways as tiles from the provider of the Sea chart.
  - Bridges come with their clearance (closed and open), width, type and VHF channel. Clearance is checked against the boat's air height.
  - Locks come as named lock areas, gates and lock basins.
  - The tiles also hold rocks, wrecks, restricted areas, traffic separation schemes, fairways, buoys and beacons.
  - A server fetches only the tiles along a route, about 1.6 MB for 51 nm, and keeps them.
- Opt-in through a setting in `.env`, because the data needs much more storage. When it is off, nothing is downloaded and the feature is hidden.
- Data is downloaded per area when required: the area around a route's start and end, the first time it is used, then kept. Never all of Europe up front.
- The depth margin under the keel is fixed at first and moves into the settings later.
- A computed route becomes the destination only after it has been saved and checked. Computing never sets one.
- Start and end are moved to the nearest navigable water. The way into the harbour is marked as an approach to check on the chart.

Learned from the prototype (TypeScript A\* over a depth grid, on the IJsselmeer, the Markermeer and the western Wadden Sea):

- Speed is no problem:
  - Enkhuizen → Lemmer (16.9 nm), Den Helder → Lemmer through the Stevinsluis (37.1 nm) and Den Helder → Harlingen (50.9 nm) each took 35–180 ms on a grid of 1.5 million cells.
  - The process used about 190 MB at most.
  - A Raspberry Pi should still take under 2 s; that is an estimate.
  - A 500 nm passage would need about 43 million cells, so long passages first need a coarse grid (about 1 km) for the corridor.
- EMODnet alone is not enough:
  - It cannot tell land from water in the Netherlands, because polders lie below sea level and dikes are thinner than its 115 m cells.
  - Harbours, locks and dredged channels look too shallow at that resolution. Harlingen → Markermeer took a 102 nm detour outside the islands instead of about 50 nm through Kornwerderzand.
  - Seascape fixes both: it is sharp in the Boontjes and marks harbour basins as unknown depth instead of shallow.
- Routes on Seascape (a grid of about 46 m, made from 1.5 MB of tiles for the whole test area):
  - Polders are land; lakes, canals and harbour basins are water of unknown depth. No water mask from OpenStreetMap is needed.
  - Enkhuizen → Lemmer 17.2 nm, Den Helder → Lemmer 37.1 nm through the Stevinsluis.
  - For a draft of 1.9 m, Den Helder → Harlingen (44 nm) and Harlingen → Markermeer (94 nm, through Den Oever) go outside the islands. Seascape gives the Boontjes only 0.8–1.2 m, so that is correct at low water.
  - For a draft of 1.0 m, the same trips go through the Wadden Sea (28 nm) and through the Boontjes and Kornwerderzand (51 nm), as people sail them.
  - Each route took 0.2–1 s, with about 265 MB of memory at most. A grid of 23 m took up to 12 s and 750 MB, too much for a Raspberry Pi, so routes use about 46 m, finer only near harbours and locks.
- Locks have to be links in the route, because a dam is solid in a depth grid. OpenStreetMap maps the Dutch locks well, with names.
- Tidal waters need the tide. Depths refer to low water, so without the height of tide the Wadden Sea routes go outside the islands for a 1.9 m draft. That boat sails the Wadden Sea and the Boontjes around high water, and only the tide can show it. Tellwind already gets the sea level from Open-Meteo.
- OpenStreetMap on Dutch canals:
  - Bridge clearance is good (59–96 % of OpenSeaMap bridges per province).
  - Canal depth is almost missing (1–10 % of waterways), so a route on canals warns instead of checking the draft.
  - Bridge opening hours are practically absent, so a route can only say how many bridges have to open.
- The public Overpass servers were unreliable, and Geofabrik extracts are large (37–191 MB per province). Seamap tiles avoid both.
- Seamap tiles along the computed Harlingen → Markermeer route (237 tiles at zoom 14, 1.6 MB, about 2 minutes one after another) held:
  - the opening bridge in the A7 at Kornwerderzand: 5.15 m clearance closed, 15.74 m wide, VHF 18
  - the Lorentzsluizen and the Krabbersgatsluis with their names
  - traffic signals at the bridge passages
  - the nature reserves, the water-skiing and kite-surfing zones, buoys and beacons
- Seamap's limits:
  - Opening hours exist as a field but are rarely filled.
  - Canal lines carry no waterway class (CEMT) or boat tags.
  - One bridge appears in several tiles, so the list removes duplicates by name or OpenStreetMap id.
  - Only things within about 100 m of the line belong to the route.

Possible steps, each about one release unless noted:

- Released in 0.32.0: draw and edit a route on the map. A computed line is a first draft, and drawing is useful by itself.
- Released in 0.33.0: open water from Seascape depths.
- The tide in tidal waters: the depth at low water plus the height of tide at the time of passing. Essential for the Wadden Sea, not optional.
- Done in 0.22.0: bridges and locks along any route, also the imported routes of today, so this step does not need computed routes:
  - a list on the route page with each bridge's clearance against the air height ("fits under closed" or "must open, VHF 18") and each lock's name
  - markers on the route's map
  - worked out when a route is saved, then stored
- Released in 0.34.0: locks and canals in computed routes, with bridges checked against the air height.
- Seamarks from the same tiles: rocks, wrecks, restricted areas and channels are in 0.33.0; traffic separation schemes are open.

## Using AIS

- In case the boat goes offline we could use the [ShipFinder API](https://www.shipfinder.com/ais-data-api) or [Open Waters AIS](https://openwaters.io/api/ais/) to at least track the boat so that we can show the current position. Once the boat comes back offline, delete/ignore those data from AIS as the one from the boat might be better (at least more complete in case of SignalK).
- We could show an indicator if the boat successfully transmit AIS data.
- We can send a notification in case the AIS signal can’t be found.
- Select AIS as the another source for the records: SignalK, mobile phone apps, AIS. Might make problems when there are phases with no AIS data.

## Further improvements for later

- Translations and preferred language settings per user (default browser language)
- Setup process after first registering (SignalK, Mobile phones, Boat data, language, units, …)
- Upload a polar diagram that already exists for the boat
- Auto trim tracks when finished: whenever a track is finished we could trim it in a way that we make sure there is no time period in the begin/end without movement. The track should start with the first movement and end with the last. Could be a configuration in the settings to turn this on/off or offer this in the track details as a manual action.
- Show the tides on a graph.
- Show rain, temperature and wind on a graph
- Done in 0.13.1 from Open-Meteo's ocean model (sea level, rising / falling, next high and low water; water current), about 8 km, not for navigation. Possibly more exact later: show tides using Open Waters Tides API [Slackwater](https://openwaters.io/api/tides/). That should be the tide at the current location (showing the dashboard) first. Should be stored with the weather data for the history. At some positions there is no tide where this information is left empty.

## Enhanced engine detection

- Detect engine running using SignalK engine data (rpm). If that data is given use this as priority for detecting if the engine is running. In case the contract needs to be changed, we should submit all other data used for motor boats as well.

## Support of motor boats

- Select if you boat is a sailboat or motorboat
- Show data on all screens that fits best for the selected type of vessel. The current view fits perfectly fine for sailing boats. If you select a motor boat the view changes to show the relevant data for motor boats.
