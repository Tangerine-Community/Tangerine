import { translateWith } from '../editor-language';

// Marks a string for translation and returns it in the editor's language (English when untranslated).
export function _TRANSLATE(str: string) {
  return translateWith((window as any).translation, str);
}
