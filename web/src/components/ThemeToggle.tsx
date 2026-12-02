import { toggleTheme, useColorScheme } from '../app/theme.ts'
import { t } from '../i18n/index.ts'
import { Icon } from './Icon.tsx'

/** Light/dark switch: shows the moon in light mode (→ dark) and the sun in dark mode (→ light). */
export function ThemeToggle({ className = '' }: { className?: string }) {
  const scheme = useColorScheme()
  const label = scheme === 'dark' ? t('theme.toLight') : t('theme.toDark')
  return (
    <button type="button" className={`button-quiet theme-toggle ${className}`} onClick={toggleTheme} aria-label={label} title={label}>
      <Icon name={scheme === 'dark' ? 'sun' : 'moon'} />
    </button>
  )
}
