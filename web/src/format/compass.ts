import { t } from '../i18n/index.ts'

/** "SW": where a wind comes from (rad), as the notifications say it; empty where unknown. */
export function compass(rad: number | null): string {
  if (rad === null) return ''
  const points = t('compass.points').split(' ')
  return points[((Math.round(rad / (Math.PI / 4)) % 8) + 8) % 8]!
}
