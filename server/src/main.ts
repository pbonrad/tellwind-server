import { buildApp } from './app.ts'
import { setupCodeFor, setupNeeded } from './auth/setup.ts'
import { loadConfig } from './config.ts'
import { createPool } from './db.ts'
import { runMigrations } from './migrate.ts'
import { OpenWeatherMapGeocoder, OpenWeatherMapWeather } from './openweathermap.ts'
import { SimulatedGeocoder, SimulatedWeather } from './sim/fake-weather.ts'
import { BackgroundWorker } from './worker.ts'
import { withTrackLock } from './tracks/lock.ts'
import { checkAllPositions, outlierParams } from './tracks/outliers.ts'
import { DEFAULT_TRACK_PARAMS } from './tracks/params.ts'
import { rebuildTracks } from './tracks/rebuild.ts'

const config = loadConfig()
const pool = createPool(config.databaseUrl)

let worker: BackgroundWorker | undefined
const setup = setupCodeFor(config.setupCode)
const owmKey = config.openWeatherMapApiKey
// place names and weather: OpenWeatherMap, test data in development, else none
const external = owmKey
  ? { geocoder: new OpenWeatherMapGeocoder(owmKey), weather: new OpenWeatherMapWeather(owmKey) }
  : config.simulatedWeather
    ? { geocoder: new SimulatedGeocoder(), weather: new SimulatedWeather() }
    : {}
const app = buildApp({ config, pool, setup, onIngested: () => worker?.kick(), ...(external.geocoder ? { geocoder: external.geocoder } : {}) })
app.live.start()

worker = new BackgroundWorker({
  pool,
  log: app.log.child({ component: 'worker' }),
  // tracks, weather and places may have changed: refresh open dashboards
  onRun: () => app.live.notifyAll(),
  ...external,
})
if (owmKey && config.simulatedWeather) app.log.warn('SIMULATED_WEATHER ignored: OPENWEATHERMAP_API_KEY is set')
else if (config.simulatedWeather) app.log.warn('SIMULATED_WEATHER: weather and place names are test data (development only)')
else if (!owmKey) app.log.warn('OPENWEATHERMAP_API_KEY not set: no weather and no track place names')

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
