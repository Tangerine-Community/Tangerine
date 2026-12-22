/*
 * Custom Teach app entry point, loaded by index.html as a native ES module (no build step).
 * Rebuilds the class module on window.T.teach from the ./teach/*.js modules.
 */
import { boot } from './teach/app.js';
import { root } from './teach/dom.js';
import { teach } from './teach/api.js';

// #/custom-app remounts inject a fresh #teach-app-root; (re)boot per new node,
// once window.T.teach is available (after core boot/login).
function tick() {
  const c = root();
  if (!c || !teach()) return;
  if (c.__teachRendered) return;
  c.__teachRendered = true;
  boot();
}
setInterval(tick, 300);
document.documentElement.addEventListener('teach:ready', tick);
