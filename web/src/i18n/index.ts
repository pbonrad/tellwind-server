import { en, type MessageKey, type Messages } from './en.ts'

export type { MessageKey }

/** Available interface languages. Add a language: a file like `en.ts` (typed `Messages`) and an entry here. */
const LANGUAGES: Record<string, Messages> = { en }
export const DEFAULT_LANGUAGE = 'en'

export type Vars = Record<string, string | number>

/** Keys that exist as plural forms (`foo_one`, `foo_other`) are used as `foo`. */
type PluralBase<K> = K extends `${infer B}_other` ? B : never
export type PluralKey = PluralBase<MessageKey>

export interface Translator {
  language: string
  /** Text for a key, with `{name}` replaced by `vars.name`. */
  t: (key: MessageKey, vars?: Vars) => string
  /** Plural text: picks `key_one`, `key_other` … by `count`; `{count}` is the formatted count. */
  tn: (key: PluralKey, count: number, vars?: Vars) => string
}

function fill(text: string, vars: Vars | undefined, language: string): string {
  if (!vars) return text
  return text.replace(/\{(\w+)\}/g, (match, name: string) => {
    const v = vars[name]
    if (v === undefined) return match
    return typeof v === 'number' ? new Intl.NumberFormat(language).format(v) : v
  })
}

export function translator(language: string = DEFAULT_LANGUAGE): Translator {
  const lang = LANGUAGES[language] ? language : DEFAULT_LANGUAGE
  const messages = LANGUAGES[lang]!
  const plural = new Intl.PluralRules(lang)
  const lookup = (key: string): string => (messages as Record<string, string>)[key] ?? (en as Record<string, string>)[key] ?? key
  return {
    language: lang,
    t: (key, vars) => fill(lookup(key), vars, lang),
    tn: (key, count, vars) => {
      const form = plural.select(count)
      const k = (messages as Record<string, string>)[`${key}_${form}`] !== undefined ? `${key}_${form}` : `${key}_other`
      return fill(lookup(k), { ...vars, count }, lang)
    },
  }
}

/** Whether a text exists for a key made from data (an OpenStreetMap value): else the caller words the value itself. */
export const hasMessage = (key: string): key is MessageKey => Object.hasOwn(en, key)

/** The interface language: English for now (later: a setting, or the browser's language). */
export const i18n = translator(DEFAULT_LANGUAGE)
export const { t, tn } = i18n
