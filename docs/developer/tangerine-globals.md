# Globals in Tangerine

## The window.T global

In the client, `window.T` exposes services and two public facades, `T.teach` and `T.coach`, to custom apps and to the JavaScript console. The full member list is in [Facades for custom apps](facades.md#the-core-windowt). It is assembled in `client/src/app/app.component.ts`.

## Globals in memory

In-memory globals do not survive a browser refresh.

Important configuration (app-config.json, forms.json, location-list.json) is cached so the app does not fetch those documents from the database each time. Use these calls to benefit from the cache:

```js
await this.appConfigService.getLocationList()
await this.tangyFormsInfoService.getFormsInfo()
await this.appConfigService.getAppConfig()
await this.tangyFormService.getFormMarkup(formId)
```

## Globals that are stored in a database

Database variables will persist after page refreshes or app reboots.

Use VariableService. Stores data in 'tangerine-variables' pouchdb as a key/value pair. The key is the _id in the doc. The value can be a string, JSON object, or any other data type that can be persisted in a pouchdb. 

```js
await this.variableService.set('tangerine-device-is-registered', true)
```

```js
await this.variableService.get('tangerine-device-is-registered')
```

## Widely-used Configuration Variables

### Server

They are not globals, but they are widely used. The TangerineConfigService provides variables set in `config.sh`. Expose it in your constructor:

```js
private readonly configService: TangerineConfigService,
```
And then you may use it:

```js
const userOneUsername = this.configService.config().userOneUsername
```

### Client

Use `await this.appConfigService.getAppConfig()` to fetch app-config.json settings in the client.
