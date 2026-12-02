import { t } from '../i18n/index.ts'

/** Public page behind a share link: built in step 4. */
export function SharePage() {
  return (
    <main className="standalone" id="main">
      <section className="page">
        <div className="card empty">
          <h1>{t('share.title')}</h1>
          <p className="muted">{t('share.comingSoon')}</p>
        </div>
      </section>
    </main>
  )
}
