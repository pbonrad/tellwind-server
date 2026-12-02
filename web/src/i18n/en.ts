/**
 * English interface texts. Every text the app shows lives in a file like this one; another language
 * is another file with the same keys (`Messages`), registered in `index.ts`.
 *
 * `{name}` is replaced by a value. Keys ending in `_one` / `_other` are plural forms, chosen by
 * `count` (Intl.PluralRules); languages with more forms add `_few`, `_many` … as needed.
 */
export const en = {
  'app.name': 'Tellwind',
  'app.tagline': 'Follow the boat',
  'app.loading': 'Loading…',
  'app.skipToContent': 'Skip to content',

  'nav.main': 'Main',
  'nav.dashboard': 'Dashboard',
  'nav.tracks': 'Tracks',
  'nav.trips': 'Trips',
  'nav.imports': 'Imports',

  'boat.unnamed': 'Unnamed boat',
  'boat.switch': 'Boat',

  'login.title': 'Log in',
  'login.username': 'Username',
  'login.password': 'Password',
  'login.submit': 'Log in',
  'login.submitting': 'Logging in…',
  'login.failed': 'Wrong username or password.',
  'login.rateLimited': 'Too many attempts. Please try again in a few minutes.',
  'login.error': 'Logging in did not work: {message}',

  'theme.toDark': 'Switch to dark mode',
  'theme.toLight': 'Switch to light mode',

  'user.menu': 'Account',
  'user.signedInAs': 'Logged in as {username}',
  'user.logout': 'Log out',

  'noBoats.title': 'No boat yet',
  'noBoats.text':
    'A boat appears here once the Tellwind Logger plugin has uploaded data, or after creating its API key on the server:',

  'comingSoon.title': 'Coming soon',
  'comingSoon.text': 'This part of Tellwind is not built yet.',

  'status.sailing': 'Sailing',
  'status.moored': 'Moored',
  'status.offline': 'Offline',
  'status.lastSeen': 'last seen {when}',
  'status.neverSeen': 'no data received yet',

  'live.connecting': 'Connecting…',
  'live.live': 'Live',
  'live.offline': 'Reconnecting…',
  'live.connecting.hint': 'Connecting to the server for live updates.',
  'live.live.hint': 'New data appears here as soon as the boat sends it.',
  'live.offline.hint': 'The live connection was lost; trying again. The values shown may be out of date.',

  'dash.noData.title': 'No data from the boat yet',
  'dash.noData.text':
    'The map, track and instruments appear once the Tellwind Logger plugin on board has uploaded its first snapshots.',
  'dash.valuesFrom': 'The boat is offline. Values from {time}.',
  'dash.conditions': 'Conditions',
  'dash.air': 'Air',
  'dash.trueWind': 'True wind',
  'dash.windFrom': 'Wind from {dir}',
  'dash.depth': 'Depth',
  'dash.currentTrack': 'Current track',
  'dash.lastTrack': 'Last track',
  'dash.duration': 'Duration',
  'dash.distance': 'Distance',
  'dash.avgSpeed': 'Average',
  'dash.underway': 'Under way',
  'dash.instruments': 'Instruments',
  'dash.sog': 'Speed',
  'dash.heading': 'Heading',
  'dash.headingMagnetic': 'Heading (mag.)',
  'dash.cog': 'Course',
  'dash.values': 'Boat values',

  'wind.aws': 'AWS',
  'wind.port': 'port',
  'wind.starboard': 'starboard',
  'wind.noData': 'Apparent wind: no data',
  'wind.dialLabel': 'Apparent wind {angle}° {side}, {speed}',

  'tile.stw': 'Speed through water',
  'tile.cog': 'Course over ground',
  'tile.avgSog': 'Average speed',
  'tile.maxSog': 'Top speed',
  'tile.twa': 'True wind angle',
  'tile.heel': 'Heel',

  'tabs.label': 'Details',
  'tabs.instruments': 'Instruments',
  'tabs.history': 'History',
  'tabs.weather': 'Weather',

  'history.title': 'History',
  'history.range': 'Time range',
  'history.track': 'Track',
  'history.6h': '6 h',
  'history.24h': '24 h',
  'history.latest': 'Newest values · touch or point at a chart for earlier ones',
  'history.empty': 'No speed or wind values in this time range.',
  'history.speed': 'Speed',
  'history.wind': 'Wind',
  'history.summary': '{name} average {avg} kn, highest {max} kn',

  'battery.title': 'Batteries',
  'battery.house': 'House',
  'battery.starter': 'Starter',
  'battery.soc': '{name} battery state of charge',
  'battery.charging': 'charging',
  'battery.discharging': 'discharging',
  'battery.low': 'low',
  'battery.critical': 'very low',

  'weather.title': 'Weather',
  'weather.feelsLike': 'Feels like',
  'weather.wind': 'Wind',
  'weather.from': 'from',
  'weather.gusts': 'Gusts',
  'weather.pressure': 'Pressure',
  'weather.humidity': 'Humidity',
  'weather.clouds': 'Clouds',
  'weather.visibility': 'Visibility',
  'weather.rain': 'Rain',
  'weather.source': 'OpenWeatherMap at the boat’s position, {when}',
  'weather.sourceSimulated': 'Simulated weather (test data from a development server), {when}',

  'map.label': 'Map',
  'map.start': 'Start',
  'map.end': 'End',
  'map.boat': 'Boat',
  'map.showAll': 'Show all',
  'map.follow': 'Follow boat',
  'map.style.label': 'Map style',
  'map.style.nautical': 'Nautical',
  'map.style.nauticalHint': 'Calm base map with buoys, lights and fairways',
  'map.style.standard': 'Standard',
  'map.style.standardHint': 'Regular map with roads, towns and parks',

  'share.title': 'Shared trip',
  'share.comingSoon': 'Shared pages are not built yet.',

  'error.title': 'Something went wrong',
  'error.notFound': 'This page does not exist.',
  'error.backHome': 'Back to the start',
  'error.retry': 'Try again',
  'error.offline': 'The server cannot be reached. Check the connection and try again.',

  'count.tracks_one': '{count} track',
  'count.tracks_other': '{count} tracks',
} as const

export type MessageKey = keyof typeof en
export type Messages = Record<MessageKey, string>
