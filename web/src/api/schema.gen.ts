// Generated from contract/api.yaml by scripts/gen-api-types.mjs (npm run gen:api -w web). Do not edit.
/* eslint-disable */

export type ErrorBody = {
  error: string
  message?: string
}

export type LoginRequest = {
  username: string
  password: string
}

export type SetupState = {
  /** No account exists yet: the web app offers the setup page. */
  needed: boolean
  /** `env`: SETUP_CODE in the .env file; `log`: generated, written to the server log. */
  codeFrom: "env" | "log"
}

export type CrewMember = {
  userId: string
  username: string
  addedAt: string
  /** Last use of one of their sessions (to the hour). */
  lastSeenAt: string | null
  /** false = deactivated: cannot log in. */
  active: boolean
  /** The account belongs to this boat alone (owns no boat, crew nowhere else), so the owner may deactivate or delete it; otherwise only take it off this boat. */
  manageable: boolean
  /** Share links this member made on this boat (working or expired). Deactivating or removing the member deletes them. */
  shareLinks: number
}

export type Invite = {
  id: string
  /** For whom, e.g. a name. */
  note: string | null
  createdAt: string
  expiresAt: string
}

export type Crew = {
  owner: string | null
  members: CrewMember[]
  /** Open ones, newest first. */
  invites: Invite[]
}

export type CrewUpdate = {
  active: boolean
}

export type InviteCreate = {
  note?: string
}

export type InviteInfo = {
  boatName: string | null
  owner: string | null
  expiresAt: string
  /** The account logged in on this device, if any. */
  user: null | {
    username: string
  }
}

export type InviteAccept = {
  username?: string
  password?: string
}

export type PasswordChange = {
  currentPassword: string
  newPassword: string
}

export type SetupRequest = {
  code: string
  username: string
  password: string
}

export type Session = {
  /** Tellwind's version (only for logged-in users). */
  version: string
  /** Routes can be suggested (0.33, ROUTING_ENABLED). */
  suggestRoutes?: boolean
  user: {
    username: string
    units: Units
  }
}

/** A track named by the statistics (records), with what its link and label need. */
export type StatsTrack = {
  id: string
  start: string
  end: string
  startPlace: Place
  endPlace: Place
  /** m */
  distance: number
  durationSeconds: number
}

export type StatsRecord = null | {
  /** m/s */
  value: number
  track: StatsTrack
}

export type StatsPeriod = {
  year: number
  /** null in the all-years view (one row per year). */
  month: number | null
  tracks: number
  /** m */
  distance: number
  underwaySeconds: number
  /** Calendar days with time under way. */
  days: number
}

export type Stats = {
  /** Years with tracks, newest first. */
  years: number[]
  /** The year shown; null = all years. */
  year: number | null
  totals: {
    tracks: number
    /** m */
    distance: number
    underwaySeconds: number
    /** Sailed and motored, summed over the tracks that have a split; null when none has. */
    engine: null | EngineSplit
    /** Calendar days (in the time zone) with time under way; a passage over three days counts three. */
    days: number
  }
  records: {
    /** Highest SOG (interval peak, GPS glitches left out). */
    topSpeed: StatsRecord
    /** Highest true wind (interval average). */
    strongestWind: StatsRecord
    /** Highest true wind gust (interval maximum). */
    strongestGust: StatsRecord
    longestDistance: null | StatsTrack
  }
  /** Countries where tracks started or ended, most tracks first. */
  countries: {
    /** ISO 3166-1 alpha-2 */
    code: string
    tracks: number
  }[]
  /** Places tracks started or ended at (by name and country, else by position within ~1 km), most tracks first. */
  places: {
    name: string | null
    country: string | null
    latitude: number
    longitude: number
    tracks: number
  }[]
  /** A year's months with tracks, or the years (all-years view), oldest first. */
  periods: StatsPeriod[]
  /** All tracks, simplified, for the map. */
  lines: null | MultiLineString
}

export type OnBoardAddress = {
  /** The Signal K server on board as an https address without a path (`https://boat.local:3443`); null = none. */
  address: string | null
}

/**
 * How the web app shows values (they are stored and served in SI units). Per user; share
 * pages have their own choice in the browser. Wind speed is separate from boat speed.
 */
export type Units = {
  /** Boat speed. */
  speed: "kn" | "kmh" | "mph"
  wind: "kn" | "ms" | "kmh"
  distance: "nm" | "km" | "mi"
  /** fm = fathoms. */
  depth: "m" | "ft" | "fm"
  temperature: "c" | "f"
  pressure: "hpa" | "inhg"
}

export type Boat = {
  id: string
  name: string | null
  /** Signal K self id, e.g. urn:mrn:signalk:uuid:…; null until the first upload. */
  signalkId: string | null
}

export type BoatInput = {
  /** Not blank. */
  name: string
}

export type SourceInput = {
  source: "signalk" | "phone"
}

export type PhoneInput = {
  /** The phone's name, e.g. Anna's iPhone. */
  name: string
  app: "traccar" | "owntracks"
}

export type Phone = {
  id: string
  name: string
  app: "traccar" | "owntracks"
  /** Whose phone it is. */
  username: string
  createdAt: string
  /** Last position received. */
  lastUsedAt: string | null
  /** The app that last sent from it: its User-Agent, as sent. */
  client: string | null
  /** The logged-in user's own phone. */
  mine: boolean
}

export type ApiKey = {
  /** First characters of the key, to recognise it. */
  prefix: string
  createdAt: string
  /** Last upload with this key. */
  lastUsedAt: string | null
  /** The plugin that last uploaded with it: its User-Agent, e.g. `signalk-tellwind/0.2.3`. */
  client: string | null
}

/** A boat as the logged-in user sees it. */
export type UserBoat = Boat & {
  /** m/s: the owner's planning speed for the weather along a planned route (release 0.16); null = unset (the web app assumes 5 kn). Set with `PATCH …/details`. */
  planningSpeed: number | null
  /** m/s: distance over time of all the boat's finished tracks, shown as a hint where the planning speed is entered; null without tracks. */
  averageSpeed: number | null
  /** What the boat's Signal K reported last, also where the owner's values differ (owner only; null for crew or before a report). */
  signalkDetails: null | {
    values: {
      mmsi?: string
      callsign?: string
      length?: number
      beam?: number
      draft?: number
      airHeight?: number
    }
    reportedAt: string
  }
  /** The home harbour (the boat's berth); null = not set. */
  home: null | {
    latitude: number
    longitude: number
    setAt: string
  }
  details: BoatDetails
  /** The fields of `details` that come from Signal K (the owner left them empty). */
  detailsFromSignalK: BoatDetailField[]
  /** Engine detection; null = off. */
  engine: null | EngineSetting
  /** What the boat records with: the Signal K plugin or phones (tracker apps). */
  source: "signalk" | "phone"
  /** Crew may do everything except the owner's things (boat name, API key, imports, crew and invites). */
  role: "owner" | "crew"
  /** The owner's username. */
  owner: string | null
}

export type BoatDetailField = "model" | "homePort" | "yearBuilt" | "mmsi" | "callsign" | "length" | "beam" | "draft" | "airHeight"

/** The owner's values, else what the boat's Signal K reports; null = unknown. Lengths in metres. */
export type BoatDetails = {
  /** E.g. "Hallberg-Rassy 31". */
  model: string | null
  homePort: string | null
  yearBuilt: number | null
  mmsi: string | null
  callsign: string | null
  /** m, length overall. */
  length: number | null
  /** m */
  beam: number | null
  /** m, maximum draft. */
  draft: number | null
  /** m, highest point above the waterline. */
  airHeight: number | null
}

/** Fields to change; null or "" clears one. Lengths in metres (1 cm precision). */
export type BoatDetailsChange = {
  model?: string | null
  homePort?: string | null
  yearBuilt?: number | null
  mmsi?: string | null
  callsign?: string | null
  length?: number | null
  beam?: number | null
  draft?: number | null
  airHeight?: number | null
  /** m/s, 0.5 … 25: the speed the weather along a planned route assumes (a setting, not shown with the details). */
  planningSpeed?: number | null
}

export type EngineSetting = {
  /** The battery `<id>` (`electrical.batteries.<id>.voltage`). */
  battery: string
  /** V: above it (interval average) the engine counts as running. */
  threshold: number
}

/**
 * What owner and crew choose (2027-01-01). `passages`: the boat leaves, what to expect then, the forecast on the way gets worse, another
 * destination, no destination set, another country, the boat arrives. `boat`: offline, online again, a low battery, a weather warning
 * (held back while a passage is watched from those who have `passages` on).
 */
export type NotifySwitch = "passages" | "boat"

export type NotifySwitches = {
  passages: boolean
  boat: boolean
}

export type WeatherAlertSettings = {
  /** Warn of gusts from this speed on (knots). */
  gustKn: number
  /** Warn of thunderstorms. */
  thunder: boolean
}

/** One forecast hour's values (Signal K units). */
export type RouteWeatherValues = {
  /** The forecast hour. */
  ts: string
  /** K */
  temperature: number | null
  /** K, as it feels with wind and humidity (0.18) */
  feelsLike: number | null
  /** m/s */
  windSpeed: number | null
  /** rad, where the wind comes from */
  windDirection: number | null
  /** m/s */
  windGust: number | null
  /** Chance of precipitation, 0..1. */
  precipitation: number | null
  /** mm in the hour */
  rain1h: number | null
  conditionId: number | null
  description: string | null
  icon: string | null
  /** m (0.18) */
  visibility: number | null
  /** m */
  waveHeight: number | null
  /** rad, where the waves come from */
  waveDirection: number | null
  /** Mean period (s). */
  wavePeriod: number | null
  /** Peak period (s; 0.18). */
  wavePeakPeriod: number | null
  /** m/s (model estimate) */
  currentDrift: number | null
  /** rad, where the current flows to */
  currentSet: number | null
  /** The current is Open-Meteo's, less certain than the better ones (true or missing). */
  currentRough?: boolean
  /** m above mean sea level, tides included (0.18; since 0.36.0 from tide gauges where there are any, else a model; not for navigation) */
  seaLevel: number | null
}

export type HarbourTideTurn = {
  kind: "high" | "low"
  ts: string
  /** m above mean sea level */
  height: number
}

/**
 * How demanding a passage is (release 0.18, numbers tuned in 0.18.1; for planning, not for navigation), over
 * the passing times at the points: the stronger of the wind (strongest sustained wind in whole knots, on
 * Beaufort's edges: under 11 / 17 / 22 / 28 / over; or, since 0.19.1, the strongest gust on bands 1.5 times as
 * high: under 17 / 26 / 33 / 42 / over, whichever is higher)
 * and the sea (highest wave, Douglas: under 0.5 / 1.25 / 2.5 / 4 m / over), plus one level, at most 5, for a
 * broken sea (wind against tide or short chop that is not following). Since 0.18.1 per passing point: the
 * level is the worst point's own (the `level` of RouteWeatherPoint, the line's colour), so the two agree.
 */
export type RouteRating = {
  /** 1 easy, 2 light, 3 sustained, 4 demanding, 5 dangerous; null without any forecast on the passage. */
  level: number | null
  /**
   * What sets the level (0.18.1): every axis that reaches it, with its worst value on the passage; where
   * only a broken sea lifts the level, the axes one below it there and the broken sea. Null with the level.
   */
  setBy: null | {
    /** The strongest sustained wind (m/s) where the wind sets the level; else null. */
    wind: number | null
    /** The strongest gust (m/s) where the gusts set the level (0.19.1); else null. */
    gust: number | null
    /** The highest significant wave (m) where the sea sets the level; else null. */
    waveHeight: number | null
    /** The broken sea that lifts the level where no axis reaches it alone; else null. */
    broken: "windAgainstTide" | "shortChop" | null
  }
  /** The wind axis at its worst on the passage: the sustained wind or the gusts, whichever is higher (0.19.1). */
  windLevel: number | null
  /** The sea axis at its worst on the passage. */
  seaLevel: number | null
  /** Wind against tide or short chop (not following) somewhere: one level added there. */
  broken: boolean
  /** The last passing time with a forecast, where the forecast ends before the arrival. */
  coveredUntil: string | null
  warnings: RouteRatingWarning[]
}

/**
 * An alert over a stretch of the passage (0.18). In order of importance (0.18.1): those that count first, then
 * thunder, strongCurrent, upwind, gusts, lightWind, shortChop from astern, rain, visibility, darkArrival; within each by time.
 */
export type RouteRatingWarning = {
  /**
   * wind ≥ 22 kn, sea ≥ 1.25 m, windAgainstTide (a current flowing 120° or more from where the wind blows
   * to: ≥ 1 kn under a wind of ≥ 15 kn, or ≥ 2 kn under ≥ 10 kn), shortChop (waves ≥ 1 m, height / peak
   * period² > 0.06; not rated without a peak period), gusts ≥ 26 kn, thunder,
   * rain ≥ 4 mm in an hour, visibility under 1 nm, darkArrival (the arrival between sunset and sunrise; `afterDusk` tells the twilight from the dark),
   * upwind (2026-12-17: the true wind under 45° off the bow, so the course needs tacking), lightWind (sustained
   * wind under 7 kn); these two only for stretches of at least 2 nm, never counted in the level.
   * strongCurrent (0.37, planned passages only): where the current leaves the boat less than 0.5 kn over ground, from the first such
   * place to the last; the times count on 0.5 kn there. No peak, never counted in the level.
   */
  kind: "wind" | "sea" | "windAgainstTide" | "shortChop" | "gusts" | "thunder" | "rain" | "visibility" | "darkArrival" | "upwind" | "lightWind" | "strongCurrent"
  /** The first passing time with it (the arrival for darkArrival). */
  from: string
  to: string
  /** m from the departure; not shown yet, kept for marking the stretch on a map (0.19, weather on tracks). */
  fromAlong: number
  toAlong: number
  /** The strongest value (Signal K units; the lowest for visibility, lightWind and upwind, whose value is the wind's angle off the bow in rad); null for thunder, darkArrival and strongCurrent. */
  peak: number | null
  /** When it is reached; for darkArrival the sunset before the arrival (null in a polar night). */
  peakAt: string | null
  /** It sets or raises the level (wind, sea, wind against tide, short chop that is not following; gusts where they raise a place's level above its sustained wind and sea, 0.19.1). */
  counts: boolean
  /** gusts only (0.18.1): the mean wind (m/s) where the gusts peak; null where unknown. */
  wind?: number | null
  /** darkArrival only (0.18.1): past civil dusk (sun 6° below the horizon); false in the twilight after sunset or before sunrise. */
  afterDusk?: boolean
  /** darkArrival only: in the twilight before sunrise, not the one after sunset. */
  beforeSunrise?: boolean
  /** darkArrival only (0.18.1): the next sunrise; null in a polar night. */
  sunrise?: string | null
  /** upwind and lightWind only: the distance along the passage with it (m). */
  distance?: number
}

/** High and low water at a harbour of the passage (0.18): the turn last before and the first after the departure or arrival, within 13 hours; null where the sea level there moves less than 0.3 m or is unknown. */
export type HarbourTide = null | {
  before: null | HarbourTideTurn
  after: null | HarbourTideTurn
}

export type RouteWeatherPoint = {
  /** m from the departure along the route */
  along: number
  position: Position
  /** When the boat passes. */
  ts: string
  /** rad: the direction sailed there (0.17: the wind angle to the course) */
  direction: number
  /** Null beyond the forecast. */
  weather: null | RouteWeatherValues
  /** The rating's level there (0.18), the route line's colour; null beyond the forecast. */
  level: number | null
}

export type RouteWeatherSample = {
  /** A full hour, the departure or arrival itself (0.17), or a point's passing time under way (0.18.1). */
  ts: string
  phase: "before" | "passage" | "after"
  /** m from the departure */
  along: number
  position: Position
  /** rad: the direction sailed there */
  direction: number
  weather: null | RouteWeatherValues
}

export type RouteWeather = {
  reverse: boolean
  /** Where along the route the passage starts (m, in the direction sailed; 0.28): 0, or the boat under way. Every `along` counts from there. */
  from: number
  depart: string
  arrive: string
  /** m/s through the water */
  speed: number
  /** m */
  distance: number
  /** The last forecast hour. */
  forecastEnd: string
  settings: WeatherAlertSettings
  points: RouteWeatherPoint[]
  timeline: RouteWeatherSample[]
  harbourTides: {
    departure: HarbourTide
    arrival: HarbourTide
  }
  rating: RouteRating
  /** The passage's Sail index, as the best departures rank by it; null unless the forecast rates the whole passage. */
  sailIndex: null | PassageSailIndex
  pace: RoutePace
  source: "open-meteo" | "simulated"
  simulated: boolean
}

/** What the current, locks and bridges do to the time of a planned passage (0.37); already in every time of `RouteWeather`. Rough: queues and closures are not in it; the wait for an opening of up to 2 h is, where a register has the times. */
export type RoutePace = {
  /** s the current adds to the time under way; below 0: saves */
  current: number
  /** The share of the way with a forecast of the current; elsewhere (lakes, canals, past the forecast) it counts as none. */
  currentKnown: number
  /** For more than 5 % of the way the current is only Open-Meteo's: less certain. */
  currentRough: boolean
  locks: RoutePaceStops
  bridges: RoutePaceStops
  /** In the order passed. A lock with the bridges at it is one, and so are opening bridges within 500 m. */
  stops: RouteStop[]
  /** Whether the locks and bridges are known; pending: not looked up yet, off: SEAMAP_ENABLED=false. */
  way: "ready" | "pending" | "off"
  /** The air height is known; without it no bridge counts. */
  airHeight: boolean
}

/** A lock (with the bridges at it) or an opening bridge on the way, as the boat finds it when it gets there (0.37). */
export type RouteStop = {
  kind: "lock" | "bridge"
  /** m along the route from the departure; under way from the boat */
  along: number
  /** When the boat gets there; it goes on `wait` + `seconds` later. */
  ts: string
  /** What it takes. */
  seconds: number
  /** s until it is worked, by an official register; 0 also where its times are not known. */
  wait: number
  /** Not worked, for longer than the 2 h a boat waits: no time after it means anything. */
  closed: RouteClosed | null
  /** Which of `ids` it waits for or is closed. */
  heldBy: string | null
  /** Those of `ids` worked only when called. */
  onCall: string[]
  /** The bridges and locks it stands for, as in `onTheWay`. */
  ids: string[]
}

export type RouteClosed = {
  /** The next opening; null: not within a year. */
  until: string | null
}

export type RoutePaceStops = {
  count: number
  /** The time they take together. */
  seconds: number
}

/** `RouteWeather` for the way still ahead of the boat (0.28). */
export type DestinationWeather = {
  routeId: string
  /** The fix it starts from. */
  asOf: string
  /** `speed` is the boat's own, as for the ETA; false: the planning speed (the boat's is unknown or below 1 kn). */
  ownSpeed: boolean
  reverse: boolean
  /** Where along the route the passage starts (m, in the direction sailed; 0.28): 0, or the boat under way. Every `along` counts from there. */
  from: number
  depart: string
  arrive: string
  /** m/s */
  speed: number
  /** m */
  distance: number
  /** The last forecast hour. */
  forecastEnd: string
  settings: WeatherAlertSettings
  points: RouteWeatherPoint[]
  timeline: RouteWeatherSample[]
  harbourTides: {
    departure: HarbourTide
    arrival: HarbourTide
  }
  rating: RouteRating
  /** The passage's Sail index, as the best departures rank by it; null unless the forecast rates the whole passage. */
  sailIndex: null | PassageSailIndex
  source: "open-meteo" | "simulated"
  simulated: boolean
}

export type PassageSailIndex = {
  /** m upwind (a beat), by the share of the points passed. */
  upwind: number
  /** m with too little wind to sail, by the share of the points passed. */
  lightWind: number
  /** The Sail index: the share of the way neither upwind nor in too little wind (each point counted once). */
  sailIndex: number
}

export type RouteDeparture = {
  depart: string
  arrive: string
  /** The passage's level; null without any forecast on it. */
  level: number | null
  /** The light where and when the boat sets out: daylight, the twilight before sunrise or after sunset, or dark. */
  departLight: "day" | "sunrise" | "sunset" | "dark"
  /** The light at the arrival: daylight, the twilight before sunrise or after sunset, or after dark. */
  dark: "day" | "sunrise" | "sunset" | "dark"
  /** The sun is down where the boat sets out, at the departure. */
  departDark: boolean
  /** Wind against tide or short chop (not following) somewhere on the passage. */
  broken: boolean
  /** m upwind (a beat), by the share of the points passed. */
  upwind: number
  /** m with too little wind to sail, by the share of the points passed. */
  lightWind: number
  /** The Sail index: the share of the way neither upwind nor in too little wind (each point counted once). */
  sailIndex: number
  /** The water along the way at this departure, as RouteWater (0.36); shallow: too little somewhere; null: not known, or a place without a tide is too shallow at any departure. */
  water: "enough" | "tight" | "shallow" | null
  /** m, where no departure has even just enough water: the least depth on the way at the departures round a high water with the most (as RouteWater `most`); else null. */
  mostWater: number | null
  /** How the current suits this departure (0.39), as RouteCurrent; null where it makes no difference or is not known well enough. */
  current: null | {
    /** With the current: hardly longer than the fastest departure of its tide. */
    fair: boolean
    /** s longer than that one. */
    longer: number
  }
  /** s waited for locks and bridges to be worked (0.37); already in `arrive`. */
  wait: number
  /** A lock or bridge not worked when the boat gets there, for longer than it waits (0.37); then `arrive` means little, and it is suggested last. */
  closed: null | {
    kind: "lock" | "bridge"
    /** The next opening; null: not within a year. */
    until: string | null
  }
  /** The forecast reaches to the arrival; never suggested otherwise. */
  covered: boolean
  /** Its place among the departures that pass the filters asked for, 1 the best, ranked as `best`; null: left out by them, or a lock or bridge is closed on the way. */
  rank: number | null
}

export type RouteDepartures = {
  reverse: boolean
  /** m/s */
  speed: number
  /** Only departures arriving in daylight are suggested. */
  daylightOnly: boolean
  /** Only departures in daylight are suggested. */
  departDaylight: boolean
  /** Only departures with enough water are suggested (0.36); false also where the water is not known, or at every departure just enough or too little in a place without a tide. */
  enoughWater: boolean
  /** With `enoughWater`, where no departure of the week has enough: those with just enough are suggested (tight), or where there are none either those with the most water (most); else null. */
  settledFor: "tight" | "most" | null
  /** Only departures with the current are suggested (0.39); false also where it makes no difference. */
  withCurrent: boolean
  /** Asked for only those with the current, but none of them passes the other filters: suggested without it. */
  noneWithCurrent: boolean
  /** The last forecast hour. */
  forecastEnd: string
  /** Every whole hour, in order. */
  departures: RouteDeparture[]
  /** The suggested windows, best first. */
  best: {
    /** The first departure hour of the window. */
    from: string
    /** The last departure hour of the window. */
    to: string
    /** The best departure in it. */
    best: string
  }[]
  source: "open-meteo" | "simulated"
  simulated: boolean
}

export type TrackWeatherSample = {
  /** A record, or a bucket of them on a long track (at most 300). */
  ts: string
  /** Always passage (a track has no hours before or after; the shape of RouteWeatherSample). */
  phase: "passage"
  /** m sailed from the track's start */
  along: number
  position: Position
  /** rad: the course over ground there (or towards the next fix) */
  direction: number
  /** The model's values between the stored observations around it, the wind the boat's where it measured one; null without either. */
  weather: null | RouteWeatherValues
  /** The rating's level there, the line's colour. */
  level: number | null
  /** Where the wind in `weather` comes from. */
  windSource: "boat" | "model" | null
  /** The model's wind where the boat measured its own (a faint line on the chart); else null. */
  model: null | {
    /** m/s */
    windSpeed: number | null
    /** m/s */
    windGust: number | null
    /** rad, where the wind comes from */
    windDirection: number | null
  }
  /** The true wind angle the boat measured (rad, starboard positive). */
  twa: number | null
}

export type TrackWeather = {
  /** The track's start. */
  depart: string
  /** The track's end (under way: its newest fix). */
  arrive: string
  ended: boolean
  /** m */
  distance: number
  timeline: TrackWeatherSample[]
  harbourTides: {
    departure: HarbourTide
    arrival: HarbourTide
  }
  rating: RouteRating
  /** The track's Sail index, as a route's: the share of the way neither upwind (against the course made good over 2 nm either side) nor with too little wind; null without a level or any wind. */
  sailIndex: null | PassageSailIndex
  /** The weather services the stored weather came from (for the credit). */
  sources: WeatherSource[]
  simulated: boolean
}

export type NotifySettings = {
  /** The server has NOTIFY_URLS. */
  serverChannels: boolean
  switches: NotifySwitches
  weather: WeatherAlertSettings
}

export type NotifySettingsInput = {
  switches?: {
    passages?: boolean
    boat?: boolean
  }
  weather?: {
    gustKn?: number
    thunder?: boolean
  }
}

/** A warning in the next 24 hours of the forecast, by the owner's thresholds (release 0.14). */
export type WeatherWarning = {
  kind: "gusts" | "thunder"
  /** When the first forecast hour with it starts; up to an hour ago when it is the running one. */
  from: string
  /** When the last one within the 24 hours ends, or the spell still going on after them; hours in between may be without it. */
  to: string
  /** The end of the hour with the strongest gust (gusts) or of the first with a thunderstorm. */
  peakAt: string
  /** m/s */
  gust: number | null
  /** rad, where the wind comes from */
  direction: number | null
}

export type PushEndpoint = {
  endpoint: string
}

export type PushInput = {
  subscription: BrowserSubscription
  switches: NotifySwitch[]
}

export type SharedPushInput = {
  subscription: BrowserSubscription
}

/** `PushSubscription.toJSON()` (expirationTime is ignored). */
export type BrowserSubscription = {
  endpoint: string
  expirationTime?: number | null
  keys: {
    p256dh: string
    auth: string
  }
}

export type PushSetting = {
  switches: NotifySwitch[]
}

export type BoatWithStatus = UserBoat & {
  status: Status
}

export type Position = {
  latitude: number
  longitude: number
}

/** Reverse-geocoded place; null while not looked up or nothing found. */
export type Place = null | {
  name: string
  state?: string
  /** ISO 3166-1 alpha-2 */
  country: string
}

export type Status = {
  /**
   * offline = no upload for one upload interval plus another (at least 10 min in all; phones and boats
   * without records 30 min); under way when the newest snapshot is moving: motoring when
   * engine detection is on and the newest snapshot has its battery above the threshold, else
   * sailing; otherwise moored. A Signal K boat that stops is moored after 5 min; near a lock or an opening
   * bridge it is waiting first, until 30 min after it stopped.
   */
  state: "sailing" | "motoring" | "waiting" | "moored" | "offline"
  /** Whether the boat uploads: `state` is not offline. */
  online: boolean
  /**
   * What the boat does, also while offline (release 0.17): online the same as `state`; offline
   * `moored` when the newest positioned snapshot is still, `underway` when it is moving (sailing or
   * motoring can't be told from old data), null without any position.
   */
  activity: "sailing" | "motoring" | "waiting" | "moored" | "underway" | null
  /** Last upload received. */
  lastSeenAt: string | null
  /** Newest snapshot. */
  lastRecordAt: string | null
}

/** Newest record, as uploaded (schemaVersion 2); null when the boat has no data. */
export type Latest = null | {
  /** End of the interval. */
  ts: string
  /** The record covers (ts − intervalSeconds, ts]. */
  intervalSeconds: number
  /**
   * Keyed by Signal K path, raw SI units, shapes as in ingest.yaml: linear `{avg, min, max, n}`,
   * angles `{mean, spread, n}`, `navigation.position` = the fix at the end of the interval;
   * null = no value in the interval.
   */
  values: { [key: string]: null | LinearValue | CircularValue | Position }
  /**
   * Newest known good position (may be older than `ts` when the newest snapshot has none, or
   * its position is a GPS glitch: then `values['navigation.position']` is null too).
   */
  position: null | {
    latitude: number
    longitude: number
    ts: string
  }
}

/** Summary of a linear value over the interval (see ingest.yaml). */
export type LinearValue = {
  avg: number
  min: number
  max: number
  n: number
}

/** Summary of an angle over the interval, rad (see ingest.yaml). */
export type CircularValue = {
  mean: number
  spread: number
  n: number
}

/**
 * The weather at the boat's position for one snapshot, in Signal K units: K, Pa, ratio 0–1,
 * m/s, rad (direction the wind or waves come from), m, s; rain/snow in mm over the last hour.
 * From Open-Meteo since 0.13 (older observations: OpenWeatherMap): current weather while the data
 * was fresh (`kind` live), else from its archives (`history`, hourly).
 */
export type WeatherObservation = {
  /** Snapshot the weather was fetched for. */
  recordTs: string
  /** The weather service's time for the values. */
  observedAt: string
  position: Position
  /**
   * A track's weather only (track detail, the dashboard's current track, a shared track; 0.17): metres
   * sailed from the track's start up to `recordTs`; null before its first fix.
   */
  along?: number | null
  temperature: number | null
  feelsLike: number | null
  pressure: number | null
  humidity: number | null
  windSpeed: number | null
  windDirection: number | null
  windGust: number | null
  clouds: number | null
  visibility: number | null
  rain1h: number | null
  snow1h: number | null
  conditionId: number | null
  condition: string | null
  description: string | null
  /** OpenWeatherMap-style icon code, e.g. 10d (Open-Meteo WMO codes are mapped onto them) */
  icon: string | null
  waves: Waves
  /** Sea surface temperature (K); null on land and before 0.13. */
  seaTemperature: number | null
  waterCurrent: WaterCurrent
  /** Sea level above mean sea level (m), tides included, from tide gauges nearby where there are any (0.36.0, without the wind); null on land, in lakes beside tidal water and before 0.13.1. */
  seaLevel: number | null
  source: WeatherSource
  kind: "live" | "history"
  /** Test data from a development server (SIMULATED_WEATHER), not a weather service. */
  simulated: boolean
}

/** Where the weather came from; Open-Meteo data must be credited ("Weather data by Open-Meteo.com", CC BY 4.0). */
export type WeatherSource = "open-meteo" | "openweathermap" | "simulated"

/** Sea state from Open-Meteo's marine model; null where it has none (land, lakes, rivers, older data). */
export type Waves = null | {
  /** Significant height of all waves (m). */
  height: number | null
  /** Direction the waves come from (rad). */
  direction: number | null
  /** Mean period (s). */
  period: number | null
  swellHeight: number | null
  swellDirection: number | null
  swellPeriod: number | null
  /**
   * Peak period (s), for short chop (0.20): recorded observations since 0.20 (older ones null); the
   * dashboard's forecast leaves it out.
   */
  peakPeriod?: number | null
}

/**
 * The water's flow from Open-Meteo's marine model (about 8 km; currents with tides and wave drift):
 * an estimate, poor in narrow coastal waters, not for navigation. Null where it has none (land,
 * older data). Named as in Signal K (`environment.current`).
 */
export type WaterCurrent = null | {
  /** Speed (m/s). */
  drift: number | null
  /** Direction it flows to (rad, true; unlike wind and waves). */
  set: number | null
  /** Open-Meteo's, for hours that the better forecast at this place doesn't reach. */
  rough?: boolean
}

export type TideTurn = {
  ts: string
  /** m above mean sea level */
  height: number
}

/**
 * Weather at the boat's position (or a point picked on the map) now and the forecast, in Signal K units like
 * `WeatherObservation`; not stored.
 */
export type WeatherNow = {
  position: Position
  /** Weather warnings for the boat (owner and crew, `getWeatherNow` only; never on share pages). */
  warnings?: WeatherWarning[]
  /**
   * When there are gusts or thunderstorms by the owner's thresholds, by the hour and also beyond the
   * warnings' 24 hours; each of `warnings` from its start to its end, lulls too (with `warnings` only; never on share pages).
   */
  warnedPeriods?: {
    from: string
    to: string
  }[]
  /**
   * The sea level's way (the next hour against now; steady within 2 cm) and the next high and low
   * water within 25 hours, from the hourly forecast; `high` / `low` only where the sea level moves
   * at least 0.3 m there (else it is mostly wind). Null without sea level (land).
   */
  tide: null | {
    trend: "rising" | "falling" | "steady"
    high: null | TideTurn
    low: null | TideTurn
  }
  /**
   * Air pressure change over 3 hours (Pa; the barometric tendency). `observed`: the current
   * pressure against the boat's own stored weather from about 3 hours ago at the same place;
   * `forecast`: the forecast's first 3 hours, when there is no such observation. Null when unknown.
   */
  pressureTrend: null | {
    change: number
    basis: "observed" | "forecast"
  }
  current: {
    observedAt: string
    temperature: number | null
    feelsLike: number | null
    pressure: number | null
    humidity: number | null
    windSpeed: number | null
    windDirection: number | null
    windGust: number | null
    clouds: number | null
    visibility: number | null
    rain1h: number | null
    snow1h: number | null
    conditionId: number | null
    condition: string | null
    description: string | null
    icon: string | null
    waves: Waves
    seaTemperature: number | null
    waterCurrent: WaterCurrent
    seaLevel: number | null
  }
  /** Today's sunrise and sunset there; null during polar day or night. */
  sun: {
    rise: string | null
    set: string | null
  }
  /** 3-hour steps for about a week, oldest first (from Open-Meteo's hourly forecast). */
  forecast: ForecastStep[]
  /** The 3-hour steps up to the current weather, about a day back, oldest first (the past part of today). */
  earlier: ForecastStep[]
  source: WeatherSource
  /** Test data from a development server (SIMULATED_WEATHER), not a weather service. */
  simulated: boolean
}

/**
 * Wind on a grid: point (x, y) lies at latitude `lat0 + y × step`, longitude `lon0 + x × step`. `u` and
 * `v` hold one array per hour (as `times`) of `nx × ny` values row by row from the south-west corner:
 * m/s towards the east (u) and the north (v), one decimal; null where the model has none.
 */
export type WindField = {
  lat0: number
  lon0: number
  /** Grid spacing (°). */
  step: number
  nx: number
  ny: number
  times: string[]
  u: ((number | null)[])[]
  v: ((number | null)[])[]
}

export type Currents = {
  /** The time of the first value, 7 hours before the day: a tide's strongest current may lie there. */
  start: string
  stepSeconds: number
  /** More places are being fetched. */
  pending: boolean
  places: CurrentPlace[]
}

export type CurrentPlace = {
  position: Position
  /** m/s towards the east at each time, until 7 hours after the day; null where not known. */
  east: (number | null)[]
  /** m/s towards the north. */
  north: (number | null)[]
  /** The hours by the forecast of tide and wind; the others are the tide alone. Null for none. */
  forecast: null | {
    from: string
    to: string
  }
}

export type CurrentDay = {
  start: string
  stepSeconds: number
  place: CurrentPlace
}

export type TideGauges = {
  gauges: TideGauge[]
}

export type TideGauge = {
  id: string
  /** Empty when it has none. */
  name: string
  position: Position
  /** How full between the lowest (0) and the highest tide (1). */
  level: number
  trend: "rising" | "falling"
}

export type TideCurve = {
  id: string
  name: string
  position: Position
  /** The time of the first height, up to 10 minutes before `from`. */
  start: string
  stepSeconds: number
  /** m above the lowest tide, as the depths along routes; below it negative. */
  heights: number[]
  /** High and low waters from `from` on, also the next ones after `to`. */
  turns: {
    kind: "high" | "low"
    ts: string
    height: number
  }[]
  /** The wind's part is in at least some of the heights. */
  wind: boolean
}

export type ForecastStep = {
  /** Forecast time. */
  ts: string
  temperature: number | null
  windSpeed: number | null
  windDirection: number | null
  windGust: number | null
  pressure: number | null
  humidity: number | null
  clouds: number | null
  /** Highest probability of precipitation in the 3 hours up to `ts`, 0–1. */
  precipitation: number | null
  /** Rain in the 3 hours up to `ts` (mm). */
  rain3h: number | null
  /** Snow in the 3 hours up to `ts` (mm of water). */
  snow3h: number | null
  conditionId: number | null
  condition: string | null
  description: string | null
  icon: string | null
  /** Significant wave height at `ts` (m); null without marine data. */
  waveHeight: number | null
  /** Direction the waves come from at `ts` (rad). */
  waveDirection: number | null
  /** Mean wave period at `ts` (s). */
  wavePeriod: number | null
}

export type LineString = {
  type: "LineString"
  coordinates: number[][]
}

export type TrackEnd = {
  /** Within 300 m of the boat's home harbour. */
  home: boolean
  /** The harbour the end lies in, else the nearest within about 300 m (0.23, from OpenStreetMap through Open Waters Seamap tiles; its pin opens it); null when none is mapped, or until the server has looked at the track as it is (a few minutes after it ended or changed). */
  harbour: null | RouteHarbour
  ts: string
  position: Position
  place: Place
  /** Set by the user; reverse geocoding leaves it alone. */
  placeEdited: boolean
}

export type PlaceInput = {
  name: string
  state?: string
  /** ISO 3166-1 alpha-2 */
  country: string
}

export type TrackUpdate = {
  startPlace?: null | PlaceInput
  endPlace?: null | PlaceInput
  /** The track's description; trimmed, empty removes it. */
  description?: string
}

/** A planned route - a line without times, to be sailed in either direction. */
export type PlannedRoute = {
  id: string
  /** The app that made it, e.g. Navionics Boating App; Tellwind for a saved track or a drawn route. */
  creator: string | null
  source: "file" | "track" | "signalk" | "drawn"
  /** Stored in the boat's Signal K by another plugin (0.26): deleting it here deletes it there too. */
  onBoard: boolean
  /** Its line can be changed here; false while another plugin on the boat holds it. */
  lineEditable: boolean
  /** m */
  distance: number
  start: RouteEnd
  end: RouteEnd
  pointCount: number
  geometry: LineString
  through?: RouteThrough
  /** Made by changing the destination under way: deleted once it is none any more, unless kept. Absent: it stays. */
  temporary?: true
  createdAt: string
  updatedAt: string
  onTheWay?: OnTheWay
  /** In the list of routes: its fixed bridges lower than the boat's air height (0.22). Absent when bridges and locks are switched off on the server (SEAMAP_ENABLED=false). */
  tooLow?: number
  /** In the list of routes: m of it that are shallower than the boat's draft at the lowest tide (0.33); 0 also while not worked out or without a draft. Absent with DEPTHS_ENABLED=false. */
  tooShallow?: number
  /** In the list of routes: m of it that cross land (0.33); 0 also while not looked up yet. Absent with SEAMAP_ENABLED=false. */
  crossesLand?: number
  /** In the list of routes: how many breakwaters it crosses (0.35); 0 also while not looked up yet. Absent with SEAMAP_ENABLED=false. */
  crossesBreakwaters?: number
}

/** A route's or (0.23) a track's bridges and locks in order along the line, the harbours at its start and end and (0.23) the borders it crosses (the route and track pages only; absent when SEAMAP_ENABLED=false, for a route only when DEPTHS_ENABLED=false too), from OpenStreetMap through Open Waters Seamap tiles: bridges within about 60 m of the line, locks within 100 m; borders from Natural Earth and, at sea, Marine Regions' waters (with international waters in between: one where the line leaves a country, one where it enters the next). May be incomplete or out of date: not for navigation. Pending until the server has looked them up after the route or track was saved or changed; underway: a track not ended yet (only the harbour it started in; the rest once it has ended). A track's bridges are not checked against the air height (the boat has passed them): their verdict is always unknown, and tooLow 0. Bridges and locks come with the boat's corrections (renamed, or removed: then only in removed, and not counted in tooLow). A route has rocks and depths as well (0.33). off: bridges, locks and rocks are switched off (SEAMAP_ENABLED=false) and only the depths are there. */
export type OnTheWay = {
  status: "pending" | "underway" | "ready" | "off"
  bridges: RouteBridge[]
  locks: RouteLock[]
  /** The harbour at the start and the one at the end, where mapped (the start first; a round trip has the same at both). */
  harbours: RouteHarbour[]
  /** Where the line enters another country, in order; with international waters in between also where it leaves the one before. */
  borders: RouteBorder[]
  /** Bridges and locks the owner or crew removed (wrong, or listed twice), in order along the line; can be restored. */
  removed: RemovedWayItem[]
  /** Fixed bridges lower than the boat's air height. */
  tooLow: number
  /** Of a line being drawn: the time its locks and opening bridges take, as the ETA counts them. */
  stopSeconds?: number
  /** Mapped rocks and wrecks near the line, in order along it; not for tracks (0.33). */
  rocks?: RouteRock[]
  /** Where the line crosses land for 50 m or more, or less with open water on both sides (0.36), in order along it; not for tracks (0.33). From OpenStreetMap: rivers, canals and harbours are water. None does not mean clear: beyond the mapped tiles nothing is known. */
  land?: RouteLand[]
  /** Where the line crosses a mapped breakwater, mole, groyne or training wall, in order along it; not for tracks (0.35). From OpenStreetMap: none does not mean clear. */
  breakwaters?: RouteBreakwater[]
  /** Where the line lies for 50 m or more in an area with entry prohibited or restricted, in order along it; not for tracks (0.33). From OpenStreetMap; other restrictions (anchoring, fishing, nature reserves open to boats) are left out. */
  areas?: RouteArea[]
  /** Where the line lies in ships' routes: the traffic lanes of a separation scheme with the zones between them, clearways, recommended and two-way routes, and deep-water routes: one for each crossed, in order along it; not for tracks (0.38). Lanes from OpenStreetMap, what they are from official data (so far for Dutch, British and French waters and the Baltic): none does not mean that there are none. */
  lanes?: RouteLanes[]
  /** The fairways the line goes along for 500 m or more that OpenStreetMap has as an area with a name, in order along it; not for tracks (0.46). Most are mapped in the Netherlands. */
  fairways?: RouteFairway[]
  depths?: RouteDepths
}

export type RouteSuggestionInput = {
  from: Position
  to: Position
}

export type RouteSuggestion = {
  /** shallow: no way without too shallow water (even at an ordinary high water), the routes go through it as briefly as possible; no_way: the places lie in separate waters (a dam between them, or a bridge too low: `blockers`); no_water: no large enough water within 2 nm of one of them; too_far: more than about 400 nm apart, or too far for one search (from about 60 to 100 nm on) without good places to split the way at, or a way for each part. */
  status: "pending" | "ok" | "shallow" | "no_way" | "no_water" | "too_far"
  /** With pending, how far it is; the answer comes as soon as it gets further. null: not begun, one search without a line yet, or done. */
  progress: {
    /** search: one search, nothing to count; of a passage too long for one, plan: a rough way, and where to split it; parts: each by itself; smoothing: once more across each split; depths: along the whole line. */
    step: "search" | "plan" | "parts" | "smoothing" | "depths"
    /** Parts, or stretches across a split, worked out so far; several may be under way. */
    done: number
    of: number
    /** With parts, the sea the first one still under way crosses, in English, to read only; null: not known. */
    place: string | null
    /** The way as far as it is known ([longitude, latitude]), to show meanwhile and never to keep: exact where a part is done, elsewhere rough (cells of about 370 m, without locks, bridges and canals; it may cut a corner of land and ends in open water). With search, the last line it has, whose ways round shallows, rocks and marks may still change. null: with plan, none yet. */
    line: number[][] | null
  } | null
  /** m, the boat's draft it was worked out for */
  draft: number
  /** m, the boat's height above water its bridges were checked for; null: not known, bridges were not checked. */
  airHeight: number | null
  routes: SuggestedRoute[]
  /** With no_way, the bridges too low for the boat and the locks not worked (or too narrow) on the way there is else (0.34); none where they are not the reason. */
  blockers: SuggestionBlocker[]
  /** Why the way is at least 3 nm and 20 % longer than it could be: at most three bridges or locks close the shorter one (0.37). Out of service now (`closure`): that way is offered as well (`kind` short); too low, not worked or too narrow for good: only this is said. null: nothing to say. */
  detour: {
    /** m */
    longer: number
    blockers: SuggestionBlocker[]
  } | null
  /** How far (m) each end lies from where it was asked for; the way between is not part of the route. */
  moved: {
    start: number
    end: number
  }
}

export type SuggestionBlocker = {
  kind: "bridge" | "lock"
  name: string | null
  /** m, closed; null: not mapped, or a lock */
  clearance: number | null
  /** Out of service now, by an official register (0.37); null: closed for this boat for good. */
  closure: WayClosure | null
}

export type SuggestedRoute = {
  /** shortest: at least 3 nm and 20 % shorter, through tight or too shallow water. round and short (0.37): the way round a bridge or lock out of service now, and the way through it; the way round comes first unless all of them are back before a boat setting out now gets there. short alone: there is no way round. Also (0.38) short first, then round: a coarse survey shows the short way as too shallow for a few hundred metres beside land, where it is worth little, and the way round is much longer. */
  kind: "recommended" | "shortest" | "round" | "short"
  /** [longitude, latitude] */
  coordinates: number[][]
  /** m */
  distance: number
  /** About how long it takes (0.37): at the boat's planning speed, with 20 min for each lock and 10 min for each bridge to open by itself; without current, weather and opening times. */
  seconds: number
  /** The bridges and locks on it that are out of service now (0.37). */
  closures: SuggestionBlocker[]
  /** m it keeps from mapped rocks and wrecks (100, 50; 0: there was no way clear of them); null: they could not be checked. */
  clearOfRocks: number | null
  /** It goes through an area with entry prohibited: no other way was found. */
  prohibited: boolean
  /** Canals, locks and bridges it goes through (0.34); null when they could not be looked up, then it stays on open water. */
  passes: {
    /** m in canals and narrow rivers, where the map may miss bridges */
    canals: number
    locks: {
      name: string | null
    }[]
    /** Those that have to open or whose height is not known; those the boat fits under are left out. */
    bridges: PassedBridge[]
  } | null
  depths: RouteDepths
}

export type PassedBridge = {
  name: string | null
  verdict: "fits" | "mustOpen" | "tooLow" | "unknown"
  /** m, closed; null: not mapped */
  clearance: number | null
}

export type RouteLand = {
  id: string
  /** m from the start along the line to where it begins */
  distance: number
  /** m */
  length: number
  /** The middle of the stretch. */
  position: Position
  /** The stretch's line, [longitude, latitude]. */
  line: number[][]
}

export type RouteLanes = {
  id: string
  /** m from the start along the line to where it begins */
  distance: number
  /** m */
  length: number
  /** The middle of the stretch. */
  position: Position
  /** The stretch's line, [longitude, latitude]. */
  line: number[][]
  /** scheme: a traffic separation scheme; shipping: a clearway, recommended or two-way route, no scheme; deep: a deep-water route. null: lanes on OpenStreetMap that no official data tells more about. */
  type: "scheme" | "shipping" | "deep" | null
  /** The scheme's name without "TSS" ("Off Texel"), or the route's as it follows "Shipping route" and "Deep-water route" ("near IJmuiden", 0.41); null: not known, or several meet there. */
  name: string | null
}

export type RouteFairway = {
  id: string
  /** m from the start along the line to where it begins */
  distance: number
  /** m of the line that lie in it, without gaps */
  length: number
  /** The middle of the stretch. */
  position: Position
  /** The stretch's line, [longitude, latitude]. */
  line: number[][]
  /** As on the map: "Boontjes". */
  name: string
}

export type RouteBreakwater = {
  id: string
  name: string | null
  /** m from the start along the line */
  distance: number
  position: Position
}

export type RouteArea = {
  id: string
  name: string | null
  /** closed: entry prohibited; limited: only at certain times or with permission (when is not mapped), or a swimming area or marine farm (nothing prohibited on the map) */
  entry: "closed" | "limited"
  /** As mapped: military, firing, nature_reserve, bird_sanctuary, seal_sanctuary, safety, swimming_area, marine_farm … */
  categories: string[]
  /** m from the start along the line to where it begins */
  distance: number
  /** m */
  length: number
  /** The middle of the stretch. */
  position: Position
  /** The stretch's line, [longitude, latitude]. */
  line: number[][]
}

/** Rocks and wrecks within 100 m of the line (OpenStreetMap; many are not mapped, and obstructions are only on the map); those within 200 m of each other along it are one entry, placed at the nearest. Left out when mapped 2 m or more deeper than the boat's draft. */
export type RouteRock = {
  id: string
  types: ("rock" | "wreck")[]
  count: number
  /** Only of a single one. */
  name: string | null
  /** m, the nearest one's distance from the line */
  off: number
  position: Position
  /** m from the start along the line */
  distance: number
  /** m, the least mapped depth; null when one has none. */
  depth: number | null
}

/** Where a planned route is tight or too shallow for the boat's draft (0.33; absent with DEPTHS_ENABLED=false), from Open Waters Seascape's public surveys, taken down to the lowest tide. Approximate and possibly old: not for navigation, and no stretch does not mean deep enough. pending: not worked out yet; no_draft: the boat's draft is not known, only noDepth says something; failed: the tiles are out of reach (a line being drawn; a saved route stays pending). */
export type RouteDepths = {
  status: "ready" | "pending" | "no_draft" | "failed"
  stretches: RouteDepth[]
  /** m of the line without a known depth (harbours, canals, gaps in the surveys, between the marks of a channel that a survey is too coarse to show, or shows beside them) */
  noDepth: number
  /** m of the line that are too shallow */
  tooShallow: number
  /** Only of a line being drawn or suggested, which is judged at the coming week's highest water where there is a tide (0.37; by the tide gauges, else an estimate): m, how much higher than at the lowest tide the water has to stand where it is too shallow then and enough at high water; null: nowhere. Does not say that one departure has enough all along. */
  tide?: number | null
}

/** When to leave along a planned route to have the current with the boat (0.39). Approximate, for planning, not for navigation. */
export type RouteCurrent = {
  reverse: boolean
  /** m/s through the water */
  speed: number
  /** The first departure of `longer`; null: nothing to say. */
  from: string | null
  /** By quarters of an hour from `from`, s longer than the fastest departure of that tide (waiting for a lock not counted); null not known. */
  longer: (number | null)[]
  /** The last lock before the current begins, where being in time counts; null without one. */
  lock: null | {
    name: string | null
  }
  /** The departures with the current, at most 15 minutes longer than the fastest of their tide, in order. */
  windows: {
    /** The first departure. */
    from: string
    /** The last departure (a quarter of an hour). */
    to: string
    /** When the boat gets to `lock`, leaving first and last. */
    atLock: null | {
      from: string
      to: string
    }
  }[]
}

/** When there is enough water along a planned route (0.36). Approximate: not for navigation, and enough does not say that the boat fits. pending: its depths are not worked out yet; no_draft: the boat's draft is not known; no_tide: a shallow place has no tide gauge near enough; failed: the gauges are out of reach. Only ready says anything about departures. */
export type RouteWater = {
  status: "ready" | "pending" | "no_draft" | "no_tide" | "failed"
  reverse: boolean
  /** m/s through the water */
  speed: number
  /** The current counts in when the boat passes, as in the weather along the route (0.37); false: its forecast could not be had. */
  current: boolean
  /** The first departure looked at. */
  from: string
  /** The last departure looked at. */
  to: string
  /** Runs of departures with enough water, or just enough, in order, at the places with a tide; at every other departure one of them is too shallow. */
  windows: {
    /** The first departure of the run. */
    from: string
    /** The last departure of the run. */
    to: string
    /** tight: somewhere less than the draft + 0.5 m + how far the depth may be off (as RouteDepth) */
    kind: "enough" | "tight"
  }[]
  /** The shallowest place without a tide (a lake, the Baltic) that has less than the draft, too shallow whenever the boat leaves; else null. */
  always: {
    /** m from the route's start along its line */
    distance: number
    position: Position
    /** m at its lowest level */
    depth: number
  } | null
  /** The place with the least water at the most departures; null where every departure has enough. */
  decides: {
    /** m from the route's start along its line */
    distance: number
    position: Position
    /** m at the lowest tide */
    depth: number
  } | null
  /** m, where no departure has even just enough: the least depth on the way at the best of them; else null. */
  atBest: number | null
  /** Where no departure has even just enough: the ones with the most water, a run round each high water (within 0.1 m of its best, at least half an hour either side), in order. Still too little by the forecast. Empty otherwise; a tide at which the way falls dry has none. */
  most: {
    /** The first departure of the run. */
    from: string
    /** The last departure of the run. */
    to: string
    /** The departure with the most water. */
    best: string
    /** m, the least depth on the way then */
    depth: number
    /** m, the same for every departure of the run, a quarter of an hour apart */
    depths: number[]
  }[]
  /** Up to then the wind raising or lowering the water counts; null: the tide alone, or no tide. */
  windUntil: string | null
  /** The route's marks with the water as it stands when the boat passes, at the departure asked for. */
  passing: {
    depart: string
    /** As RouteDepths, with `depth` and `usual` then instead of at the lowest tide. */
    stretches: RouteDepth[]
    /** m of the line that are too shallow then */
    tooShallow: number
  } | null
}

export type RouteDepth = {
  id: string
  /** At the lowest tide: shallow (less than the draft); unsure (the same for less than 100 m within 1 km of the harbour at an end, by a survey that is not an official sounding: no alarm, not in tooShallow, no part of the water by departure); tight (less than the draft + 0.5 m + how far the correction to the lowest tide may be wrong, up to about 1 m where only a tide model is known). Tight does not say that the boat fits. A line being drawn or suggested, where there is a tide: shallow and unsure even at the coming week's highest water (`highWater`), tide (too shallow at the lowest tide, enough then), never tight. */
  kind: "tight" | "shallow" | "unsure" | "tide"
  /** m from the start along the line to where it begins */
  distance: number
  /** m */
  length: number
  /** m, the least depth at the lowest tide; 0 or less: falls dry */
  depth: number
  /** The depths are those at the coming week's highest water, or an ordinary high water where no tide gauge is near. */
  highWater?: boolean
  /** Of kind tide: m, how much higher than at the lowest tide the water has to stand. */
  tide?: number
  /** m at the lowest tide: half of the stretch is deeper than this */
  usual: number
  position: Position
  /** The stretch's line, [longitude, latitude]. */
  line: number[][]
}

export type RemovedWayItem = {
  id: string
  kind: "bridge" | "lock"
  name: string | null
  /** m from the start along the line */
  distance: number
}

export type WayCorrection = {
  /** The boat's own name (trimmed; must not be blank); null goes back to the name as mapped. */
  name?: string | null
  /** true: removed from the list (wrong, or listed twice); false: restored. */
  hidden?: boolean
}

export type RouteBorder = {
  id: string
  /** ISO 3166-1 alpha-2; null = international waters */
  from: string | null
  /** ISO 3166-1 alpha-2; null = international waters */
  to: string | null
  position: Position
  /** m from the start along the line */
  distance: number
}

export type RouteBridge = {
  id: string
  /** The boat's own name where renamed, else as mapped. */
  name: string | null
  /** The name as mapped in OpenStreetMap. */
  mappedName: string | null
  position: Position
  /** m from the route's start along its line */
  distance: number
  /** The OpenStreetMap object. */
  osmId: number | null
  /** The OpenStreetMap object's type (for a link to it). */
  osmType: "node" | "way" | null
  /** OpenStreetMap seamark:bridge:category, e.g. fixed, opening, bascule, swing, lifting. */
  category: string | null
  /** true: a moving bridge; false: fixed; null: not known. */
  opens: boolean | null
  /** m; closed (a fixed bridge's clearance). */
  clearance: number | null
  /** m; when open. */
  clearanceOpen: number | null
  /** m: the line passes a fixed span of this bridge, the one that opens is so far beside (0.34, from an official register); null: not so. */
  openingAside: number | null
  /** m */
  width: number | null
  /** VHF channel. */
  vhf: string | null
  openingHours: string | null
  /** seamark:information as mapped, e.g. no operation from 7 Beaufort. */
  note: string | null
  /** From an official register (0.34). */
  phone: string | null
  /** Out of service or closed, now or within 30 days, by an official register (0.34); always null for a track. */
  closure: WayClosure | null
  /** Against the boat's air height: fits under it closed; mustOpen (it opens, and is lower or of unknown clearance); tooLow (lower and fixed); unknown (no air height, or not known whether it opens or how high it is). */
  verdict: "fits" | "mustOpen" | "tooLow" | "unknown"
}

export type WayClosure = {
  /** noService: the bridge does not open, the lock is not worked; closed: no boat gets past. */
  effect: "noService" | "closed"
  from: string
  /** null: until further notice */
  until: string | null
}

export type RouteLock = {
  /** From an official register (0.34). */
  phone: string | null
  /** The VHF channel, from an official register (0.37). */
  vhf: string | null
  /** Out of service or closed, now or within 30 days, by an official register (0.34); always null for a track. */
  closure: WayClosure | null
  /** The register's note, in its own language. */
  note: string | null
  /** By the register not worked for boats passing through. */
  unused: boolean
  /** By the register normally open; listed but not counted as a lock (a suggestion's `passes` leaves it out). */
  open: boolean
  id: string
  /** The boat's own name where renamed, else as mapped: the chamber's, or for an unnamed chamber the lock's name from the canal through it, its gates or the bridge over it. */
  name: string | null
  /** The name as mapped (see name). */
  mappedName: string | null
  position: Position
  /** m from the route's start along its line */
  distance: number
}

/** The harbour a route or track end lies in, else the nearest within about 300 m (a named one first): name and kind only. */
export type RouteHarbour = {
  id: string
  name: string | null
  /** OpenStreetMap seamark:harbour:category, e.g. marina, fishing, ferry. */
  category: string | null
  end: "start" | "end"
  position: Position
  /** m from the route's start along its line: 0 at the start, the route's length at the end */
  distance: number
  /** Planned routes: how much of the line from that end lies in the harbour's mapped area (m, at most 2000); missing: none of it. */
  within?: number
  /** The OpenStreetMap object. */
  osmId: number | null
  /** The OpenStreetMap object's type (for a link to it). */
  osmType: "node" | "way" | null
}

export type RouteHistory = {
  sailings: RouteSailing[]
  expected: ExpectedDuration
}

export type RouteSailing = {
  /** Sailed from the route's end to its start. */
  reverse: boolean
  track: Track
}

/** What a sailing of the route usually takes; the median of the sailings of 0.8 to 2 times the route's length (another way between the same ends does not count); null without one. */
export type ExpectedDuration = {
  medianSeconds: number
  minSeconds: number
  maxSeconds: number
  count: number
} | null

export type RouteEnd = {
  position: Position
  place: Place
  /** Typed by a user. */
  placeEdited: boolean
  /** Within the boat's home harbour. */
  home: boolean
}

export type DestinationInput = {
  routeId: string
  /** false = to the route's end, true = to its start. */
  reverse: boolean
}

export type SailTo = {
  coordinates: RouteCoordinates
  through?: RouteThrough
  /** An ordinary route that stays in the list of routes: planned while moored. */
  keep?: boolean
}

export type KnownPlace = {
  place: Place
  position: Position
  /** The boat's home harbour. */
  home: boolean
  /** It is the destination now. */
  current: boolean
  /** A saved route that leads there from where the boat is (within 5 nm of it), the shortest; null without one that is not far round. */
  route: null | {
    routeId: string
    reverse: boolean
    /** m from the boat along the route */
    distance: number
    line: LineString
  }
}

export type DestinationCheck = {
  ok: boolean
  problem: null | DestinationProblem
}

/** Why a route cannot be the destination: the file has several, the boat has no position, the route does not pass near it, or the boat is there already. */
export type DestinationProblem = "several_routes" | "no_position" | "not_near" | "there"

export type DestinationProposal = {
  routeId: string
  reverse: boolean
  creator: string | null
  place: Place
  position: Position
  /** The boat's home harbour. */
  home: boolean
  from: RoutePreviewEnd
  /** m from the boat along the route; the whole route when the boat is more than 5 nm off it. */
  distance: number
  /** It is the destination now. */
  current: boolean
  /** The title of the trip this is the next leg of (on now or starting within 7 days); such proposals come first. */
  nextLegOf: string | null
}

export type SharedDestination = {
  place: Place
  position: Position
  /** The boat's home harbour. */
  home: boolean
  /** m along the route; null more than 5 nm off the route, and while the boat is offline under way. */
  distance: number | null
  /** From the average speed of the last hour, with the time the locks and opening bridges ahead take; null while the boat lies still, is off the route or slower than 1 kn, and where a lock or bridge on the way is closed when it gets there (0.37). */
  eta: string | null
  /** The way still ahead, from the boat; null while the boat lies still or is off the route. */
  line: null | LineString
  /** The fix that distance, ETA and line start from. */
  asOf: string | null
}

export type Destination = {
  routeId: string
  reverse: boolean
  /** How far along the route the boat is (m, in the direction sailed; 0.28); null whenever `distance` is. */
  along: number | null
  setAt: string
  place: Place
  position: Position
  /** The boat's home harbour. */
  home: boolean
  /** m along the route; null more than 5 nm off the route, and while the boat is offline under way. */
  distance: number | null
  /** From the average speed of the last hour, with the time the locks and opening bridges ahead take; null while the boat lies still, is off the route or slower than 1 kn, and where a lock or bridge on the way is closed when it gets there (0.37). */
  eta: string | null
  /** The way still ahead, from the boat; null while the boat lies still or is off the route. */
  line: null | LineString
  /** The fix that distance, ETA and line start from. */
  asOf: string | null
  /** The locks and opening bridges ahead (0.37), in the order sailed; empty without a speed. */
  stops: RouteStop[]
  /** What the ETA goes by (m/s); null while there is nothing to go by. */
  speed: number | null
  /** Why there is no ETA: a lock or bridge not worked when the boat gets there, for longer than it waits (0.37). */
  closed: RouteClosed | null
}

/** `updated` = a newer version of a known route; `unchanged` = the same line is stored already. */
export type SaveOutcome = "added" | "updated" | "unchanged"

export type SavedRoute = {
  outcome: SaveOutcome
  route: PlannedRoute
}

export type RoutePreviewEnd = {
  position: Position
  place: Place
}

export type RoutePreview = {
  creator: string | null
  outcome: SaveOutcome
  /** m */
  distance: number
  start: RoutePreviewEnd
  end: RoutePreviewEnd
  pointCount: number
  geometry: LineString
}

export type RouteFromTrack = {
  trackId: string
}

/** [longitude, latitude] of each point, at least two different ones. */
export type RouteCoordinates = number[][]

/** [longitude, latitude] of the points a suggested route has to pass, in route order, between its ends (0.35); absent: none. Each is a point of the line; one that is not is left out when saved. */
export type RouteThrough = number[][]

export type DrawnRoute = {
  coordinates: RouteCoordinates
  through?: RouteThrough
  /** The route it was drawn from. */
  copyOf?: string
}

export type DrawnLine = {
  coordinates: RouteCoordinates
}

export type RouteLineUpdate = {
  coordinates: RouteCoordinates
  through?: RouteThrough
  /** The route's `updatedAt` the change was drawn from. */
  updatedAt: string
}

export type PlannedRouteUpdate = {
  startPlace?: null | PlaceInput
  endPlace?: null | PlaceInput
  /** Keeps a temporary route; changing a name does so too. */
  temporary?: false
}

export type MultiLineString = {
  type: "MultiLineString"
  coordinates: number[][][]
}

/** planned = starts in the future; current = now is within [start, end]; past = ended. */
export type TripState = "planned" | "current" | "past"

/** The home harbour picked on the map. */
export type HomeInput = {
  latitude: number
  longitude: number
}

export type TripInput = {
  title: string
  description?: string
  start: string
  /** Must be after start. */
  end: string
}

export type TripUpdate = {
  title?: string
  description?: string
  start?: string
  end?: string
}

export type TripLegsInput = {
  legs: {
    routeId: string
    /** Sailed from the route's end to its start. */
    reverse: boolean
  }[]
}

/**
 * sailed = one of the trip's finished tracks, or several in a row, went from its start to its end; underway = the
 * boat is sailing it now (then no leg is next); next = the first leg after the last sailed one; skipped = not sailed,
 * but a later leg was or is being, or the trip is over; open = still to come.
 */
export type LegState = "sailed" | "skipped" | "underway" | "next" | "open"

export type LegEnd = {
  place: Place
  position: Position
  /** The boat's home harbour. */
  home: boolean
}

/** A planned leg as visitors see it. */
export type SharedLeg = {
  from: LegEnd
  to: LegEnd
  /** m */
  distance: number
  /** In the direction sailed. */
  geometry: LineString
  /** It starts elsewhere than the leg before ended. */
  gap: boolean
  state: LegState
}

/** A planned route of a trip, in the direction it is to be sailed. */
export type TripLeg = {
  routeId: string
  /** Sailed from the route's end to its start. */
  reverse: boolean
  from: LegEnd
  to: LegEnd
  /** m */
  distance: number
  /** The time its locks and opening bridges take, as in `RoutePace` (0.37); 0 while they are not known. */
  stopSeconds: number
  /** In the direction sailed. */
  geometry: LineString
  /** It starts elsewhere than the leg before ended. */
  gap: boolean
  state: LegState
  /** The tracks that sailed it, oldest first. */
  trackIds: string[]
  /** When the first of those tracks started. */
  sailedAt: string | null
}

/** The planned legs of a trip, summed up. */
export type TripPlan = {
  legs: number
  sailed: number
  /** m, all legs */
  distance: number
  /** m, the planned length of the legs sailed */
  sailedDistance: number
  /** Where the first leg starts. */
  startPlace: Place
  /** Where the last leg ends. */
  endPlace: Place
  /** The routes used. */
  routeIds: string[]
  geometry: MultiLineString
}

export type TripSummary = {
  trackCount: number
  /** m, sum of the tracks */
  distance: number
  /** Sum of the track durations. */
  underwaySeconds: number
  /** Sailed and motored, summed over the tracks that have a split; null when none has. */
  engine: null | EngineSplit
}

export type Polar = {
  /** False: the boat has no engine detection, so no polar. */
  engineDetection: boolean
  /** Boat speed through water (log), or over ground for boats without one; null without curves. */
  speedSource: "stw" | "sog" | null
  /** Intervals used. */
  intervals: number
  /** End of the oldest interval used; null without curves. */
  first: string | null
  /** End of the newest interval used; null without curves. */
  last: string | null
  /** One per true wind speed bin with data, lightest first. */
  curves: {
    /** m/s, the bin's centre (4, 6, 8, 10, 12, 14, 16, 20 or 25 kn) */
    tws: number
    intervals: number
    points: {
      /** True wind angle, rad, 0…π (both tacks together) */
      angle: number
      /** m/s, 90th percentile of the bin */
      speed: number
      /** Intervals in the bin. */
      n: number
    }[]
    beat: PolarVmg
    run: PolarVmg
  }[]
}

/** Best velocity made good upwind (beat) or downwind (run) on this curve; null without points on that side. */
export type PolarVmg = null | {
  /** rad */
  angle: number
  /** m/s */
  vmg: number
}

/** Sailed and motored (engine detection), by the stretches between fixes. */
export type EngineSplit = {
  motorSeconds: number
  /** m */
  motorDistance: number
  sailSeconds: number
  /** m */
  sailDistance: number
}

export type Trip = {
  id: string
  title: string
  description: string
  start: string
  end: string
  state: TripState
  summary: TripSummary
  /** Start place of the first track. */
  startPlace: Place
  /** End place of the last track. */
  endPlace: Place
  /** Has at least one share link that has not expired. */
  shared: boolean
  /** Countries the trip's tracks started or ended in (ISO 3166-1 alpha-2, upper case), in the order first reached. */
  countries: string[]
  /** All tracks, simplified (~50 m), for a mini map; null without tracks. */
  geometry: null | MultiLineString
  /** The planned routes it is made of; null without any. */
  plan: null | TripPlan
}

export type TripDetail = Trip & {
  /** Oldest first, full geometry. */
  tracks: Track[]
  /** The planned routes in the order to be sailed. */
  legs: TripLeg[]
  shares: ShareLink[]
}

export type ShareCreate = {
  /** When the link stops working; null or missing = never. Must be in the future. */
  expiresAt?: string | null
  /** Visitors may open each track (its page with speed and wind charts and weather). Default true. */
  trackDetails?: boolean
  /** Visitors see the trip's planned legs, i.e. where the boat will be; ignored for a track. Default false. */
  showPlan?: boolean
}

export type ShareUpdate = {
  /** Visitors may open each track (charts, weather). */
  trackDetails?: boolean
  /** Visitors see the trip's planned legs; ignored for a track. */
  showPlan?: boolean
  /** When the link stops working; null = never. Must be in the future. */
  expiresAt?: string | null
}

export type ShareLink = {
  id: string
  kind: "trip" | "track"
  tripId: string | null
  trackId: string | null
  token: string
  /** Public page: <server>/share/<token> (served by the web app). */
  url: string
  expiresAt: string | null
  expired: boolean
  /** Visitors may open each track (charts, weather). */
  trackDetails: boolean
  /** Visitors see the trip's planned legs; always false for a track. */
  showPlan: boolean
  createdAt: string
}

export type ShareListItem = ShareLink & {
  /** What the link shares. */
  subject: {
    /** The trip's title; null for a track. */
    title: string | null
    start: string
    end: string
    startPlace: Place
    endPlace: Place
  }
}

/**
 * What a visitor of a share link sees. Only data within the shared window: a trip's
 * [start, end] and the tracks lying in it, or the shared track itself. Battery and
 * electrical values (`electrical.*`) are never included.
 */
export type SharedView = {
  kind: "trip" | "track"
  /** Trip: now is within [start, end]. Track: the boat is still under way on it. Only then are status, latest and the events stream available. */
  live: boolean
  expiresAt: string | null
  /** Each track can be opened: `getSharedTrack`, `getSharedSeries`. */
  trackDetails: boolean
  /** The boat's name and the details visitors may see (never MMSI or call sign); null = not known. */
  boat: {
    name: string | null
    model: string | null
    yearBuilt: number | null
    homePort: string | null
    /** m */
    length: number | null
    /** m */
    beam: number | null
    /** m */
    draft: number | null
    /** m */
    airHeight: number | null
  }
  /** The shared trip (null for a shared track). */
  trip: null | {
    title: string
    description: string
    start: string
    end: string
    state: TripState
  }
  summary: TripSummary
  /** Finished tracks, oldest first (simplified geometry for trips, full for a shared track). */
  tracks: Track[]
  /** The track the boat is under way on right now (full geometry), while live. */
  track: null | Track
  /** Boat status while live, else null. */
  status: null | Status
  /** Newest snapshot while live (without electrical values), else null. */
  latest: Latest
  /**
   * A track: the weather observed during it, oldest first. A trip: only the newest observation
   * within its window (at most one entry), since the page shows that one.
   */
  weather: WeatherObservation[]
  /** A shared track's stretches under engine (for the map); null for trips, without any or without engine detection. */
  motoring: null | MultiLineString
  /** A current trip while the boat lies still (its position within the trip); else null. */
  mooring: null | Mooring
  /**
   * Where the boat is bound for, only while it is under way (its position within the shared window) and
   * only with the way still ahead; null while it lies still, also when a next destination is set.
   */
  destination: null | SharedDestination
  /** The trip's planned legs, only where the link shows them (`showPlan`) and until the trip is over; else null. */
  plan: SharedLeg[] | null
}

export type SharedTrack = Track & {
  /** During the track, oldest first. */
  weather: WeatherObservation[]
  /** The stretches under engine (for the map); null without any or without engine detection. */
  motoring: null | MultiLineString
}

/**
 * Tellwind's export format, version 3 (records as interval summaries, schemaVersion 2). Version 3
 * adds `trips` and the tracks' `description`; the import reads versions 2 and 3.
 */
export type ExportDocument = {
  format: "tellwind-export"
  version: 3
  exportedAt: string
  boat: {
    name: string | null
    signalkId: string
  }
  trip: null | {
    title: string
    description: string
    start: string
    end: string
  }
  /** The exported trip, or every trip of the boat when all tracks are exported; else empty. */
  trips: {
    title: string
    description: string
    start: string
    end: string
  }[]
  tracks: {
    id: string
    start: TrackEnd
    end: TrackEnd
    description: string
    distance: number
    durationSeconds: number
    /** Record format of ingest.yaml. */
    schemaVersion: 2
    records: {
      /** End of the interval. */
      ts: string
      intervalSeconds: number
      samples: number
      /** As recorded (see ingest.yaml). */
      values: { [key: string]: unknown }
      /** Only present (true) when the position is a GPS glitch. */
      positionOutlier?: boolean
    }[]
  }[]
}

export type Import = {
  id: string
  fileName: string
  format: string
  from: string
  to: string
  /** Snapshots in the import. */
  points: number
  /** Newly stored. */
  accepted: number
  /** Already stored (same time), skipped. */
  duplicates: number
  createdAt: string
}

export type SignalKTracks = {
  /** The plugin on the boat can answer: Tellwind Logger 0.6.0 or newer. */
  canSearch: boolean
  /** The boat answers now; else a search waits for it. */
  reachable: boolean
  search: null | SignalKSearch
  /** Tracks Tellwind does not have, newest first; empty until the search is done. */
  tracks: SignalKTrack[]
}

export type SignalKSearch = {
  requestedAt: string
  done: boolean
  /**
   * unsupported: the boat's Signal K server is older than 2.33. no_provider: no plugin there records tracks.
   * failed: reading them failed (what arrived before is still listed).
   */
  problem: "unsupported" | "no_provider" | "failed" | null
}

export type SignalKTrack = {
  start: string
  end: string
  distance: number
  durationSeconds: number
  geometry: LineString
  /** Next to a track Tellwind has: importing completes that one. */
  completes: boolean
}

export type SignalKTracksImport = {
  tracks: {
    start: string
    end: string
  }[]
}

export type ImportPreview = {
  format: string
  fileName: string
  from: string | null
  to: string | null
  points: {
    inFile: number
    /** No usable time or position. */
    invalid: number
    outsideRange: number
    /** Points dropped by thinning (minInterval). */
    thinned: number
    /** Records (one per point) that would be imported. */
    kept: number
    /** Positions that look like GPS glitches: left out of the records. */
    outliers: number
    /** Same timestamps already stored (skipped). */
    alreadyStored: number
  }
  /** Other records already stored between from and to. */
  existingInRange: number
  /** Tracks the imported points alone would make (geometry thinned to at most 500 points). */
  tracks: {
    start: string
    end: string
    distance: number
    durationSeconds: number
    geometry: LineString
  }[]
  /** The notes in English. */
  warnings: string[]
  /**
   * The same notes as codes, for apps that word them themselves: `no_range` (whole file, no time chosen),
   * `speed_ignored` (the file's speeds are not used), `existing` (`count` records already stored in the range),
   * `nothing` (no valid points), `outliers` (`count` GPS glitches left out), `spacing` (a point about every
   * `seconds`; speed derived across gaps up to `maxGapSeconds`), `thinned` (one point per `seconds` kept),
   * `sparse` (points further apart than `seconds`: tracks split there).
   */
  notes: {
    code: "no_range" | "speed_ignored" | "existing" | "nothing" | "outliers" | "spacing" | "thinned" | "sparse"
    count?: number
    seconds?: number
    maxGapSeconds?: number
  }[]
  /** How the file's points are spaced, and what the import chose from that. */
  spacing: {
    /** Median seconds between consecutive points (null with fewer than 2). */
    typicalSeconds: number | null
    /** Speed and course are derived across gaps up to this long. */
    maxGapSeconds: number
    /** Thinning applied (0 = every point). */
    minIntervalSeconds: number
    /** The thinning was chosen because the points are dense. */
    autoThinned: boolean
  }
}

export type TrimRequest = {
  /** The new start (default the current one). */
  start?: string
  /** The new end (default the current one). */
  end?: string
}

export type SplitRequest = {
  at: string
}

export type MergeRequest = {
  trackIds: string[]
}

export type Track = {
  id: string
  start: TrackEnd
  end: TrackEnd
  /** false while the boat may still be under way on this track. */
  ended: boolean
  /** Edited by the user; automatic detection keeps its range. */
  locked: boolean
  /**
   * Written by the owner or crew (empty = none), also shown on share pages. Kept when tracks
   * are rebuilt, merged (texts joined) or split (both parts keep it).
   */
  description: string
  durationSeconds: number
  /** m */
  distance: number
  /** m/s (distance / duration) */
  avgSpeed: number
  /** m/s (highest SOG) */
  maxSpeed: number | null
  /**
   * True wind speed (TWS, m/s) during the track: lowest and highest interval average, and the
   * highest gust (interval max); null without wind data.
   */
  trueWind: null | {
    min: number
    max: number
    gust: number | null
  }
  /** The track's level from its weather, as its Weather tab rates it (0.20, for the track lists); null until the server has worked it out for the track as it is now (a few minutes after it ended or changed), while under way, or without weather. */
  level: number | null
  /** The track's Sail index beside its level, as its Weather tab works it out (for the track lists); null with the level, or without any wind. */
  sailIndex: null | PassageSailIndex
  pointCount: number
  /** Simplified (~50 m) in lists, full in the dashboard and track detail. */
  geometry: LineString
  /**
   * Sailed and motored, when the boat has engine detection and the track has its battery's
   * voltage (each stretch between two fixes counts by the record ending it); null otherwise.
   * Share pages show it too (the battery values themselves never).
   */
  engine: null | EngineSplit
}

export type TrackDetail = Track & {
  weather: WeatherObservation[]
  shares: ShareLink[]
  /** The boat's track before this one (by start); null for the first. */
  previous: null | TrackNeighbour
  /** The boat's track after this one (by start); null for the newest. */
  next: null | TrackNeighbour
  /** The stretches under engine (for the map); null without any or without engine detection. */
  motoring: null | MultiLineString
  onTheWay?: OnTheWay
}

/** Another track of the boat, for the track page's previous / next arrows. */
export type TrackNeighbour = {
  id: string
  start: string
  startPlace: Place
  endPlace: Place
}

export type Dashboard = {
  boat: Boat
  status: Status
  latest: Latest
  weather: null | WeatherObservation
  /** The current track, or the last one (full geometry); null if there is none. */
  track: null | Track
  /** Weather during the track, oldest first; empty without a track. */
  trackWeather: WeatherObservation[]
  /** The track's stretches under engine (for the map); null without any or without engine detection. */
  motoring: null | MultiLineString
  /** Mooring mode while the boat lies still (moored, or offline after stopping); null under way. */
  mooring: null | Mooring
  /** Where the boat is bound for; while it lies still the next destination. Null when none is set. */
  destination: null | Destination
  /** What the boat's instruments follow (0.26); null without a report from the Signal K plugin. */
  course: null | Course
}

export type WidgetStatus = {
  boat: string
  state: "sailing" | "motoring" | "waiting" | "moored" | "offline"
  /** The boat lies in its home harbour. */
  home: boolean
  /** E.g. "Moored in Kiel", "Sailing to Laboe", "Offline". */
  title: string
  /** Offline only: what the boat did when last heard of. */
  last: string | null
  /** The newest record; offline: the last upload. */
  asOf: string | null
  /** The most important first. */
  warnings: {
    kind: "thunder" | "battery" | "gusts"
    /** E.g. "Strong gusts: 31 kn". */
    text: string
    short: string
    /** When it is worst; null: now. */
    at: string | null
  }[]
  /** Now (kn); under way measured on board when the boat sends it, else from the weather service. */
  wind: null | {
    speed: number
    /** Degrees. */
    from: number | null
    /** E.g. "SW". */
    direction: string | null
  }
  /** E.g. "9°" (Celsius). */
  temperature: string | null
  /** The weather at the boat now; null without a weather service. */
  sky: null | {
    /** OpenWeatherMap icon code, "01d" to "50n" (d: day, n: night). */
    icon: string
    /** E.g. "light rain". */
    text: string
  }
  /** Wind and gusts (kn) at the boat for the next 24 hours; empty without a weather service. */
  forecast: {
    ts: string
    wind: number
    gust: number | null
  }[]
  /** The strongest gust in `forecast`. */
  peak: null | {
    ts: string
    gust: string
  }
  /** Under way and online only. */
  passage: null | {
    speed: string | null
    sailed: string | null
    destination: string | null
    toGo: string | null
    eta: string | null
    progress: number | null
  }
  /** A low battery, else the house battery, else another. */
  battery: null | {
    name: string
    text: string
    low: boolean
  }
}

export type CourseStart = {
  routeId: string
  reverse: boolean
  /** Also when Signal K follows something else (never a plotter's course). */
  replace?: boolean
}

export type Course = {
  /** Course control is switched on in the plugin's settings on the boat. */
  control: boolean
  /** The plugin answers now. */
  reachable: boolean
  pilotInTrackMode: boolean
  /** The boat does not know the pilot's mode, so it starts no course. */
  pilotModeUnknown: boolean
  following: null | CourseFollowing
  /** A command the boat has not answered yet. */
  pending: "start" | "stop" | null
  /** Why the last command was not carried out (shown for 10 minutes). */
  problem: "disabled" | "expired" | "no_position" | "not_near" | "pilot_in_track_mode" | "pilot_mode_unknown" | "plotter_course" | "other_course" | "unknown_route" | "failed" | null
}

export type CourseFollowing = {
  source: "signalk" | "plotter"
  /** One of the boat's routes; null: another one, or a single point. */
  routeId: string | null
  reverse: boolean
  /** The next waypoint, in the direction sailed. */
  point: number | null
  pointTotal: number | null
  name: string | null
  position: null | Position
  /** m to the next waypoint; null when the report is older than 5 minutes */
  distance: number | null
  /** s */
  timeToGo: number | null
  asOf: string
}

/** Where the boat lies while it is still (mooring mode). */
export type Mooring = {
  position: {
    latitude: number
    longitude: number
    ts: string
  }
  /** The last track's end place when the boat lies there, else the place at the position. */
  place: Place
  /** Within the home harbour. */
  home: boolean
  /** When the last track ended here; null when the boat lies elsewhere. */
  arrivedAt: string | null
  lastTrackId: string | null
  /** Marked moored by hand (`markMoored`). */
  marked: boolean
}

export type Series = {
  from: string
  to: string
  /** 0 = records as stored (ts = interval end); else bucket start */
  bucketSeconds: number
  ts: string[]
  /**
   * One array per requested path, aligned with `ts`; null = no value. Linear values: the
   * average; angles: the circular mean.
   */
  values: { [key: string]: (number | null)[] }
  /** Linear paths only (no angles), aligned with `ts`; the lowest value in each interval or bucket. */
  min: { [key: string]: (number | null)[] }
  /** Linear paths only (no angles), aligned with `ts`; the highest value (e.g. gusts) in each interval or bucket. */
  max: { [key: string]: (number | null)[] }
  /**
   * Where the boat was, aligned with `ts`: the record's own fix, or a bucket's first; [latitude, longitude],
   * null without a good fix (none, or a GPS glitch). For showing a chart's crosshair on the map.
   */
  positions: (number[] | null)[]
}

/** Every operation of the read API, by operationId. */
export interface Operations {
  currentSession: {
    method: 'GET'
    path: '/api/v1/session'
    params: {}
    query: {}
    body: never
    response: Session
    responseKind: 'json'
  }
  login: {
    method: 'POST'
    path: '/api/v1/session'
    params: {}
    query: {}
    body: LoginRequest
    response: Session
    responseKind: 'json'
  }
  logout: {
    method: 'DELETE'
    path: '/api/v1/session'
    params: {}
    query: {}
    body: never
    response: void
    responseKind: 'none'
  }
  changePassword: {
    method: 'POST'
    path: '/api/v1/session/password'
    params: {}
    query: {}
    body: PasswordChange
    response: void
    responseKind: 'none'
  }
  setUnits: {
    method: 'PUT'
    path: '/api/v1/session/units'
    params: {}
    query: {}
    body: Units
    response: Units
    responseKind: 'json'
  }
  setOnBoardAddress: {
    method: 'PUT'
    path: '/api/v1/session/on-board'
    params: {}
    query: {}
    body: OnBoardAddress
    response: OnBoardAddress
    responseKind: 'json'
  }
  getSetup: {
    method: 'GET'
    path: '/api/v1/setup'
    params: {}
    query: {}
    body: never
    response: SetupState
    responseKind: 'json'
  }
  setup: {
    method: 'POST'
    path: '/api/v1/setup'
    params: {}
    query: {}
    body: SetupRequest
    response: Session
    responseKind: 'json'
  }
  listBoats: {
    method: 'GET'
    path: '/api/v1/boats'
    params: {}
    query: {}
    body: never
    response: {
      /** Own boats first, then those the user is crew on. */
      boats: BoatWithStatus[]
    }
    responseKind: 'json'
  }
  createBoat: {
    method: 'POST'
    path: '/api/v1/boats'
    params: {}
    query: {}
    body: BoatInput
    response: BoatWithStatus
    responseKind: 'json'
  }
  getBoat: {
    method: 'GET'
    path: '/api/v1/boats/{boatId}'
    params: {
      boatId: string
    }
    query: {}
    body: never
    response: UserBoat
    responseKind: 'json'
  }
  updateBoat: {
    method: 'PATCH'
    path: '/api/v1/boats/{boatId}'
    params: {
      boatId: string
    }
    query: {}
    body: BoatInput
    response: UserBoat
    responseKind: 'json'
  }
  getApiKey: {
    method: 'GET'
    path: '/api/v1/boats/{boatId}/api-key'
    params: {
      boatId: string
    }
    query: {}
    body: never
    response: {
      /** The newest active key; null when there is none. */
      apiKey: null | ApiKey
      /** Active keys (the CLI can create several). */
      activeKeys: number
    }
    responseKind: 'json'
  }
  generateApiKey: {
    method: 'POST'
    path: '/api/v1/boats/{boatId}/api-key'
    params: {
      boatId: string
    }
    query: {}
    body: never
    response: {
      /** The key; shown once. */
      token: string
      apiKey: ApiKey
    }
    responseKind: 'json'
  }
  setBoatSource: {
    method: 'PUT'
    path: '/api/v1/boats/{boatId}/source'
    params: {
      boatId: string
    }
    query: {}
    body: SourceInput
    response: UserBoat
    responseKind: 'json'
  }
  updateBoatDetails: {
    method: 'PATCH'
    path: '/api/v1/boats/{boatId}/details'
    params: {
      boatId: string
    }
    query: {}
    body: BoatDetailsChange
    response: UserBoat
    responseKind: 'json'
  }
  setHome: {
    method: 'PUT'
    path: '/api/v1/boats/{boatId}/home'
    params: {
      boatId: string
    }
    query: {}
    body: HomeInput | undefined
    response: UserBoat
    responseKind: 'json'
  }
  clearHome: {
    method: 'DELETE'
    path: '/api/v1/boats/{boatId}/home'
    params: {
      boatId: string
    }
    query: {}
    body: never
    response: UserBoat
    responseKind: 'json'
  }
  getWeatherNow: {
    method: 'GET'
    path: '/api/v1/boats/{boatId}/weather/now'
    params: {
      boatId: string
    }
    query: {}
    body: never
    response: WeatherNow
    responseKind: 'json'
  }
  getWeatherAt: {
    method: 'GET'
    path: '/api/v1/boats/{boatId}/weather/at'
    params: {
      boatId: string
    }
    query: {
      lat: number
      lon: number
    }
    body: never
    response: WeatherNow
    responseKind: 'json'
  }
  markMoored: {
    method: 'POST'
    path: '/api/v1/boats/{boatId}/moored'
    params: {
      boatId: string
    }
    query: {}
    body: never
    response: void
    responseKind: 'none'
  }
  clearMoored: {
    method: 'DELETE'
    path: '/api/v1/boats/{boatId}/moored'
    params: {
      boatId: string
    }
    query: {}
    body: never
    response: void
    responseKind: 'none'
  }
  setEngineDetection: {
    method: 'PUT'
    path: '/api/v1/boats/{boatId}/engine'
    params: {
      boatId: string
    }
    query: {}
    body: EngineSetting
    response: UserBoat
    responseKind: 'json'
  }
  clearEngineDetection: {
    method: 'DELETE'
    path: '/api/v1/boats/{boatId}/engine'
    params: {
      boatId: string
    }
    query: {}
    body: never
    response: UserBoat
    responseKind: 'json'
  }
  getPushKey: {
    method: 'GET'
    path: '/api/v1/push/key'
    params: {}
    query: {}
    body: never
    response: {
      publicKey: string
    }
    responseKind: 'json'
  }
  getPushSubscription: {
    method: 'GET'
    path: '/api/v1/boats/{boatId}/push'
    params: {
      boatId: string
    }
    query: {
      endpoint: string
    }
    body: never
    response: PushSetting
    responseKind: 'json'
  }
  setPushSubscription: {
    method: 'PUT'
    path: '/api/v1/boats/{boatId}/push'
    params: {
      boatId: string
    }
    query: {}
    body: PushInput
    response: PushSetting
    responseKind: 'json'
  }
  deletePushSubscription: {
    method: 'DELETE'
    path: '/api/v1/boats/{boatId}/push'
    params: {
      boatId: string
    }
    query: {
      endpoint: string
    }
    body: never
    response: void
    responseKind: 'none'
  }
  testPush: {
    method: 'POST'
    path: '/api/v1/boats/{boatId}/push/test'
    params: {
      boatId: string
    }
    query: {}
    body: PushEndpoint
    response: {
      /** gone: the browser dropped the subscription (it was deleted). */
      result: "sent" | "gone" | "failed"
    }
    responseKind: 'json'
  }
  getNotifySettings: {
    method: 'GET'
    path: '/api/v1/boats/{boatId}/notify'
    params: {
      boatId: string
    }
    query: {}
    body: never
    response: NotifySettings
    responseKind: 'json'
  }
  setNotifySettings: {
    method: 'PUT'
    path: '/api/v1/boats/{boatId}/notify'
    params: {
      boatId: string
    }
    query: {}
    body: NotifySettingsInput
    response: NotifySettings
    responseKind: 'json'
  }
  listBatteries: {
    method: 'GET'
    path: '/api/v1/boats/{boatId}/batteries'
    params: {
      boatId: string
    }
    query: {}
    body: never
    response: {
      batteries: {
        /** The `<id>` of `electrical.batteries.<id>`. */
        id: string
        /** V, the newest interval average */
        voltage: number | null
        ts: string
      }[]
    }
    responseKind: 'json'
  }
  listReceived: {
    method: 'GET'
    path: '/api/v1/boats/{boatId}/received'
    params: {
      boatId: string
    }
    query: {}
    body: never
    response: {
      /** Records looked at (at most 300). */
      records: number
      from: string | null
      to: string | null
      values: {
        path: string
        /** Records with a value. */
        records: number
        lastSeen: string
        /** The newest value as stored (linear, circular or position shape). */
        latest: unknown
      }[]
    }
    responseKind: 'json'
  }
  listPhones: {
    method: 'GET'
    path: '/api/v1/boats/{boatId}/phones'
    params: {
      boatId: string
    }
    query: {}
    body: never
    response: {
      phones: Phone[]
    }
    responseKind: 'json'
  }
  addPhone: {
    method: 'POST'
    path: '/api/v1/boats/{boatId}/phones'
    params: {
      boatId: string
    }
    query: {}
    body: PhoneInput
    response: {
      /** The key; shown once. */
      token: string
      phone: Phone
    }
    responseKind: 'json'
  }
  removePhone: {
    method: 'DELETE'
    path: '/api/v1/boats/{boatId}/phones/{phoneId}'
    params: {
      boatId: string
      phoneId: string
    }
    query: {}
    body: never
    response: void
    responseKind: 'none'
  }
  getCrew: {
    method: 'GET'
    path: '/api/v1/boats/{boatId}/crew'
    params: {
      boatId: string
    }
    query: {}
    body: never
    response: Crew
    responseKind: 'json'
  }
  removeCrewMember: {
    method: 'DELETE'
    path: '/api/v1/boats/{boatId}/crew/{userId}'
    params: {
      boatId: string
      userId: string
    }
    query: {}
    body: never
    response: void
    responseKind: 'none'
  }
  updateCrewMember: {
    method: 'PATCH'
    path: '/api/v1/boats/{boatId}/crew/{userId}'
    params: {
      boatId: string
      userId: string
    }
    query: {}
    body: CrewUpdate
    response: void
    responseKind: 'none'
  }
  createInvite: {
    method: 'POST'
    path: '/api/v1/boats/{boatId}/invites'
    params: {
      boatId: string
    }
    query: {}
    body: InviteCreate | undefined
    response: Invite & {
      /** The invite link; shown once. */
      url: string
    }
    responseKind: 'json'
  }
  deleteInvite: {
    method: 'DELETE'
    path: '/api/v1/boats/{boatId}/invites/{inviteId}'
    params: {
      boatId: string
      inviteId: string
    }
    query: {}
    body: never
    response: void
    responseKind: 'none'
  }
  getInvite: {
    method: 'GET'
    path: '/api/v1/invites/{token}'
    params: {
      token: string
    }
    query: {}
    body: never
    response: InviteInfo
    responseKind: 'json'
  }
  acceptInvite: {
    method: 'POST'
    path: '/api/v1/invites/{token}'
    params: {
      token: string
    }
    query: {}
    body: InviteAccept | undefined
    response: {
      boatId: string
      user: {
        username: string
      }
    }
    responseKind: 'json'
  }
  getDashboard: {
    method: 'GET'
    path: '/api/v1/boats/{boatId}/dashboard'
    params: {
      boatId: string
    }
    query: {}
    body: never
    response: Dashboard
    responseKind: 'json'
  }
  dashboardEvents: {
    method: 'GET'
    path: '/api/v1/boats/{boatId}/events'
    params: {
      boatId: string
    }
    query: {}
    body: never
    response: never
    responseKind: 'stream'
  }
  listTracks: {
    method: 'GET'
    path: '/api/v1/boats/{boatId}/tracks'
    params: {
      boatId: string
    }
    query: {
      from: string
      to: string
    }
    body: never
    response: {
      tracks: Track[]
    }
    responseKind: 'json'
  }
  getStats: {
    method: 'GET'
    path: '/api/v1/boats/{boatId}/stats'
    params: {
      boatId: string
    }
    query: {
      /** IANA time zone of the browser, e.g. `Europe/Berlin`. */
      tz: string
      /** The year; left out = all years. */
      year?: string
    }
    body: never
    response: Stats
    responseKind: 'json'
  }
  getPolar: {
    method: 'GET'
    path: '/api/v1/boats/{boatId}/stats/polar'
    params: {
      boatId: string
    }
    query: {}
    body: never
    response: Polar
    responseKind: 'json'
  }
  searchTracks: {
    method: 'GET'
    path: '/api/v1/boats/{boatId}/tracks/search'
    params: {
      boatId: string
    }
    query: {
      q: string
    }
    body: never
    response: {
      tracks: Track[]
    }
    responseKind: 'json'
  }
  listTrackMonths: {
    method: 'GET'
    path: '/api/v1/boats/{boatId}/tracks/months'
    params: {
      boatId: string
    }
    query: {
      /** IANA time zone of the browser, e.g. `Europe/Berlin`. */
      tz: string
    }
    body: never
    response: {
      months: {
        year: number
        month: number
        count: number
        /** m */
        distance: number
      }[]
    }
    responseKind: 'json'
  }
  getTrackRecords: {
    method: 'GET'
    path: '/api/v1/boats/{boatId}/tracks/{trackId}/records'
    params: {
      boatId: string
      trackId: string
    }
    query: {}
    body: never
    response: {
      records: Latest[]
    }
    responseKind: 'json'
  }
  getTrackWeather: {
    method: 'GET'
    path: '/api/v1/boats/{boatId}/tracks/{trackId}/weather'
    params: {
      boatId: string
      trackId: string
    }
    query: {}
    body: never
    response: TrackWeather
    responseKind: 'json'
  }
  getTrack: {
    method: 'GET'
    path: '/api/v1/boats/{boatId}/tracks/{trackId}'
    params: {
      boatId: string
      trackId: string
    }
    query: {}
    body: never
    response: TrackDetail
    responseKind: 'json'
  }
  deleteTrack: {
    method: 'DELETE'
    path: '/api/v1/boats/{boatId}/tracks/{trackId}'
    params: {
      boatId: string
      trackId: string
    }
    query: {}
    body: never
    response: void
    responseKind: 'none'
  }
  updateTrack: {
    method: 'PATCH'
    path: '/api/v1/boats/{boatId}/tracks/{trackId}'
    params: {
      boatId: string
      trackId: string
    }
    query: {}
    body: TrackUpdate
    response: TrackDetail
    responseKind: 'json'
  }
  mergeTracks: {
    method: 'POST'
    path: '/api/v1/boats/{boatId}/tracks/merge'
    params: {
      boatId: string
    }
    query: {}
    body: MergeRequest
    response: TrackDetail
    responseKind: 'json'
  }
  correctTrackWay: {
    method: 'PATCH'
    path: '/api/v1/boats/{boatId}/tracks/{trackId}/way/{featureId}'
    params: {
      boatId: string
      trackId: string
      /** The id of a bridge or lock in the track's onTheWay (bridges, locks or removed). */
      featureId: string
    }
    query: {}
    body: WayCorrection
    response: OnTheWay
    responseKind: 'json'
  }
  trimTrack: {
    method: 'POST'
    path: '/api/v1/boats/{boatId}/tracks/{trackId}/trim'
    params: {
      boatId: string
      trackId: string
    }
    query: {}
    body: TrimRequest
    response: TrackDetail
    responseKind: 'json'
  }
  splitTrack: {
    method: 'POST'
    path: '/api/v1/boats/{boatId}/tracks/{trackId}/split'
    params: {
      boatId: string
      trackId: string
    }
    query: {}
    body: SplitRequest
    response: {
      trackIds: string[]
    }
    responseKind: 'json'
  }
  shareTrack: {
    method: 'POST'
    path: '/api/v1/boats/{boatId}/tracks/{trackId}/shares'
    params: {
      boatId: string
      trackId: string
    }
    query: {}
    body: ShareCreate | undefined
    response: ShareLink
    responseKind: 'json'
  }
  listTrips: {
    method: 'GET'
    path: '/api/v1/boats/{boatId}/trips'
    params: {
      boatId: string
    }
    query: {}
    body: never
    response: {
      trips: Trip[]
    }
    responseKind: 'json'
  }
  createTrip: {
    method: 'POST'
    path: '/api/v1/boats/{boatId}/trips'
    params: {
      boatId: string
    }
    query: {}
    body: TripInput
    response: TripDetail
    responseKind: 'json'
  }
  getTrip: {
    method: 'GET'
    path: '/api/v1/boats/{boatId}/trips/{tripId}'
    params: {
      boatId: string
      tripId: string
    }
    query: {}
    body: never
    response: TripDetail
    responseKind: 'json'
  }
  deleteTrip: {
    method: 'DELETE'
    path: '/api/v1/boats/{boatId}/trips/{tripId}'
    params: {
      boatId: string
      tripId: string
    }
    query: {}
    body: never
    response: void
    responseKind: 'none'
  }
  updateTrip: {
    method: 'PATCH'
    path: '/api/v1/boats/{boatId}/trips/{tripId}'
    params: {
      boatId: string
      tripId: string
    }
    query: {}
    body: TripUpdate
    response: TripDetail
    responseKind: 'json'
  }
  setTripLegs: {
    method: 'PUT'
    path: '/api/v1/boats/{boatId}/trips/{tripId}/legs'
    params: {
      boatId: string
      tripId: string
    }
    query: {}
    body: TripLegsInput
    response: TripDetail
    responseKind: 'json'
  }
  shareTrip: {
    method: 'POST'
    path: '/api/v1/boats/{boatId}/trips/{tripId}/shares'
    params: {
      boatId: string
      tripId: string
    }
    query: {}
    body: ShareCreate | undefined
    response: ShareLink
    responseKind: 'json'
  }
  listShares: {
    method: 'GET'
    path: '/api/v1/boats/{boatId}/shares'
    params: {
      boatId: string
    }
    query: {}
    body: never
    response: {
      shares: ShareListItem[]
    }
    responseKind: 'json'
  }
  deleteShare: {
    method: 'DELETE'
    path: '/api/v1/boats/{boatId}/shares/{shareId}'
    params: {
      boatId: string
      shareId: string
    }
    query: {}
    body: never
    response: void
    responseKind: 'none'
  }
  updateShare: {
    method: 'PATCH'
    path: '/api/v1/boats/{boatId}/shares/{shareId}'
    params: {
      boatId: string
      shareId: string
    }
    query: {}
    body: ShareUpdate
    response: ShareLink
    responseKind: 'json'
  }
  getShared: {
    method: 'GET'
    path: '/api/v1/shared/{token}'
    params: {
      token: string
    }
    query: {}
    body: never
    response: SharedView
    responseKind: 'json'
  }
  getWindField: {
    method: 'GET'
    path: '/api/v1/boats/{boatId}/weather/wind'
    params: {
      boatId: string
    }
    query: {
      west: number
      south: number
      east: number
      north: number
      hours?: number
    }
    body: never
    response: WindField
    responseKind: 'json'
  }
  getTideGauges: {
    method: 'GET'
    path: '/api/v1/boats/{boatId}/tides'
    params: {
      boatId: string
    }
    query: {
      west: number
      south: number
      east: number
      north: number
      /** The moment to show, from 3 days ago to 62 days ahead; default now. */
      at?: string
    }
    body: never
    response: TideGauges
    responseKind: 'json'
  }
  getTideCurve: {
    method: 'GET'
    path: '/api/v1/boats/{boatId}/tides/gauge'
    params: {
      boatId: string
    }
    query: {
      id: string
      /** The gauge's position as `getTideGauges` gave it. */
      lat: number
      lon: number
      from: string
      to: string
    }
    body: never
    response: TideCurve
    responseKind: 'json'
  }
  getCurrents: {
    method: 'GET'
    path: '/api/v1/boats/{boatId}/currents'
    params: {
      boatId: string
    }
    query: {
      west: number
      south: number
      east: number
      north: number
      /** The map's zoom: how close together the places are. */
      zoom: number
      /** The day, at most 26 hours, from 3 days ago to 62 days ahead. */
      from: string
      to: string
    }
    body: never
    response: Currents
    responseKind: 'json'
  }
  getCurrentAt: {
    method: 'GET'
    path: '/api/v1/boats/{boatId}/currents/place'
    params: {
      boatId: string
    }
    query: {
      lat: number
      lon: number
      from: string
      to: string
    }
    body: never
    response: CurrentDay
    responseKind: 'json'
  }
  getSharedPush: {
    method: 'GET'
    path: '/api/v1/shared/{token}/push'
    params: {
      token: string
    }
    query: {
      endpoint: string
    }
    body: never
    response: void
    responseKind: 'none'
  }
  setSharedPush: {
    method: 'PUT'
    path: '/api/v1/shared/{token}/push'
    params: {
      token: string
    }
    query: {}
    body: SharedPushInput
    response: void
    responseKind: 'none'
  }
  deleteSharedPush: {
    method: 'DELETE'
    path: '/api/v1/shared/{token}/push'
    params: {
      token: string
    }
    query: {
      endpoint: string
    }
    body: never
    response: void
    responseKind: 'none'
  }
  getSharedWeatherNow: {
    method: 'GET'
    path: '/api/v1/shared/{token}/weather'
    params: {
      token: string
    }
    query: {}
    body: never
    response: WeatherNow
    responseKind: 'json'
  }
  getSharedTrack: {
    method: 'GET'
    path: '/api/v1/shared/{token}/tracks/{trackId}'
    params: {
      token: string
      trackId: string
    }
    query: {}
    body: never
    response: SharedTrack
    responseKind: 'json'
  }
  getSharedSeries: {
    method: 'GET'
    path: '/api/v1/shared/{token}/tracks/{trackId}/records'
    params: {
      token: string
      trackId: string
    }
    query: {
      /** Comma-separated Signal K paths with numeric values (1–20), not `electrical.*`. */
      paths: string
      maxPoints?: number
    }
    body: never
    response: Series
    responseKind: 'json'
  }
  getSharedTrackWeather: {
    method: 'GET'
    path: '/api/v1/shared/{token}/tracks/{trackId}/weather'
    params: {
      token: string
      trackId: string
    }
    query: {}
    body: never
    response: TrackWeather
    responseKind: 'json'
  }
  sharedEvents: {
    method: 'GET'
    path: '/api/v1/shared/{token}/events'
    params: {
      token: string
    }
    query: {}
    body: never
    response: never
    responseKind: 'stream'
  }
  exportTracks: {
    method: 'GET'
    path: '/api/v1/boats/{boatId}/export'
    params: {
      boatId: string
    }
    query: {
      format: "gpx" | "csv" | "txt" | "json"
      /** Comma-separated track ids (instead of `trip`). */
      tracks?: string
      /** A trip id (instead of `tracks`). */
      trip?: string
      /** Every track of the boat (instead of `tracks` or `trip`). */
      all?: "true"
      /** IANA time zone for the `txt` logbook (default UTC). */
      tz?: string
    }
    body: never
    response: ExportDocument
    responseKind: 'json'
  }
  listDestinations: {
    method: 'GET'
    path: '/api/v1/boats/{boatId}/destinations'
    params: {
      boatId: string
    }
    query: {}
    body: never
    response: {
      destinations: DestinationProposal[]
    }
    responseKind: 'json'
  }
  getRoutesKey: {
    method: 'GET'
    path: '/api/v1/boats/{boatId}/routes-key'
    params: {
      boatId: string
    }
    query: {}
    body: never
    response: {
      key: null | ApiKey
    }
    responseKind: 'json'
  }
  createRoutesKey: {
    method: 'POST'
    path: '/api/v1/boats/{boatId}/routes-key'
    params: {
      boatId: string
    }
    query: {}
    body: never
    response: {
      /** The key; shown once. */
      token: string
      key: ApiKey
    }
    responseKind: 'json'
  }
  deleteRoutesKey: {
    method: 'DELETE'
    path: '/api/v1/boats/{boatId}/routes-key'
    params: {
      boatId: string
    }
    query: {}
    body: never
    response: void
    responseKind: 'none'
  }
  getWidgetKey: {
    method: 'GET'
    path: '/api/v1/boats/{boatId}/widget-key'
    params: {
      boatId: string
    }
    query: {}
    body: never
    response: {
      key: null | ApiKey
    }
    responseKind: 'json'
  }
  createWidgetKey: {
    method: 'POST'
    path: '/api/v1/boats/{boatId}/widget-key'
    params: {
      boatId: string
    }
    query: {}
    body: never
    response: {
      /** The key; shown once. */
      token: string
      key: ApiKey
    }
    responseKind: 'json'
  }
  deleteWidgetKey: {
    method: 'DELETE'
    path: '/api/v1/boats/{boatId}/widget-key'
    params: {
      boatId: string
    }
    query: {}
    body: never
    response: void
    responseKind: 'none'
  }
  getMcpKey: {
    method: 'GET'
    path: '/api/v1/boats/{boatId}/mcp-key'
    params: {
      boatId: string
    }
    query: {}
    body: never
    response: {
      key: null | ApiKey
    }
    responseKind: 'json'
  }
  createMcpKey: {
    method: 'POST'
    path: '/api/v1/boats/{boatId}/mcp-key'
    params: {
      boatId: string
    }
    query: {}
    body: never
    response: {
      /** The key; shown once. */
      token: string
      key: ApiKey
    }
    responseKind: 'json'
  }
  deleteMcpKey: {
    method: 'DELETE'
    path: '/api/v1/boats/{boatId}/mcp-key'
    params: {
      boatId: string
    }
    query: {}
    body: never
    response: void
    responseKind: 'none'
  }
  getBoatStatus: {
    method: 'GET'
    path: '/api/v1/boat-status'
    params: {}
    query: {
      /** `text`: a few sentences of plain text for a Shortcut to show or speak; errors too. */
      format?: "text"
    }
    body: never
    response: WidgetStatus
    responseKind: 'json'
  }
  mcpStream: {
    method: 'GET'
    path: '/api/v1/mcp'
    params: {}
    query: {}
    body: never
    response: void
    responseKind: 'none'
  }
  mcp: {
    method: 'POST'
    path: '/api/v1/mcp'
    params: {}
    query: {}
    body: { [key: string]: unknown }
    response: { [key: string]: unknown }
    responseKind: 'json'
  }
  uploadRoutes: {
    method: 'POST'
    path: '/api/v1/route-upload'
    params: {}
    query: {
      /** `true`: the file's one route becomes the destination (to its end), when it passes within 5 nm of the boat. */
      destination?: "true" | "false"
    }
    body: Blob | ArrayBuffer | string
    response: string
    responseKind: 'text'
  }
  setDestination: {
    method: 'PUT'
    path: '/api/v1/boats/{boatId}/destination'
    params: {
      boatId: string
    }
    query: {}
    body: DestinationInput
    response: void
    responseKind: 'none'
  }
  sailTo: {
    method: 'POST'
    path: '/api/v1/boats/{boatId}/destination'
    params: {
      boatId: string
    }
    query: {}
    body: SailTo
    response: {
      routeId: string
    }
    responseKind: 'json'
  }
  removeDestination: {
    method: 'DELETE'
    path: '/api/v1/boats/{boatId}/destination'
    params: {
      boatId: string
    }
    query: {}
    body: never
    response: void
    responseKind: 'none'
  }
  listPlaces: {
    method: 'GET'
    path: '/api/v1/boats/{boatId}/destination/places'
    params: {
      boatId: string
    }
    query: {}
    body: never
    response: {
      places: KnownPlace[]
      /** m/s: as for the ETA of the destination now, else the planning speed. */
      speed: number
      /** The boat's own; false: the planning speed. */
      ownSpeed: boolean
    }
    responseKind: 'json'
  }
  getDestinationWeather: {
    method: 'GET'
    path: '/api/v1/boats/{boatId}/destination/weather'
    params: {
      boatId: string
    }
    query: {}
    body: never
    response: DestinationWeather
    responseKind: 'json'
  }
  startCourse: {
    method: 'POST'
    path: '/api/v1/boats/{boatId}/course'
    params: {
      boatId: string
    }
    query: {}
    body: CourseStart
    response: void
    responseKind: 'none'
  }
  stopCourse: {
    method: 'DELETE'
    path: '/api/v1/boats/{boatId}/course'
    params: {
      boatId: string
    }
    query: {}
    body: never
    response: void
    responseKind: 'none'
  }
  listRoutes: {
    method: 'GET'
    path: '/api/v1/boats/{boatId}/routes'
    params: {
      boatId: string
    }
    query: {}
    body: never
    response: {
      routes: PlannedRoute[]
    }
    responseKind: 'json'
  }
  importRoutes: {
    method: 'POST'
    path: '/api/v1/boats/{boatId}/routes'
    params: {
      boatId: string
    }
    query: {
      /**
       * `true` also makes the file's route the destination (its end, replacing the one there is). Needs exactly
       * one route in the file, passing near the boat; otherwise the routes are only saved.
       */
      destination?: "true" | "false"
    }
    body: Blob | ArrayBuffer | string
    response: {
      routes: SavedRoute[]
      /** Whether the route is the destination now; null when that was not asked for. */
      destination: null | DestinationCheck
    }
    responseKind: 'json'
  }
  exportRoutes: {
    method: 'GET'
    path: '/api/v1/boats/{boatId}/routes/export'
    params: {
      boatId: string
    }
    query: {}
    body: never
    response: string
    responseKind: 'text'
  }
  previewRoutes: {
    method: 'POST'
    path: '/api/v1/boats/{boatId}/routes/preview'
    params: {
      boatId: string
    }
    query: {}
    body: Blob | ArrayBuffer | string
    response: {
      routes: RoutePreview[]
      /** Whether importing could also set the destination. */
      destination: DestinationCheck
    }
    responseKind: 'json'
  }
  routeFromTrack: {
    method: 'POST'
    path: '/api/v1/boats/{boatId}/routes/from-track'
    params: {
      boatId: string
    }
    query: {}
    body: RouteFromTrack
    response: SavedRoute
    responseKind: 'json'
  }
  drawRoute: {
    method: 'POST'
    path: '/api/v1/boats/{boatId}/routes/drawn'
    params: {
      boatId: string
    }
    query: {}
    body: DrawnRoute
    response: SavedRoute
    responseKind: 'json'
  }
  checkDrawnWay: {
    method: 'POST'
    path: '/api/v1/boats/{boatId}/routes/drawn/way'
    params: {
      boatId: string
    }
    query: {}
    body: DrawnLine
    response: OnTheWay
    responseKind: 'json'
  }
  rateDrawnLine: {
    method: 'POST'
    path: '/api/v1/boats/{boatId}/routes/drawn/weather'
    params: {
      boatId: string
    }
    query: {}
    body: DrawnLine
    response: {
      rating: RouteRating
    }
    responseKind: 'json'
  }
  suggestRoute: {
    method: 'POST'
    path: '/api/v1/boats/{boatId}/routes/suggest'
    params: {
      boatId: string
    }
    query: {}
    body: RouteSuggestionInput
    response: RouteSuggestion
    responseKind: 'json'
  }
  changeRouteLine: {
    method: 'PUT'
    path: '/api/v1/boats/{boatId}/routes/{routeId}/line'
    params: {
      boatId: string
      routeId: string
    }
    query: {}
    body: RouteLineUpdate
    response: PlannedRoute
    responseKind: 'json'
  }
  getRouteHistory: {
    method: 'GET'
    path: '/api/v1/boats/{boatId}/routes/{routeId}/sailings'
    params: {
      boatId: string
      routeId: string
    }
    query: {}
    body: never
    response: RouteHistory
    responseKind: 'json'
  }
  exportRoute: {
    method: 'GET'
    path: '/api/v1/boats/{boatId}/routes/{routeId}/export'
    params: {
      boatId: string
      routeId: string
    }
    query: {}
    body: never
    response: string
    responseKind: 'text'
  }
  getRouteWeather: {
    method: 'GET'
    path: '/api/v1/boats/{boatId}/routes/{routeId}/weather'
    params: {
      boatId: string
      routeId: string
    }
    query: {
      /** Sailed from the end to the start. */
      reverse?: boolean
      /** Set out this far along the route (m, in the direction sailed; 0.28): a boat that stopped on the way. */
      from?: number
      /** Default now; from an hour ago up to the end of the forecast. Before the forecast's first hour the passage starts at that hour (0.18.1; `depart` in the answer says so). */
      depart?: string
      /** m/s; default the boat's planning speed, else 5 kn. */
      speed?: number
    }
    body: never
    response: RouteWeather
    responseKind: 'json'
  }
  getRouteDepartures: {
    method: 'GET'
    path: '/api/v1/boats/{boatId}/routes/{routeId}/departures'
    params: {
      boatId: string
      routeId: string
    }
    query: {
      /** Sailed from the end to the start. */
      reverse?: boolean
      /** Set out this far along the route (m, in the direction sailed; 0.28): a boat that stopped on the way. */
      from?: number
      /** m/s; default the boat's planning speed, else 5 kn. */
      speed?: number
      /** Suggest only departures arriving in daylight (not after sunset); the others stay listed. */
      daylight?: boolean
      /** Suggest only departures in daylight where the boat sets out; the others stay listed. */
      departDaylight?: boolean
      /** Suggest only departures with enough water on the way (0.36), not just enough; where the water is not known they stay. */
      enoughWater?: boolean
      /** Suggest only departures with the current (0.39), as `getRouteCurrent`; where it makes no difference, or none is left (`noneWithCurrent`), the others stay. */
      withCurrent?: boolean
    }
    body: never
    response: RouteDepartures
    responseKind: 'json'
  }
  getRouteCurrent: {
    method: 'GET'
    path: '/api/v1/boats/{boatId}/routes/{routeId}/current'
    params: {
      boatId: string
      routeId: string
    }
    query: {
      /** Sailed from the end to the start. */
      reverse?: boolean
      /** Set out this far along the route (m, in the direction sailed). */
      from?: number
      /** m/s through the water; default the boat's planning speed, else 5 kn. */
      speed?: number
    }
    body: never
    response: RouteCurrent
    responseKind: 'json'
  }
  getRouteWater: {
    method: 'GET'
    path: '/api/v1/boats/{boatId}/routes/{routeId}/water'
    params: {
      boatId: string
      routeId: string
    }
    query: {
      /** Sailed from the end to the start. */
      reverse?: boolean
      /** Set out this far along the route (m, in the direction sailed). */
      from?: number
      /** m/s; default the boat's planning speed, else 5 kn. */
      speed?: number
      /** Also the marks at this departure (`passing`), from an hour ago to a week ahead. */
      depart?: string
    }
    body: never
    response: RouteWater
    responseKind: 'json'
  }
  getRoute: {
    method: 'GET'
    path: '/api/v1/boats/{boatId}/routes/{routeId}'
    params: {
      boatId: string
      routeId: string
    }
    query: {}
    body: never
    response: PlannedRoute
    responseKind: 'json'
  }
  deleteRoute: {
    method: 'DELETE'
    path: '/api/v1/boats/{boatId}/routes/{routeId}'
    params: {
      boatId: string
      routeId: string
    }
    query: {}
    body: never
    response: void
    responseKind: 'none'
  }
  updateRoute: {
    method: 'PATCH'
    path: '/api/v1/boats/{boatId}/routes/{routeId}'
    params: {
      boatId: string
      routeId: string
    }
    query: {}
    body: PlannedRouteUpdate
    response: PlannedRoute
    responseKind: 'json'
  }
  correctRouteWay: {
    method: 'PATCH'
    path: '/api/v1/boats/{boatId}/routes/{routeId}/way/{featureId}'
    params: {
      boatId: string
      routeId: string
      /** The id of a bridge or lock in the route's onTheWay (bridges, locks or removed). */
      featureId: string
    }
    query: {}
    body: WayCorrection
    response: OnTheWay
    responseKind: 'json'
  }
  listImports: {
    method: 'GET'
    path: '/api/v1/boats/{boatId}/imports'
    params: {
      boatId: string
    }
    query: {}
    body: never
    response: {
      imports: Import[]
    }
    responseKind: 'json'
  }
  importFile: {
    method: 'POST'
    path: '/api/v1/boats/{boatId}/imports'
    params: {
      boatId: string
    }
    query: {
      /** Original file name; its extension selects the format (else the content does). */
      fileName: string
      format?: "gpx" | "geojson" | "kml" | "kmz" | "csv" | "tellwind"
      /** Only points at or after this time (recommended for phone trackers, which also record trips on land). */
      from?: string
      to?: string
      /** At most one point per this many seconds (0 = every point). Default by the file's spacing, 10 for points closer than 10 s, else every point. */
      minInterval?: number
    }
    body: Blob | ArrayBuffer | string
    response: Import
    responseKind: 'json'
  }
  previewImport: {
    method: 'POST'
    path: '/api/v1/boats/{boatId}/imports/preview'
    params: {
      boatId: string
    }
    query: {
      /** Original file name; its extension selects the format (else the content does). */
      fileName: string
      format?: "gpx" | "geojson" | "kml" | "kmz" | "csv" | "tellwind"
      /** Only points at or after this time (recommended for phone trackers, which also record trips on land). */
      from?: string
      to?: string
      /** At most one point per this many seconds (0 = every point). Default by the file's spacing, 10 for points closer than 10 s, else every point. */
      minInterval?: number
    }
    body: Blob | ArrayBuffer | string
    response: ImportPreview
    responseKind: 'json'
  }
  getSignalKTracks: {
    method: 'GET'
    path: '/api/v1/boats/{boatId}/imports/signalk'
    params: {
      boatId: string
    }
    query: {}
    body: never
    response: SignalKTracks
    responseKind: 'json'
  }
  searchSignalKTracks: {
    method: 'POST'
    path: '/api/v1/boats/{boatId}/imports/signalk'
    params: {
      boatId: string
    }
    query: {}
    body: never
    response: SignalKTracks
    responseKind: 'json'
  }
  importSignalKTracks: {
    method: 'POST'
    path: '/api/v1/boats/{boatId}/imports/signalk/import'
    params: {
      boatId: string
    }
    query: {}
    body: SignalKTracksImport
    response: Import
    responseKind: 'json'
  }
  deleteImport: {
    method: 'DELETE'
    path: '/api/v1/boats/{boatId}/imports/{importId}'
    params: {
      boatId: string
      importId: string
    }
    query: {}
    body: never
    response: void
    responseKind: 'none'
  }
  getSeries: {
    method: 'GET'
    path: '/api/v1/boats/{boatId}/records'
    params: {
      boatId: string
    }
    query: {
      from: string
      to: string
      /** Comma-separated Signal K paths with numeric values (1–20), e.g. `navigation.speedOverGround,environment.wind.speedTrue`. */
      paths: string
      maxPoints?: number
    }
    body: never
    response: Series
    responseKind: 'json'
  }
  listWeather: {
    method: 'GET'
    path: '/api/v1/boats/{boatId}/weather'
    params: {
      boatId: string
    }
    query: {
      from: string
      to: string
    }
    body: never
    response: {
      observations: WeatherObservation[]
    }
    responseKind: 'json'
  }
}

/** Method, path and response kind of each operation, for the API client. */
export const operations = {
  currentSession: { method: 'GET', path: '/api/v1/session', responseKind: 'json' },
  login: { method: 'POST', path: '/api/v1/session', responseKind: 'json' },
  logout: { method: 'DELETE', path: '/api/v1/session', responseKind: 'none' },
  changePassword: { method: 'POST', path: '/api/v1/session/password', responseKind: 'none' },
  setUnits: { method: 'PUT', path: '/api/v1/session/units', responseKind: 'json' },
  setOnBoardAddress: { method: 'PUT', path: '/api/v1/session/on-board', responseKind: 'json' },
  getSetup: { method: 'GET', path: '/api/v1/setup', responseKind: 'json' },
  setup: { method: 'POST', path: '/api/v1/setup', responseKind: 'json' },
  listBoats: { method: 'GET', path: '/api/v1/boats', responseKind: 'json' },
  createBoat: { method: 'POST', path: '/api/v1/boats', responseKind: 'json' },
  getBoat: { method: 'GET', path: '/api/v1/boats/{boatId}', responseKind: 'json' },
  updateBoat: { method: 'PATCH', path: '/api/v1/boats/{boatId}', responseKind: 'json' },
  getApiKey: { method: 'GET', path: '/api/v1/boats/{boatId}/api-key', responseKind: 'json' },
  generateApiKey: { method: 'POST', path: '/api/v1/boats/{boatId}/api-key', responseKind: 'json' },
  setBoatSource: { method: 'PUT', path: '/api/v1/boats/{boatId}/source', responseKind: 'json' },
  updateBoatDetails: { method: 'PATCH', path: '/api/v1/boats/{boatId}/details', responseKind: 'json' },
  setHome: { method: 'PUT', path: '/api/v1/boats/{boatId}/home', responseKind: 'json' },
  clearHome: { method: 'DELETE', path: '/api/v1/boats/{boatId}/home', responseKind: 'json' },
  getWeatherNow: { method: 'GET', path: '/api/v1/boats/{boatId}/weather/now', responseKind: 'json' },
  getWeatherAt: { method: 'GET', path: '/api/v1/boats/{boatId}/weather/at', responseKind: 'json' },
  markMoored: { method: 'POST', path: '/api/v1/boats/{boatId}/moored', responseKind: 'none' },
  clearMoored: { method: 'DELETE', path: '/api/v1/boats/{boatId}/moored', responseKind: 'none' },
  setEngineDetection: { method: 'PUT', path: '/api/v1/boats/{boatId}/engine', responseKind: 'json' },
  clearEngineDetection: { method: 'DELETE', path: '/api/v1/boats/{boatId}/engine', responseKind: 'json' },
  getPushKey: { method: 'GET', path: '/api/v1/push/key', responseKind: 'json' },
  getPushSubscription: { method: 'GET', path: '/api/v1/boats/{boatId}/push', responseKind: 'json' },
  setPushSubscription: { method: 'PUT', path: '/api/v1/boats/{boatId}/push', responseKind: 'json' },
  deletePushSubscription: { method: 'DELETE', path: '/api/v1/boats/{boatId}/push', responseKind: 'none' },
  testPush: { method: 'POST', path: '/api/v1/boats/{boatId}/push/test', responseKind: 'json' },
  getNotifySettings: { method: 'GET', path: '/api/v1/boats/{boatId}/notify', responseKind: 'json' },
  setNotifySettings: { method: 'PUT', path: '/api/v1/boats/{boatId}/notify', responseKind: 'json' },
  listBatteries: { method: 'GET', path: '/api/v1/boats/{boatId}/batteries', responseKind: 'json' },
  listReceived: { method: 'GET', path: '/api/v1/boats/{boatId}/received', responseKind: 'json' },
  listPhones: { method: 'GET', path: '/api/v1/boats/{boatId}/phones', responseKind: 'json' },
  addPhone: { method: 'POST', path: '/api/v1/boats/{boatId}/phones', responseKind: 'json' },
  removePhone: { method: 'DELETE', path: '/api/v1/boats/{boatId}/phones/{phoneId}', responseKind: 'none' },
  getCrew: { method: 'GET', path: '/api/v1/boats/{boatId}/crew', responseKind: 'json' },
  removeCrewMember: { method: 'DELETE', path: '/api/v1/boats/{boatId}/crew/{userId}', responseKind: 'none' },
  updateCrewMember: { method: 'PATCH', path: '/api/v1/boats/{boatId}/crew/{userId}', responseKind: 'none' },
  createInvite: { method: 'POST', path: '/api/v1/boats/{boatId}/invites', responseKind: 'json' },
  deleteInvite: { method: 'DELETE', path: '/api/v1/boats/{boatId}/invites/{inviteId}', responseKind: 'none' },
  getInvite: { method: 'GET', path: '/api/v1/invites/{token}', responseKind: 'json' },
  acceptInvite: { method: 'POST', path: '/api/v1/invites/{token}', responseKind: 'json' },
  getDashboard: { method: 'GET', path: '/api/v1/boats/{boatId}/dashboard', responseKind: 'json' },
  dashboardEvents: { method: 'GET', path: '/api/v1/boats/{boatId}/events', responseKind: 'stream' },
  listTracks: { method: 'GET', path: '/api/v1/boats/{boatId}/tracks', responseKind: 'json' },
  getStats: { method: 'GET', path: '/api/v1/boats/{boatId}/stats', responseKind: 'json' },
  getPolar: { method: 'GET', path: '/api/v1/boats/{boatId}/stats/polar', responseKind: 'json' },
  searchTracks: { method: 'GET', path: '/api/v1/boats/{boatId}/tracks/search', responseKind: 'json' },
  listTrackMonths: { method: 'GET', path: '/api/v1/boats/{boatId}/tracks/months', responseKind: 'json' },
  getTrackRecords: { method: 'GET', path: '/api/v1/boats/{boatId}/tracks/{trackId}/records', responseKind: 'json' },
  getTrackWeather: { method: 'GET', path: '/api/v1/boats/{boatId}/tracks/{trackId}/weather', responseKind: 'json' },
  getTrack: { method: 'GET', path: '/api/v1/boats/{boatId}/tracks/{trackId}', responseKind: 'json' },
  deleteTrack: { method: 'DELETE', path: '/api/v1/boats/{boatId}/tracks/{trackId}', responseKind: 'none' },
  updateTrack: { method: 'PATCH', path: '/api/v1/boats/{boatId}/tracks/{trackId}', responseKind: 'json' },
  mergeTracks: { method: 'POST', path: '/api/v1/boats/{boatId}/tracks/merge', responseKind: 'json' },
  correctTrackWay: { method: 'PATCH', path: '/api/v1/boats/{boatId}/tracks/{trackId}/way/{featureId}', responseKind: 'json' },
  trimTrack: { method: 'POST', path: '/api/v1/boats/{boatId}/tracks/{trackId}/trim', responseKind: 'json' },
  splitTrack: { method: 'POST', path: '/api/v1/boats/{boatId}/tracks/{trackId}/split', responseKind: 'json' },
  shareTrack: { method: 'POST', path: '/api/v1/boats/{boatId}/tracks/{trackId}/shares', responseKind: 'json' },
  listTrips: { method: 'GET', path: '/api/v1/boats/{boatId}/trips', responseKind: 'json' },
  createTrip: { method: 'POST', path: '/api/v1/boats/{boatId}/trips', responseKind: 'json' },
  getTrip: { method: 'GET', path: '/api/v1/boats/{boatId}/trips/{tripId}', responseKind: 'json' },
  deleteTrip: { method: 'DELETE', path: '/api/v1/boats/{boatId}/trips/{tripId}', responseKind: 'none' },
  updateTrip: { method: 'PATCH', path: '/api/v1/boats/{boatId}/trips/{tripId}', responseKind: 'json' },
  setTripLegs: { method: 'PUT', path: '/api/v1/boats/{boatId}/trips/{tripId}/legs', responseKind: 'json' },
  shareTrip: { method: 'POST', path: '/api/v1/boats/{boatId}/trips/{tripId}/shares', responseKind: 'json' },
  listShares: { method: 'GET', path: '/api/v1/boats/{boatId}/shares', responseKind: 'json' },
  deleteShare: { method: 'DELETE', path: '/api/v1/boats/{boatId}/shares/{shareId}', responseKind: 'none' },
  updateShare: { method: 'PATCH', path: '/api/v1/boats/{boatId}/shares/{shareId}', responseKind: 'json' },
  getShared: { method: 'GET', path: '/api/v1/shared/{token}', responseKind: 'json' },
  getWindField: { method: 'GET', path: '/api/v1/boats/{boatId}/weather/wind', responseKind: 'json' },
  getTideGauges: { method: 'GET', path: '/api/v1/boats/{boatId}/tides', responseKind: 'json' },
  getTideCurve: { method: 'GET', path: '/api/v1/boats/{boatId}/tides/gauge', responseKind: 'json' },
  getCurrents: { method: 'GET', path: '/api/v1/boats/{boatId}/currents', responseKind: 'json' },
  getCurrentAt: { method: 'GET', path: '/api/v1/boats/{boatId}/currents/place', responseKind: 'json' },
  getSharedPush: { method: 'GET', path: '/api/v1/shared/{token}/push', responseKind: 'none' },
  setSharedPush: { method: 'PUT', path: '/api/v1/shared/{token}/push', responseKind: 'none' },
  deleteSharedPush: { method: 'DELETE', path: '/api/v1/shared/{token}/push', responseKind: 'none' },
  getSharedWeatherNow: { method: 'GET', path: '/api/v1/shared/{token}/weather', responseKind: 'json' },
  getSharedTrack: { method: 'GET', path: '/api/v1/shared/{token}/tracks/{trackId}', responseKind: 'json' },
  getSharedSeries: { method: 'GET', path: '/api/v1/shared/{token}/tracks/{trackId}/records', responseKind: 'json' },
  getSharedTrackWeather: { method: 'GET', path: '/api/v1/shared/{token}/tracks/{trackId}/weather', responseKind: 'json' },
  sharedEvents: { method: 'GET', path: '/api/v1/shared/{token}/events', responseKind: 'stream' },
  exportTracks: { method: 'GET', path: '/api/v1/boats/{boatId}/export', responseKind: 'json' },
  listDestinations: { method: 'GET', path: '/api/v1/boats/{boatId}/destinations', responseKind: 'json' },
  getRoutesKey: { method: 'GET', path: '/api/v1/boats/{boatId}/routes-key', responseKind: 'json' },
  createRoutesKey: { method: 'POST', path: '/api/v1/boats/{boatId}/routes-key', responseKind: 'json' },
  deleteRoutesKey: { method: 'DELETE', path: '/api/v1/boats/{boatId}/routes-key', responseKind: 'none' },
  getWidgetKey: { method: 'GET', path: '/api/v1/boats/{boatId}/widget-key', responseKind: 'json' },
  createWidgetKey: { method: 'POST', path: '/api/v1/boats/{boatId}/widget-key', responseKind: 'json' },
  deleteWidgetKey: { method: 'DELETE', path: '/api/v1/boats/{boatId}/widget-key', responseKind: 'none' },
  getMcpKey: { method: 'GET', path: '/api/v1/boats/{boatId}/mcp-key', responseKind: 'json' },
  createMcpKey: { method: 'POST', path: '/api/v1/boats/{boatId}/mcp-key', responseKind: 'json' },
  deleteMcpKey: { method: 'DELETE', path: '/api/v1/boats/{boatId}/mcp-key', responseKind: 'none' },
  getBoatStatus: { method: 'GET', path: '/api/v1/boat-status', responseKind: 'json' },
  mcpStream: { method: 'GET', path: '/api/v1/mcp', responseKind: 'none' },
  mcp: { method: 'POST', path: '/api/v1/mcp', responseKind: 'json' },
  uploadRoutes: { method: 'POST', path: '/api/v1/route-upload', responseKind: 'text' },
  setDestination: { method: 'PUT', path: '/api/v1/boats/{boatId}/destination', responseKind: 'none' },
  sailTo: { method: 'POST', path: '/api/v1/boats/{boatId}/destination', responseKind: 'json' },
  removeDestination: { method: 'DELETE', path: '/api/v1/boats/{boatId}/destination', responseKind: 'none' },
  listPlaces: { method: 'GET', path: '/api/v1/boats/{boatId}/destination/places', responseKind: 'json' },
  getDestinationWeather: { method: 'GET', path: '/api/v1/boats/{boatId}/destination/weather', responseKind: 'json' },
  startCourse: { method: 'POST', path: '/api/v1/boats/{boatId}/course', responseKind: 'none' },
  stopCourse: { method: 'DELETE', path: '/api/v1/boats/{boatId}/course', responseKind: 'none' },
  listRoutes: { method: 'GET', path: '/api/v1/boats/{boatId}/routes', responseKind: 'json' },
  importRoutes: { method: 'POST', path: '/api/v1/boats/{boatId}/routes', responseKind: 'json' },
  exportRoutes: { method: 'GET', path: '/api/v1/boats/{boatId}/routes/export', responseKind: 'text' },
  previewRoutes: { method: 'POST', path: '/api/v1/boats/{boatId}/routes/preview', responseKind: 'json' },
  routeFromTrack: { method: 'POST', path: '/api/v1/boats/{boatId}/routes/from-track', responseKind: 'json' },
  drawRoute: { method: 'POST', path: '/api/v1/boats/{boatId}/routes/drawn', responseKind: 'json' },
  checkDrawnWay: { method: 'POST', path: '/api/v1/boats/{boatId}/routes/drawn/way', responseKind: 'json' },
  rateDrawnLine: { method: 'POST', path: '/api/v1/boats/{boatId}/routes/drawn/weather', responseKind: 'json' },
  suggestRoute: { method: 'POST', path: '/api/v1/boats/{boatId}/routes/suggest', responseKind: 'json' },
  changeRouteLine: { method: 'PUT', path: '/api/v1/boats/{boatId}/routes/{routeId}/line', responseKind: 'json' },
  getRouteHistory: { method: 'GET', path: '/api/v1/boats/{boatId}/routes/{routeId}/sailings', responseKind: 'json' },
  exportRoute: { method: 'GET', path: '/api/v1/boats/{boatId}/routes/{routeId}/export', responseKind: 'text' },
  getRouteWeather: { method: 'GET', path: '/api/v1/boats/{boatId}/routes/{routeId}/weather', responseKind: 'json' },
  getRouteDepartures: { method: 'GET', path: '/api/v1/boats/{boatId}/routes/{routeId}/departures', responseKind: 'json' },
  getRouteCurrent: { method: 'GET', path: '/api/v1/boats/{boatId}/routes/{routeId}/current', responseKind: 'json' },
  getRouteWater: { method: 'GET', path: '/api/v1/boats/{boatId}/routes/{routeId}/water', responseKind: 'json' },
  getRoute: { method: 'GET', path: '/api/v1/boats/{boatId}/routes/{routeId}', responseKind: 'json' },
  deleteRoute: { method: 'DELETE', path: '/api/v1/boats/{boatId}/routes/{routeId}', responseKind: 'none' },
  updateRoute: { method: 'PATCH', path: '/api/v1/boats/{boatId}/routes/{routeId}', responseKind: 'json' },
  correctRouteWay: { method: 'PATCH', path: '/api/v1/boats/{boatId}/routes/{routeId}/way/{featureId}', responseKind: 'json' },
  listImports: { method: 'GET', path: '/api/v1/boats/{boatId}/imports', responseKind: 'json' },
  importFile: { method: 'POST', path: '/api/v1/boats/{boatId}/imports', responseKind: 'json' },
  previewImport: { method: 'POST', path: '/api/v1/boats/{boatId}/imports/preview', responseKind: 'json' },
  getSignalKTracks: { method: 'GET', path: '/api/v1/boats/{boatId}/imports/signalk', responseKind: 'json' },
  searchSignalKTracks: { method: 'POST', path: '/api/v1/boats/{boatId}/imports/signalk', responseKind: 'json' },
  importSignalKTracks: { method: 'POST', path: '/api/v1/boats/{boatId}/imports/signalk/import', responseKind: 'json' },
  deleteImport: { method: 'DELETE', path: '/api/v1/boats/{boatId}/imports/{importId}', responseKind: 'none' },
  getSeries: { method: 'GET', path: '/api/v1/boats/{boatId}/records', responseKind: 'json' },
  listWeather: { method: 'GET', path: '/api/v1/boats/{boatId}/weather', responseKind: 'json' },
} as const satisfies { [K in keyof Operations]: Pick<Operations[K], 'method' | 'path' | 'responseKind'> }
