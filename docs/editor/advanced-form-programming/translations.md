# Translations

There are two types of translations in Tangerine, Application Translations and Content Translations. Applications Translations are translations on Tangerine User Interface such as the "next" button on a form, or the "Sync" menu item in the top level tablet menu. Content Translations are the translations on forms such as the "label" and "hint text" of a question. The method of providing translations are different for the two.

## Content Translations
Translations for specific languages are embedded in content, thus portable and specific to that content. The `<t-lang>` component (https://github.com/ICTatRTI/translation-web-component) is used to detect the language assigned to the HTML doc. In the following example, the label on the `hello` input will be "Hello" if English is set as the language, "Bonjour" if French is selected as the language.

```
	<tangy-input 
		name="hello"
		label="
			<t-lang en>Hello</t-lang>
			<t-lang fr>Bonjour</t-lang>
		"
	>
	</tangy-input>
```

## Application Translations
By default, when you create a new Group in Tangerine, a set of default Application Translations are provided. The files live in the `translations/` folder of the Tangerine repository, one `translation.<code>.json` per language, and `translations.json` lists the languages a tablet user can pick. The shipped languages are:

| Code | Language |
|---|---|
| `amh` | Amharic |
| `ar` | Arabic |
| `bn` | Bengali |
| `faprs` | Dari |
| `en` | English |
| `es_gt` | Spanish (Guatemala) |
| `fr` | French |
| `hi` | Hindi |
| `JO_ar` | Jordanian Arabic |
| `KH_km` | Khmer |
| `my` | Myanmar |
| `ps` | Pashto |
| `pt` | Portuguese |
| `ru` | Russian |
| `sw` | Swahili |
| `tg` | Tajik |
| `ur` | Urdu |
| `vn` | Vietnamese |

When deploying, these languages are selectable on a per tablet basis under the Tangerine Settings menu.

If you would like to add or modify translations for your group, currently we would recommend setting up your group with a Github Integration to allow editing of the content of your group's content. In your group's content folder you will find two types of files, the list of translations in `translations.json`, and then a file per translation such as `translation.fr.json` for French, `translation.ru.json` for Russian, etc. By adding to, or removing, or modifying entries in `translations.json`, this will modify what translations are available for a tablet user to select in settings.

See the default `translations.json` file [here](https://github.com/Tangerine-Community/Tangerine/blob/master/translations/translations.json) and find the other default translation files [here](https://github.com/Tangerine-Community/Tangerine/tree/master/translations).

If you want to include a new language in your installation create the language file and add the entry for this language in the translations.json file. Place those in the translations folder of your installation and then execute translations-update command from within the container to copy the new files in all groups

## Dates

Dates shown in the app follow the Tangerine language picked on the tablet. If the tablet has no date format for that language, they follow the tablet's own locale. In custom scripts, `T.dateLocale()` returns the locale to pass to `toLocaleDateString`, or `undefined` for the tablet locale.


## Editor Interface Language
The Editor itself (menus, buttons, messages) is translated separately from tablet and form content. It ships English, French, Spanish, Portuguese, Kiswahili and Modern Standard Arabic; the non-English languages are a machine-translated first pass and should be reviewed by a speaker.

The Editor opens in the language last picked in that browser, otherwise the browser's own language if the Editor has it, otherwise English. To change it, click the language button at the top right of the Editor, next to the user menu (it shows the current language, for example `EN`) and pick a language; the page reloads in that language. Arabic switches the whole interface to right-to-left. The choice is saved in the browser, not on the user account.

To add or correct a language, edit the files in `editor/src/assets/`:

- `languages.json` lists the languages: `code`, the short `label` shown on the button, the `name` shown in the menu, and `dir` (`ltr` or `rtl`).
- `translation.json` is English; every other language is `translation.<code>.json`. Each file maps the English text to its translation. Missing entries show in English.

`server/src/editor-language.spec.js` fails when a language file is missing any string the Editor marks for translation, or when a template holds English text that does not go through translation.
