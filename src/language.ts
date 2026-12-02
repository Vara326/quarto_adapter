export type Language = 'zh' | 'en'

export function resolveLanguage(preference?: string | null, system = 'en'): Language {
  const locale = preference && !['system', 'auto', 'default'].includes(preference) ? preference : system
  try {
    const { language } = new Intl.Locale(locale.replaceAll('_', '-')).maximize()
    return language === 'zh' ? 'zh' : 'en'
  } catch {
    return 'en'
  }
}

let interfaceLanguage: Language = 'en'

export function setInterfaceLanguage(language: Language) { interfaceLanguage = language }

export function documentLanguage(lang: unknown) {
  return typeof lang === 'string' ? resolveLanguage(lang) : interfaceLanguage
}

export function label(chinese: string, english: string, language = interfaceLanguage) {
  return language === 'zh' ? chinese : english
}
