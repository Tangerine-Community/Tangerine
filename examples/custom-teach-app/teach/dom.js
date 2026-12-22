// Tiny DOM helpers — build UI without HTML strings (no innerHTML, so nothing to
// escape). Keeps markup and logic separate while staying dependency-free.

export function root() { return document.querySelector('#teach-app-root'); }

export function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}

export function icon(name) { return el('i', 'material-icons', name); }

export function btn(cls, children, onClick) {
  const b = el('button', cls);
  (children || []).forEach(c => b.appendChild(c));
  if (onClick) b.addEventListener('click', onClick);
  return b;
}

export function spinner(msg) { return el('div', 'teach-loading', msg || 'Loading…'); }

// A tappable list row: [icon] title … chevron
export function card(iconEl, title, onClick, extraClass) {
  const c = el('button', 'cm-card' + (extraClass ? ' ' + extraClass : ''));
  const ic = el('span', 'cm-card__icon'); ic.appendChild(iconEl); c.appendChild(ic);
  const body = el('span', 'cm-card__body'); body.appendChild(el('span', 'cm-card__title', title)); c.appendChild(body);
  c.appendChild(el('i', 'material-icons cm-card__chevron', 'chevron_right'));
  if (onClick) c.addEventListener('click', onClick);
  return c;
}

export function emptyState(iconName, msg, actionLabel, onAction) {
  const e = el('div', 'cm-empty');
  e.appendChild(icon(iconName));
  e.appendChild(el('span', null, msg));
  if (actionLabel) e.appendChild(btn('teach-btn teach-btn--primary', [icon('add'), document.createTextNode(' ' + actionLabel)], onAction));
  return e;
}
