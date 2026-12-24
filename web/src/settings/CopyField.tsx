import { useId, useState } from 'react'
import { Icon } from '../components/Icon.tsx'
import { t } from '../i18n/index.ts'

/** A read-only value with a Copy button (keys, URLs, `multiline`: a script); without a clipboard the text gets selected. */
export function CopyField({ label, value, labelHidden = true, multiline = false }: { label: string; value: string; labelHidden?: boolean; multiline?: boolean }) {
  const [copied, setCopied] = useState(false)
  const inputId = useId()
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value)
      setCopied(true)
    } catch {
      // no clipboard (http, permissions): the field is selected for copying by hand
      ;(document.getElementById(inputId) as HTMLInputElement | HTMLTextAreaElement | null)?.select()
    }
  }
  return (
    <>
      <label className={labelHidden ? 'visually-hidden' : 'copy-field-label'} htmlFor={inputId}>
        {label}
      </label>
      <div className="settings-inline">
        {multiline ? (
          <textarea id={inputId} className="settings-token" rows={4} value={value} readOnly onFocus={(e) => e.target.select()} spellCheck={false} />
        ) : (
          <input id={inputId} className="settings-token" value={value} readOnly onFocus={(e) => e.target.select()} spellCheck={false} />
        )}
        <button type="button" className="button-secondary" onClick={() => void copy()} aria-label={`${copied ? t('settings.copied') : t('settings.copy')}: ${label}`}>
          <Icon name={copied ? 'check' : 'copy'} size={18} />
          {copied ? t('settings.copied') : t('settings.copy')}
        </button>
      </div>
    </>
  )
}
