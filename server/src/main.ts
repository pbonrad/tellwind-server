import { buildApp } from './app.ts'
import { loadConfig } from './config.ts'
import { createPool } from './db.ts'
import { runMigrations } from './migrate.ts'
import { OpenWeatherMapGeocoder } from './tracks/geocode.ts'
import { TrackWorker } from './tracks/worker.ts'

const config = loadConfig()
const pool = createPool(config.databaseUrl)

let worker: TrackWorker | undefined
const app = buildApp({ config, pool, onIngested: () => worker?.kick() })

worker = new TrackWorker({
  pool,
  log: app.log.child({ component: 'tracks' }),
  ...(config.openWeatherMapApiKey ? { geocoder: new OpenWeatherMapGeocoder(config.openWeatherMapApiKey) } : {}),
})
if (!config.openWeatherMapApiKey) app.log.warn('OPENWEATHERMAP_API_KEY not set: track places will stay empty')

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

await app.listen({ host: config.host, port: config.port })
worker.start()
