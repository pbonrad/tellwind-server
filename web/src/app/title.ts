import { useEffect } from 'react'
import { t } from '../i18n/index.ts'

/** "Kiel → Laboe · Blue Haven · Tellwind": the page first (tabs cut the end), empty parts left out. */
export function pageTitle(...parts: Array<string | null | undefined | false>): string {
  return [...parts.filter((p): p is string => !!p), t('app.name')].join(' · ')
}

/** Sets the browser tab's title (and the history's) for the page shown. */
export function usePageTitle(...parts: Array<string | null | undefined | false>): void {
  const title = pageTitle(...parts)
  useEffect(() => {
    document.title = title
  }, [title])
}
