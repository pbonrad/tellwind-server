// Variables used by Scriptable.
// These must be at the very top of the file. Do not edit.
// icon-color: blue; icon-glyph: ship;

// Tellwind: the boat's status as a widget for iPhone and iPad, run by the free app Scriptable.
// How to set it up: README, "Widget and Apple Watch". Not for navigation.
// This script holds your personal key. Do not pass it on; Settings in Tellwind can replace the key.
const TELLWIND = "__TELLWIND_URL__"
const KEY = "__TELLWIND_KEY__"

const BATTERY = "low"      // "low": only when a battery is low; "always": in small type
const PREVIEW = "medium"   // "small" or "medium": what running the script inside Scriptable shows

const family = config.widgetFamily ?? PREVIEW
const small = family === "small"
// The room inside a small widget: a little less on iPhones with a narrow screen
const narrow = Device.screenSize().width < 390
const inner = narrow ? 118 : 128
const white = (a = 1) => new Color("#ffffff", a)
const accent = new Color("#ffc857")
const warn = new Color("#ffb066")
const now = new Date()

// ---- Data: from the server, else the last answer kept on this device ----
async function load() {
  const files = FileManager.local()
  const kept = files.joinPath(files.documentsDirectory(), `tellwind-${KEY.slice(0, 9)}.json`)
  try {
    const request = new Request(`${TELLWIND}/api/v1/boat-status`)
    request.headers = { Authorization: `Bearer ${KEY}` }
    request.timeoutInterval = 15
    const text = await request.loadString()
    const code = request.response.statusCode
    if (code === 401) return { problem: "The key no longer works: create a new one in Tellwind" }
    if (code !== 200) throw new Error(`Tellwind answered ${code}`)
    const status = JSON.parse(text)
    files.writeString(kept, text)
    return { status }
  } catch (error) {
    if (files.fileExists(kept)) return { status: JSON.parse(files.readString(kept)) }
    return { problem: "Tellwind can't be reached" }
  }
}

const { status: S, problem } = await load()
const underWay = ["sailing", "motoring", "waiting"].includes(S?.state)
const forecast = (S?.forecast ?? []).filter((f) => new Date(f.ts) > now)
const peak = S?.peak && new Date(S.peak.ts) > now ? S.peak : null
const warning = S?.warnings.find((w) => !w.at || new Date(w.at) > now) ?? null
const offline = S?.state === "offline"
// Offline but last seen moored: it most likely still lies there, so its weather is worth showing. Not for a boat that
// went silent under way: it may be miles from its last position.
const stillMoored = offline && (S.last?.startsWith("Moored") ?? false) && (S.wind !== null || forecast.length > 1)

function clock(ts) {
  const d = new Date(ts)
  const time = d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
  // an arrival tomorrow or later names the day; gusts and storms are at most a day ahead
  return d - now > 20 * 3600_000 ? `${d.toLocaleDateString([], { weekday: "short" })} ${time}` : time
}
function age() {
  if (!S.asOf) return ""
  const minutes = Math.max(0, Math.round((now - new Date(S.asOf)) / 60_000))
  if (minutes < 1) return "now"
  if (minutes < 90) return `${minutes} min`
  const hours = Math.round(minutes / 60)
  return hours < 36 ? `${hours} h` : `${Math.round(hours / 24)} days`
}
const ago = () => (age() === "now" ? "just now" : age() ? `${age()} ago` : "")
const windText = () => (S.wind ? `Wind ${S.wind.direction ? `${S.wind.direction} ` : ""}${S.wind.speed} kn` : "")
const warningText = () => (warning.at ? `${warning.text} at ${clock(warning.at)}` : warning.text)
const join = (...parts) => parts.filter(Boolean).join(" · ")
const eta = () => (S.passage?.eta ? `ETA ${clock(S.passage.eta)}` : "")
const toGo = () => (S.passage?.toGo ? `${S.passage.toGo} to go` : "")
const sailed = () => (S.passage?.sailed ? `${S.passage.sailed} sailed` : "")

// ---- Drawing ----
function canvas(width, height) {
  const c = new DrawContext()
  c.size = new Size(width, height)
  c.opaque = false
  c.respectScreenScale = true
  return c
}
/** A point `d` from the middle `m`, `deg` clockwise from north. */
const around = (m, deg, d) => new Point(m + d * Math.sin((deg * Math.PI) / 180), m - d * Math.cos((deg * Math.PI) / 180))

function fillShape(c, points, color) {
  const p = new Path()
  p.move(points[0])
  for (const q of points.slice(1)) p.addLine(q)
  p.closeSubpath()
  c.addPath(p)
  c.setFillColor(color)
  c.fillPath()
}

// Wind now: the arrow sits where it comes from and points where it blows to
function dial(s) {
  const c = canvas(s, s), m = s / 2, r = m - 5
  c.setStrokeColor(white(0.3))
  c.setLineWidth(3)
  c.strokeEllipse(new Rect(m - r, m - r, 2 * r, 2 * r))
  for (let a = 0; a < 360; a += 45) {
    const p = new Path()
    p.move(around(m, a, r - 5))
    p.addLine(around(m, a, r))
    c.addPath(p)
    c.setStrokeColor(white(a === 0 ? 1 : 0.5))
    c.setLineWidth(a === 0 ? 3 : 1.5)
    c.strokePath()
  }
  const { from, speed } = S.wind
  if (from !== null) fillShape(c, [around(m, from, r - 9), around(m, from - 11, r + 4), around(m, from + 11, r + 4)], accent)
  c.setTextAlignedCenter()
  c.setTextColor(white())
  c.setFont(Font.boldRoundedSystemFont(s * 0.28))
  c.drawTextInRect(String(speed), new Rect(0, m - s * 0.2, s, s * 0.34))
  c.setFont(Font.systemFont(s * 0.13))
  c.drawTextInRect("kn", new Rect(0, m + s * 0.12, s, s * 0.2))
  return c.getImage()
}

// Only the arrow, for the small widget: it points where the wind blows to
function windArrow(s) {
  const c = canvas(s, s), m = s / 2, r = m - 1, to = S.wind.from + 180
  fillShape(c, [around(m, to, r), around(m, to + 145, r), around(m, to + 180, r * 0.45), around(m, to - 145, r)], accent)
  return c.getImage()
}

// Wind (filled) and gusts (line) for the next 24 hours, the strongest gust marked
function windChart(width, height) {
  const c = canvas(width, height)
  const base = height - 14, top = 5, side = 8
  const gusts = forecast.map((f) => f.gust ?? f.wind)
  const max = Math.max(20, ...gusts)
  const step = (width - 2 * side) / (forecast.length - 1)
  const at = (v, i) => new Point(side + i * step, base - (v / max) * (base - top))
  fillShape(c, [new Point(side, base), ...forecast.map((f, i) => at(f.wind, i)), new Point(width - side, base)], white(0.35))

  const line = new Path()
  gusts.forEach((v, i) => (i === 0 ? line.move(at(v, i)) : line.addLine(at(v, i))))
  c.addPath(line)
  c.setStrokeColor(accent)
  c.setLineWidth(2)
  c.strokePath()
  const strongest = gusts.indexOf(Math.max(...gusts))
  const p = at(gusts[strongest], strongest)
  c.setFillColor(accent)
  c.fillEllipse(new Rect(p.x - 4, p.y - 4, 8, 8))

  c.setTextAlignedCenter()
  c.setTextColor(white(0.65))
  c.setFont(Font.systemFont(9))
  forecast.forEach((f, i) => {
    if (i % 2 === 0) c.drawTextInRect(String(new Date(f.ts).getHours()).padStart(2, "0"), new Rect(side + i * step - 10, base + 2, 20, 12))
  })
  return c.getImage()
}

function progressBar(width) {
  const h = 12, c = canvas(width, h), part = S.passage.progress
  const fill = (w, color) => {
    const p = new Path()
    p.addRoundedRect(new Rect(0, 3, w, 6), 3, 3)
    c.addPath(p)
    c.setFillColor(color)
    c.fillPath()
  }
  fill(width, white(0.25))
  fill(Math.max(6, width * part), accent)
  c.setFillColor(white())
  c.fillEllipse(new Rect(Math.max(0, Math.min(width - h, width * part - h / 2)), 0, h, h))
  return c.getImage()
}

function picture(parent, image, w, h) {
  const i = parent.addImage(image)
  i.imageSize = new Size(w, h)
  return i
}
function text(parent, value, font, color = white()) {
  const t = parent.addText(value)
  t.font = font
  t.textColor = color
  t.lineLimit = 1
  t.minimumScaleFactor = 0.7
  return t
}

// The weather now, by the code of its icon: 01d is a clear sky by day, 01n by night
const SKY = {
  "01d": "sun.max.fill", "01n": "moon.stars.fill", "02d": "cloud.sun.fill", "02n": "cloud.moon.fill",
  "03": "cloud.fill", "04": "cloud.fill", "09": "cloud.rain.fill", "10": "cloud.rain.fill",
  "11": "cloud.bolt.rain.fill", "13": "cloud.snow.fill", "50": "cloud.fog.fill",
}
const skySymbol = () => (S.sky ? (SKY[S.sky.icon] ?? SKY[S.sky.icon.slice(0, 2)]) : undefined)
function skyIcon(parent, size) {
  picture(parent, SFSymbol.named(skySymbol()).image, size, size).tintColor = white()
}

// ---- Layouts ----
function header(w) {
  const row = w.addStack()
  row.centerAlignContent()
  const icon = offline ? "wifi.slash" : S.home ? "house.fill" : "sailboat.fill"
  picture(row, SFSymbol.named(icon).image, 13, 13).tintColor = white(0.8)
  row.addSpacer(5)
  text(row, S.boat, Font.mediumSystemFont(12), white(0.8))
  row.addSpacer()
  // offline without the weather, the age is the main thing below
  if (small && (!offline || stillMoored)) text(row, age(), Font.systemFont(10), white(0.65))
  if (!small) text(row, join(BATTERY === "always" && S.battery?.text, !offline && ago()), Font.systemFont(11), white(0.65))
  w.addSpacer(2)
  if (small && warning && !offline) text(w, warning.short, Font.boldSystemFont(13), warn)
  else if (small || underWay || (offline && !stillMoored)) text(w, S.title, Font.boldRoundedSystemFont(small ? 16 : 20))
  else {
    // moored: the weather beside the title, where a warning leaves it alone
    const line = w.addStack()
    line.centerAlignContent()
    text(line, S.title, Font.boldRoundedSystemFont(20))
    line.addSpacer()
    if (skySymbol()) {
      line.addSpacer(8)
      skyIcon(line, 22)
    }
    if (S.temperature) {
      line.addSpacer(5)
      text(line, S.temperature, Font.mediumSystemFont(16))
    }
  }
  if (!stillMoored) return
  if (small && warning) text(w, warning.short, Font.boldSystemFont(11), warn)
  else text(w, small ? S.last : join(S.last, `last seen ${ago()}`), Font.systemFont(small ? 11 : 12), white(0.85))
}

function moored(w) {
  const chart = forecast.length > 1
  if (small) {
    if (S.wind) {
      const row = w.addStack()
      row.centerAlignContent()
      if (S.wind.from !== null) {
        picture(row, windArrow(20), 20, 20)
        row.addSpacer(4)
      }
      text(row, `${S.wind.speed} kn`, Font.boldRoundedSystemFont(narrow ? 20 : 23))
      row.addSpacer(4)
      text(row, S.wind.direction ?? "", Font.mediumSystemFont(13), white(0.8))
      if (skySymbol()) {
        row.addSpacer()
        skyIcon(row, narrow ? 18 : 20)
      }
    }
    if (peak) text(w, `Gusts ${peak.gust} at ${clock(peak.ts)}`, Font.mediumSystemFont(11), accent)
    // with the line under "Offline" a narrow iPhone has no room for it
    if (chart && !(stillMoored && narrow)) {
      w.addSpacer(2)
      const h = narrow ? 38 : stillMoored ? 34 : 47
      picture(w, windChart(inner, h), inner, h)
    }
    if (!S.wind && !chart) text(w, "No weather data", Font.systemFont(12), white(0.8))
    return
  }
  const row = w.addStack()
  row.centerAlignContent()
  if (S.wind) {
    const size = stillMoored ? 68 : 74
    picture(row, dial(size), size, size)
    row.addSpacer(14)
  }
  const side = row.addStack()
  side.layoutVertically()
  if (warning) text(side, warningText(), Font.boldSystemFont(12), warn)
  else text(side, (peak ? `Gusts to ${peak.gust} at ${clock(peak.ts)}` : windText()) || "No weather data", Font.mediumSystemFont(12))
  if (chart) {
    side.addSpacer(3)
    const h = stillMoored ? 50 : 58
    picture(side, windChart(205, h), 205, h)
  }
}

function sailing(w) {
  const { speed, progress } = S.passage
  // the arrival, else the distance to go, else the distance sailed
  const main = [eta(), toGo(), sailed(), speed].filter(Boolean)
  if (small) {
    if (eta()) {
      text(w, "ETA", Font.mediumSystemFont(11), white(0.75))
      text(w, clock(S.passage.eta), Font.boldRoundedSystemFont(narrow ? 28 : 32))
    } else if (main[0]) text(w, main[0], Font.boldRoundedSystemFont(20))
    if (progress !== null) {
      w.addSpacer(2)
      picture(w, progressBar(inner), inner, 12)
      w.addSpacer(2)
    }
    if (eta() && toGo()) text(w, toGo(), Font.mediumSystemFont(12))
    text(w, join(speed, windText()), Font.systemFont(11), white(0.8))
    return
  }
  const row = w.addStack()
  row.bottomAlignContent()
  text(row, main[0] ?? "", Font.boldRoundedSystemFont(28))
  row.addSpacer()
  if (eta()) text(row, toGo(), Font.mediumSystemFont(15))
  w.addSpacer(5)
  if (progress !== null) {
    picture(w, progressBar(292), 292, 12)
    w.addSpacer(5)
  }
  if (warning) text(w, warningText(), Font.boldSystemFont(12), warn)
  else text(w, join(speed, windText(), main[0] !== sailed() && sailed()), Font.systemFont(12), white(0.85))
}

function lastSeen(w) {
  if (small) {
    text(w, S.asOf ? "Last seen" : "Nothing received yet", Font.mediumSystemFont(12), white(0.75))
    text(w, ago(), Font.boldRoundedSystemFont(28))
  } else {
    text(w, S.asOf ? `Last seen ${ago()}` : "Nothing received yet", Font.boldRoundedSystemFont(22))
  }
  w.addSpacer(3)
  if (S.last) text(w, S.last, Font.systemFont(14), white(0.85))
  if (warning) text(w, small ? warning.short : warningText(), Font.boldSystemFont(12), warn)
}

function background(w, colors) {
  const g = new LinearGradient()
  g.colors = colors.map((c) => new Color(c))
  g.locations = [0, 1]
  w.backgroundGradient = g
  w.setPadding(14, 14, 12, 14)
}

const w = new ListWidget()
w.url = TELLWIND
w.refreshAfterDate = new Date(now.getTime() + 10 * 60_000) // iOS decides when it really does
if (problem) {
  if (!family.startsWith("accessory")) background(w, ["#66707a", "#2b3036"])
  const t = w.addText(problem)
  t.font = Font.mediumSystemFont(13)
  t.textColor = white()
  t.minimumScaleFactor = 0.6
} else if (family === "accessoryCircular") {
  w.addAccessoryWidgetBackground = true
  if (!offline && S.wind) picture(w, dial(64), 56, 56).centerAlignImage()
  else if (stillMoored && S.wind) {
    picture(w, SFSymbol.named("wifi.slash").image, 20, 20).centerAlignImage()
    text(w, `${S.wind.speed} kn`, Font.boldRoundedSystemFont(14)).centerAlignText()
  } else picture(w, SFSymbol.named(offline ? "wifi.slash" : "sailboat.fill").image, 28, 28).centerAlignImage()
} else if (family === "accessoryInline") {
  if (stillMoored) text(w, join(`${S.title} ${age()}`, windText()), Font.systemFont(12))
  else text(w, join(S.title, offline ? ago() : eta() || windText()), Font.systemFont(12))
} else if (family.startsWith("accessory")) {
  const calm = join(windText(), peak && `gusts ${peak.gust}`)
  const detail = stillMoored ? calm : offline ? join(S.last, ago()) : underWay ? join(eta(), toGo()) || join(S.passage.speed, sailed()) : calm
  text(w, stillMoored ? join(S.title, ago()) : S.title, Font.boldSystemFont(14))
  if (stillMoored) text(w, S.last, Font.systemFont(12))
  text(w, warning && (!offline || stillMoored) ? warningText() : detail, Font.systemFont(12))
} else {
  background(w, offline ? ["#66707a", "#2b3036"] : underWay ? ["#0f9b8e", "#07384f"] : ["#1267b8", "#08264a"])
  header(w)
  w.addSpacer()
  if (stillMoored) moored(w)
  else if (offline) lastSeen(w)
  else if (underWay) sailing(w)
  else moored(w)
  if (small && BATTERY === "always" && S.battery) text(w, `${S.battery.name} ${S.battery.text}`, Font.systemFont(10), white(0.65))
}
Script.setWidget(w)
if (!config.runsInWidget) {
  if (small) await w.presentSmall()
  else await w.presentMedium()
}
Script.complete()
