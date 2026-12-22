
// Fix for global undefined https://github.com/angular/angular-cli/issues/9920#issuecomment-393424161
(window as any).global = window;

import * as Redux from 'redux';
(window as any).Redux = Redux;

import { LitElement, html, css, unsafeCSS } from 'lit-element';
import { unsafeHTML } from 'lit-html/directives/unsafe-html';
(window as any).LitElement = LitElement;
(window as any).html = html;
(window as any).css = css;
(window as any).unsafeCSS = unsafeCSS;
(window as any).unsafeHTML = unsafeHTML;

import { v4 as UUID } from 'uuid';
(window as any).uuid = UUID;

// Default import, not `import * as`: esbuild interop makes the namespace object non-callable,
// which breaks `_(list)` chaining on window._.
import _ from 'underscore';
(window as any)._ = _;

//   <!-- Tangy Elements -->
import 'tangy-form/tangy-form.js'
import 'tangy-form/input/tangy-box.js'
import 'tangy-form/input/tangy-gate.js'
import 'tangy-form/input/tangy-input.js'
import 'tangy-form/input/tangy-keyboard-input.js'
import 'tangy-form/input/tangy-timed.js'
import 'tangy-form/input/tangy-untimed-grid.js'
import 'tangy-form/input/tangy-checkbox.js'
import 'tangy-form/input/tangy-checkboxes.js'
import 'tangy-form/input/tangy-checkboxes-dynamic.js'
import 'tangy-form/input/tangy-radio-buttons.js'
import 'tangy-form/input/tangy-select.js'
import 'tangy-form/input/tangy-rank.js'
import 'tangy-form/input/tangy-location.js'
import 'tangy-form/input/tangy-gps.js'
import 'tangy-form/input/tangy-acasi.js';
import 'tangy-form/input/tangy-eftouch.js';
import 'tangy-form/input/tangy-photo-capture.js';
import 'tangy-form/input/tangy-qr.js';
import 'tangy-form/input/tangy-consent.js';
import 'tangy-form/input/tangy-partial-date.js';
import 'tangy-form/input/tangy-ethio-date.js';
import 'tangy-form/input/tangy-signature.js';
import 'tangy-form/input/tangy-toggle.js';
import 'tangy-form/input/tangy-radio-blocks.js';
import 'tangy-form/input/tangy-video-capture.js';
import 'tangy-form/input/tangy-prompt-box.js';
import 'tangy-form/input/tangy-audio-recording.js';
import 'tangy-form/input/tangy-audio-recording-nlp.js';
import 'tangy-form/input/tangy-audio-playback.js';


import { Loc } from 'tangy-form/util/loc.js';
(window as any).Loc = Loc

import { t } from 'tangy-form/util/t.js';
(window as any).t = t 

import 'date-carousel/date-carousel.js'

// An attempt to fix something...
// import 'core-js/es7/reflect';

// Fix for the way Angular builds pouchdb https://github.com/pouchdb/pouchdb/issues/7299
// Also probably fixes other things that try to use node process global.
import * as process from 'process';
(window as any).process = process


// import '@webcomponents/webcomponentsjs/bundles/webcomponents-sd-ce.js';
import '@webcomponents/webcomponentsjs/webcomponents-loader.js';
// import '@polymer/paper-item/paper-icon-item.js';
// import '@polymer/paper-item/paper-item-body.js';
// import '@polymer/iron-icons/notification-icons.js';
// import '@polymer/paper-progress/paper-progress.js';
// import '@polymer/paper-icon-button/paper-icon-button.js';
// import '@polymer/paper-item/paper-item.js';
// import '@polymer/paper-listbox/paper-listbox.js';
// import '@polymer/paper-menu-button/paper-menu-button.js';

import moment from 'moment'
(window as any).moment = moment

/**
 * Polyfills needed by Angular, loaded before the app: browser polyfills first (before ZoneJS),
 * then application imports. Targets evergreen browsers (https://angular.io/guide/browser-support).
 */

/***************************************************************************************************
 * BROWSER POLYFILLS
 */

/** IE10 and IE11 requires the following for NgClass support on SVG elements */
// import 'classlist.js';  // Run `npm install --save classlist.js`.

/**
 * Web Animations polyfill: only needed for AnimationBuilder on IE/Edge or Safari.
 */
// import 'web-animations-js';  // Run `npm install --save web-animations-js`.

/**
 * zone.js patches all macroTasks and DomEvents; disable parts with flags (e.g.
 * `(window as any).__Zone_disable_on_property = true`) set in a separate zone-flags.ts imported before zone.js.
 */

/***************************************************************************************************
 * Zone JS is required by default for Angular itself.
 */
import 'zone.js';  // Included with Angular CLI.


/***************************************************************************************************
 * APPLICATION IMPORTS
 */
