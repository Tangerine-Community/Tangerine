// The editor interface language. assets/languages.json lists the languages; English is
// assets/translation.json, every other language assets/translation.<code>.json, keyed by the English text.

export interface EditorLanguage { code: string; label: string; name: string; dir: 'ltr' | 'rtl' }

export const LANGUAGE_STORAGE_KEY = 'editorLanguage'

// The language the user picked here wins; otherwise the browser's first language we have; otherwise English.
export function pickLanguage(saved: string | null, preferred: readonly string[], languages: EditorLanguage[]): string {
  const have = (code: string) => languages.some(l => l.code === code)
  if (saved && have(saved)) return saved
  for (const p of preferred || []) {
    const code = String(p).toLowerCase()
    if (have(code)) return code
    const base = code.split(/[-_]/)[0]
    if (have(base)) return base
  }
  return 'en'
}

export function translationFile(code: string): string {
  return code === 'en' ? 'translation' : `translation.${code}`
}

export function translateWith(table: { [english: string]: string } | undefined, str: string): string {
  const t = table && table[str]
  return typeof t === 'string' && t ? t : str
}

// Runs before Angular boots so every _TRANSLATE call, including those in constructors, sees the language.
export async function loadEditorLanguage(): Promise<void> {
  const w = window as any
  let languages: EditorLanguage[] = [{ code: 'en', label: 'EN', name: 'English', dir: 'ltr' }]
  try { languages = await (await fetch('assets/languages.json')).json() } catch (e) { console.error(e) }
  let saved = null
  try { saved = localStorage.getItem(LANGUAGE_STORAGE_KEY) } catch (e) { }
  const code = pickLanguage(saved, navigator.languages || [navigator.language], languages)
  const language = languages.find(l => l.code === code) || languages[0]
  try { w.translation = await (await fetch(`assets/${translationFile(code)}.json`)).json() } catch (e) { w.translation = {} }
  w.editorLanguage = language
  w.editorLanguages = languages
  document.documentElement.lang = code
  document.documentElement.dir = language.dir
}

export function setEditorLanguage(code: string): void {
  try { localStorage.setItem(LANGUAGE_STORAGE_KEY, code) } catch (e) { }
  window.location.reload()
}
