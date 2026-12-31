import { buildApp } from './app.ts'
import { setupCodeFor, setupNeeded } from './auth/setup.ts'
import { loadConfig } from './config.ts'
import { createPool } from './db.ts'
import { runMigrations } from './migrate.ts'
import { OpenMeteo } from './openmeteo.ts'
import { OpenWeatherMapGeocoder } from './openweathermap.ts'
import { CallBudget } from './weather/budget.ts'
import { WeatherNow } from './weather/now.ts'
import { SimulatedGeocoder, simulatedCurrents, simulatedGauges, simulatedLevels, SimulatedWeather } from './sim/fake-weather.ts'
import { RouteForecasts } from './planned/weather.ts'
import { BackgroundWorker } from './worker.ts'
import { netherlands } from './registers/netherlands.ts'
import { WaterwayRegisters } from './registers/register.ts'
import { BalticRoutes } from './seamap/helcom.ts'
import { SeamapTiles, tileSource } from './seamap/tiles.ts'
import { Depths } from './seascape/along.ts'
import { SeascapeTiles } from './seascape/tiles.ts'
import { Lakes } from './seascape/waters.ts'
import { netherlandsSoundings } from './soundings/netherlands.ts'
import { Soundings } from './soundings/soundings.ts'
import { TidalConstants } from './currents/constants.ts'
import { CurrentForecast } from './currents/forecast.ts'
import { currentMap } from './currents/map.ts'
import { rijkswaterstaat } from './currents/matroos.ts'
import { TidalAtlas } from './currents/atlas.ts'
import { withGermanBight } from './currents/bight.ts'
import { bsh } from './currents/bsh.ts'
import { loadConstants, readyMade } from './currents/ready-made.ts'
import { CurrentWeather } from './currents/service.ts'
import { TideGauges } from './tides/gauges.ts'
import { WaterLevels } from './tides/levels.ts'
import { TidalWeather } from './tides/service.ts'
import type { LevelsAt } from './planned/water.ts'
import { RoutingTiles } from './routing/ahead.ts'
import { searchesAtOnce, Suggester } from './routing/suggester.ts'
import { parseChannel } from './notify/channels/index.ts'
import { ServerChannels } from './notify/server-channels.ts'
import { WebPush } from './notify/push.ts'
import { withTrackLock } from './tracks/lock.ts'
import { checkAllPositions, outlierParams } from './tracks/outliers.ts'
import { DEFAULT_TRACK_PARAMS } from './tracks/params.ts'
import { rebuildTracks } from './tracks/rebuild.ts'

const config = loadConfig()
const pool = createPool(config.databaseUrl)

let worker: BackgroundWorker | undefined
const setup = setupCodeFor(config.setupCode)
const owmKey = config.openWeatherMapApiKey
// place names: OpenWeatherMap, test data in development, else none
const geocoder = owmKey ? new OpenWeatherMapGeocoder(owmKey) : config.simulatedWeather ? new SimulatedGeocoder() : undefined
// weather: test data in development, else Open-Meteo unless switched off
const seascape = config.depthsEnabled ? SeascapeTiles.from(pool, config.seascapeTilesUrl, config.soundingsEnabled ? new Soundings(pool, [netherlandsSoundings()]) : undefined) : undefined
const openMeteo = config.weatherService === 'open-meteo' ? new OpenMeteo({ apiKey: config.openMeteoApiKey, budget: new CallBudget(config.openMeteoCallsPerDay, { log: { warn: (obj, msg) => app.log.warn(obj, msg) } }) }) : undefined
// its tide is replaced by that of tide gauges (tides/)
const lakes = seascape && new Lakes(seascape)
const gauges = config.tidesEnabled && !config.simulatedWeather ? new TideGauges({ pool, url: config.tidesUrl }) : undefined
const tides = {
  water: lakes && ((lat: number, lon: number) => lakes.at(lat, lon)),
  log: { warn: (obj: object, msg: string) => app.log.warn(obj, msg) },
}
// its currents by Rijkswaterstaat's and BSH's where they reach (currents/; BSH first: Rijkswaterstaat's blocks go up to 10° E, where it has none), after them along the German coast by the tide alone (bight.ts), from the Channel Islands to Brest by Shom's atlas; what was worked out before they arrived is worked out again
const currentsArrived = () => {
  routeForecasts?.forget()
  app.live.notifyAll()
}
const currents =
  openMeteo && config.currentsEnabled && !config.simulatedWeather
    ? {
        forecast: new CurrentForecast({ pool, sources: [readyMade(), bsh(), rijkswaterstaat()], onStored: currentsArrived, log: tides.log }),
        constants: withGermanBight(new TidalConstants({ pool, load: loadConstants, onStored: currentsArrived, log: tides.log })),
        // high water comes from the tide gauges
        ...(gauges ? { atlas: new TidalAtlas({ gauges, onStored: currentsArrived, log: tides.log }) } : {}),
      }
    : undefined
const withCurrents = openMeteo && currents ? new CurrentWeather(openMeteo, { ...currents, ...tides }) : openMeteo
const weather = config.simulatedWeather ? new SimulatedWeather() : withCurrents && gauges ? new TidalWeather(withCurrents, gauges, tides) : withCurrents
// and with the wind's part, when a route has enough water
const levels = gauges && new WaterLevels({ pool, gauges, model: openMeteo, ...tides })
const external = { ...(geocoder ? { geocoder } : {}), ...(weather ? { weather } : {}) }
// one cache for the dashboards' weather and the worker's weather warnings
const weatherNow = weather ? new WeatherNow(weather) : undefined
// and one for the weather along routes and the worker's passage notifications
const routeForecasts = weather ? new RouteForecasts(weather) : undefined
// one for the worker and the lines being drawn
const seamapTiles = config.seamapEnabled ? new SeamapTiles({ pool, source: tileSource(config.seamapTilesUrl) }) : undefined
const depths = seascape ? new Depths(seascape, seamapTiles && ((wanted, signal) => seamapTiles.get(wanted, new Date(), signal))) : undefined
const registers = config.registersEnabled ? new WaterwayRegisters(pool, [netherlands()]) : undefined
const suggester =
  config.routingEnabled && config.depthsEnabled
    ? new Suggester({ atOnce: config.routingAtOnce ?? searchesAtOnce(), databaseUrl: config.databaseUrl, seascapeUrl: config.seascapeTilesUrl, soundings: config.soundingsEnabled, seamapUrl: config.seamapEnabled ? config.seamapTilesUrl : null })
    : undefined
const shared = { ...(depths ? { depths } : {}), ...(weatherNow ? { weatherNow } : {}), ...(routeForecasts ? { routeForecasts } : {}) }
const waterLevels: LevelsAt | undefined = levels ? (...at) => levels.at(...at) : config.simulatedWeather && config.tidesEnabled ? simulatedLevels : undefined
const tideMap = gauges && levels ? { gauges, wind: levels.wind.bind(levels) } : config.simulatedWeather && config.tidesEnabled ? { gauges: simulatedGauges } : undefined
const arrows = currents ? currentMap(currents.forecast, currents.constants, currents.atlas) : config.simulatedWeather && config.currentsEnabled ? simulatedCurrents : undefined
const app = buildApp({ config, pool, setup, ...(tideMap ? { tideMap } : {}), ...(arrows ? { currentMap: arrows } : {}), ...(waterLevels ? { waterLevels } : {}), onIngested: () => worker?.kick(), ...external, ...shared, ...(seamapTiles ? { seamapTiles } : {}), ...(suggester ? { suggester } : {}), ...(registers ? { registers } : {}) })
app.live.start()

const channels = config.notifyUrls.map((u) => parseChannel(u))
worker = new BackgroundWorker({
  pool,
  log: app.log.child({ component: 'worker' }),
  dispatchers: [
    new ServerChannels({ pool, channels, publicUrl: config.publicUrl, timeZone: config.notifyTimeZone, log: app.log.child({ component: 'notify' }) }),
    new WebPush({ pool, log: app.log.child({ component: 'push' }) }),
  ],
  // tracks, weather and places may have changed: refresh open dashboards
  onRun: () => app.live.notifyAll(),
  // bridges and locks along routes (0.22): only when switched on
  ...(seamapTiles ? { seamap: seamapTiles } : {}),
  ...(registers ? { registers } : {}),
  ...(config.shipRoutesEnabled ? { shipRoutes: new BalticRoutes(pool) } : {}),
  ...(suggester && seascape ? { ahead: new RoutingTiles({ pool, seascape, seamap: seamapTiles }) } : {}),
  onRoutesChecked: (boats) => boats.forEach((b) => app.live.notify(b)),
  ...external,
  ...shared,
})
if (config.simulatedWeather) {
  app.log.warn(`SIMULATED_WEATHER: weather${owmKey ? '' : ' and place names'} are test data (development only)`)
}
if (!owmKey && !config.simulatedWeather) app.log.warn('OPENWEATHERMAP_API_KEY not set: no track place names')
if (!weather) app.log.warn('WEATHER_SERVICE=off: no weather')
if (!config.seamapEnabled) app.log.info('SEAMAP_ENABLED=false: no bridges and locks along routes')
if (config.seamapEnabled && !config.registersEnabled) app.log.info('REGISTERS_ENABLED=false: no official registers of bridges and locks')
if (config.seamapEnabled && !config.shipRoutesEnabled) app.log.info('SHIP_ROUTES_ENABLED=false: ships\' routes in the Baltic only as OpenStreetMap has them')
if (weather && !config.simulatedWeather && !config.tidesEnabled) app.log.info('TIDES_ENABLED=false: tides from Open-Meteo, an hour or more off in places')
if (weather && !config.simulatedWeather && !config.currentsEnabled) app.log.info('CURRENTS_ENABLED=false: currents from Open-Meteo, far off near the coast')
if (!config.depthsEnabled) app.log.info('DEPTHS_ENABLED=false: no depths along routes')
if (config.depthsEnabled && !config.soundingsEnabled) app.log.info('SOUNDINGS_ENABLED=false: no official soundings')
if (config.routingEnabled && !config.depthsEnabled) app.log.warn('ROUTING_ENABLED needs the depths (DEPTHS_ENABLED=false): no suggested routes')
if (config.trustProxy === true) {
  app.log.warn('TRUST_PROXY=true believes every X-Forwarded-For entry, also ones a client writes itself: set the number of proxies in front instead (1 behind Traefik, Caddy or nginx)')
}
if (channels.length) {
  app.log.info({ channels: channels.map((c) => c.label) }, 'notifications to server channels')
  if (!config.publicUrl) app.log.info('PUBLIC_URL not set: server notifications have no link to the dashboard')
}

if (config.migrateOnStart) {
  const applied = await runMigrations(pool)
  if (applied.length) app.log.info({ applied }, 'migrations applied')
}

let closing = false
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, async () => {
    if (closing) return
    closing = true
    app.log.info({ signal }, 'shutting down')
    await app.close()
    await worker?.stop()
    await pool.end()
    process.exit(0)
  })
}

// Existing data is checked for GPS glitches once per MAX_SPEED_KN (after upgrades or a new setting).
const changed = await checkAllPositions(
  pool,
  outlierParams(config.maxSpeedKnots),
  (client, boatId, from, to) => rebuildTracks(client, boatId, from, to, DEFAULT_TRACK_PARAMS),
  withTrackLock,
)
if (changed) app.log.info({ boats: changed }, 'GPS glitches marked in existing data, tracks rebuilt')

await app.listen({ host: config.host, port: config.port })

// First run: tell the owner how to create the account (warn: also visible with LOG_LEVEL=warn).
// A chosen SETUP_CODE is never logged; a generated one is, since the log is where the owner finds it.
if (await setupNeeded(pool)) {
  app.log.warn(
    setup.from === 'env'
      ? 'No account yet: open the web app, it asks for the SETUP_CODE from your .env'
      : `No account yet: open the web app and enter the setup code ${setup.code} (or set SETUP_CODE in .env)`,
  )
}
worker.start()
