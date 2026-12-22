/**
 * THE DIGEST'S OWN VOCABULARY, shipped with the module.
 *
 * A group's `client/translation.<code>.json` is the WHOLE APP's dictionary and belongs to whoever
 * owns that group's content. Nothing merges a module's strings into it, so before this file a digest
 * string was translated only in the groups that happened to hold the key: enable integration on a
 * second group and every string below rendered English there.
 *
 * This file travels with the module. `index.js:91` copies the whole of `client/` into the group's
 * `client/modules/` on enable, and the generated `alternative-scripts.js` imports every `.js` it
 * finds there, so the element and its words arrive together with no build and no release step of
 * their own.
 *
 * ⛔ A FALLBACK, NOT AN OVERRIDE. `tangy-digest.js` asks the app first and only reads this when the
 * app has no key, so a group that wants different words keeps them by putting the key in its own
 * translation file. Never the other way round.
 *
 * ⛔ KEYS ARE THE ENGLISH SOURCE STRINGS the element passes to `t()`, character for character. A
 * rolling window's key is BUILT from the period name (`periodLabelKey`), so `rollingWeeks: [6]`
 * would ask for `the last 6 weeks`, which is not below and would render English. Add the key when
 * the pipeline gains the window.
 *
 * Language codes are the app's own (`app.component.ts:250`), read off `<html lang>`.
 */
window.tangyDigestTranslations = {
  fr: {
    'Due for testing': 'À évaluer',
    'Last sync': 'Dernière synchronisation',
    'No usage figures have reached this device yet.': 'Aucune donnée d’utilisation n’est encore parvenue à cet appareil.',
    'Teacher': 'Enseignant',
    'This school': 'Cette école',
    'Period shown': 'Période affichée',
    'this week': 'cette semaine',
    'this month': 'ce mois-ci',
    'in total': 'au total',
    'the last 4 weeks': 'les 4 dernières semaines',
    'Monday to today': 'Du lundi à aujourd’hui',
    'From Monday 3 weeks ago to today': 'Du lundi d’il y a 3 semaines à aujourd’hui',
    'From the 1st of the month to today': 'Du 1er du mois à aujourd’hui',
    'Everything up to today': 'Tout jusqu’à aujourd’hui'
  },
  es_gt: {
    'Due for testing': 'Pendiente de evaluar',
    'Last sync': 'Última sincronización',
    'No usage figures have reached this device yet.': 'Aún no han llegado datos de uso a este dispositivo.',
    'Teacher': 'Docente',
    'This school': 'Esta escuela',
    'Period shown': 'Periodo mostrado',
    'this week': 'esta semana',
    'this month': 'este mes',
    'in total': 'en total',
    'the last 4 weeks': 'las últimas 4 semanas',
    'Monday to today': 'Del lunes a hoy',
    'From Monday 3 weeks ago to today': 'Desde el lunes de hace 3 semanas hasta hoy',
    'From the 1st of the month to today': 'Del 1 del mes a hoy',
    'Everything up to today': 'Todo hasta hoy'
  },
  sw: {
    // "Anahitaji kupimwa" is QUOTED FROM TEACH (`flags.js:231`), so the coach reads the same phrase
    // the teacher is shown. Do not reword it here alone.
    'Due for testing': 'Anahitaji kupimwa',
    'Last sync': 'Usawazishaji wa mwisho',
    'No usage figures have reached this device yet.': 'Bado hakuna takwimu za matumizi zilizofika kwenye kifaa hiki.',
    'Teacher': 'Mwalimu',
    'This school': 'Shule hii',
    'Period shown': 'Kipindi kinachoonyeshwa',
    'this week': 'wiki hii',
    'this month': 'mwezi huu',
    'in total': 'kwa jumla',
    'the last 4 weeks': 'wiki 4 zilizopita',
    'Monday to today': 'Jumatatu hadi leo',
    'From Monday 3 weeks ago to today': 'Kuanzia Jumatatu ya wiki 3 zilizopita hadi leo',
    'From the 1st of the month to today': 'Kuanzia tarehe 1 ya mwezi hadi leo',
    'Everything up to today': 'Kila kitu hadi leo'
  }
}
