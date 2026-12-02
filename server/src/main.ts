import { buildApp } from './app.ts'
import { loadConfig } from './config.ts'
import { createPool } from './db.ts'
import { runMigrations } from './migrate.ts'
import { OpenWeatherMapGeocoder, OpenWeatherMapWeather } from './openweathermap.ts'
import { BackgroundWorker } from './worker.ts'
import { withTrackLock } from './tracks/lock.ts'
import { checkAllPositions, outlierParams } from './tracks/outliers.ts'
import { DEFAULT_TRACK_PARAMS } from './tracks/params.ts'
import { rebuildTracks } from './tracks/rebuild.ts'

const config = loadConfig()
const pool = createPool(config.databaseUrl)

let worker: BackgroundWorker | undefined
const app = buildApp({ config, pool, onIngested: () => worker?.kick() })
app.live.start()

const owmKey = config.openWeatherMapApiKey
worker = new BackgroundWorker({
  pool,
  log: app.log.child({ component: 'worker' }),
  // tracks, weather and places may have changed: refresh open dashboards
  onRun: () => app.live.notifyAll(),
  ...(owmKey ? { geocoder: new OpenWeatherMapGeocoder(owmKey), weather: new OpenWeatherMapWeather(owmKey) } : {}),
})
if (!owmKey) app.log.warn('OPENWEATHERMAP_API_KEY not set: no weather and no track place names')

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
worker.start()
