
import { enableProdMode } from '@angular/core';
import { platformBrowserDynamic } from '@angular/platform-browser-dynamic';

import { AppModule } from './app/app.module';
import { environment } from './environments/environment';
import { loadEditorLanguage } from './app/shared/editor-language';

if (environment.production) {
  enableProdMode();
}

loadEditorLanguage().then(() => platformBrowserDynamic().bootstrapModule(AppModule))
  .catch(err => console.error(err));
