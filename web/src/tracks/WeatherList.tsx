import type { WeatherObservation } from "../api/schema.gen.ts";
import { WeatherIcon } from "../components/WeatherIcon.tsx";
import { formatTime } from "../format/time.ts";
import { format } from "../format/units.ts";
import { t } from "../i18n/index.ts";
import { WeatherCredit } from "../components/WeatherCredit.tsx";
import { WindArrow } from "../components/WindArrow.tsx";

/** The weather recorded along a track, one row per observation (track page, dashboard, share pages). */
export function WeatherList({
  weather,
  title,
}: {
  weather: WeatherObservation[];
  title?: string;
}) {
  return (
    <section className="weather-track" aria-label={title ?? t("track.weather")}>
      {title ? <h2 className="section-label">{title}</h2> : null}
      <ul>
        {weather.map((w) => (
          <li key={w.recordTs}>
            <span className="weather-track-time">{formatTime(w.recordTs)}</span>
            <WeatherIcon
              icon={w.icon}
              conditionId={w.conditionId}
              size={26}
              label={w.description ?? w.condition ?? undefined}
            />
            <span className="weather-track-temp">
              {format("temperature", w.temperature)}
            </span>
            {/* an arrow instead of degrees, like the weather card and the forecast (the degrees for screen readers) */}
            <span className="weather-track-wind">
              <WindArrow from={w.windDirection} />
              {format("windSpeed", w.windSpeed)}
              {w.windDirection !== null ? (
                <span className="visually-hidden">
                  {" "}
                  {t("weather.from")} {format("bearing", w.windDirection)}
                </span>
              ) : null}
            </span>
            <span className="weather-track-sea">
              {w.waves?.height != null ? (
                <span className="weather-track-waves">
                  <span className="visually-hidden">{t("weather.waves")} </span>
                  <WaveGlyph />
                  <WindArrow from={w.waves.direction} />
                  {format("waveHeight", w.waves.height)}
                  {w.waves.direction !== null ? (
                    <span className="visually-hidden">
                      {" "}
                      {t("weather.from")} {format("bearing", w.waves.direction)}
                    </span>
                  ) : null}
                </span>
              ) : null}
              {/* the water current (0.13.1): its arrow points where the water flows */}
              {w.waterCurrent?.drift != null ? (
                <span
                  className="weather-track-waves"
                  title={t("weather.currentHint")}
                >
                  <span className="visually-hidden">
                    {t("weather.current")}{" "}
                  </span>
                  <CurrentGlyph />
                  {w.waterCurrent.set !== null ? (
                    <WindArrow from={w.waterCurrent.set + Math.PI} />
                  ) : null}
                  {format("speed", w.waterCurrent.drift)}
                  {w.waterCurrent.set !== null ? (
                    <span className="visually-hidden">
                      {" "}
                      {t("weather.currentTo")}{" "}
                      {format("bearing", w.waterCurrent.set)}
                    </span>
                  ) : null}
                </span>
              ) : null}
            </span>
          </li>
        ))}
      </ul>
      {credit(weather)}
    </section>
  );
}

/** The credit for the services the list's weather came from (Open-Meteo asks for it wherever its data are shown). */
function credit(weather: WeatherObservation[]) {
  const sources = new Set(weather.map((w) => w.source));
  if (!sources.has("open-meteo") && !sources.has("openweathermap")) return null;
  return (
    <p className="weather-source muted">
      {sources.has("open-meteo") ? <WeatherCredit source="open-meteo" /> : null}
      {sources.has("open-meteo") && sources.has("openweathermap")
        ? " · "
        : null}
      {sources.has("openweathermap") ? (
        <WeatherCredit source="openweathermap" />
      ) : null}
    </p>
  );
}

/** Two small waves (the words are there for screen readers). */
export function WaveGlyph() {
  return (
    <svg
      className="wave-glyph"
      width="16"
      height="10"
      viewBox="0 0 16 10"
      aria-hidden="true"
    >
      <path
        d="M1 4c2-2.5 3.5-2.5 5 0s3 2.5 5 0 3-2.5 4 0M1 8.5c2-2.5 3.5-2.5 5 0s3 2.5 5 0 3-2.5 4 0"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinecap="round"
      />
    </svg>
  );
}

/** Three streaming lines: the water current (the words are there for screen readers). */
export function CurrentGlyph() {
  return (
    <svg
      className="wave-glyph"
      width="16"
      height="10"
      viewBox="0 0 16 10"
      aria-hidden="true"
    >
      <path
        d="M1 2h9M4 5h11M1 8h9"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinecap="round"
      />
    </svg>
  );
}
