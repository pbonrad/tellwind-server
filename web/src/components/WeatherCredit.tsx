import type { WeatherObservation } from '../api/schema.gen.ts'
import { t } from '../i18n/index.ts'

/**
 * The weather service's credit: Open-Meteo's data are CC BY 4.0 and ask for this link wherever they
 * are shown; observations from before 0.13 came from OpenWeatherMap.
 */
export function WeatherCredit({ source }: { source: WeatherObservation['source'] }) {
  if (source === 'simulated') return null
  if (source === 'openweathermap') return <>{t('weather.creditOld')}</>
  return (
    <a href="https://open-meteo.com/" target="_blank" rel="noopener noreferrer">
      {t('weather.credit')}
    </a>
  )
}

/** The credits of the currents where Rijkswaterstaat's and BSH's models reach (server `currents/`; the ready-made files and BSH's are CC BY 4.0), under the current's charts. */
export function CurrentCredit() {
  return (
    <>
      <a href="https://github.com/marcelrv/signalk-router-data" target="_blank" rel="noopener noreferrer">
        {t('weather.creditCurrent')}
      </a>
      {' · '}
      <a href="https://www.bsh.de/EN/DATA/Predictions/Currents/Surface_currents_for_sailors/surface_currents_for_sailors_node.html" target="_blank" rel="noopener noreferrer">
        {t('weather.creditCurrentBsh')}
      </a>
    </>
  )
}

/** The tide gauges' credit (0.36.0; Slackwater, mostly TICON-4: CC BY, some of it non-commercial), where the tide is shown. */
export function TideCredit() {
  return (
    <a href="https://openwaters.io/tides/database" target="_blank" rel="noopener noreferrer">
      {t('weather.creditTide')}
    </a>
  )
}
