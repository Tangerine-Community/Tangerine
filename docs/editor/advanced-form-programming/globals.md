# Global Variables

Tangerine-specific variables are available in the `T` global variable. These are exposed in app.component.ts. Example:

```
this.window.T = {
      form: {
        Get: Get
      },
      router,
      http,
      user: userService,
      lockBox: lockBoxService,
      syncing: syncingService,
      syncCouchdbService: syncCouchdbService,
      sync: syncService,
      appConfig: appConfigService,
      update: updateService,
      search: searchService,
      device: deviceService,
      tangyFormsInfo: tangyFormsInfoService,
      tangyForms: tangyFormService,
      formTypes: formTypesService,
      case: caseService,
      cases: casesService,
      caseDefinition: caseDefinitionsService,
      languages: languagesService,
      variable: variableService,
      classForm: classFormService,
      classDashboard: dashboardService,
      teach: teachApiService,
      coach: coachApiService,
      activityService: activityService,
      translate: window['t'],
      dateLocale: () => dateLocale(document.documentElement.lang),
      SetHeaderText: (text) => ...
    }
```

!!! warning "Legacy"
    `T.case`, `T.cases` and `T.caseDefinition` belong to the case module, which is legacy, temporarily not maintained, to be upgraded soon.

| Member | What it is |
|---|---|
| `T.teach` | The Teach facade: classes, students, attendance and reports for custom Teach apps. See [Facades](../../developer/facades.md) and [Teach](teach.md). |
| `T.coach` | The Coach facade. Present on every device and inert unless a group's content calls it; the module is gated by `coachProperties` in `app-config.json`. See [Facades](../../developer/facades.md). |
| `T.activityService` | The recent activity list: `getActivity()` returns the ids of recently saved responses, newest first, for forms set to be indexed in search; `saveActivity(doc)` records one. |
| `T.dateLocale()` | The locale to format dates in, from the Tangerine language of the page; `undefined` means the tablet locale. See [Translations](translations.md#dates). |
| `T.SetHeaderText(text)` | Sets the text in the app header. |

Additional T properties may be added in other parts of the Tangerine codebase. 

## Usage

Examples of T global usage are throughout these docs, but here are a few:

To load and query the client database with options to get a specific revision:

```
const db = await T.user.getUserDatabase()
db.get('foo',{rev:'4-uuid', latest:false})
```

When writing queries or organizing the javascript logic to fetch the results, use the globally-exposed T.form.Get function to get the value of inputs; this will save you from having to wrote deeply nested code (`doc.items[0].inputs[3].value[0].value`)

`T.form.Get(doc, 'consent')`


!!! warning "Legacy"
    Event variables belong to the case module, which is legacy, temporarily not maintained, to be upgraded soon.

```javascript
// 3 ingredients are needed to set an Event Variable.
const eventId = '123'
const variableName = 'foo'
const variableValue = 'bar'

// Set Event Variable.
T.case.setVariable(`${eventId}-${variableName}`, variableValue)

// Get Event Variable.
const shouldBeValueOfBar = T.case.getVariable(`${eventId}-${variableName}`)
```

There is an older document, [Tangerine globals](../../developer/tangerine-globals.md), that describes some of the functions that are now attached to the `T` global.
