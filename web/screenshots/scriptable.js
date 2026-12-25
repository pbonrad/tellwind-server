/**
 * A stand-in for the app Scriptable, as far as settings/widget-script.js uses it: runs the script in a browser page and
 * draws its widget as HTML. Only for the pictures of docs/widget.md (widget.ts); fonts and spacing are close to iOS,
 * not the same. Loaded into the page as text.
 *
 * `answer`: the status the server gives, or null when it can't be reached, or a number: an HTTP error status.
 */
// eslint-disable-next-line no-unused-vars
async function drawWidget(source, { family, width, height, answer, icons }) {
  const px = (n) => `${n}px`
  class Color {
    constructor(hex, alpha = 1) {
      const n = parseInt(hex.slice(1), 16)
      this.css = `rgba(${n >> 16},${(n >> 8) & 255},${n & 255},${alpha})`
    }
  }
  class Point { constructor(x, y) { this.x = x; this.y = y } }
  class Size { constructor(w, h) { this.width = w; this.height = h } }
  class Rect { constructor(x, y, w, h) { Object.assign(this, { x, y, width: w, height: h }) } }
  const font = (weight, rounded) => (size) => ({ size, css: `${weight} ${size}px/1.2 ${rounded ? 'ui-rounded,' : ''}system-ui,sans-serif` })
  const Font = { systemFont: font(400), mediumSystemFont: font(500), boldSystemFont: font(700), boldRoundedSystemFont: font(700, true) }
  class Path {
    path = new Path2D()
    move(p) { this.path.moveTo(p.x, p.y) }
    addLine(p) { this.path.lineTo(p.x, p.y) }
    closeSubpath() { this.path.closePath() }
    addRoundedRect(r, radius) { this.path.roundRect(r.x, r.y, r.width, r.height, radius) }
  }
  class DrawContext {
    set size(s) {
      this.canvas = Object.assign(document.createElement('canvas'), { width: s.width * 3, height: s.height * 3 })
      this.c = this.canvas.getContext('2d')
      this.c.scale(3, 3)
      this.c.textAlign = 'center'
    }
    addPath(p) { this.current = p.path }
    setFillColor(color) { this.c.fillStyle = color.css }
    setStrokeColor(color) { this.c.strokeStyle = color.css }
    setLineWidth(w) { this.c.lineWidth = w }
    fillPath() { this.c.fill(this.current) }
    strokePath() { this.c.stroke(this.current) }
    ellipse(r) {
      const p = new Path2D()
      p.ellipse(r.x + r.width / 2, r.y + r.height / 2, r.width / 2, r.height / 2, 0, 0, 2 * Math.PI)
      return p
    }
    fillEllipse(r) { this.c.fill(this.ellipse(r)) }
    strokeEllipse(r) { this.c.stroke(this.ellipse(r)) }
    setTextAlignedCenter() {}
    setTextColor(color) { this.textColor = color }
    setFont(f) { this.font = f }
    drawTextInRect(text, r) {
      const { fillStyle } = this.c
      this.c.fillStyle = this.textColor.css
      this.c.font = this.font.css
      this.c.fillText(text, r.x + r.width / 2, r.y + this.font.size * 0.95)
      this.c.fillStyle = fillStyle
    }
    getImage() { return this.canvas }
  }
  const SFSymbol = {
    named(name) {
      if (!icons[name]) throw new Error(`No drawing for the symbol ${name}`)
      const box = document.createElement('div')
      box.innerHTML = icons[name]
      return { image: box.firstElementChild }
    },
  }
  class Stack {
    constructor(el) { this.el = el }
    add(tag, className) {
      const el = document.createElement(tag)
      el.className = className
      this.el.append(el)
      return el
    }
    addSpacer(n) {
      this.add('i', '').style.flex = n === undefined ? '1 1 0' : `0 0 ${px(n)}`
      if (n === undefined) this.el.classList.add('fill')
    }
    addStack() { return new Stack(this.add('div', 'stack')) }
    layoutVertically() { this.el.style.flexDirection = 'column' }
    centerAlignContent() { this.el.style.alignItems = 'center' }
    bottomAlignContent() { this.el.style.alignItems = 'flex-end' }
    addText(value) {
      const el = this.add('div', 'text')
      el.textContent = value
      return {
        set font(f) { el.style.font = f.css },
        set textColor(color) { el.style.color = color.css },
        set lineLimit(n) { if (n === 1) el.style.whiteSpace = 'nowrap' },
        set minimumScaleFactor(n) { el.dataset.min = n },
        centerAlignText() { el.style.alignSelf = 'center' },
      }
    }
    addImage(image) {
      image.classList.add('image')
      this.el.append(image)
      return {
        set imageSize(s) { Object.assign(image.style, { width: px(s.width), height: px(s.height) }) },
        set tintColor(color) { image.style.color = color.css },
        centerAlignImage() { image.style.alignSelf = 'center' },
      }
    }
    setPadding(...sides) { this.el.style.padding = sides.map(px).join(' ') }
    set backgroundGradient(g) { this.el.style.background = `linear-gradient(${g.colors.map((c) => c.css)})` }
  }
  const root = document.createElement('div')
  root.className = `widget ${family}`
  Object.assign(root.style, { width: px(width), height: px(height) })
  document.body.append(root)
  class ListWidget extends Stack { constructor() { super(root) } }
  class Request {
    response = { statusCode: typeof answer === 'number' ? answer : 200 }
    async loadString() {
      if (answer === null) throw new Error('unreachable')
      return JSON.stringify(answer)
    }
  }
  const FileManager = { local: () => ({ documentsDirectory: () => '', joinPath: () => '', writeString() {}, fileExists: () => false }) }

  const given = {
    Color, Point, Size, Rect, Font, Path, DrawContext, SFSymbol, ListWidget, Request, FileManager,
    LinearGradient: class {},
    Script: { setWidget() {}, complete() {} },
    config: { runsInWidget: true, widgetFamily: family },
    Device: { screenSize: () => new Size(390, 844) },
  }
  const AsyncFunction = (async () => {}).constructor
  await new AsyncFunction(...Object.keys(given), source)(...Object.values(given))

  // minimumScaleFactor: a text too wide for its place gets smaller, down to that factor
  const right = root.getBoundingClientRect().right - parseFloat(getComputedStyle(root).paddingRight)
  const problems = []
  for (const el of root.querySelectorAll('.text')) {
    const size = parseFloat(el.style.fontSize)
    const tooWide = () => el.scrollWidth > el.clientWidth || el.getBoundingClientRect().right > right + 0.5
    for (let f = 0.98; tooWide() && f >= Number(el.dataset.min ?? 1); f -= 0.02) el.style.fontSize = px(size * f)
    if (tooWide()) problems.push(`"${el.textContent}" is too wide for ${family}`)
  }
  for (const el of root.querySelectorAll('.image')) {
    if (!family.startsWith('accessory') && el.getBoundingClientRect().right > right + 0.5) problems.push(`A picture is too wide for ${family}`)
  }
  if (root.scrollHeight > height + 1) problems.push(`${family}: higher than the widget`)
  root.remove()
  return { html: root.outerHTML, canvases: [...root.querySelectorAll('canvas')].map((c) => c.toDataURL()), problems }
}
