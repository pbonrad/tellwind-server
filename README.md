# Tellwind: follow the boat

[![CI](https://github.com/pbonrad/tellwind-server/actions/workflows/ci.yml/badge.svg)](https://github.com/pbonrad/tellwind-server/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/pbonrad/tellwind-server)](https://github.com/pbonrad/tellwind-server/releases)
[![License](https://img.shields.io/github/license/pbonrad/tellwind-server)](LICENSE)

**An automatic digital logbook and live dashboard for your boat, on your own server.** Tellwind
records every trip your boat makes from its Signal K server (or, without one, from the phones on
board), shows where it is and how it sails right now, and lets family and friends follow along
with a link. Your data stays on your server.

**See it on the [website](https://pbonrad.github.io/tellwind-server/)**, with a day on board in pictures.

There is nothing to write down: each track becomes a logbook entry by itself, with departure and
arrival, times, distance, speed, wind, weather and how much was sailed or motored. Group them into
trips, look back with statistics, and export them as a readable logbook.

![The dashboard: the boat under way on the map, the track so far and the wind instrument](docs/screenshots/dashboard-desktop-light.png)

## What it does

- **Live dashboard:** where the boat is, whether it is sailing, motoring, waiting, moored or offline, the track so
  far, a wind instrument, speed, depth, heel, batteries, and the weather and forecast at the
  boat's position, with waves, current and tide. It updates on its own as the boat sends data. While the boat lies
  still it switches to mooring mode: where the boat lies, since when, and the weather there.
- **Wind on the map:** the forecast wind for the next 48 hours, drawn as moving streaks on the
  dashboard's map, with a time slider; on a planned route's map for the whole route forecast, at the
  departure time or the moment you point at.
- **Weather anywhere on the map:** click or tap the dashboard's or a planned route's map to see
  the weather there now and how far it is from the boat, then the whole forecast. Pick the home
  harbour the same way.
- **Every track, automatically:** tracks are detected from the data, with start and destination
  names, distance, duration, speed and heel, and the weather on the way judged like a planned route's
  (level, alerts, charts, markers along the line), with the wind the boat measured. Write a few lines about the day, merge tracks
  split by a lock, fix a place name, or delete a track.
- **Sailed or motored:** if a battery shows when the engine runs (a starter battery charged only by
  the alternator), each track shows how far and how long you sailed and motored, with the
  stretches under engine marked on the map.
- **Replay and video:** play any track back like it happened live, the boat moving on the map and
  the instruments showing what they showed then, at up to 3000× speed. Download it as a Full HD
  video for YouTube or a slideshow, at the length you choose, made in your browser.
- **Planned routes and destination:** import the routes you planned in Navionics or another app
  (or send them from the iPad with a Shortcut), draw and change them on the map, or save a sailed track as a route. Choose one as
  the destination: the dashboard and share pages show the way ahead on the map, the time of arrival
  and the distance to go.
- **Widget and Apple Watch:** the boat on the Home Screen or Lock Screen of an iPhone or iPad: where it lies,
  the wind and the gusts to come, or the time of arrival. A Shortcut tells the same on an Apple Watch
  ([how](#widget-and-apple-watch)).
- **Live on board:** on the boat's Wi-Fi the dashboard shows the instruments every second and the ships around you, straight
  from Signal K ([how](#live-on-board)).
- **Ask an AI:** connect Claude or another assistant and ask "How far did we sail last week?"; it can only read
  ([how](#ask-an-ai-about-the-boat)).
- **Routes and course with Signal K:** Tellwind and the boat's Signal K server share their routes,
  both ways. If you allow it on board, Tellwind starts the course to your destination on the
  instruments, such as a chart plotter on NMEA 2000, and the dashboard shows the next waypoint.
- **Weather along a planned route:** pick a departure (now or any time in the next week) and see
  what the passage holds: a level from 1 (easy) to 5 (dangerous), alerts for what the level and the charts
  don't show, such as wind against tide, short chop, thunderstorms, a beat (upwind) or arriving after dark, and one topic at a time (wind, temperature, rain,
  waves, current, tide) as charts with direction arrows and markers along the route, whose
  line is coloured by level. Tellwind also rates every hour of the week as a departure and suggests the
  best windows, with a strip of every hour coloured by level. For planning, not for navigation.
- **Depths, rocks and land along a route:** a warning where a planned route crosses land or a breakwater, where it is tight or too shallow for the boat's draft at the
  lowest tide, marked orange and red on its line and listed with the least depth, mapped rocks and wrecks close to
  it, and areas where entry is prohibited or restricted, also while you draw. Approximate, for planning, not for navigation.
- **Enough water by the tide:** in tidal waters a planned route says whether there is enough water at the departure you chose and when there is, by
  tide gauges and the wind forecast, and the best departures leave out hours with too little. A forecast, not for navigation.
- **When to leave with the current:** a planned route shows when to leave to have the current with you, and how much time it
  saves or costs, also where only part of the way is tidal. For planning, not for navigation.
- **One box for the departure:** the level, how much of the way you can sail, the water and the current over the next 24 hours, one line each, and the best hour to leave.
- **Tide gauges on the map:** on the dashboard and planned routes, a symbol where there is a tide shows how high the water is and whether it rises
  or falls; a click opens the day's curve with high and low water.
- **Current arrows on the map:** on the dashboard and planned routes, along the Dutch coast and the east coast of the UK, in the German Bight and the Channel, arrows point where the water
  flows, each as full as the current is of that tide's strongest, with its speed; a click opens the day. A forecast, not for navigation.
  The waves button on the map hides tide gauges and arrows, for a clear view of the seamarks.
- **Suggested routes** (switched off by default): pick a start and an end, and Tellwind suggests a way for the boat's draft at the
  lowest tide: off land, rocks, wind farms and prohibited areas, on the right side of cardinal marks, through marked channels.
  One line, or two to choose from. It goes through locks and canals and under bridges the boat fits or that open. A harbour too shallow at the lowest tide is reached at high water, and it says how much tide that needs. **It can be wrong:** only a first draft, to check in every part on a chart and to change, before you sail it.
- **Bridges and locks along a route:** every bridge and lock near a planned route from
  OpenStreetMap, as markers on the route's map and a list in route order, with each bridge's
  clearance checked against the boat's air height (fits, must open with its VHF channel, or too low).
  A fixed bridge that is too low is flagged on the route and in the routes list. The harbours at
  the route's start and end are named too, and the borders it crosses. Every track gets the same list
  of what it passed (once it has ended; under way the harbour it started in), and its start and end pins open the harbour there.
- **Seamarks on every map:** a click on a buoy, beacon, light, notice or other
  navigation mark shows what it is: its kind, shape and colours, topmark, the light as charts write it
  (*Fl(2) G 6s*), clearances, restrictions and notes from OpenStreetMap. Bridges and locks get a
  badge of their own, so they are easy to find. Not for navigation.
- **Trips:** group a holiday or a season into a trip, with all its tracks on one map and the
  totals. Plan the next one from your routes: put them in order, see how far it is, and Tellwind
  follows along: each leg you sail becomes a track of the trip.
- **Statistics:** per year or all years: miles, time under way, days on the water, a map of every
  place you sailed from or to, the countries with their flags, records (top speed, strongest
  wind and gust, longest sail) and the distance month by month; on its own tab the boat's polar
  diagram, made from all your sailing.
- **Share with a link:** family and friends follow a trip or a single track on a public page, with
  no account. While you are under way they see the boat move, with wind and speed, and how much
  of each track was sailed. Links can expire, and visitors never see battery values or anything
  outside the shared time.
- **Notifications:** on your phone or computer when the boat leaves or arrives, enters another
  country, goes offline or comes back, a battery runs low, or the forecast brings strong gusts or
  thunderstorms. Sailing to a destination, also what to expect when leaving, and when the forecast
  on the way gets worse. Visitors of a share link can get told when the boat leaves, arrives and enters
  another country. The server can also send to ntfy, or
  through an Apprise API to Telegram, e-mail and many more.
- **Crew:** invite your crew with a link. They get their own login and see and use the boat like
  you do; the boat's API key, imports and the crew stay yours.
- **Import and export:** bring in older tracks from Traccar, Dawarich or any GPX, KML, GeoJSON or
  CSV file. Export a few tracks or all of them as GPX for OpenCPN or Navionics, as CSV, or as a
  readable logbook.
- **Works offline on board:** the boat keeps recording without a connection and catches up when
  it is back online.
- **For phone and desktop:** light and dark, installable as an app, nautical, standard, sea chart or satellite map, every
  map also full screen.
- **Your units:** knots or km/h, nautical miles or kilometres, metres, feet or fathoms, °C or °F,
  hPa or inHg, wind in kn, m/s or km/h: a ready-made set or your own mix, per user (Settings).
  Visitors of share pages pick theirs in the page's top bar.

<p>
  <img src="docs/screenshots/share-phone-light.png" alt="What family and friends see: a shared day sail, live, on a phone" width="260">
  <img src="docs/screenshots/dashboard-phone-light.png" alt="The dashboard on a phone" width="260">
  <img src="docs/screenshots/instruments-phone-dark.png" alt="Wind instrument and values on a phone, dark" width="260">
</p>

![A trip: all its tracks on one map, with distance, time under way and the tracks](docs/screenshots/trip-desktop-light.png)

<details>
<summary>More screenshots</summary>

![Mooring mode: the boat at its berth, where it lies and since when, the weather there and the forecast](docs/screenshots/mooring-desktop-light.png)

![Under way: the weather at the boat with waves, the forecast, and the forecast wind over the map](docs/screenshots/weather-desktop-light.png)

![Tracks by month, each with a small map and the level of its weather](docs/screenshots/tracks-desktop-light.png)

![Planned routes, each with a small map, its ends and distance](docs/screenshots/routes-desktop-light.png)

![Weather along a planned route: the level, alerts, topic tiles, the wind chart with arrows, and markers along the route](docs/screenshots/route-weather-desktop-light.png)

![Drawing a route on the sea chart: its points on the map, the bridge and the lock on the way in the panel](docs/screenshots/route-draw-desktop-light.png)

![Enough water by the tide: the times to leave under the departure, the best departures, and a tide gauge's curve on the map](docs/screenshots/route-tide-desktop-light.png)

![A track's Weather tab: the level, the topic tiles and the wind chart, the line on the map coloured by level with the wind at markers](docs/screenshots/track-desktop-light.png)

![Statistics of a year: totals, the places on a map, records, countries and the distance per month](docs/screenshots/stats-desktop-light.png)

![The polar diagram tab: boat speed by true wind angle, one line per wind speed](docs/screenshots/polar-desktop-light.png)

![The replay of a track: the boat halfway, the rest of the route dashed, the instruments of that moment](docs/screenshots/replay-desktop-light.png)

![The dashboard in dark mode](docs/screenshots/dashboard-desktop-dark.png)

![Under way in dark mode: the weather ahead to the destination, the way still to sail coloured by level](docs/screenshots/ahead-desktop-dark.png)

![The standard map, for people who don't sail](docs/screenshots/standard-map-desktop-light.png)

</details>

<sub>Simulator data (the Demo Boat sailing round Funen), made with `npm run screenshots`. Maps ©
[OpenStreetMap](https://www.openstreetmap.org/copyright) contributors, [OpenFreeMap](https://openfreemap.org),
[OpenMapTiles](https://openmaptiles.org); seamarks © [OpenSeaMap](https://www.openseamap.org).</sub>

## How it works

```
 Boat                                         Your server
┌───────────────────────────┐  HTTPS, gzip   ┌─────────────────┐   ┌──────────────────────┐
│ Signal K + Tellwind Logger│ ─────────────► │ reverse proxy   │──►│ tellwind-server      │
│ record every 1–5 min,     │                │ (Traefik, Caddy,│   │ PostgreSQL + PostGIS │
│ queued while offline      │                │  nginx …)       │   │ + the web app        │
└───────────────────────────┘                └─────────────────┘   └──────────────────────┘
```

On board, the Signal K plugin **Tellwind Logger**
([`signalk-tellwind`](https://github.com/pbonrad/signalk-tellwind)) reads the boat's data every
second: position, speed, heading, depth, wind, heel and batteries. It sums them up into one record
per interval, 5 minutes by default and one minute under way, with averages, lows and highs, so gusts are kept. It queues
the records on board and uploads them whenever the boat has a connection. This server stores
them, builds the tracks and serves the web app.

**No Signal K on board?** Phones can record instead: the free tracker apps
[Traccar Client](https://www.traccar.org/client/) and [OwnTracks](https://owntracks.org) send
their positions to Tellwind. You get tracks, speed and course (worked out from the positions),
the dashboard, trips, statistics and share links; instrument data such as wind, depth and
batteries needs the plugin. See [Recording with phones](#recording-with-phones).

## What you need

- **On board, one of these:**
  - **Signal K** (recommended): a [Signal K](https://signalk.org) server with the Tellwind
    Logger plugin, version 0.2.0 or later, installed from the Signal K *Appstore*. It records
    everything the boat measures: position, speed, wind, depth, heel, batteries and more.
    No other plugin is needed: from version 0.3.0 it calculates true wind itself when the
    instruments send only the apparent wind. **Settings → Instruments → What the boat sends** lists every
    value that arrives, with its newest reading, and for each missing one what it takes (a log,
    a heading sensor, a newer plugin …).
  - **A phone** with the free app **Traccar Client** or **OwnTracks** (Android and iPhone), for
    boats without Signal K. It records position, speed and course only. Each crew member can
    connect their own phone; switch tracking on aboard only
    ([details](#recording-with-phones)).

  The plugin needs an internet connection only now and then (marina Wi-Fi or a mobile router is
  enough): it keeps its records until they are sent. Phones send over their own mobile data.

  You may already have Signal K on board. These ship the Signal K server, so the plugin installs
  from its Appstore:
  - **Victron GX devices** (e.g. Cerbo GX) with
    [Venus OS Large](https://www.victronenergy.com/live/venus-os:large): switch on Signal K in its
    settings; the admin UI is on port 3000. Victron does not support this, and slower GX models
    can be overloaded.
  - **[OpenPlotter](https://openplotter.readthedocs.io/)** and
    **[Bareboat Necessities OS](https://bareboat-necessities.github.io/my-bareboat/bareboat-os.html)**:
    free boat systems for the Raspberry Pi.
  - **[Hat Labs HALPI2](https://docs.hatlabs.fi/halpi2/)**: a boat computer whose OpenPlotter and
    HaLOS Marine images come with Signal K.
  - Anywhere else, Signal K installs on a Raspberry Pi, Linux, macOS, Windows or in Docker
    ([instructions](https://signalk.org/installation/)).

  Gateways that only speak Signal K (such as Digital Yacht's iKommunicate) can't run plugins.
- **A server that is always on:** a small VPS or a home server running Linux with Docker Compose
  v2.24 or newer (amd64 or arm64). It must be reachable from the internet, so the boat can upload
  and visitors can open share links.
- **A domain with HTTPS,** through a reverse proxy such as Traefik, Caddy or nginx. Examples for
  both are below.
- **Optional:** a free [OpenWeatherMap](https://openweathermap.org/api) API key, for the place
  names of tracks. Weather needs no key: it comes from [Open-Meteo](https://open-meteo.com).

### Privacy

All boat data is stored only on your server. Tellwind asks these outside services for maps, weather, tides and depths:
- **Map tiles** from [OpenFreeMap](https://openfreemap.org),
  [OpenSeaMap](https://www.openseamap.org) and, for the sea chart,
  [Open Waters](https://openwaters.io/charts/seamap/) and [VersaTiles](https://versatiles.org),
  and for the satellite map aerial pictures from [Esri World Imagery](https://www.arcgis.com/home/item.html?id=10df2279f9684e4a9f6a7f08febac2a9):
  the browser loads them directly.
- **Open-Meteo** (weather): the server sends it the boat's positions, for the weather there now,
  the forecast, the weather of past positions and the wind around the map shown. Set
  `WEATHER_SERVICE=off` to switch this off.
- **Open Waters** (tides): the server asks for the tide gauges in and around the whole degree squares the boat, a route or the
  map shown is in (about 110 by 65 km in the Netherlands) and for their predictions, never for a position. With `DEPTHS_ENABLED` it also
  fetches the depth tiles there, to tell a lake from the sea. Set `TIDES_ENABLED=false` to switch this off.
- **Rijkswaterstaat's currents**: when a boat, a route or a place you look at lies on the Dutch coast, the east coast of the UK, in the German Bight or the Channel, the server fetches the forecast
  of the currents there and around the part of the map shown, at most every 6 hours: for the Wadden Sea and the Zeeland delta one file for the whole area from GitHub (15 to 25 MB, prepared by
  [signalk-router-data](https://github.com/marcelrv/signalk-router-data)), elsewhere blocks of 1° by 0.5° from noos.matroos.rws.nl (about 20 MB each). Never for a position. Set
  `CURRENTS_ENABLED=false` to switch this off, the arrows on the map with it.
- **BSH's currents** (Germany's hydrographic office): the same in the western Baltic, the Belts and the southern Kattegat: files for a whole area from ftp.bsh.de by FTP (3 to 40 MB
  a time, at most twice a day). Never for a position. A firewall that blocks FTP leaves Open-Meteo's currents there. The same switch.
  From the Channel Islands to Brest and off the English coast west of 2° W the current comes from an atlas in the image: nothing is fetched but the predictions of Open Waters' gauges at Brest and Cherbourg.
- **OpenWeatherMap** (place names): only if you set a key. The server then sends it the start and
  end positions of tracks.
- **Open Waters Seamap** (bridges and locks along routes and tracks): the server fetches the map tiles
  along each planned route and each finished track once (about 0.4 MB for 50 nm, fetched again after 30 days),
  which shows Open Waters roughly where the boat sails or plans to, not who you are. Set
  `SEAMAP_ENABLED=false` to switch this off. (Borders come from a country map in the image: nothing is
  asked for them.)
- **Rijkswaterstaat** (vaarweginformatie.nl, the official Dutch register of bridges and locks): when a route or track lies in the
  Netherlands, the server fetches the whole list with the opening times and VHF channels once a week (about 7 MB) and what is out of service once an hour (about 0.3 MB). It asks
  for the whole country, never for where the boat is. Set `REGISTERS_ENABLED=false` to switch this off.
- **HELCOM** (maps.helcom.fi, the Baltic Marine Environment Protection Commission; *IMO ships routeing guide*, for non-commercial use only): once a planned route
  lies in the Baltic, the server fetches the whole list of ships' routes there (about 0.1 MB, twice a year), never for a position. It tells what the lanes are, not for navigation. Set
  `SHIP_ROUTES_ENABLED=false` to switch this off: lanes there are then *Traffic lanes*.
- **Rijkswaterstaat's soundings** (rijkswaterstaatdata.nl, open data): for planned and suggested routes in Dutch waters the server reads the
  parts of the public depth files around them (some 100 KB a tile of 6 nm, again after 30 days), which shows roughly where a route
  lies. Set `SOUNDINGS_ENABLED=false` to switch this off.
- **Open Waters Seascape** (depths along planned routes): the server fetches the depth tiles along each planned route,
  also while it is drawn (about 13 KB a tile of 6 nm, and 28 KB for 1.5 nm where a second look is needed; fetched again after 180 days). Set `DEPTHS_ENABLED=false` to switch this off.
  With `ROUTING_ENABLED=true` it also fetches the depth and sea chart tiles of the whole area between two places when you ask
  for a suggested route there, and ahead of that, in the background: up to about 50 nm around the home harbour (the detailed sea chart 20 nm) and around planned routes. That is about 3500 tiles, 10 to 35 MB in the database,
  the first time, the sea chart's again after 30 days, and it shows Open Waters (in Dutch waters Rijkswaterstaat too) roughly where the home harbour is, not who you are.
- **An AI assistant**, only if you [connect one](https://github.com/pbonrad/tellwind-server#ask-an-ai-about-the-boat): your server sends nothing by itself; the assistant asks it, and what it
  reads (status, tracks with places and descriptions, no coordinates) goes to its provider.

*Navily* in the map's pop-ups is a plain link: only when you tap it does your browser open navily.com, with the position of that harbour, anchorage or point in the address.

Nothing else is contacted, and the app has no tracking or analytics.

## Installation

Five steps. The plugin sends its API key with every request, so serve Tellwind over HTTPS only,
never plain HTTP on the internet.

### 1. Configure

```sh
git clone https://github.com/pbonrad/tellwind-server.git tellwind
cd tellwind
cp .env.example .env
```

In `.env`, set:
- `POSTGRES_PASSWORD`: URL-safe characters only, for example the output of `openssl rand -hex 24`.
- `SETUP_CODE`: anything with at least 8 characters, e.g. `blue-haven-2026`. You enter it once,
  when you create your account in the web app (step 3), so nobody else can claim a fresh server
  before you do. It only works while there is no account. Leave it empty and the server makes one
  up and writes it to its log.

### 2. Start

The server always speaks plain HTTP; HTTPS comes from a reverse proxy in front of it. Pick one
of the two ways below.

**With Traefik** (v2 or v3, Docker provider). In `.env`, set:
- `TELLWIND_DOMAIN`, e.g. `tellwind.example.com`.
- `TRAEFIK_NETWORK`: the external Docker network Traefik is attached to (default `traefik`).
- `TRAEFIK_ENTRYPOINT`: your HTTPS entrypoint (default `websecure`).
- `TRAEFIK_CERTRESOLVER`: your certificate resolver (default `letsencrypt`).

Then start the stack:

```sh
docker compose -f docker-compose.yml -f docker-compose.traefik.yml up -d
```

**With another reverse proxy** (Caddy, nginx, …):

```sh
docker compose up -d
```

The server then listens on `127.0.0.1:3000`; change this with `TELLWIND_BIND` / `TELLWIND_PORT`.
Point your proxy at that address and set `TRUST_PROXY=1` in `.env` (the number of proxies in front of
Tellwind: `2` with a CDN such as Cloudflare in front of your proxy). Allow request bodies of
at least 2 MB, and don't buffer responses, so the live dashboard updates come through.
- **nginx:** set `proxy_buffering off` (the server also sends `X-Accel-Buffering: no`) and raise
  `client_max_body_size`, which defaults to 1 MB.
- **Smaller body limits:** the plugin still works, because it halves its batches when it gets a
  413, but catching up after time offline takes longer.

```
# Caddyfile
tellwind.example.com {
    reverse_proxy 127.0.0.1:3000
}
```

The database applies its migrations automatically when the server starts. Check that the
server is up:

```sh
curl https://tellwind.example.com/healthz     # {"status":"ok"}
curl https://tellwind.example.com/readyz      # {"status":"ok"} when the database is reachable
```

**Behind Authelia (or another login proxy).** Tellwind has its own login, so a login proxy in
front is optional. If you use one, let these paths through without its login. Tellwind protects
them itself: share links with their random token, uploads with the boat's, phones' and routes keys,
the widget and AI assistants with their own.
- **Share links:** `/share/…`, `/api/v1/shared/…`, `/assets/…` and the icons (`/favicon.svg`,
  `/manifest.webmanifest`, `/apple-touch-icon.png`, `/icon-*.png`); for visitors' notifications
  also `/sw.js` and `/api/v1/push/key`.
- **Uploads:** `/api/v1/ingest`, `/api/v1/vessel` and `/api/v1/boat/…` (the plugin), `/api/v1/traccar` (its key is in
  the query string) and `/api/v1/owntracks` (phones), `/api/v1/route-upload` (routes sent from
  other apps; the rule matches the query string too). The plugin, the phone apps and a Shortcut can't
  log in to a proxy, and the plugin stops uploading after a 401 until it is set up again.
- **Widget and Apple Watch:** `/api/v1/boat-status` (the rule matches the query string too).
- **AI assistants:** `/api/v1/mcp`.

With Authelia, put these rules in `access_control` **above** the rule that protects the domain
(the first match wins):

```yaml
access_control:
  rules:
    - domain: 'tellwind.example.com'
      policy: bypass
      resources:
        - '^/share/.*$'
        - '^/api/v1/shared/.*$'
        - '^/assets/.*$'
        - '^/(favicon\.svg|manifest\.webmanifest|apple-touch-icon\.png|icon-[a-z0-9-]+\.png)$'
        - '^/sw\.js$'
        - '^/api/v1/push/key$'
        - '^/api/v1/ingest$'
        - '^/api/v1/boat/.*$'
        - '^/api/v1/vessel$'
        - '^/api/v1/traccar([/?].*)?$'
        - '^/api/v1/owntracks$'
        - '^/api/v1/route-upload([?].*)?$'
        - '^/api/v1/boat-status([?].*)?$'
        - '^/api/v1/mcp$'
    - domain: 'tellwind.example.com'
      policy: one_factor   # or two_factor
```

Crew then need an account with the proxy as well as their Tellwind login. Check it in a private
window: a share link should open without a login.

### 3. Create your account

Open your server's address (e.g. `https://tellwind.example.com/`). On the first visit the web app
asks you to create your account: enter the `SETUP_CODE` from `.env`, a username and a password
(at least 10 characters, stored only as a hash). You are logged in right away. The web app is part
of the image and served by the same server, so there is nothing else to install.

Without a `SETUP_CODE` in `.env`, the code is in the server's log:

```sh
docker compose logs app | grep -i "setup code"
```

(Portainer, Unraid, Synology: the log of the app container.) The setup page only works until the
first account exists.

You change your own password in the web app: *Settings → Account → Change password*. It needs the current password
and logs out your other devices. Crew joins through an invite link from *Crew* in the menu under your name (see
*Using Tellwind*). To add an account without an invite, or to reset a forgotten password, use the
CLI:

```sh
docker compose exec app node server/dist/cli.js user set-password <username>
```

It asks for the password twice. Setting a password this way logs out every session of that user.

### 4. Set up your boat

Right after creating your account, the web app asks for your boat's name; nothing else opens
until the boat is set up. Then, in the *Connections* tab of *Settings* that opens, click **Generate API key**. The key is shown
**once**: copy it. Only a hash is stored, so it can't be shown again; if you lose it, generate a
new one, which replaces the old key at once (the boat can't upload until the plugin has the new
key). *Settings* stays in the menu under your user name: rename the boat, see when it was last
online, or replace the key at any time.

The key identifies the boat. Its first upload links the boat to the plugin's Signal K server (its
self id, shown on the settings page); a key used on another Signal K server afterwards is refused.

### 5. Configure the plugin

If the plugin is not installed yet: in the Signal K admin UI open *Appstore → Available*, search for
*Tellwind*, install **Tellwind Logger** and restart the Signal K server. *Settings → Connections* in Tellwind
lists these steps too, until the first data arrives. Then open *Server → Plugin Config → Tellwind Logger* and set:
- **Server URL** to `https://tellwind.example.com`.
- **API key** to the key from step 4.

The plugin's status line shows when it last uploaded. On the server you can follow the uploads:

```sh
docker compose logs -f app | grep '"msg":"ingest"'
```

### Routes and course on the instruments

With Tellwind Logger 0.5.0 or newer, the plugin keeps the routes in Tellwind and in Signal K the
same, and can start a course on board. The connection always goes out from the boat, so no port has
to be open there.

**Routes** (plugin setting *Share routes with Signal K*, on):
- Your planned routes appear in Signal K's apps such as Freeboard-SK, and routes made there appear
  in Tellwind.
- A route changed in Tellwind changes in Signal K too, except while the instruments follow it: they keep the old line until the
  course is stopped. Routes made in Freeboard-SK are changed there; Tellwind can save a change of one as a new route.
- Deleting a route on either side deletes it on the other. Tellwind asks first. While the boat is
  offline, changes wait until it is back.
- A route you start on board becomes the destination in Tellwind.

**Course** (plugin setting *Let Tellwind start a course on the instruments*, **off** until you
switch it on, on the boat):
- **On leaving:** with a destination set, its course starts by itself once the boat is under way,
  unless a course is active.
- **At any other time:** *Send to instruments*, on the dashboard at the top of the *Instruments* tab and on the
  route's page. *Stop* ends it.
- **At a waypoint:** select the next one on board, or switch on *Move on to the next waypoint automatically* in the
  plugin's settings (off by default). The course then moves on when the boat reaches the waypoint, passes it, or misses it.
  **With the pilot in Track mode the boat may turn then.** Newer Signal K servers (after 2.38) move on by themselves.
- **Pilot's mode:** while Signal K on the boat does not know it, no course is started, and the dashboard
  says so. Without an autopilot, allow it in the plugin's settings.
- A request the boat does not get within 2 minutes is dropped, so nothing starts hours later.

**What Tellwind never does:** it never switches a pilot on, never replaces or stops a course set on
the plotter, and neither starts nor stops a course while the pilot is in Track mode. But a pilot that
somebody on board then sets to Track follows this course. Planned routes are not for navigation:
check the route on the chart first, and keep someone at the helm.

**Read [Tellwind and your autopilot](docs/autopilot.md) before you use Track mode.** It explains what happens in
each pilot mode, at waypoints and when something fails, and how to try it out safely.

**To the plotter (NMEA 2000):**
1. The gateway must be able to write to the network, and Signal K's connection to it must allow it.
2. Install `signalk-to-nmea2000` from the Signal K Appstore and switch on its course messages
   (129283, 129284, 129285), and for Raymarine the route messages (130848, 130918).
3. Try it in the harbour first, with the pilot in standby.

A Raymarine Axiom is reported to navigate to such a course without saving the route, so your route
list does not appear on the plotter. Routes stored on the plotter can't be read either: Tellwind
only shows that it follows its own course and the next waypoint.

### Recording with phones

A boat records either with the Signal K plugin or with phones, not both. To use phones, the owner
chooses **Phones** under *Records with* in *Settings → Connections*. Then everyone on board (owner and crew)
connects their own phone in the *Phones* card there: give it a name, pick the app, and copy the
two values it shows (the key is shown once) into the app. Quicker, with a QR code (drawn in your
browser; the key never goes to an outside service):
- **Traccar Client:** scan the code in the app. It sets the key, the server URL, high accuracy and
  a position every minute.
- **OwnTracks:** scan the code with the phone's camera, or open the settings page on the phone
  itself and tap *Open in OwnTracks*. The app shows the settings (HTTP mode, URL, the key as
  password, monitoring *Move*) and imports them when you agree. On an iPhone, first switch on
  *Allow external configuration* in OwnTracks' settings (off by default).

| | Traccar Client | OwnTracks (mode HTTP) |
|---|---|---|
| Server URL | `https://tellwind.example.com/api/v1/traccar` | URL `https://tellwind.example.com/api/v1/owntracks` |
| Key | *Device identifier* | *Password* (any username) |
| On board | tracking on, frequency 30–60 s, high accuracy | monitoring mode *Move* |
| Ashore | tracking off | *Quiet* |

Good to know:
- **Switch tracking on when you go aboard and off when you go ashore.** Positions faster than a
  boat (`MAX_SPEED_KN`, from car or train) are left out, but a walk along the harbour would still
  become a track.
- Speed and course come from the positions; what the apps report is not used. The server keeps
  at most one position every 10 seconds per phone.
- Each phone has its own key. Its user or the owner can disconnect it; it also stops working when
  its user leaves the crew or is deactivated. The positions it sent stay.
- Several phones on board at once are fine; their positions build the same tracks.
- Traccar Client older versions put the key in the URL; Tellwind masks it in its logs.

## Using Tellwind

- **Dashboard:** what the boat does (*Sailing*, *Motoring*, *Waiting* at a lock or bridge, *Moored*, or *Under way* while it is
  offline and was moving), whether it is *Online* or *Offline* and when it was last seen, and a map with the current or last track and the boat pointing where it heads.
  - **Map:** it shows the whole track first. Zooming keeps the boat in the centre (*Follow boat*),
    dragging lets you look around, and *Show all* brings the whole track back.
    On phones one finger scrolls the page and two fingers move the map; in full screen one finger
    moves it. The maps on the Imports page work the same on a computer: ⌘ or Ctrl with the wheel zooms.
  - **Map styles:** *Nautical* has buoys, lights and fairways on a colourful map, like openseamap.org; *Standard* is a regular road map
    for people who don't sail; *Sea chart* (Open Waters Seamap) adds depths and soundings, not
    for navigation; *Satellite* shows aerial pictures (Esri World Imagery) with place names and seamarks
    on top. The pictures may be years old. Your choice is remembered.
  - **Next to the map:** the track so far in a line, with how long and how far; *Current track* (or *Last track*)
    opens its page. Below it the destination with its ETA and level, then the tabs:
    - *Instruments:* first the course on the boat's instruments, if there is one or you can send one (see
      [Routes and course on the instruments](#routes-and-course-on-the-instruments)); the wind instrument, with the apparent (orange, *A*) and true wind angle (blue, *T*) as
      arrows on its rim and the apparent wind speed in the middle; in its corners the speed
      through the water (else over ground) and depth above, true wind speed and heading below;
      then the batteries. A boat without a wind sensor shows the forecast's
      wind there instead, labelled *Forecast*. Depth is the depth below surface, else below the
      transducer, else below the keel, whichever the depth instrument reports; hover over
      *Depth* to see which.
    - *Boat:* speed and heel over the track so far (pointing at the chart shows the boat on the map where it was then,
      and pointing at the track shows the moment in the chart), then how much was sailed and motored. To correct a
      place name or write a description, open the track's page with *Current track*.
    - *Passage:* the way to the destination and the track so far, with a switch:
      - *So far* is where and when the track started, and the weather it has had.
      - *On the way* lists the bridges, locks and borders still ahead, with the distance to go and about when you get
        there, at the present speed and with the time the locks and opening bridges before it take. The nearest fixed bridge lower than the boat's air height is also announced above the
        tabs, with its name, distance and clearance. Not for navigation.
      - *Ahead*, open first, reads like a planned route's weather (level, alerts, a tile and chart per topic, the way on
        the map coloured by level), from the boat's last position at its own speed, or at your planning speed while
        it makes less than 1 kn. It needs a destination and a boat that is online. The level also stands beside the
        ETA on every tab; tap it to come here.
    - *Weather:* the weather at the boat's position now, then the forecast (as in mooring mode, below), then
      air (pressure, humidity, visibility), sea (water temperature, swell, current) and tide (at sea: sea level
      against mean sea level, rising or falling, and the next high and low water where the tide is at least
      30 cm) folded away under a line naming them. When the weather service doesn't answer, *Try again*
      asks once more.
  - **Mooring mode:** while the boat lies still (moored, also when it went offline after
    stopping), the dashboard shows no track. The map shows the boat close up, and next to it
    are the place where it lies, when it arrived there (when its last track ended there) and
    *Last track*. Below are the tabs in the same order as under way, *Instruments* (the course, the wind
    instrument and the batteries; while the boat is offline with the time of their last values) and
    *Weather* (open first while moored): the weather there now with sunrise and sunset, the chance of rain in
    the next 3 hours, the forecast, and below it air, sea and tide, with an arrow for the air pressure's trend
    over 3 hours (from the boat's recorded weather while it is online, else from the forecast; steady, slowly,
    plain or quickly rising or falling, as in shipping forecasts). The forecast's symbols switch between
    *Temperature*, *Rain*, *Wind* and, at sea, *Waves* (your choice is remembered): the next 24 hours in 3-hour
    steps, then today (the whole day, its past dimmed) and a row per day, drawn small on one scale for the whole week: temperatures as a bar, rain in
    3-hour columns, wind with its gusts and waves as curves, with the direction of the strongest. Tap an hour
    or a day for the charts of all of them in the same place. This weather is fetched from
    Open-Meteo when the page opens and every 15 minutes while it is open; it is not stored.
    With a next destination there is a *Passage* tab between them: how demanding leaving now would be, the best
    window, *Plan departure* to the route's page (its best departures unfolded, the suggested one chosen), and the bridges, locks and borders on the way; the map then shows the
    whole way. The level of leaving now also stands beside the next destination on every tab,
    and so does *Too little water* where the tide leaves too little for the boat's draft; the tab says when to leave for enough, and from when the current is with you.
    A boat that went offline while under way keeps its track on the dashboard.
  - **Wind on the map:** the wind button on the dashboard's map (owner and crew, not on share
    pages) turns it on and off. It draws the forecast wind around the shown area as moving
    streaks, coloured by strength, with a slider for the next 48 hours. With reduced motion set on
    the device it draws arrows instead. A planned route's map has the same button: there the slider
    reaches as far as the route forecast (7 days), and the wind shows the departure hour or the
    moment you point at on the route, its charts or its table.
  - **Weather at a point:** a click or tap on the dashboard's map (and on a planned route's map)
    marks the point with a ring and shows the weather there now: sky and temperature, then wind
    (with gusts), waves (with their period) and the chance of rain in the next 3 hours, and on the
    dashboard the distance and bearing from the boat. *Forecast* opens the whole weather
    card with the forecast, as for the boat. The owner can also make the point the home harbour. On a phone the summary sits along the map's
    bottom. A double-click still zooms; × or Escape closes it. Owner and crew only, never on share
    pages.
  - **Mark as moored:** when the boat counts as under way but lies still (detection missed the
    stop, e.g. it went offline right on arrival), *Mark as moored* (the anchor next to the status)
    ends the track where the boat stopped. Until the boat leaves that spot (300 m), it counts as moored, and
    moving about there (swinging at anchor) starts no track. *Under way again* takes the mark
    back; the track then continues as the data says.
- **Tracks:** all tracks by month, each with a small map, its route, distance, duration and wind,
  and the level its weather had (from 1, easy, to 5, dangerous, as on its *Weather* tab) with its **Sail index**
  beside it, as for a planned route: the share of the way that was neither upwind nor with too little wind (under
  7 kn). On a track, upwind means against the course made good over 2 nm either side, so a beat sailed by tacking
  counts as one; it measures the wind only, whether the engine ran or not. Days are easy to compare this way;
  trip pages, share pages and a route's sailings show both too.
  The search field finds every track that started or ended at a place, e.g. "Marstal"; the year
  and month filters next to it narrow the list and the search (*Show all* resets both). Flags
  show the countries a track started and ended in.
  *Select* merges consecutive tracks or exports several at once. A track's page has the map,
  the same overview as the dashboard (without the wind, which the *Weather* tab has), start and end
  (correct a wrong place name there), its description and two tabs, the one used last open:
  - *Boat:* tiles for speed (average and top over ground, average through the water) and heel
    (average under way, the most either side); the chosen one shows its chart and its values on
    markers along the line, every 2 hours sailed.
  - *Weather:* the passage's weather like a planned route's: the level and the Sail index, the alerts, tiles for wind,
    temperature, rain, waves, current and tide, the chosen one's chart and markers at the same
    places, and the line on the map coloured by level. The wind is what the boat measured, where it
    measured one (the chart also shows Open-Meteo's as a faint *Forecast* line); everything else
    comes from Open-Meteo.
  On both tabs pointing at a chart or the line on the map shows that moment everywhere (where a
  track passes a place twice, the pass nearer the moment already shown). Export and delete sit at the
  bottom; the arrows next to its
  name open the track before or after it. **Replay** (▷) plays a finished track like the live dashboard: the
  boat moves along its route and the instruments show what they showed then, at 10× to 3000×
  real time, with a timeline to jump to any moment. *Download video* makes an MP4 of it to share
  (16:9 Full HD, the whole track on the map, 15 seconds to 10 minutes long). The dashed route
  still to come and the info box (route, time, speed, wind) can each be switched off. It is made
  in your browser, nothing is uploaded; keep the page open until it is done.
- **Routes:** the routes you planned, newest first, each with a small map, start and end with
  flags, distance and the app that made it. Like a track, a route is named by its ends (no name
  of its own); the search finds a place, and *Near the boat* shows only the routes the boat can take from where it is (those passing within 5 nm, like the destination picker). *Import* reads GPX (routes or tracks; times are not needed), KML/KMZ, GeoJSON and CSV
  with latitude and longitude, and shows a preview before anything is saved: each route's start,
  end and distance, and which are already there. Sending the same route again from Navionics
  updates it instead of adding it twice. The ends are named after the places there (correct them
  with the pencil, like a track's). *Save as route* on a finished track's page (it asks first and names the routes you already have between the two places) turns a sailed
  track into a route, e.g. to sail it again. A route's page lists every track that went from one
  of its ends to the other, either way and whatever the course between, also tracks from before
  you added the route, and under their count how long the route takes (from two sailings on the
  median, with the shortest and longest; sailings much shorter than the route or more than twice
  as long are listed but don't count). The download button at the bottom saves the route as GPX for a
  plotter or another app; *Export* on the Routes page puts every route in one GPX file, which another Tellwind imports
  (at most 100 routes at a time; place names you corrected are not taken along). On the dashboard the destination's name opens its route. See
  also [Send routes from Navionics](#send-routes-from-navionics-ipad-iphone).
- **Creating a route:** *Create* on the Routes page, or the pencil among the buttons on a route's page to change
  its line. The arrow beside it starts a new route where this one ends, for the next leg (with the direction turned
  round, where it starts). With suggested routes switched on (`ROUTING_ENABLED`) you first choose *Manual* or *Automatic*: automatic
  takes a start and an end and suggests the way between them ([Suggested routes](#suggested-routes)). Tap the map to add points, drag a point to move it, drag or tap the dot between two points
  to add one there, tap a point to select it and delete it with the bin beside it. With a keyboard, Tab
  leads to a list of the points: Enter selects one, the arrow keys move it, Delete removes it. The map opens as the Sea chart, for its
  depths and seamarks; another map chosen here is remembered for drawing only.
  Bridges, locks and borders along the line and the harbours at its ends (within 300 m) are listed while you draw, the first three also marked on the map, a second after each change; a fixed
  bridge lower than the boat's air height stands out in red. If they could not be checked, the page says so.
  The first and last point catch on your home harbour and the ends of your other routes (the rings), so that the legs of a
  trip join. On phones and tablets the map fills the
  screen. *Save* changes the route wherever it is used: in trips, as the destination, in Signal K. *Save as new route*
  keeps the old one too. A changed route is no longer updated by a newer file from Navionics: importing it adds
  another route. What is too shallow or tight, on land, over a breakwater, close to a rock or in a prohibited area is
  marked while you draw (see *Depths and rocks on the way* below). For planning, not for navigation: check the route on a chart.
- <a id="suggested-routes"></a>**Suggested routes** (only with `ROUTING_ENABLED=true`, and with the boat's draft in Settings → Boat → details): *Create* → *Automatic*,
  then tap the start and the end (another tap moves the end; after points set by hand, their first and last count). The first time in an area takes up to half a minute, while depths and marks are fetched; then a few seconds.
  Around the home harbour and your planned routes the server fetches them ahead, within a few minutes after you set the harbour or save the route, so set it first. A long passage, up to about
  400 nm, is worked out in parts and joined to one route: that takes a minute or more, the first time in an area a few.
  While it works, a small boat over the map shows how far it is, with the step in words ("Crossing the English Channel…"), the time so far and *Stop*, and a rough way is on the map after a few seconds,
  pale and dashed: it gets more exact while it is worked out, may still cut a corner of land or lead elsewhere, and cannot be saved. The finished line
  goes into the drawing, to change, save or undo. **Do not trust it unseen:** it may miss buoys or take the wrong side of one, and bridges may be missing on the map. Check every part on a chart. Where it falls dry at the lowest tide it says so; a shorter way, where one saves 3 nm and a fifth, is grey on the map, a click takes it.
  *Calculate again* on a route's page, or beside Undo and Redo while changing it, suggests a new line between its start and end; the old one stays until you save.
  - **Another start or end:** drag it to its new place. The part beside it is worked out again by itself, further back the further you moved it; the rest of the line, points to pass and points set by hand stay. Undo takes the new part back.
  - **Another way:** drag the line to where you want to pass. That moves only this point, and nothing is calculated. Then tap the ring beside it,
    *Route through here*: the way up to the next fixed point on each side (the start, the end or another such point) is worked out again. Points you
    moved or added by hand stay, and the new way goes through them; delete one with the bin if it is in the way. *Calculate again* does without them, and so does the ring once the route was saved and opened again. The point is now fixed and drawn as a ring; moved again, the ring is paler until you tap *Route through here* once more. It is saved with the route, and *Calculate again* goes through it. A route can have up to 25.
    One on land or in too shallow water moves to the nearest water that fits.
  - A start or end in a harbour too shallow for the boat at the lowest tide: the way there is worked out for high water. Within 5 nm of it the line
    no longer goes round water that is only a little too shallow, but still avoids flats that fall dry where it can. It says how much tide
    the way needs; once saved the Weather tab shows when there is enough, which may be on few days or never.
  - Near the start and the end it leads past red and white safe water buoys, which often mark the entrance of a channel, where that is hardly longer. It does
    not weave out through a row of buoys of one colour and back, into the ships' channel, where it can stay on one side. It goes round a longer row that marks off a shoal, such as the Vrouwezand off Stavoren, where that is at most a tenth longer.
  - It keeps off land, breakwaters, water shallower than the draft at the lowest tide, areas with entry prohibited, rocks (100 m where it can) and wind farms, and passes
    cardinal marks on their named side, and goes round a shoal with such marks around it unless that is far. Between a channel's red and green marks it may go where a coarse survey shows too little water;
    in a wide buoyed fairway, such as the Texelstroom or the Elbe, it stays inside the buoys. It also uses fairways marked on the map as an area, and stays in one where that is hardly longer. In a fairway it keeps to the middle, with as few turns as it can: there and back it is the same line, so it does **not** tell you which side to keep to. That is up to you on the water, above all where ships go. It goes round swimming areas and marine farms where there is another way. It takes no short cut through an unmarked gully behind a bank beside one, unless the way round is far.
  - Out of an inlet to the open sea, or in, as between Vlieland and Terschelling, it follows the buoyed channel past the bar for up to 5 nm more. It goes out past the last buoys rather than between two of them before, and does not offer the short cut over the bar as the shortest way either. Where the buoyed way is longer than that, or only has buoys on one side, the route may still lead over the bar. Banks there move and seas break on them: a route can't tell you whether an inlet is safe in the wind and swell of the day.
  - Beside some Dutch fairways, as in Amsterdam, a row of red-white or green-white buoys marks a lane for pleasure craft. The route
    stays inside such a row, keeps clear of its buoys and does not leave it for a short cut. It also goes round such a row that stands by itself round an area, as off Trintelhaven. Many of these buoys are only out from April to September; the route keeps to them all year.
  - It goes round traffic separation schemes where that is at most a tenth and 3 nm longer, with a mile to spare where there is room; otherwise it crosses the lanes at about a right angle, and it never follows one.
    The rule is about the boat's heading: across a tide, steer at right angles to the traffic, even if the boat then leaves the line. Only schemes on the map count.
  - Where there is no way deep enough it shows the one with the least shallow water, in red; only where there is no other way at all does it cross an area with entry prohibited, and it says so. An end in a shallow place or a small harbour basin moves to the nearest water that fits, and the page says so.
  - It goes through locks, along canals and under bridges, for the boat's air height (Settings → Boat → details; without it bridges are not checked): never
    under a fixed bridge that is too low, round one of unknown height where that is not far, and through the span that opens. The page counts the locks and the
    bridges to open. Open water comes first: a lock counts like 2 nm more, a bridge that opens like half a mile. Where official data tells a
    lock's chambers apart, it takes the one for small vessels (IJmuiden, Oranjesluizen), and it never goes past "no entry" buoys. Canals narrower than the boat's beam and 6 m are
    left out, and boats over 4 m high keep out of canals under 20 m wide where they can, because **many town bridges are missing on the map**.
    If a low bridge is why there is no way, the page names it, and also where it makes the way at least 3 nm and a fifth longer.
  - Each suggestion says about how long it takes: at your planning speed, with 20 minutes for a lock and 10 for a bridge to open, without the current.
  - Is a bridge or lock on the way out of service (official data, so far the Netherlands)? Then you get both where the difference is large: the *Way round* and
    the *Short way*, with what is out of service and until when. The way round comes first, unless the bridge works again before you would get there. Is there no way round, or is that out of service somewhere too, you get the short way alone, and it says so.
  - It does **not** know tides and streams, the weather, opening hours, bridges, canals and traffic separation schemes missing on the map, and goes at most about 100 nm.
    Depths and marks may be wrong, missing or out of date. A first draft for planning, not for navigation: check every line on a chart.
- **Weather along the route** (a route's page, owner and crew; never on share pages): the page has
  three tabs under the route's name, ends and distance, *Weather* (open first), *On the way* and *History*. Choose the direction
  (⇅ beside the two harbours sails the other way) and the departure (now, any time within the 7-day forecast, or an hour earlier or later with the
  arrows; past the forecast the page says how far it reaches). The passage shows when the boat leaves and arrives at the boat's planning speed, which the
  owner sets in Settings → Boat (the boat's average under way is shown there as a hint; 5 kn until
  set). Tellwind works out when the boat passes points every mile or more along the route (at most
  50) and takes the forecast for that hour there. The planning speed is your speed through the water: the forecast current is
  added to it, a lock (with the bridges at it) counts 20 minutes and a bridge that has to open for your air height 10. A line
  under the arrival says what each of them does (*Current saves 12 min, 1 lock takes 20 min*; the current in the box above where the departure matters for it). In the Netherlands the official opening times count too: a wait of up to
  two hours is in the arrival time. Is a bridge or lock closed for longer when you get there, the page says until when
  (*Closed on the way until Tue 06:00*) instead of an arrival. All of it is rough: queues are not in it, and wind and boat speed can shift an arrival by half an hour. Where the current is as strong as
  the boat, an alert says so.
  - **Best departures:** a button above the passage opens up to three suggested windows and a strip with every
    hour of the forecast as a departure, coloured by its level, a row per day. Easy and Light passages come first (they
    count the same), then Sustained and harder ones; the level itself says how demanding the passage is and doesn't
    change. A suggestion that leaves in the dark, before sunrise or after sunset says so. Departures that would find a bridge or lock closed for more than two hours come last and say so. Each hour also gets a **Sail index**: the share of the way that is neither upwind (a beat) nor with too
    little wind (under 7 kn), each stretch counted once. It is 100 % when neither comes up and 0 % when the whole way is
    one or the other, so 10 nm becalmed on a 100 nm passage is 90 %. A beat can be sailed, only slower; the hover card
    and the alerts list the miles behind the number. Within the levels, the higher Sail index comes first, in steps of
    10 %, then no wind against tide or short chop, then the earlier hour. Daylight only counts through two filters,
    remembered per route in the browser, which suggest only departures that leave or arrive between sunrise and
    sunset: *Depart in daylight* (off by default) and *Arrive in daylight* (on); the others are dimmed in the strip.
    Where the water depends on the departure a third one, *With enough water* (on), leaves out hours with too little or just enough,
    and a blue bar under each day shows when there is enough (light blue: just enough). Where no departure of the week has enough, it suggests those with just enough,
    or else those with the most water (hatched), and says how much there is.
    Where the current makes a difference there is *With the current* (on) too: only departures that take at most about 15 minutes longer than the fastest one of that
    tide. The order stays the same: quicker is not better. If none of those passes the other filters, departures without it are suggested, and it says so.
    Hours whose passage the forecast doesn't reach to the end are hatched and never suggested. A minus marks an hour
    with a Sail index under 50 %, the colour staying the level; on a computer, the pointer over an hour shows its
    arrival, level, Sail index and why. The suggestions and the passage card show the Sail index beside the level, as
    important as it, as a wind icon with the percentage; the miles behind it show on hover (the alerts list them too). A tap on a window or an hour makes
    it the departure.
  - **The box under the departure** shows the next 24 hours as departures (for a later one the 24 hours after them, and so on), a line each for the
    level, the Sail index, the water and the current, with what it is at your departure at the end of each: *Light, 80 %, Enough, −22 min*. One mark through
    all of them is your departure; a tap anywhere on the lines leaves then. With the mouse, a card shows what an hour is like: arrival, level, Sail index, water and current; a click leaves at that hour. Amber or red is what speaks against it. Water and current are only there where the
    departure matters for them, so on a lake the box has two lines.
    Where the current is only Open-Meteo's, what it does is *about*: *about −22 min*. On open coasts that is good enough to choose a departure; in river mouths and narrow channels it can be hours off.
    *Best 10:00* leaves at the best of these hours, ranked and filtered as the best departures below: by level, then the Sail index, with enough water, with the
    current and arriving in daylight, as your filters say. It is not always the fastest. Where no hour passes the filters there is none.
  - **Enough water** is half a metre more than the boat's draft, plus how far the depths may be off (dark blue); *Just enough* is at least the draft (light blue), else it is
    *Too little*; with either a tap on the word opens the shallowest place on the map and under *On the way*, with the depth. The line shows when to leave, not when the boat is
    at the shallow place. It looks a week ahead, every quarter of an hour, at the boat's planning speed: the depth at the
    lowest tide plus the tide of the gauges nearby (up to 20 km) and what the wind adds or takes. It needs the draft, and does not know waiting times at locks.
    With too little water all week it shows when there is the most, hatched: surveys can be wrong, and you may know the place better.
    Lakes and seas without a tide have no part in the times: a place too shallow there is named above the lines, whenever the boat leaves.
    Without a gauge nearby it only says what is too shallow at the lowest tide. Surveys can be old and banks
    move: a forecast for planning, not for navigation.
  - **The current** is there where it makes 20 minutes or more between a good and a bad departure: what it saves (*−22 min*) or costs (*+35 min*) on
    your passage compared with none, and the good times to leave in violet, at most about 15 minutes longer than the fastest of that tide.
    Only the tidal part of a route counts: from Lelystad to Texel the box also says when to be at the Stevinsluis, whatever your speed on the lake. In the Wadden Sea,
    the Zeeland delta and along the German coast it looks a week ahead, elsewhere two days on Rijkswaterstaat's currents, three on BSH's in the western Baltic, a week from the Channel Islands to Brest; where only the ocean model is left it says nothing.
  - **Tide gauges** on the map (also on the dashboard, there for now): the bar is as full as the water stands between the lowest and the highest tide at the
    chosen departure, the arrow says whether it rises or falls. Zoom in where they are missing. A click shows the height, the next high or low water and
    the day's curve; point at the curve to read it, the arrows go to another day. Heights are above the lowest tide, so add them to the
    depths *On the way* gives for the lowest tide; a tide table may differ by a few tenths of a metre. With the wind's part as far as its forecast reaches (about a week), then the tide alone.
  - **Current arrows** on the map (also on the dashboard, there for now): each points where the water flows at the chosen departure, or at the moment you point at in the
    charts; with the wind on, at the hour on its slider. It is as full as the current is of the strongest of the same tide, the speed stands beside it, and a dash means slack
    water. A click shows when it is strongest and when it turns, and the day's curve. Only where the Dutch, German and French models reach and the current gets to half a knot that day; zoom in for more of
    them. A paler arrow is the tide alone, without the wind: always from the Channel Islands to Brest, and in the Wadden Sea, the Zeeland delta and within 5 nm of the German coast once the forecast ends, after about 2 days; elsewhere there are none then.
    The waves button at the right of the map hides the gauges and the arrows, for example where they cover seamarks, and shows them again; this browser remembers it.
  - **Level:** the passage gets a level from 1 to 5 (easy, light, sustained, demanding,
    dangerous), the level of its worst stretch: each place along the route gets the strongest of
    its wind (bands at 11, 17, 22 and 28 kn, i.e. from force 4, 5, 6 and 7), its gusts (bands
    1.5 times as high: 17, 26, 33 and 42 kn, so ordinary gusts leave the level alone and squally
    ones raise it) and its waves (significant wave height, bands at 0.5, 1.25, 2.5 and 4 m), one level more where the
    sea is broken there: wind against tide (a current running against the wind, 1 kn or more
    under 15 kn of wind, or 2 kn or more under 10 kn) or short chop (waves of 1 m or more that are
    steep for their peak period; not when they come from astern). A line under the level says
    what sets it ("Set by wind up to 20 kn and waves up to 1.4 m", "Set by gusts up to 27 kn"); the ⓘ next to it lists the bands in
    your units and explains the alert marks and the line's colours. Where the forecast ends
    before the arrival, the level covers the part up to there and says until when.
  - **Alerts:** under the level, only what the level's colour, the line under it, the tiles and the charts
    don't already show (strong wind, the sea, gusts and heavy rain are there, so they are no alert). One line
    per kind with the time of its worst moment, the most important first: those that raise the level (wind
    against tide, short chop), then thunderstorms, a beat of 2 nm or more ("Upwind for 14 nm": the wind
    closer than 45° to the bow, so tacking or the engine; it does not change the level, and the arrival
    time stays on the straight line), little wind ("Little wind for 6 nm": under 7 kn for 2 nm or more),
    short chop from astern, poor visibility (under 1 nm) and arriving after sunset or before sunrise (in the
    twilight, while the sun is less than 6° down) or after dark (with the sunrise). Each alert gives one time, its worst moment, to
    10 minutes. With more than three, the ones that neither raise the level nor are thunderstorms or a beat
    fold into one line that names them ("Also: visibility 0.5 nm, arrival after dark"); a tap opens it. A tap on an alert shows its topic,
    puts its worst moment on the charts and the map, and moves the map to all of its stretches: each upwind section
    of "Upwind for 14 nm" is marked, not the parts between them. They stay marked until you tap the alert again.
    Hovering over an alert marks them without moving the map.
    A beat and little wind are sailing notes, not warnings: a blue-grey ring instead of a mark. On the
    wind chart a dashed line shows the least wind to sail with (7 kn), filled where the wind is under it, and a bar
    along the bottom the hours upwind. Colour on the route page means the level alone: alerts carry no colour,
    and the tiles, charts and table have no alert marks. The map's markers and the outlined boat carry the
    alert's mark where they lie in one, and while the moment shown lies in an alert, its row is lit and its
    stretch marked.
  - **Topics:** six tiles sum up the passage and choose what the charts, table and map show: wind
    (lowest to highest, strongest gust), temperature (air, feels like), rain (chance, most in an
    hour), waves (highest, period), current (strongest) and tide (the next high or low water after
    the departure, then the one nearest the arrival, with the day where it isn't today). A topic without any value on the route is greyed out.
  - **Charts:** from an hour before departure (or the forecast's first hour) to 6 hours after
    arrival, so leaving earlier or later can be judged, with an arrow every hour for where the wind,
    waves or current go and the tide rising or falling. The current's curve is dashed and *less certain* where only Open-Meteo's is known: after the better forecast has ended, and on coasts without one. Rain shows the amount in the hour as bars
    and the chance as a line; the tide its sea level, with the harbours' high and low water under
    it. Dragging a chart sideways moves the departure (to the left is later); the forecast for it loads whenever the drag rests, so the curves fill in as you go, and the scale holds until you let go.
    Pointing at a chart moves an outlined boat
    along the route on the map, with the topic's values next to it; pointing at the route's line on the map
    (or tapping it) shows that moment on the charts. Each place along the route takes the
    forecast blended from the two hours around the moment the boat passes, so a short peak in a narrows shows.
  - **Table and map:** a row at most every 2 hours sailed (12 at most, grouped by day), with the
    topic's values and the angle to the course (PT / STBD). The map shows the same places as
    markers with the topic's values, set beside the route so they never hide its colours or the
    start and end pins (one that has no room is left out until you zoom in), and the route's
    line coloured by level stretch by stretch (green to red, grey beyond the forecast). On a phone the departure
    stays pinned at the top while scrolling, and the map shows the values only next to the outlined boat.

  The forecast for a route is fetched once an hour; other directions and departures reuse it. A
  model forecast for planning, not for navigation.
- **On the way** (a route's tab between *Weather* and *History*): the bridges and locks along the
  route from [OpenStreetMap](https://www.openstreetmap.org) through
  [Open Waters Seamap](https://openwaters.io/charts/seamap/) tiles, in route order with the distance
  from the start and about when you get there, for the departure chosen under *Weather*. Each bridge shows its clearance against the boat's air height (Settings → Boat →
  details): *Fits under*, must open (an amber badge on its icon, with the closed clearance and VHF
  channel), *Too low* (a fixed bridge
  lower than the air height) or just the clearance when Tellwind can't tell; then its kind, width,
  the clearance when open, opening hours and notes where mapped. In the Netherlands it also says how you find a bridge or lock when you get
  there: *Opens 18:00, 50 min wait*, *Closed until Tue 06:00*, or *On call* with the VHF channel and phone number to ask for it. The same bridges and locks are
  markers on the route's map on every tab (red: too low, amber: must open); pointing at a row
  outlines its marker, and a click on a row or marker opens the details on the map, a row also zooms in on its place. A fixed bridge
  lower than the air height puts a red line above the tabs and a warning sign on the route in the
  routes list. Tellwind looks them up once after a route is saved or its line changes (*Looking
  for bridges and locks…* meanwhile). Bridges count within about 60 m of the line and locks within
  100 m, so draw the route through them. OpenStreetMap may miss a bridge or have an old clearance,
  and clearances depend on the water level: check the chart and the almanac, not for navigation.
  The harbour at each end comes first and last in the list, with its name and kind (*Marina ·
  start*): the one the end lies in, else the nearest within about 300 m. The route's start and end
  pins mark them on the map; a click on a pin or the row opens the details there. The borders the
  route crosses are listed where the line enters the next country (*Denmark → Germany*, with flags
  and a marker on the map); across international waters both ends are: *Netherlands → International
  waters* and *International waters → United Kingdom*. They come from [Natural Earth](https://www.naturalearthdata.com)'s countries
  on land and, at sea, the internal waters and territorial seas of
  [Marine Regions](https://www.marineregions.org) (Flanders Marine Institute, CC BY 4.0), simplified;
  further out a position belongs to no country. Not for navigation, and no legal statement.
  It also lists the fairways a route goes along, with how far: *Boontjes, Fairway · 6.4 nm*. Only those with a name on the map, most of them in the Netherlands.
- **Depths and rocks on the way:** the same tab lists where a planned route is *Too shallow* (less water than the
  boat's draft at the lowest tide) or *Tight* (less than half a metre more than that, plus how far the depth may be off), with the
  least depth, and marks these stretches on the route's line: red dashes and orange. *Tight* does not say that
  the boat fits. In tidal waters the marks show the depths when the boat passes at the chosen departure.
  Where the water by departure is not known, too shallow water puts a red line above the tabs; the warning sign in the routes list always means the lowest tide. It needs the draft
  (Settings → Boat → details). While you draw a route the marks follow about a second after each change.
  A line being drawn is judged at the highest water of the coming week where there is a tide (by the tide gauges the saved route's times come from, an estimate where none is near): *Too shallow, even at high water* is red; where the tide solves it, it only says
  *Needs 0.8 m of tide* (above the lowest tide, with nothing to spare under the keel). Whether one departure has enough all along is on the saved route's Weather tab.
  Mapped rocks and wrecks within 100 m of the line are listed too, unless they are mapped 2 m or more deeper than the
  draft. Mapped *obstructions* are only on the map, as it hardly ever says what they are. Many rocks are not mapped at all: no entry does not mean safe.
  The depths come from public surveys through [Open Waters Seascape](https://openwaters.io/charts/seascape/). Surveys that
  measure from mean sea level are taken down to the lowest tide; lakes such as the IJsselmeer have none, only their
  changing level (0.3 m). *Depth unknown for …* adds up what the surveys don't show: most harbours and canals, and water beside
  the shore where a survey is too coarse, and too little water right beside a lock (500 m, and on from there where it ends within another kilometre: its outer harbour) or bridge (300 m) and in the harbour a route starts or ends in (its last 500 m), where nearly every survey shows some. A short shallow stretch (under 100 m) a little further out, within 1 km of that harbour, is marked orange as *Depth in the harbour uncertain* without a warning, unless an official sounding shows it. Dredged channels and entrances can look shallower than they are.
  Where a detailed survey shows too little water beside the line, a finer look counts only what lies within 10 m of it: a pier 30 m away is no shallow water.
  The Sea chart often shows more depth in tidal waters than the marks: its depths are not taken down to the lowest tide.
  In the Netherlands Rijkswaterstaat's own soundings go before these surveys where there are any: channels move, and are dredged. Shallow soundings right beside a mapped breakwater, its stones under water, count only where the line itself runs over them: keep clear of its ends. Elsewhere, where
  a fairway on the map lies between its red and green marks and the survey shows the deep water beside them, no depth counts as known. For planning, not for navigation: check the chart.
- **Crosses land:** a red warning when 50 m or more of a planned route lie on land, with each such stretch in the list and in red
  dashes on the line, also while you draw and in the routes list. It needs no draft. Rivers, canals and harbours count as water;
  a line that cuts the corner of a narrow canal is reported too.
- **Crosses a breakwater:** a red warning, with each place in the list, where a planned route crosses a breakwater, mole, groyne or
  training wall mapped in OpenStreetMap, also while you draw and in the routes list. Depth surveys often don't show them, and some
  lie just under water. Piers are not checked. No entry does not mean clear.
- **Ships' routes:** the list shows where a planned route crosses them, and for how long: a *Traffic separation scheme*,
  a *Shipping route* (a clearway, recommended or two-way route, no separation scheme) and a *Deep-water route*, with its name below where that is sure (*Off Texel*, *Near IJmuiden*, *Brown Ridge*). The names of Dutch clearways are short English versions of the official descriptions. *Traffic lanes* are lanes mapped in OpenStreetMap of which nothing more is known.
  What a lane is comes from official data, so far for Dutch, British and French waters (in the image) and the Baltic (fetched, see *Privacy*); elsewhere it stays *Traffic lanes*. No entry does not mean that there are none: check the chart.
  Sources: Rijkswaterstaat (CC0); Shom, *Dispositifs de séparation du trafic* ([Licence Ouverte 2.0](https://www.etalab.gouv.fr/licence-ouverte-open-licence/)); UK Hydrographic Office: contains public sector information, licensed under the
  [Open Government Licence v3.0](https://www.nationalarchives.gov.uk/doc/open-government-licence/version/3/), from the UK Hydrographic Office.
- **Restricted areas:** the list shows where a planned route lies in an area with *Entry prohibited* (red, with a warning) or
  *Restricted entry* (orange: closed at certain times or only with permission, such as firing ranges and seal sanctuaries), with
  its name and what it is for. When such an area is closed is not mapped: check it before you go. Areas that only restrict
  anchoring or fishing, and nature reserves open to boats, are left out.
- **Country borders:** every map draws them as a dash-dot line, on land and, zoomed in to a coast, at
  sea: where two countries' waters meet (*Denmark – Germany*), else where a country's own waters end
  (*Netherlands · territorial waters*, 12 nm off the coast in most places). Beyond it are international
  waters. The same lines decide which country the boat is in, so *Blue Haven is in Germany* comes when the boat
  crosses one.
- **On the way for tracks:** a track's third tab (after *Boat* and *Weather*) lists the same for
  what the boat passed: bridges and locks with their clearance (not checked against the air height:
  the boat got through), the harbours at both ends and the borders crossed. Tellwind looks a track up
  a few minutes after it ends, and again after it is trimmed, split or merged; years of old tracks
  are caught up a few a minute after an update. The start and end pins of every map (dashboard,
  track, trip and share pages) open the harbour there. Share pages don't have the tab.
- **Correcting bridges and locks:** OpenStreetMap doesn't always name a lock's chamber; Tellwind then
  takes the name from the canal through it, its gates or the bridge over it, where those name the lock.
  On a route's or track's *On the way* tab the pencil beside a bridge or lock renames it or removes
  it (wrong, or listed twice), for every route and track of the boat that passes it, also those saved
  later. Removed ones are listed under *2 removed · Show*, each with *Restore*.
- **Seamarks:** on every map (*Nautical* or *Sea chart*), a click or tap on a seamark
  opens its details: name and kind (*Lateral buoy, port*), shape and colours, topmark, the light as
  charts write it (*Oc(2) R 9s*, with height and range), bridge clearances, a notice's meaning,
  a restricted area's rules and speed limit, the depth over a rock or wreck, VHF channel, season and
  notes, with a link to OpenStreetMap. Moorings, piles, shore constructions, fairways and restricted
  areas (nature reserves among them) are left out, unless entry is prohibited there. Buoys, lights
  and the other single marks are clickable as soon as the map draws them; lines and areas once
  zoomed in. While the seamarks of a new area are still loading, a small *Loading seamarks…* says
  so (and *Seamarks could not be loaded* when Open Waters doesn't answer). The
  pointer turns into a hand over a seamark and outlines it (a ring, its line, or its area tinted); a
  click elsewhere still shows the weather there. Every bridge and lock in view gets a small grey
  badge with its icon from a closer zoom on (the route's own keep their markers); a click on one
  opens its details. The
  details come from OpenStreetMap through Open Waters Seamap (also under *Nautical*, whose symbols
  are OpenSeaMap's from the same data, so now and then a symbol may have none), as the *On the
  way* tab says: not for navigation.
- **Navily:** the pop-ups of harbours and anchorages have *Open in Navily*, and that of a point picked on the map *Navily*: Navily's map there, in a new tab. Not on share pages.
- **Destination:** always an end of one of your routes, in either direction. *Set destination*
  under "Under way" on the dashboard (or *Set next destination* while moored, for when you
  leave) offers the routes that pass within 5 nm of the boat; type to narrow them down. For anywhere else,
  *Pick on the map* there, or tap a spot on the dashboard's map and *Sail here*: while moored, the route made for it is saved with your others. A route's
  page has a pin among its buttons, which offers *Sail to …* for each end the boat can head for, and the import preview a
  checkbox *Sail to …* (off unless you tick it:
  Tellwind never makes a route the destination by itself). Under way the dashboard shows the
  destination with a hollow pin, the estimated time of arrival, the time and the distance to go
  (from the boat along the route to its end; the ETA uses the average speed of the last hour, plus 20 minutes
  for each lock and 10 for each bridge that has to open, and in the Netherlands the wait for their opening times; closed for
  more than two hours, it says until when instead of an ETA), and
  the way ahead dashed on the map. More than 5 nm off the route it shows only the name. While the
  boat is offline the route and ETA stay, marked with their time, and the distance is hidden.
  **Changing your mind under way:** the pencil beside the destination lists the places you know, or tap any spot on the map
  and *Sail here*. Tellwind shows the new distance, arrival and level beside the current ones and changes nothing until you press
  *Sail to …*. It takes a saved route that leads there from where you are; otherwise it suggests a way (with suggested routes
  switched on and your draft entered) or draws a straight line for you to change. Such a route goes by itself after you arrive
  or change again, unless you choose *Keep route* on its page. A course on the instruments stays as it is until you
  send the new one: the dashboard says so, with a button.
  Arriving (lying still within 1 nm of the end, less for short routes) clears the destination;
  stopping elsewhere, e.g. at a lock, keeps it. If the boat's instruments follow a course, the next
  waypoint is shown in the *Instruments* tab, with its distance and time (see
  [Routes and course on the instruments](#routes-and-course-on-the-instruments)); share pages never
  show it. Share pages show the destination and the way
  ahead only while the boat is under way, never what lies behind it or a next destination while
  moored.
- **Trips:** a title, a description and a first and last day, in the past or planned. Every track
  inside that time belongs to the trip, also tracks sailed later. The trip list shows the flags
  of the countries its tracks started or ended in. On a trip's page, pointing at a track in the
  list marks it on the map. Deleting a trip keeps its tracks. *Planned route* on the page puts your
  routes in order as the legs of the trip: see [Plan a trip](#plan-a-trip).
- **Share links:** *Share* on a trip or track page creates a public link (one per trip or track).
  - **How long it works:** until deleted, until the end of the trip, a day, a week, 30 days, or
    until a time you choose. You can change it later, and the link stays the same.
  - **Track pages for visitors:** you choose whether visitors can open each track of a trip.
  - **Planned route:** you choose whether visitors see the legs still to come (off at first: they
    tell where you will be).
  - **Overview:** *Shared links* in the account menu lists everything that is shared.
- **Settings** (menu under your name), in tabs: *Boat* (name, details, planning speed), *Connections*
  (how the boat records and when it was last online, the plugin's API key or the phones, your keys for sending routes from other
  apps and for the widget), *Instruments* (Signal K boats: what the boat sends, sailing or motoring), *Notifications*
  and *Account* (your units and password).
- **Boat details** (Settings → Boat): model, year built, home harbour, length, beam, draft, air
  height, MMSI and call sign, and the planning speed for the weather along a route (with the boat's
  average under way as a hint; never on share pages). The owner edits them; crew see them. With Tellwind Logger 0.4.0 or
  newer, MMSI, call sign and dimensions come from Signal K (*Server → Settings → Vessel*) for
  every field you leave empty, marked "from Signal K"; your own entries always win. Where
  Signal K says something else than you entered, the card shows its value with *Use this*.
  The dashboard and share pages show model and year next to the boat's name, and ⓘ opens
  all details; share pages leave out MMSI and call sign (with those, anyone could follow the
  boat on public AIS sites).
- **Home harbour** (Settings → Boat → *Edit details*): a name, or better a position: the owner
  clicks *Use the boat's current position* while the boat lies at its berth (also while it is
  offline: then its last position, the one the dashboard shows, after a note how old it is), and the harbour is
  named after it (OpenWeatherMap, else the name your tracks there have; a typed name stays when
  nothing is found). Or pick it on the map: click the berth on the dashboard's (or a route's) map
  and choose *Set as home harbour* at the bottom of the weather popup (it asks first). The map
  offers this only while no home harbour is set: to move it, *Remove* it in Settings first. A
  moved home harbour loses its old name when nothing is found at the new place. The card shows it on a small map. While a position is set, the name stays
  as it is; *Remove* clears both, then a name can be typed again. Tracks that start or end within 300 m of it get a violet house pin on every map
  (earlier tracks too). Slow movement there (below 2 kn: berthing,
  moving to the fuel dock) counts as moored, and from then on moves that stay inside the
  300 m no longer become tracks; earlier tracks are not recalculated.
- **Light and dark:** follows the device, or choose with the sun/moon switch. The map stays
  light.
- **Crew** (menu under your name, owner only): *Invite someone* gives a link to send, e.g. by message. It works
  once, for 7 days, and is shown only then (lost it? withdraw it and make a new one). Whoever opens
  it chooses a username and password and joins the boat; someone who already has an account can
  join with it. Crew sees and does everything you do (dashboard, tracks, trips, share links,
  exports, replay), except the owner's things: the boat's name, the API key, imports and the crew.
  For each member the crew list shows when they joined and were last online, with *Deactivate*
  (they can't log in until you reactivate them; logged-in devices are logged out at once) and
  *Delete*. A member who also has a boat of their own, or is crew elsewhere, can only be *removed
  from the boat*; their account stays. Deactivating or removing someone also deletes the share links
  they made, so they can't keep following the boat through them (links made before 0.15.2 aren't
  traced and stay). Crew can set up a boat of their own in Settings.
- **Users:** each user owns one boat for now, and sees it plus the boats they are crew on.

### Trim or split a track

Forgot to switch off the tracking app ashore, or left it running overnight? On a track's page, the
scissors button opens **Trim or split**:
- **Trim** moves the start and/or end. What you cut off is hidden everywhere (map, charts,
  statistics, exports, share links), like a deleted track; the data stays stored.
- **Split** makes two tracks out of one, e.g. two days of sailing that ended up in one track.

Sliders move over the track's positions; the map shows the result before you save. Edited tracks
are kept as they are when new data arrives. Only finished tracks can be trimmed or split: switch
the app off first; a track ends 30 minutes after its last movement.

### Sailed or motored

The plugin can't see the engine directly, but on many boats a battery can: the **starter battery**
is often charged only by the alternator, so its voltage rises to 13.8–14.4 V while the engine
runs and rests around 12.7–12.9 V otherwise. In **Settings → Instruments → Sailing or motoring** (owner only,
Signal K boats) pick that battery and the voltage above which the engine counts as running
(13.3 V by default, which leaves room for the charge that lingers after the engine stops).

Each 5-minute record then counts as motored when the battery's average voltage in it is above the
threshold. While under way with the engine running, the dashboard's status says **Motoring**
instead of Sailing, and the chosen battery shows *Engine on* or *Engine off* in the battery panel
(also in the replay). Track pages show sailed and motored distance and time with a bar, and the stretches
under engine dashed in red on the map (the dashboard's map too); track cards show the share sailed. Trips (their page,
their card and their share page) and Statistics add it up over their tracks. Changing the setting
applies to every track at once, since nothing is stored. Tracks without that battery's voltage
(phones, imports) show no split. Share pages show the split and the stretches under engine too, but
never the battery values themselves.

This only works if nothing else charges that battery under way: if solar or a DC-DC charger feeds
it too, the result will be wrong.

### Polar diagram

With engine detection on, the **Polar diagram** tab in Statistics draws the boat's polar from all
of its sailing (not per year: a polar describes the boat, and a single season is little data): how
fast it sailed at each true wind angle, one line per true wind speed (4 to 25 kn), named at its
end. It is made from the 5-minute records known to be sailed, with true wind speed and angle, at least
3 kn of wind and 1 kn of boat speed, where the wind angle held steady (tacks and gybes drop out).
Each point is the speed reached or beaten in 10 % of those records at that wind and angle (5°
steps, port and starboard together), so a single surf doesn't count; points need at least 3
records. Dots mark the best angles up- and downwind (VMG). Speed through water is used, or speed
over ground for boats without a log. A table below holds the same numbers. **Download** saves the
polar as a `.pol` file (tab-separated, `TWA\TWS` grid in knots, the layout routing software such as
qtVlm or OpenCPN's weather routing reads) or as a `.csv` for a spreadsheet. Wind speeds and angles
without enough data stay empty rather than made up, so routing software may need the gaps filled. Without engine
detection there is no polar, since motoring would be mixed in.

### How tracks are made

The server builds tracks from the snapshots in the background, after every upload. These are
the rules:

- A snapshot counts as **moving** when SOG is above 0.5 kn, or the boat moved more than 100 m
  since the previous snapshot.
- Moving snapshots up to **30 minutes** apart form one track, so a short wait at a lock or
  bridge stays inside it. A longer stop, or a longer gap in the data, starts a new track.
- A track runs from the last snapshot before leaving to the first snapshot after arriving.
- Movements shorter than 0.25 nm are ignored (GPS jumps, moving to another berth).
- Snapshots that arrive late, e.g. after time offline, are added to the right tracks. Tracks
  are recomputed, and merged if the late data fills the gap between them.

You can correct what the automatic detection produced:
- **Merge** consecutive tracks into one, e.g. after waiting at a lock; Tellwind names them and asks first. The merged track is
  locked, so automatic detection never splits it again.
- **Delete** a track. Its time range is hidden everywhere (charts, latest values, weather) and
  never becomes a track again, even if late data for that time arrives. The data itself stays
  stored.
- **Correct** the start or end place name. Reverse geocoding then leaves it alone.

**GPS glitches** are detected: a position that jumps away, often onto land, and then comes back.
- **The rule:** a position counts as a glitch if reaching it would need more than `MAX_SPEED_KN`
  (default 25 kn), and the following positions contradict it.
- **Left out everywhere it matters:** such positions are marked and left out of tracks,
  distances, the dashboard, shared pages, GPX and the logbook. CSV and JSON exports mark them.
  The data itself stays stored.
- **The newest position:** an impossible jump is held back until the next positions show
  whether it was a glitch or a real move, e.g. after the tracker was off. Live views never show
  the jump.
- **When it runs:** uploads and imports are checked as they arrive. Existing data is checked
  once on start, and again when you change `MAX_SPEED_KN`.
- **Motorboats** may need a higher `MAX_SPEED_KN`.

Small glitches of a few hundred metres look like real movement and are not detected.

The boat's status is **offline** when the next upload is overdue. The plugin sends one record per interval,
also while moored, so a Signal K boat is offline after one interval plus another interval (at least 10 minutes in all):
10 minutes at the default 5-minute interval, 2 hours at 60 minutes. Phones have no fixed rhythm: they are
offline after 30 minutes without a position. Otherwise it is
**sailing** when the latest snapshot is moving, and **moored** when it isn't. An offline boat
whose latest snapshot wasn't moving is shown in mooring mode.

A short stop is not an arrival: with Signal K, the boat is moored once it has been still for 5 minutes. Within 300 m of a lock, or
of a bridge that has to open for it, it is **waiting** first, and moored 30 minutes after it stopped. In its home harbour and at
the end of the route it follows it never waits. In another harbour beside a lock or bridge, "arrived" can therefore come up to 30
minutes late; the time it gives is right. Locks and bridges come from the sea chart's data: with `SEAMAP_ENABLED=false` no boat waits.

The start of a track is reverse-geocoded right away; the end is looked up once the track has
ended. Results are cached, so a track costs at most two OpenWeatherMap calls. Without an
OpenWeatherMap key, tracks have no place names.

### Trips and share links in detail

A **trip** is a time window with a title and description, e.g. your summer holiday. It can be
in the past, current or planned. Start and end are required, and you can change them at any
time. The trip contains every track lying *entirely* within the window, including tracks
recorded later. Deleting a trip never deletes its tracks.

You can **share** a trip or a single track with a public link, optionally until a set date.
Visitors need no login and see a read-only page:
- **Live while current:** a shared trip is live while it is current, and a shared track while
  the boat is under way on it. The page then updates on its own: position, the growing track,
  status, weather. A live trip shows its instruments, weather and tracks as tabs. A track page for
  visitors has the same *Boat* and *Weather* tabs as yours. While the boat
  lies still during a current trip, the page shows mooring mode like the dashboard (where the
  boat lies, the weather and forecast there), then the trip's tracks. When the trip ends or the
  boat arrives, the page gets a final update and stops.
- **Only the shared window:** visitors only see data from within the shared time window, never
  where the boat was before or after. The one thing about the future they can see is the trip's
  planned route, only if you tick *Show the planned route* on the link, and until the trip is over.
- **No electrical values:** batteries and electrical data are never shown.
- **Revoking:** deleting a link, or its expiry, takes effect at once, also for pages that are
  open on it.
- **Copy again:** you can copy an existing link again from the trip or track.

### Plan a trip

Create a trip with dates in the future, then add your planned routes to it as **legs**, in the order
you want to sail them:

- *Add leg* offers each route in both directions, first those that start where the last leg ends. You
  can also import a route there, or use *Add to trip* (the flag) on a route's page.
- Where no route leads from one leg to the next, the list says so. *Add leg* puts a route at the end, *Edit order* moves it to its place.
- *Edit order* moves legs up and down, turns them round or removes them, right in the list.
- The page sums up the legs, the distance, about how long it takes at your planning speed with the locks and bridges (without the current, as a leg has no departure yet) and the longest leg. The
  map shows the way still ahead dashed.

Legs have an order, but no days. Once the trip is on:

- A leg is done when a track of the trip went from its start to its end, also over several tracks in a
  row (a lock, a night at anchor). Its track then takes its place in the list, as on any trip. A leg you
  left out goes with it. The list always reads in sailing order: tracks first, then what is still to come.
- The leg you are sailing says **Under way**, with the distance to go and the ETA once its end is the
  destination. If you are bound for somewhere else, no leg does. It is done about half an hour
  after you arrive; on the map the track then replaces the planned line.
- The **next leg** shows its best departure in the coming days, from a week before the trip starts.
  *Plan departure* opens the route's page with that departure chosen, to compare it with the others; the
  trip does not keep the one you pick. When the boat is near its route, *Sail to …* makes it the destination. Tellwind never sets one by
  itself. The leg also comes first in *Set destination*.

Once the trip is over it looks like any past trip: its tracks, without the plan.

Deleting a route takes it out of the trips that use it. The plan is not part of exports, and like the
routes it is for planning, not for navigation.

### Exports

*Export* on a track or trip page (or on several tracks selected in the list) downloads them as
a file. Through the API: `GET /api/v1/boats/{id}/export?format=…&tracks=1,2,3` (or `&trip=<id>`).

| Format | Content |
|---|---|
| **GPX** | GPX 1.1, one track per `<trk>`, with speed and course (Garmin extension). Opens in OpenCPN, Navionics, Garmin, Google Earth and most map apps. |
| **CSV** | One row per record (interval), with columns for each value's average, lowest, highest and count (angles: mean and spread), raw SI units, UTC times. For spreadsheets and your own analysis. |
| **TXT** | A readable logbook in nautical units, with a log line every 30 minutes (averages, wind gusts as `G`). Times in the zone you pass as `tz` (e.g. `Europe/Berlin`), default UTC. |
| **JSON** | Tellwind's own format (version 2) with every record as stored. It can be imported again. |

Exports include everything recorded, battery values too. Deleted tracks are never exported.

### Imports

You can import GPS data recorded before you had the plugin, or with another app. In the web app,
open **Imports** from the account menu (or **Import** on the Tracks page), choose a file and check the preview: a map of the tracks it makes, the number of
points, and notes about the file. Narrow the time to the hours on board (or pick one track with
"Only this one"), then import. Earlier imports are listed below, each with **Undo**.

| Source | Use |
|---|---|
| **Dawarich** | Points page → Export → GPX or GeoJSON (either works) |
| **Traccar** | GPX, or the CSV positions export. Traccar's KML/KMZ contain no times and are refused. |
| **Other apps and devices** | GPX 1.0/1.1, GeoJSON, KML/KMZ with times (`gx:Track`), CSV with latitude, longitude and time columns |
| **Tellwind** | Its own JSON export, with every recorded value. Use it to move between servers or restore. |

```sh
npm run cli -w server -- import preview <boatId> trip.gpx --from 2026-07-01T00:00:00Z --to 2026-07-21T00:00:00Z
npm run cli -w server -- import run <boatId> trip.gpx --from … --to …
npm run cli -w server -- import list <boatId>
npm run cli -w server -- import delete <boatId> <importId>      # undo
```

The same is available through the API: `POST /api/v1/boats/{id}/imports/preview` and
`/imports`, with the file as the request body.

- **Choose the time on board.** Phone trackers follow *you*, so a whole export also contains
  your drive to the marina. `--from`/`--to` limits the import, and the preview shows which tracks
  would result before anything is stored.
- **Speed and course are derived** from the positions and times. Speeds in exports are often
  missing or in odd units; Dawarich's are off by a factor of about 3.6.
- **Every point becomes a record at its own time,** so your file's timestamps and positions are
  kept. Speed and course come from the previous point (distance and bearing). Records that are
  already stored are skipped. GPS glitches are left out.
- **The import follows your file's rhythm,** whether it has a point every second or every
  20 minutes. It measures the typical time between points and derives speed across gaps up to
  three times that (at least 15 minutes); longer gaps count as the tracker being off. Files with
  points less than 10 seconds apart keep one point per 10 seconds, so GPS jitter doesn't show
  up as speed. `--min-interval <seconds>` sets the thinning yourself (0 keeps every point). The
  preview says what it found, and warns when points are so far apart (over 30 minutes) that a
  trip may split into several tracks.
- **Every import can be undone.** That deletes exactly its own records, never the plugin's,
  and recomputes the tracks.
- **Imports never mark the boat as online.** Their weather is filled in afterwards from
  Open-Meteo's history (see Weather), and undoing an import removes it again.

#### Tracks recorded by Signal K

The boat's Signal K can hold passages from before Tellwind was installed, or from times its plugin
was not running. On the **Imports** page, *From Signal K → Look for tracks* asks the boat for them,
lists the tracks Tellwind does not have by month, and imports the ones you select.

It needs, on the boat:
- Signal K 2.33 or newer with the plugin **Tracks** (`@signalk/tracks-plugin`). It records the boat's
  track, and can itself take over a plotter's GPX file or the history in InfluxDB or QuestDB.
- Tellwind Logger 0.6.0 or newer. There is nothing to switch on.

**Nothing appears twice:**
- Only times with no data in Tellwind for more than 30 minutes are looked at, and Tellwind's own
  records always win. A trip Tellwind recorded in part is completed.
- A track you deleted in Tellwind is not offered again.
- An import can be undone like any other.

Imported tracks have position, speed and course; the weather is filled in afterwards. While the boat
is offline, the search waits until it is back. What it found is kept for 7 days.

### Send routes from Navionics (iPad, iPhone)

A route planned in Navionics (or another app that can share a route file) can go straight to
Tellwind with an iOS Shortcut: share the route, choose *Sail there now* or *Save only*, and a
notification says what Tellwind did, e.g. "Lelystad ↔ Stavoren added and set as destination."
Tellwind ships no Shortcut and links to none: you build it once from the steps below, with your
own address and key. Importing the file on the **Routes** page always works as well.

In Tellwind, open **Settings → Connections**, card **Send routes from other apps**: it shows the two
addresses (the second one also sets the destination) and **Create key** makes your personal key
(owner and crew each have their own; it is shown once). Your server needs HTTPS, and behind a login
proxy `/api/v1/route-upload` must be let through (see *Behind Authelia*).

In the Shortcuts app, make a new Shortcut with these actions:
1. **Receive** *Apps and Files* **from** *Share Sheet* (in the Shortcut's details: *Show in Share
   Sheet*); **If there's no input:** *Stop and Respond*.
2. **Choose from Menu** with two items: *Sail there now* and *Save only*.
3. Under *Sail there now* a **Text** action with the address that sets the destination; under
   *Save only* a **Text** action with the other address.
4. After the menu: **Get Contents of URL**, the URL being the menu's result (*Menu Result*).
   Method *POST*, header `Authorization` with the value `Bearer ` followed by your key, request
   body *File* with the Shortcut's input (*Shortcut Input*).
5. **Show Notification** with *Contents of URL*.

Then in Navionics share a route (its export) and pick the Shortcut. Two separate Shortcuts, one per
address, work just as well. **Do not pass your finished Shortcut on:** it holds your key. If it
was, **Replace key** in Settings makes the old one useless.

With *Sail there now*, the route becomes the destination only if the file has exactly one route
and it passes within 5 nm of the boat; otherwise the route is saved and the answer says why. The
same works from any tool, e.g.:

```sh
curl -H "Authorization: Bearer $KEY" --data-binary @route.gpx \
  "https://tellwind.example.com/api/v1/route-upload?destination=true"
```

### Widget and Apple Watch

Your boat at a glance on an iPhone or iPad, without opening Tellwind. The widget is a script in the free
app [Scriptable](https://apps.apple.com/app/scriptable/id1405459188); on an Apple Watch a Shortcut shows
or speaks the same. [Tellwind's widget](docs/widget.md) shows every size in every state.

- **Moored:** the place, the wind now, and wind and gusts for the next 24 hours.
- **Under way:** the time of arrival, the distance to go and the progress to the destination, else the distance sailed.
- **Offline:** when the boat was last seen and what it was doing; if it was moored, also the wind and the next 24 hours there.
- **When something needs a look:** strong gusts (from your threshold for weather warnings) or thunderstorms, and a low battery.

The top right corner shows how old the data is. iOS decides when a widget refreshes, often every 15 minutes or
less often, so it is a glance and not live; for alerts use [notifications](#notifications). Without a connection it keeps
the last status. Texts are in English, with knots, nautical miles and °C. For planning and watching the boat, not for navigation.

**Set up the widget** (your server needs HTTPS):
1. On the phone, open Tellwind's **Settings → Connections**, card **Widget and Apple Watch**, and press **Create key**
   (owner and crew each have their own). Copy the **widget script**: your address and key are in it already.
2. In Scriptable, press **+**, paste the script and name it *Tellwind*. Run it once to see the preview.
3. On the Home Screen, add a **Scriptable** widget, small or medium. Hold it, **Edit Widget**, and choose *Tellwind*
   under *Script*. On the Lock Screen it works as the circular, the rectangular and the one-line widget.

A battery shows only when it is low. To see it always, change `BATTERY` near the top of the script to `"always"`.

**Set up the Shortcut** for the Apple Watch, in the Shortcuts app on the iPhone:
1. **Get Contents of URL** with the *Address for the Shortcut* from the card, and a header `Authorization` with the
   value `Bearer ` followed by your key.
2. **Show Result** (or **Speak Text**) with *Contents of URL*.
3. In the Shortcut's details, turn on **Show on Apple Watch**.

An automation in the same app can run it every evening. The answer is a few sentences, e.g. "Blue Haven:
moored in Kiel. Wind SW 12 kn, gusts up to 31 kn in about 12 hours. Data from 4 minutes ago."

The key can only read this status, which names places but holds no coordinates. **Do not pass the script or the
Shortcut on:** both hold your key. **Replace key** in Settings makes the old one useless.
Anyone who can see your Lock Screen can read a widget there.

### Live on board

On the boat's Wi-Fi, Tellwind can read the boat's own Signal K server directly. The dashboard then says **On board · live**:
- The instruments and the boat on the map change every second.
- The ships around you with AIS are on the map, if your AIS receiver feeds Signal K. Tap one for its name, type, distance,
  speed, course and how old its position is. The line ahead of a ship is where it gets in six minutes. Ships at a berth show
  only close up, and a button on the map hides all of them.
- If the boat's internet fails while the dashboard is open, it stays live and says *no internet*. Opening Tellwind without
  internet does not work yet.

It shows who is around; it gives no collision warnings, and ships without AIS are missing. Not for navigation. The ships are
only shown on the device: they are never sent to your server and never appear on share pages.

Browsers allow this only when Signal K uses HTTPS with a certificate the device trusts. Signal K's own certificate is not
enough. One way, here for a Raspberry Pi called `raspberrypi.local`:
1. On a computer, create your own certificate authority, good only for the Pi's name, and a certificate for the Pi:
   ```sh
   HOST=raspberrypi.local
   openssl req -x509 -newkey rsa:2048 -nodes -sha256 -days 3650 -subj "/CN=My boat" -keyout ca.key -out ca.pem \
     -addext "keyUsage=critical,keyCertSign" -addext "nameConstraints=critical,permitted;DNS:$HOST"
   openssl req -newkey rsa:2048 -nodes -subj "/CN=$HOST" -keyout ssl-key.pem -out pi.csr
   printf "subjectAltName=DNS:$HOST\nextendedKeyUsage=serverAuth\n" > pi.ext
   openssl x509 -req -in pi.csr -CA ca.pem -CAkey ca.key -CAcreateserial -days 800 -sha256 -extfile pi.ext -out ssl-cert.pem
   ```
   The Pi's certificate lasts a little over two years, as Apple accepts no longer. Keep `ca.key` in a safe place to renew it
   with the last three commands.
2. Copy `ssl-key.pem` and `ssl-cert.pem` into Signal K's configuration folder (`~/.signalk`), run `chmod 600 ssl-*.pem` there,
   switch on **SSL** in Signal K under *Server → Settings* and restart it. It then answers at `https://raspberrypi.local:3443`.
   Devices that used the old address need the new one, and other plain `http` pages under the same name may stop opening.
3. Send `ca.pem` to the iPad or iPhone and install it under *Settings → General → VPN & Device Management*. Then switch it on
   under *General → About → Certificate Trust Settings*.
4. In Tellwind on that device, enter the address under **Settings → Connections → Live on board**. The card says whether the
   boat answers. Each device has its own address; the others never look for the boat.

If Signal K's security is on, *Allow readonly access* has to be on as well.

### Ask an AI about the boat

Connect Claude, or another AI assistant that speaks MCP (Model Context Protocol) and can send a key, and ask it:
- "Where is the boat, and is there wind coming tonight?"
- "How far did we sail last week, and how much of it under engine?"
- "When were we last in Marstal?"

It can read the boat's status, as the [widget](#widget-and-apple-watch) shows it, and your tracks: times, places, distance,
speed, wind, level and description. It can change nothing, and it gets no coordinates. For planning, reviewing and the
logbook, not for navigation.

Create a key in **Settings → Connections**, card **AI assistants** (owner and crew each have their own). Then:
- **Claude** (web, desktop and phone): add a custom connector with the *Address* from the card. As authentication choose
  **API key**, sent as *Authorization: Bearer*, and enter the key. Claude's servers ask yours, so it must be reachable from
  the internet with HTTPS on port 443.
- **Claude Code:** run the command the card shows with the new key. Your computer asks, so a server in your home network
  or VPN works too.
- **Other assistants:** the address, and a header `Authorization` with the value `Bearer ` followed by the key. Those that
  only accept a login with OAuth don't work.

What the assistant reads goes to its provider (see [Privacy](#privacy)). **Replace key** or **Remove key** ends it at once.

### Weather

While the boat sends fresh data, the server records the current weather at its position from
Open-Meteo:
- **When:** every 15 minutes, or sooner if the boat moved more than 5 km.
- **What:** temperature, pressure, humidity, wind, gusts, clouds, visibility, rain or snow, and
  the condition with its icon.
- **Stored with:** the time and position of the snapshot it was fetched for.

This way, every track and trip keeps the weather it had. The values are stored in Signal K
units: K, Pa, ratio, m/s and rad.

Dashboards and live share pages also ask Open-Meteo for the weather now and the 7-day forecast
at the boat's position. That answer is not stored; the server keeps it in memory for 10 minutes
per place (about 1 km), so open pages add at most a few calls an hour. A point picked on the map
uses the same memory, and each user can ask for at most 30 points a minute. The wind on the map is
fetched for a grid of up to 16 × 16 points around the shown area and kept for an hour.

**Late data and imports get weather too.** Snapshots that reach the server late (catching up after
time offline, imports, data from before this release) get the weather of their time and place
from Open-Meteo's history, hourly: one observation per hour or after more than 5 km, marked as
*from history*. Recent days come from the forecast model, older ones from its
archives (back to 1940; waves only for recent years). This runs in the background in small steps.
Snapshots whose live weather could not be fetched (Open-Meteo unreachable, the call budget used up)
get the history's weather the same way 15 minutes later.

**After updating to 0.13.1** the server goes through the stored data once more in the background:
older tracks whose live weather was missed get the history's weather, and older weather gets the
water current and sea level from Open-Meteo's marine archive (currents from 2022, sea level from late
2022). Within the call budget this can take a day or two with several seasons of data.

**The tide comes from tide gauges** nearby: predictions of [Open Waters](https://openwaters.io/tides/database), mostly from the
TICON-4 dataset ([Hart-Davis et al. 2025](https://doi.org/10.17882/109129)). Up to 20 km from a gauge its tide counts, from there to
40 km more and more that of Open-Meteo's ocean model, and beyond only the model's. Lakes beside tidal water, such as the IJsselmeer, have none; where
there is hardly a tide (the Baltic) the level is the model's, which knows the wind. On the Dutch and German coast 118 of 123 gauges
compared were within 10 minutes of the measured tide in December 2026; high water itself can be half an hour off where it stands for
long. **The gauges' tide knows no wind**, which can move the water by a metre, and it is no replacement for a tide table.
Some gauges are free for **non-commercial use** only, as Open-Meteo is.

**The current is an estimate.** On the Dutch coast, the east coast of the UK (up to about Aberdeen), in the German Bight and the Channel it comes from Rijkswaterstaat's model (points about 270 m apart, tide and wind,
48 hours ahead); in the Wadden Sea and the Zeeland delta later days and past tracks have the tidal current, which knows no wind. Compared with measurements
at five Dutch stations over two weeks in December 2026 the model was within about 0.2 to 0.45 kn and 20 minutes; at Den Helder the strongest currents came out too weak.
In the western Baltic, the Belts and the southern Kattegat it comes from the German BSH's model (points 0.5 nm apart, tide, wind and density, the mean of the upper 5 m, 3 days ahead). Compared with
11 current meters over ten days in December 2026 it was within about 0.4 to 0.5 kn in the Belts. In the narrow Sound between Køge Bugt and Kullen it was up to 0.9 kn off, and Open-Meteo's is no better,
so Tellwind shows no current there and passage times count none.
Along the German North Sea coast, from the Ems to Amrum and up to 5 nm off the coast and its flats, later days have the tidal current too, worked out from a year of BSH's model (points about 900 m apart). It knows no wind: in December 2026, with up to
29 kn, it was within about 0.2 kn of that model. Compared with the only current meter there, at Eemshaven, it was about 0.5 kn off and 20 minutes late, where Open-Meteo was 1.4 to 1.7 kn off and flowed the wrong way half of the time. The Jade, the Weser, the Elbe
and the channels between the islands have not been compared with measurements. Not up the Elbe beyond Cuxhaven or the Weser beyond Bremerhaven.
From the Channel Islands to Brest, and off the English coast west of 2° W as far as the Lizard, it is the tidal current of the French hydrographic office's atlas (Shom; points 250 m apart off Brest, 500 m in southern Finistère,
2 km in the Channel), for any day, by the high water at the gauges of Brest and Cherbourg. It knows no wind. Compared with ships and drifting buoys it was within about 0.35 to 0.5 kn, in the Alderney Race, the Chenal du Four,
the Fromveur and the Raz de Sein 0.5 to 0.9 kn, where Open-Meteo was 1 to 1.4 kn off. Portland Race and the overfalls off Start Point and the Lizard are too small for it, and south of the Raz de Sein it soon ends.
Without the gauges (`TIDES_ENABLED=false`) it is not used.
Outside the Netherlands, so also on the UK coast, Rijkswaterstaat's model has not been compared with measurements, and rivers and backwaters there can be missing.
Everywhere else, and in the areas with a forecast after its end, it comes from Open-Meteo's ocean model (about 8 km apart), which
says itself that it is not suitable for coastal navigation: at Den Helder and in the Ems it flowed the wrong way half of the time. In harbours, narrow channels and
estuaries the real current can differ a lot from any of them. The web app says so when you hover over *Current*. Tide and current are stored with
the weather, so the history has them too. The first time a place is looked at Open-Meteo's or the tidal current is shown for a moment, until the forecast has been fetched; the arrows on the map appear once it has.
Older tracks in the Wadden Sea and the delta get their currents again by the tide; elsewhere they keep Open-Meteo's, since Rijkswaterstaat keeps its forecasts for about two weeks only.
Sources: Rijkswaterstaat / Deltares DCSM-FM (NOOS Matroos); for the Wadden Sea and the delta processed by signalk-router-data, CC BY 4.0; Bundesamt für Seeschifffahrt und Hydrographie (BSH), CC BY 4.0, cut to the hours and areas needed, and *Modelled currents in the German Bight and the western Baltic Sea* 2026, from which the tide was worked out; Shom, 2026, Atlas de courants de marée 2D (doi.org/10.17183/ATLASCOURANTS2D_NETCDF), Licence Ouverte 2.0, cut to the areas and half hours needed.

**After updating to 0.36.0** the server works out the stored sea levels again in the background, 100 at a time.

**Terms and limits:** Open-Meteo's free API needs no key and is free for **non-commercial use**
only ([terms](https://open-meteo.com/en/terms)): up to 10,000 calls a day. The server counts its
calls and stays below `OPEN_METEO_CALLS_PER_DAY`: planned routes, the wind map and the history each
have a share of their own and wait for the next minute, hour or day once it is used, and some is kept
for the live weather. A route of 50 nm or more costs about 130 calls an hour while it is looked at.
The log says which limit was reached (`Open-Meteo call budget: refused`). For commercial use, take one of Open-Meteo's plans and set
`OPEN_METEO_API_KEY`. The data is licensed CC BY 4.0, so the web app credits "Weather data by
Open-Meteo.com" wherever it shows it. After a failed call, the server waits 5 minutes before trying
again. Weather recorded with OpenWeatherMap before 0.13 stays as it was.

### Notifications

Tellwind tells you what the boat does, without anyone watching the dashboard. [Tellwind's notifications](docs/notifications.md)
shows each one with its text:

| Event | When |
|---|---|
| **Leaves** | A track has begun (after about 0.25 nm, so moving to another berth never counts). It names where, the destination when one is set and how far that is; visitors also read when the boat will be there. |
| **No destination** | Owner and crew: the boat left without a destination while a share link is live (a trip that is on, or a shared track under way) and the boat has routes. The message opens the dashboard's destination picker. |
| **Enters another country** | Under way, the boat's position belongs to another country than before (*Blue Haven is in Germany*): on land, rivers and canals the country it lies in, at sea the country whose waters it lies in (international waters in between are no country). Then quiet for 30 minutes, for a river along a border. |
| **Passage outlook** | Owner and crew, with a destination set: right after leaving (or two minutes after the destination is set or changed under way), the level, the main alerts and how long it takes. Opens the dashboard's *Passage* tab on *Ahead*. |
| **Forecast on the way gets worse** | Owner and crew, under way to a destination: the level for the rest of the way rises above the highest one told on this passage, there is a new alert (strong wind or gusts, sea, thunderstorms, wind against tide, short chop, poor visibility, arrival after dark), or wind or gusts are at least 8 kn stronger than last told. Each alert once per passage; nothing when it eases. Looked at every 30 minutes, from the boat's position at its own speed, not while it is offline. Opens *Ahead* too. For planning, not for navigation. |
| **Destination changes** | Owner, crew and visitors: under way the destination was set or changed, and has stood for two minutes. It names the place, how far and when the boat will be there; owner and crew get the passage outlook in the same message. Another route to the same place is no news. |
| **Arrives** | The boat has been still for 5 minutes (near a lock or opening bridge up to 30), also when it went offline right on arrival. It names where. |
| **Offline / back online** | Offline when the next upload is overdue (see [How tracks are made](#how-tracks-are-made)): it says where the boat lies and how its batteries were (at most two); "back online" only after an "offline" was sent. |
| **Low battery** | A battery's state of charge falls below 30 % (once, again after it was above 35 %). A battery that reports only its voltage (e.g. the starter, or a boat without a battery monitor): below 11.9 V, again after it was above 12.4 V (24 V systems: 23.8 / 24.8 V). |
| **Weather warning** | The forecast for the next 24 hours at the boat's position has gusts from a threshold (default 25 kn) or thunderstorms. Once per episode, and again when the gusts are forecast at least 8 kn stronger than last told; the dashboard shows the warning too, with its hours. Whoever has *Passages* turned on doesn't get it while that passage is watched; one that still stands on arrival, or when the boat goes offline, comes then. |

**In the browser (Web Push).** Press the bell in the top bar (or go to Settings → *Notifications*),
*Turn on notifications* on each phone or computer that should get them, and choose between *Passages* and *Boat and warnings*, or keep both. They arrive also while Tellwind is closed.
Each person and each device chooses their own. On an iPhone or iPad, add Tellwind to the home screen
first (Share → *Add to Home Screen*, iOS 16.4 or later) and turn them on there. Web Push needs
HTTPS (or `localhost`). The server makes its own key pair for this on the first start; the
messages go through your browser's push service (Google, Apple, Mozilla), encrypted.

**For visitors.** While a shared trip is on or a shared track is under way, the share page has a bell
in its top bar: visitors can get told when the boat leaves, arrives, changes its destination and enters another country, nothing else, until the
trip or track is over or the link is deleted.

**Weather warnings** are set in the same tab (owner): the gust threshold and thunderstorms. The
server checks every 30 minutes for boats someone wants weather warnings for.

**From the server (ntfy, Apprise).** Set `NOTIFY_URLS` in `.env`, separated by commas:

```sh
NOTIFY_URLS=ntfys://ntfy.example.org/blue-haven?token=tk_…            # own ntfy server
NOTIFY_URLS=ntfy://blue-haven-alerts                                    # ntfy.sh (pick a topic nobody guesses)
NOTIFY_URLS=apprises://apprise.example.org/tellwind                     # Apprise API, its config key "tellwind"
PUBLIC_URL=https://tellwind.example.org                                  # links in the messages
```

- **ntfy:** `ntfy://` is plain HTTP, `ntfys://` HTTPS; `user:password@host/topic` or `?token=`.
  On the public ntfy.sh anyone who knows or guesses a topic can read it, and the messages name the
  boat and its harbours ("Blue Haven left Laboe"). Use a long random topic there (e.g. from
  `openssl rand -hex 12`), or better your own ntfy server with a token.
- **Apprise:** run an [Apprise API](https://github.com/caronc/apprise-api) container and store your
  services (Telegram, e-mail, Signal, Matrix, Pushover, …) under a key; Tellwind posts to
  `/notify/<key>`.
- The owner has the same two switches for what the server sends in Settings → *Notifications*. They go out for every
  boat on the server (usually one).
- With `PUBLIC_URL` the messages link to the boat's dashboard (weather warnings to its Weather tab);
  without it there is no link.
- With `NOTIFY_TIME_ZONE` (such as `Europe/Berlin`) they give clock times ("there around 17:00"), which stay right when a
  message comes late; without it they say "in about 9 hours". Phones and computers with Web Push always show their own time.
- Try it: `docker compose exec app node server/dist/cli.js notify test` (or with a URL to test one
  before putting it into `.env`).

## Operations

| Task | Command |
|---|---|
| List boats | `docker compose exec app node server/dist/cli.js boat list` (number, Signal K id, name, owner) |
| Add a boat | `… cli.js boat add [<Signal K id>] [--name <boat name>] [--user <username>]`. Usually done in the web app instead. |
| Give a boat to a user | `… cli.js boat owner <boat> <username>`. Users see their own boats and those they are crew on. |
| Delete a boat's data | `… cli.js boat clear <boat>` shows what would go; add `--yes` to delete all snapshots, tracks, trips, share links, weather and imports. The boat and its API keys stay, so the plugin keeps uploading. |
| Create a key | `… cli.js key create <boat> [--label <text>] [--name <boat name>] [--user <username>]` (an extra key; the web app's *Generate* replaces all keys instead) |
| List keys | `… cli.js key list [<boat>]` (prefix, kind `signalk` or `phone`, created, last used, revoked) |
| Revoke a key | `… cli.js key revoke <id or prefix>`. The plugin then shows "Server rejected API key". |
| Add a web login, reset a forgotten password | `… cli.js user set-password <username>` (also logs that user out everywhere) |
| List / delete logins | `… cli.js user list` (marks deactivated ones), `… cli.js user delete <username>` |
| Update | `git pull && docker compose pull && docker compose up -d` (with the same `-f` options as at the start). Migrations run automatically. |
| Test notifications | `… cli.js notify test [<url>]` sends a test message to every `NOTIFY_URLS` entry, or to the given URL |
| Logs | `docker compose logs -f app` (JSON lines; API keys are never logged) |

`<boat>` is the boat's number from `boat list` or its Signal K self id. A boat created on the
command line belongs to `--user`, or to the only user when there is just one.

All data lives in the Docker volume `tellwind_db-data`. Nothing is deleted automatically.

### Configuration

Set these in `.env`:

| Variable | Default | Meaning |
|---|---|---|
| `POSTGRES_PASSWORD` | (required) | Database password |
| `SETUP_CODE` | (generated, in the log) | Code for creating the first account in the web app; at least 8 characters. Useless once an account exists. |
| `TELLWIND_VERSION` | `latest` | Server image version from `ghcr.io/pbonrad/tellwind-server`, e.g. `0.3` to stay on 0.3.x, or `edge` for the newest `main` |
| `TELLWIND_BIND` / `TELLWIND_PORT` | `127.0.0.1` / `3000` | Published HTTP address (not used with the Traefik override) |
| `TELLWIND_DOMAIN` | | Domain for the Traefik router |
| `TRAEFIK_NETWORK` / `TRAEFIK_ENTRYPOINT` / `TRAEFIK_CERTRESOLVER` | `traefik` / `websecure` / `letsencrypt` | Your Traefik setup |
| `TRUST_PROXY` | `false` (`1` with Traefik) | Read the client IP from `X-Forwarded-For`: the number of proxies in front, or their addresses / CIDR ranges (comma-separated). `true` believes every entry, also ones a client writes itself, so per-IP limits could be dodged: use a number |
| `LOG_LEVEL` | `info` | `debug`, `info`, `warn`, `error` |
| `MAX_BODY_BYTES` | `2097152` | Cap on the decompressed upload size; larger uploads get `413` |
| `RATE_LIMIT_PER_MINUTE` | `600` | Uploads per minute per API key (`0` = no limit); above it the server answers `429` |
| `MAX_SPEED_KN` | `25` | Fastest plausible speed of the boat; faster position jumps are treated as GPS glitches |
| `IMPORT_MAX_BYTES` | `67108864` | Largest file accepted by the import API (64 MiB); the CLI has no limit |
| `OPENWEATHERMAP_API_KEY` | | [OpenWeatherMap](https://openweathermap.org/api) key (free tier): names the start and end places of tracks and the home harbour. Optional. |
| `WEATHER_SERVICE` | `open-meteo` | `open-meteo` = weather from [Open-Meteo](https://open-meteo.com) (no key, non-commercial use); `off` = no weather |
| `TIDES_ENABLED` | `true` | High and low water from [Open Waters](https://openwaters.io/tides/database)' tide gauges (partly for non-commercial use only). `false` = from Open-Meteo's ocean model, an hour or more off in places such as the Wadden Sea, there are no tide gauges on the map, and planned routes don't say when there is enough water |
| `CURRENTS_ENABLED` | `true` | Currents from Rijkswaterstaat's model on the Dutch coast, the east coast of the UK, in the German Bight and the Channel, and from BSH's in the western Baltic and the Belts, fetched only where a boat, a route or the map shown needs them; along the German coast, for later days, the tidal current from the image; from the Channel Islands to Brest that of Shom's atlas in the image (needs `TIDES_ENABLED`). `false` = from Open-Meteo's ocean model, far off near the coast, and no current arrows on the map |
| `OPEN_METEO_API_KEY` | | Key of a paid Open-Meteo plan (commercial use); unset = the free API |
| `OPEN_METEO_CALLS_PER_DAY` | `10000` | Open-Meteo calls a day the server may make (per hour half of it, per minute 6 %) |
| `NOTIFY_URLS` | | Server notifications, separated by commas: [ntfy](https://ntfy.sh) (`ntfys://host/topic`, `ntfy://topic` = ntfy.sh, `user:password@` or `?token=`) and [Apprise API](https://github.com/caronc/apprise-api) (`apprises://host/key`) for Telegram, e-mail and the rest. Every boat on the server. Test: `cli notify test` |
| `NOTIFY_TIME_ZONE` | | Time zone of the clock times in ntfy and Apprise messages, such as `Europe/Berlin`. Unset = relative times ("in about 5 hours") |
| `PUBLIC_URL` | | The address you open Tellwind at (e.g. `https://tellwind.example.org`): notifications link to the dashboard only when it is set |
| `SEAMAP_ENABLED` | `true` | Bridges and locks along planned routes and tracks, and where routes cross land: the server fetches [Open Waters Seamap](https://openwaters.io/charts/seamap/) tiles along each route and finished track. `false` = nothing is fetched and route and track pages have no *On the way* tab |
| `REGISTERS_ENABLED` | `true` | Official registers of bridges and locks, so far the Netherlands (Rijkswaterstaat): bridges missing on the map, heights, opening times, VHF channels, phone numbers and what is out of service. Fetched only when a route or track lies there; needs `SEAMAP_ENABLED` |
| `SHIP_ROUTES_ENABLED` | `true` | Names and kinds of the ships' routes in the Baltic, from HELCOM (for non-commercial use only). Fetched only once a planned route lies there; needs `SEAMAP_ENABLED` |
| `DEPTHS_ENABLED` | `true` | Depths along planned routes: the server fetches [Open Waters Seascape](https://openwaters.io/charts/seascape/) tiles along each route. `false` = nothing is fetched and no depths are shown |
| `SOUNDINGS_ENABLED` | `true` | Official soundings on top of those depths, so far the Netherlands (Rijkswaterstaat): newer, above all in channels. Fetched only for routes there; needs `DEPTHS_ENABLED` |
| `ROUTING_ENABLED` | `false` | *Automatic* when creating a route: a suggested line between two places by the depths, for the boat's draft at the lowest tide, off land, mapped rocks, wind turbines, areas with entry prohibited and the wrong side of cardinal marks. Where the depths show no way because the survey is too coarse, it follows channels marked in red and green. For planning only: it knows no tides, and no bridges or traffic separation schemes missing on the map, so check it on a chart. Fetches the map data around the home harbour and planned routes ahead (10 to 35 MB for a harbour). Needs `DEPTHS_ENABLED`, and up to about 400 MB of memory for some seconds each time: not for a small computer such as a Raspberry Pi |
| `ROUTING_AT_ONCE` | by the machine | How many searches for suggested routes run at the same time, each with up to about 400 MB of memory. A long passage is worked out in parts, so more at once make it faster. Empty: 1 to 3, one for every 2 GB of memory and never more than the cores less one |

### Images and updates

Both images are ready-made, for amd64 and arm64:
- **Server:** `ghcr.io/pbonrad/tellwind-server`, published by CI for every release (`1.2.3`,
  `1.2`, `1`, `latest`) and for the newest `main` (`edge`).
- **Database:** `imresamu/postgis:17-3.6`, a multi-arch build of the official PostGIS image,
  which itself only exists for amd64.

`docker compose pull` gets updates. The version you run is shown at the end of the account menu
and of Settings (logged-in users only), linked to its release notes; Settings also shows the
plugin's version from its last upload with the API key, and each phone's app version where the app
sends it. After an update, pages and home-screen apps left open load the new version by themselves the
next time they are looked at; with something unsaved, they offer it instead. To hear about new releases, use *Watch → Custom → Releases* on GitHub: Tellwind itself
never checks for updates. PostgreSQL stays on major version 17: moving to a new major
version needs a dump and restore, and will be documented when it's due.

To build the server image from your checkout instead, add the override:

```sh
docker compose -f docker-compose.yml -f docker-compose.build.yml up -d --build
```

## API

### API documentation

For developers: the development server (`npm run dev -w server`, see [Development](#development))
serves an interactive reference of both APIs at
**`http://localhost:3000/api/docs`**: the Read API for the web app and the Upload API for the
boat plugin. Pick one with *Select a definition*.
It shows every endpoint with its parameters, responses and units. With *Try it out* you can call
the endpoints directly: run `POST /api/v1/session` first to log in, and the other calls then use
that session.

- **Source:** the page is generated from the same OpenAPI files the tests check, so it always
  matches the server.
- **Self-contained:** all files come from your server; nothing is loaded from elsewhere.
- **Development only:** the Docker image has neither the reference nor the Swagger UI package
  behind it, since it is of no use on a production server.

### Upload API

The contract is [`contract/ingest.yaml`](contract/ingest.yaml) (OpenAPI 3.1). It is a copy of
the plugin's `openapi/ingest.yaml`, and a check keeps the two identical.

- `POST /api/v1/ingest` with `Authorization: Bearer <key>`, optionally `Content-Encoding: gzip`.
- The body is `{ schemaVersion: 2, boatId, sentAt, records: [{ ts, intervalSeconds, samples, values }] }`,
  with 1–1000 records per request. A record covers `(ts − intervalSeconds, ts]`. Only
  `schemaVersion: 2` is accepted (plugin 0.2.0 and later); version 1 of plugin 0.1.0 is withdrawn.
- Values are raw Signal K SI units, keyed by Signal K path: speeds, depths, heel, pitch and
  batteries as `{avg, min, max, n}`, angles as `{mean, spread, n}` (circular mean), the position
  as the fix at the end of the interval. Unknown paths are stored as well.
- A record is stored once per `(boatId, ts)`. Resending one is normal and answered with
  `200 {"accepted": 0, "duplicates": n}`.

| Response | Meaning |
|---|---|
| `200` | `{accepted, duplicates}`: every record is now stored |
| `400` | Bad JSON, bad gzip, or wrong `Content-Type`/`Content-Encoding` |
| `401` / `403` | Missing or invalid key / key belongs to another boat |
| `413` | Body too large or more than 1000 records; the plugin halves its batch |
| `422` | Invalid structure, or a `schemaVersion` other than 2; the message names the field |
| `429` / `503` | Rate limited / database unavailable, both with `Retry-After` |

`/api/v1/boat/tracks` (contract 2.4, plugin 0.6.0) takes the positions a search for tracks asked for.
`/api/v1/boat/…` (contract 2.3, plugin 0.5.0) carries the boat's routes, its destination and the
course, with the same key. So the key can read, add and delete the boat's planned routes, not only
upload: keep it on the boat. It can't read tracks or positions.

### Read API

The web app's API is described in [`contract/api.yaml`](contract/api.yaml) (OpenAPI 3.1).

- **Login:** `POST /api/v1/session` sets an HttpOnly session cookie that lasts 30 days and is
  renewed while in use. Every other endpoint needs it, apart from the first-run setup
  (`/api/v1/setup`), the public share pages and invite links (`/api/v1/invites/{token}`).
- **Dashboard:** `GET /api/v1/boats/{id}/dashboard` returns the status (sailing / motoring / waiting / moored /
  offline), the newest snapshot, the latest weather, and the current or last track with its weather
  and its stretches under engine; `mooring` while the boat lies still. `GET …/weather/now` is the
  weather and forecast at the boat's position (not stored); `GET …/weather/at?lat&lon` the same at
  any point (owner and crew, without the boat's warnings; 30 a minute per user); `GET …/weather/wind?west&south&east&north`
  the forecast wind on a grid for the next 48 hours (m/s; `&hours=` up to 168); `POST` / `DELETE …/moored` set and
  remove the "moored" mark.
- **Live updates:** `GET /api/v1/boats/{id}/events` is a Server-Sent Events stream that pushes
  each dashboard section when it changes. That covers a new position and values after an
  upload, a growing track, new weather, and the boat going offline. Updates are as frequent as
  the plugin uploads: every minute under way (plugin 0.7.0 and newer), every 5 minutes moored by default.
- **Tracks:** a list per time range (simplified routes for mini maps), months with tracks
  grouped in the browser's time zone, a search by place (`…/tracks/search?q=`), track detail (full route plus the weather observed
  during the track) and every snapshot of a track for the replay (`…/tracks/{id}/records`).
- **Time series for charts:** `GET /api/v1/boats/{id}/records?from&to&paths=…`. Long ranges are
  averaged; angles use a circular mean.
- **Weather observations:** listed per time range.
- **Crew** (owner only): `GET /api/v1/boats/{id}/crew` (members and open invites),
  `POST …/invites`, `DELETE …/invites/{id}`, `PATCH …/crew/{userId}` (`{active}`), `DELETE
  …/crew/{userId}`. Crew gets 403 on the owner's endpoints (boat name, API key, imports, crew).

Values are raw Signal K SI units, and routes are GeoJSON (`[longitude, latitude]`).

## Roadmap and feedback

Tellwind is young (version 0.x) and sails on one boat so far, so expect rough edges. Planned:
- **Translations:** the texts are ready for more languages; German comes first.
- **Users and boats:** several boats per user, handing a boat over to someone else, and reset
  links for forgotten passwords (today: the CLI).

Questions, ideas and bug reports are welcome as
[GitHub issues](https://github.com/pbonrad/tellwind-server/issues). Problems with the boat side
belong in the [plugin's repository](https://github.com/pbonrad/signalk-tellwind/issues).
Report security problems privately, as [SECURITY.md](SECURITY.md) describes. To work on the code,
start with [CONTRIBUTING.md](CONTRIBUTING.md).

## Development

You need Node.js ≥ 24.2 and Docker.

```sh
npm install
npm run db:up            # dev PostgreSQL+PostGIS on 127.0.0.1:5432 (docker-compose.dev.yml)
npm test                 # vitest against a real database (tellwind_test, created automatically)
npm run typecheck
npm run check:contract   # contract vs. the plugin's copy (../signalk-tellwind, else GitHub)
cp .env.example .env && npm run dev -w server   # http://127.0.0.1:3000 (API reference: /api/docs), restarts on change
npm run cli -w server -- user set-password <name>   # then set up the boat in the web app, or:
npm run cli -w server -- key create <boatId>
```

### Web app

The web app (`web/`: React, Vite, TypeScript) is served by the server from `web/dist`. While
working on it, run the server and the Vite dev server side by side:

```sh
npm run dev -w server    # API on 127.0.0.1:3000
npm run dev:web          # http://localhost:5173, reloads on change, forwards /api to the server
npm run cli -w server -- user set-password <name>   # your login
npm run simulate -- live # a boat that moves (see below)
```

- **API types** come from `contract/api.yaml`: after changing the contract, run
  `npm run gen:api` (writes `web/src/api/schema.gen.ts`). `npm run typecheck` and CI fail
  while the generated file is out of date.
- **Texts** live in `web/src/i18n/en.ts` (English for now; another language is another file
  with the same keys). **Units** are each user's choice (`users.units`, Settings → Account → Units; share pages: the
  visitor's pick of the ready-made sets, nautical at first, kept in the browser) and converted from the stored SI values in one place, `web/src/format/units.ts`. Dates and times use the browser's time zone.
- **Screenshots** for this README: `npm run build && npm run screenshots` (needs `npm run db:up` and a
  browser, like the browser tests). It starts its own server and database, sails the simulator's
  Demo Boat and writes `docs/screenshots/*.png`; never real boat data.
- **Tests**: `npm test` runs the web unit and component tests too. Browser tests (login, app
  frame, Content-Security-Policy, desktop and phone) run against the real server and a database
  of their own (`tellwind_e2e`): `npm run build && npm run e2e`. They need a browser once:
  `npx playwright install chromium` (or `PLAYWRIGHT_CHANNEL=chrome npm run e2e` to use Chrome).

### Testing without a boat: the simulator

`npm run simulate` sends uploads to a running server, exactly like the plugin does, for a
**Demo Boat** with its own key, so it never mixes with your real boat's data. It records every
value the plugin records: position, speeds, headings, depth, true and apparent wind, heel,
pitch and two batteries. The values are consistent with each other and reproducible. The Demo
Boat motors out of and into every harbour (and through the Kiel Canal, and in light wind), so its
starter battery charges then; engine detection is switched on for it.

```sh
npm run simulate -- list                  # scenarios and routes
npm run simulate -- day-trip              # yesterday: Kiel → lighthouse → lunch in Laboe → Kiel
npm run simulate -- lock                  # Kiel Canal with a 40-min wait at the Holtenau lock (two tracks to merge)
npm run simulate -- week                  # a week of harbour hopping Kiel → Denmark → Kiel, with rest days
npm run simulate -- funen                 # a week round the Danish island of Funen, from Svendborg and back
npm run simulate -- passage               # Kiel → Oslo, about 3 days non-stop
npm run simulate -- live --speed 60       # sail now, one 1-minute record per second; the instruments follow the route
npm run simulate -- week --reset          # delete the Demo Boat's data first (the boat and its URL stay)
```

- **Past scenarios** are uploaded in batches, like the plugin catching up after time offline.
  Tracks and place names follow within seconds; the weather follows from the history step
  (Open-Meteo's history, or simulated with `SIMULATED_WEATHER=true`).
- **Live mode** sails a route now, bound for its end: the Demo Boat has every simulator route as a
  planned route, and `live` makes the one it sails the destination. Open the dashboard to watch
  position, track, instruments, status and the way ahead update. Weather is recorded too: from
  Open-Meteo, or simulated (below). With `--speed`
  above 1 the simulated clock runs ahead, so its timestamps
  lie in the future.
- **Other options:** `--from YYYY-MM-DD` (first day), `--url` (server), `--interval` (minutes),
  `--seed`, and `--glitches <n>`, which moves n positions 6–15 km off course so you can watch
  the glitch detection. Against a server whose database you can't reach directly, pass `--key` with a key
  created there.
- **Whose boat:** the simulator creates the Demo Boat for the only web app user; with several
  users, pass `--user <name>` (users only see their own boats).

The simulator creates its key through `DATABASE_URL` (from `.env`). In the production container,
run `docker compose exec app node server/dist/sim/cli.js week`.

**Simulated weather and place names:** set `SIMULATED_WEATHER=true` in
`.env` and restart the dev server. The server then makes up test data where it would call
Open-Meteo (and OpenWeatherMap, without a key): a weather that changes smoothly over the day
(temperature curve, veering wind, pressure, clouds, the odd shower, waves, wind on the map), and the simulator's harbours as track start and end names
(Kiel, Laboe, Marstal …; none out at sea). It takes the normal path (every 15 minutes for fresh
data, live on the dashboard), is marked *simulated* in the API and on the dashboard, and is
refused in production (`NODE_ENV=production`, the Docker image). An OpenWeatherMap key still names places for real.

### Testing the real plugin: Signal K demo in Docker

The whole chain without a boat: Signal K replays recorded NMEA 2000 data, the Tellwind Logger
plugin records and uploads it, and this server receives it.

```sh
npm run dev -w server        # the server, on the host (port 3000)
npm run demo:up              # Signal K + plugin in Docker, connected to the dev server
```

`demo:up` does the setup:
1. Starts Signal K. On the first start it installs `signalk-tellwind` (0.2.0 or later) from npm,
   which takes a minute. Older releases send a record format this server no longer accepts.
2. Reads the demo vessel's id.
3. Creates an API key for it on the dev server.
4. Writes the plugin config: upload every minute to `http://host.docker.internal:3000`.

The vessel shows up as **"Signal K Demo"** (for the only web app user).

- **Admin UI:** <http://localhost:3300>. Under *Server → Plugin Config → Tellwind Logger* you
  see the plugin's status line: last snapshot, last upload, records waiting.
- **Offline behaviour:** stop the dev server for a few minutes. The plugin queues the
  snapshots and catches up when the server is back.
- **Your local plugin checkout instead of the npm release:**
  `npm run demo:up -- --local-plugin ../signalk-tellwind`.
- **Other options:** `--server-url <url>` and `--interval <minutes>`.
- **Stop / start over:** `npm run demo:down` stops it. `npm run demo:reset` also deletes its
  data, and the next start gets a new vessel.

The sample data fills SOG, STW, depth below transducer and keel, heading, COG, position,
apparent wind and battery `1`; the plugin (0.3.0 or later) calculates true wind from them. Heel
and state of charge stay empty, because the recording has no such data.

### Layout

| Path | Contents |
|---|---|
| `contract/` | Upload contract (OpenAPI), shared with the plugin |
| `server/` | Server (TypeScript, Fastify, PostgreSQL/PostGIS); `src/`, `migrations/`, `test/` |
| `scripts/` | Contract sync check, API type generator for the web app |
| `web/` | Web app (React, Vite); `src/`, `test/` (unit/component), `e2e/` (browser) |

`CLAUDE.md` has more detail for contributors and coding agents: stack, design decisions and
constraints.

## License

Copyright 2026 Peter Bonrad. Licensed under the [Apache License, Version 2.0](LICENSE).
