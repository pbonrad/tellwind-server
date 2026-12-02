import type { ReactNode } from 'react'

/**
 * Weather icons for OpenWeatherMap's icon codes (`01d` … `50n`), drawn here as line icons in the
 * app's style: no requests to openweathermap.org (privacy on shared pages, works offline), and
 * they follow light/dark. Nine conditions, each by day and by night:
 * https://openweathermap.org/weather-conditions#Icon-list
 */
export type WeatherKind = 'clear' | 'few' | 'scattered' | 'broken' | 'shower' | 'rain' | 'thunder' | 'snow' | 'mist'

const BY_CODE: Record<string, WeatherKind> = {
  '01': 'clear',
  '02': 'few',
  '03': 'scattered',
  '04': 'broken',
  '09': 'shower',
  '10': 'rain',
  '11': 'thunder',
  '13': 'snow',
  '50': 'mist',
}

/** Condition and day/night from an icon code; else from the condition id (day assumed). */
export function weatherKind(icon: string | null, conditionId?: number | null): { kind: WeatherKind; night: boolean } | null {
  const m = icon ? /^(\d\d)([dn])$/.exec(icon) : null
  if (m && BY_CODE[m[1]!]) return { kind: BY_CODE[m[1]!]!, night: m[2] === 'n' }
  if (conditionId == null) return null
  const id = conditionId
  const kind: WeatherKind | null =
    id >= 200 && id < 300
      ? 'thunder'
      : id >= 300 && id < 400
        ? 'shower'
        : id === 511 || (id >= 600 && id < 700)
          ? 'snow'
          : id >= 500 && id <= 504
            ? 'rain'
            : id >= 500 && id < 600
              ? 'shower'
              : id >= 700 && id < 800
                ? 'mist'
                : id === 800
                  ? 'clear'
                  : id === 801
                    ? 'few'
                    : id === 802
                      ? 'scattered'
                      : id === 803 || id === 804
                        ? 'broken'
                        : null
  return kind ? { kind, night: false } : null
}

const CLOUD = 'M6.5 19h11a4 4 0 0 0 .5-7.97A6 6 0 0 0 6.6 12.1 3.5 3.5 0 0 0 6.5 19z'
const MOON = 'M19 14.6A7.5 7.5 0 1 1 9.4 5a6 6 0 0 0 9.6 9.6z'

function Sun({ cx = 12, cy = 12, r = 4, ray = 3 }: { cx?: number; cy?: number; r?: number; ray?: number }) {
  const rays = Array.from({ length: 8 }, (_, i) => {
    const a = (i * Math.PI) / 4
    const [c, s] = [Math.cos(a), Math.sin(a)]
    const f = (v: number) => Number(v.toFixed(2))
    return `M${f(cx + c * (r + 1.6))} ${f(cy + s * (r + 1.6))}L${f(cx + c * (r + 1.6 + ray))} ${f(cy + s * (r + 1.6 + ray))}`
  }).join('')
  return (
    <g className="wi-sun">
      <circle cx={cx} cy={cy} r={r} />
      <path d={rays} />
    </g>
  )
}

/** Sun or moon behind a cloud, top left (few clouds, rain with sun). */
function Peek({ night }: { night: boolean }) {
  return night ? (
    <path className="wi-moon" d={MOON} transform="translate(-1.5 -2.5) scale(0.62)" />
  ) : (
    <Sun cx={7.5} cy={7.5} r={2.8} ray={1.8} />
  )
}

function Cloud({ up = 0, back = false }: { up?: number; back?: boolean }) {
  return <path className={back ? 'wi-cloud wi-cloud-back' : 'wi-cloud'} d={CLOUD} transform={up ? `translate(0 ${-up})` : undefined} />
}

const DRAWINGS: Record<WeatherKind, (night: boolean) => ReactNode> = {
  clear: (night) => (night ? <path className="wi-moon" d={MOON} /> : <Sun />),
  few: (night) => (
    <>
      <Peek night={night} />
      <path className="wi-cloud" d={CLOUD} transform="translate(4.2 3.2) scale(0.8)" />
    </>
  ),
  scattered: () => <Cloud up={1.5} />,
  broken: () => (
    <>
      <path className="wi-cloud wi-cloud-back" d={CLOUD} transform="translate(-2.5 -5) scale(0.85)" />
      <Cloud up={0} />
    </>
  ),
  shower: () => (
    <>
      <Cloud up={4} />
      <path className="wi-rain" d="M8.5 18.5l-1.5 3.5M12.5 18.5l-1.5 3.5M16.5 18.5l-1.5 3.5" />
    </>
  ),
  rain: (night) => (
    <>
      <Peek night={night} />
      <path className="wi-cloud" d={CLOUD} transform="translate(2.4 -1.2) scale(0.9)" />
      <path className="wi-rain" d="M10 19.5l-1 2.5M14 19.5l-1 2.5" />
    </>
  ),
  thunder: () => (
    <>
      <Cloud up={4} />
      <path className="wi-bolt" d="M12.8 15.5l-2.8 4h3l-2.2 3.5" />
    </>
  ),
  snow: () => (
    <>
      <Cloud up={4} />
      <g className="wi-snow">
        <circle cx="8.5" cy="19.5" r="0.9" />
        <circle cx="12.5" cy="21.5" r="0.9" />
        <circle cx="16.5" cy="19.5" r="0.9" />
      </g>
    </>
  ),
  mist: () => <path className="wi-mist" d="M4 8h16M3 12h18M5 16h14M7 20h10" />,
}

/**
 * The icon for an observation. `label` (e.g. the description) makes it an image with a name;
 * without it, it is decoration next to text that says the same.
 */
export function WeatherIcon({
  icon,
  conditionId,
  size = 24,
  label,
}: {
  icon: string | null
  conditionId?: number | null
  size?: number
  label?: string
}) {
  const w = weatherKind(icon, conditionId)
  if (!w) return null
  return (
    <svg
      className={`weather-icon wi-${w.kind}${w.night ? ' wi-night' : ''}`}
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      strokeWidth={1.6}
      strokeLinecap="round"
      strokeLinejoin="round"
      data-kind={w.kind}
      {...(label ? { role: 'img', 'aria-label': label } : { 'aria-hidden': true })}
    >
      {DRAWINGS[w.kind](w.night)}
    </svg>
  )
}
