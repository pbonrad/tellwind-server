import type { Polar } from '../api/schema.gen.ts'

const KNOT = 1852 / 3600

export type PolarFormat = 'pol' | 'csv'

/**
 * The polar as a file in the usual layout of navigation software (qtVlm, OpenCPN weather routing
 * and others): first row `TWA\TWS` and the wind speeds, then one row per true wind angle with the
 * boat speeds, knots and degrees whatever the user's units. `.pol` is tab-separated, `.csv`
 * semicolon-separated (opens in spreadsheets in any locale). Angles or wind speeds without data
 * stay empty: nothing is made up; routing software may need the gaps filled.
 */
export function polarFile(polar: Polar, format: PolarFormat): string {
  const sep = format === 'pol' ? '\t' : ';'
  const winds = polar.curves.map((c) => Math.round(c.tws / KNOT))
  const deg = (rad: number) => Math.round((rad * 180) / Math.PI)
  const angles = [...new Set(polar.curves.flatMap((c) => c.points.map((p) => deg(p.angle))))].sort((a, b) => a - b)
  const rows = [['TWA\\TWS', ...winds].join(sep)]
  for (const a of angles) {
    const cells = polar.curves.map((c) => {
      const p = c.points.find((x) => deg(x.angle) === a)
      return p ? (p.speed / KNOT).toFixed(1) : ''
    })
    rows.push([a, ...cells].join(sep))
  }
  return rows.join('\r\n') + '\r\n'
}

/** `blue-haven-polar.pol`: the boat's name made safe for file names. */
export function polarFileName(boat: string, format: PolarFormat): string {
  const base =
    boat
      .normalize('NFKD')
      .replace(/[̀-ͯ]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '') || 'boat'
  return `${base}-polar.${format}`
}

/** Saves the text as a file (made in the browser: the data is already loaded). */
export function downloadText(text: string, name: string, type: string) {
  const url = URL.createObjectURL(new Blob([text], { type }))
  const a = document.createElement('a')
  a.href = url
  a.download = name
  document.body.append(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}
