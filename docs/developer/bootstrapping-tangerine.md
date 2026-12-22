# Bootstrapping Tangerine

Tangerine pauses Angular start-up until the platform is ready. Inside a Cordova app it waits for the `deviceready` event. It then starts SQLCipher or CryptoPouch if the device uses one, reads `changes_batch_size` from the app config and configures the update channel.

The pause is an `APP_INITIALIZER` provider in `client/src/app/app.module.ts`. It calls `AppInit.Init()` in `client/src/app/app-init.ts`. Angular does not create the root component until that promise resolves.

```ts
providers: [
  AppInit,
  { provide: APP_INITIALIZER, useFactory: initializeApp1, deps: [AppInit], multi: true }
]
```

In a browser (not Cordova) `Init()` does not wait for `deviceready`. It still starts CryptoPouch when the device is set up for it, and reads `changes_batch_size` from the app config.

If you add start-up work that must finish before any screen renders, put it in `AppInit.Init()`. For Angular's description of the token, see [APP_INITIALIZER](https://angular.dev/api/core/APP_INITIALIZER).
