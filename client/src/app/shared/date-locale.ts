const TANGERINE_TO_LOCALE: { [code: string]: string } = {
  es_gt: 'es-GT',
  JO_ar: 'ar-JO',
  KH_km: 'km-KH',
  faprs: 'fa-AF',
  vn: 'vi',
  amh: 'am'
};

/**
 * The locale to format a date in for a Tangerine language. Undefined means the tablet's own locale:
 * used for a missing code, a malformed code, or a language the device has no dates for.
 * @param languageCode a Tangerine language code such as `sw` or `es_gt`
 * @returns a locale for `toLocaleDateString`, or undefined
 */
export function dateLocale(languageCode?: string): string | undefined {
  if (!languageCode) { return undefined; }
  const tag = TANGERINE_TO_LOCALE[languageCode] || languageCode.replace('_', '-');
  try {
    return Intl.DateTimeFormat.supportedLocalesOf([tag])[0];
  } catch (e) {
    return undefined;
  }
}

/**
 * A date as text in the Tangerine language, or the tablet locale when that has no dates.
 * @param value a Date, ISO string or epoch milliseconds; empty gives ''
 * @param options `Intl.DateTimeFormat` options
 * @param languageCode a Tangerine language code; defaults to the page language
 * @returns the formatted date
 */
export function localDate(value: Date | string | number | null | undefined, options: Intl.DateTimeFormatOptions, languageCode: string = document.documentElement.lang): string {
  if (value === null || value === undefined || value === '') { return ''; }
  return new Date(value).toLocaleString(dateLocale(languageCode), options);
}
