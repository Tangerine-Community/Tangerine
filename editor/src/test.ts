// This file is required by karma.conf.js and loads recursively all the .spec and framework files

import { getTestBed } from '@angular/core/testing';
import {
  BrowserDynamicTestingModule,
  platformBrowserDynamicTesting
} from '@angular/platform-browser-dynamic/testing';

declare const require: any;

// First, initialize the Angular testing environment.
getTestBed().initTestEnvironment(
  BrowserDynamicTestingModule,
  platformBrowserDynamicTesting()
);
// Then we find all the tests.
// Only specs that compile against Angular 20 are loaded (old specs import the removed `async`, and one
// load error fails the whole run). Widen this pattern as specs are modernised.
const context = require.context('./app/ng-tangy-form-editor/feedback-editor', true, /\.spec\.ts$/);
// And load the modules.
context.keys().map(context);
// Module substrate specs (Angular 20-clean). Own context so widening does not pull the broken specs.
const modulesContext = require.context('./app/groups/modules-admin', true, /\.spec\.ts$/);
modulesContext.keys().map(modulesContext);
// Per-user sync scope. Its spec file existed but was listed in neither this file nor
// tsconfig.spec.json, so every test in it had been passing by never running.
const syncScopeContext = require.context('./app/groups/group-user-sync-scope', true, /\.spec\.ts$/);
syncScopeContext.keys().map(syncScopeContext);
const passwordPolicyContext = require.context('./app/groups/group-device-password-policy', true, /\.spec\.ts$/);
passwordPolicyContext.keys().map(passwordPolicyContext);
// Per-form Download and the user-profile lock (pure rules). Matched by name.
const formsSyncContext = require.context('./app/groups/group-forms-sync', false, /forms-sync-rules.spec.ts$/);
formsSyncContext.keys().map(formsSyncContext);
// Lock / Block / unlock confirmation texts on the improved Devices screen (pure rule).
const trustConfirmContext = require.context('./app/groups/group-improved-devices', false, /trust-confirm\.spec\.ts$/);
trustConfirmContext.keys().map(trustConfirmContext);
// The form verbs over forms.json (archive, unarchive, listed, delete, create, copy). Its spec existed
// and ran nowhere. Matched by name: the other specs in this folder do not compile.
const formsServiceContext = require.context('./app/groups/services', false, /(tangerine-forms|groups)\.service\.spec\.ts$/);
formsServiceContext.keys().map(formsServiceContext);
// The cookie session: expiry, extend, logout, and the download guard. Matched by name.
const authServiceContext = require.context('./app/core/auth/_services', false, /authentication\.service\.spec\.ts$/);
authServiceContext.keys().map(authServiceContext);
// Writer-controlled text in HTML sinks (breadcrumb, copy-form, form-editor host). Matched by name.
const htmlSinksContext = require.context('./app/shared', false, /html-sinks\.spec\.ts$/);
htmlSinksContext.keys().map(htmlSinksContext);
// Who each screen shows what, and what it says after a refused save (*.access.spec.ts only: the old
// specs beside these components do not compile).
const accessContext = require.context('./app', true, /\.access\.spec\.ts$/);
accessContext.keys().map(accessContext);
// A save or delete that did not land reaches the screen as an error, never as a success. Matched by name.
const saveFailureContext = require.context('./app', false, /save-failure\.spec\.ts$/);
saveFailureContext.keys().map(saveFailureContext);
// The Responses list and where it reads from (run-5 #6). Its spec existed and ran nowhere.
const responsesContext = require.context('./app/groups/responses', false, /responses\.component\.spec\.ts$/);
responsesContext.keys().map(responsesContext);
