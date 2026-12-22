import { css } from 'lit-element'

/**
 * Shared styles per the Tangerine brand guide: orange leads, blue supports; bright oranges for
 * fills and accents only, body copy Dark Gray or Black (WCAG AA); Roboto, Helvetica Neue fallback.
 */
export const sharedStyles = css`
  :host {
    --tc-orange: #F26F10;
    --tc-orange-light: #F68B1F;
    --tc-yellow: #FDB913;
    --tc-red-orange: #EF4B28;
    --tc-blue: #1E4F96;
    --tc-navy: #002E5F;
    --tc-gray-dark: #6D6E71;
    --tc-gray-light: #A7A9AC;
    --tc-white: #FFFFFF;

    display: block;
    font-family: Roboto, 'Helvetica Neue', Helvetica, Arial, sans-serif;
    color: #000000;
    line-height: 1.5;
  }

  h1, h2, h3 { font-weight: 500; margin: 0 0 8px 0; }
  h1 { font-size: 24px; }
  h2 { font-size: 19px; }
  h3 { font-size: 16px; }

  p { margin: 0 0 12px 0; color: var(--tc-gray-dark); }

  .card {
    background: var(--tc-white);
    border: 1px solid #E4E4E6;
    border-radius: 4px;
    padding: 20px;
    margin-bottom: 16px;
  }

  .card__title {
    display: flex;
    align-items: baseline;
    gap: 10px;
    border-bottom: 2px solid var(--tc-orange);
    padding-bottom: 8px;
    margin-bottom: 16px;
  }

  button {
    font-family: inherit;
    font-size: 14px;
    font-weight: 500;
    padding: 9px 18px;
    border-radius: 3px;
    border: 1px solid transparent;
    cursor: pointer;
  }
  /* White on Deep Orange clears AA; the reverse would not. */
  button.primary { background: var(--tc-orange); color: var(--tc-white); }
  button.primary:hover:not([disabled]) { background: #D9620B; }
  button.secondary { background: var(--tc-white); color: var(--tc-blue); border-color: var(--tc-blue); }
  button[disabled] { background: var(--tc-gray-light); color: var(--tc-white); cursor: not-allowed; border-color: transparent; }

  select, input[type="text"] {
    font-family: inherit;
    font-size: 14px;
    padding: 6px 8px;
    border: 1px solid var(--tc-gray-light);
    border-radius: 3px;
    background: var(--tc-white);
    color: #000000;
    max-width: 100%;
  }

  table { border-collapse: collapse; width: 100%; font-size: 13px; }
  th, td { text-align: left; padding: 7px 10px; border-bottom: 1px solid #ECECEE; vertical-align: top; }
  th { color: var(--tc-gray-dark); font-weight: 500; white-space: nowrap; }

  /* Wide tables scroll inside their own box; the page itself must never scroll sideways. */
  .scroll-x { overflow-x: auto; max-width: 100%; }

  .tabs { display: flex; gap: 2px; border-bottom: 1px solid #E4E4E6; margin-bottom: 20px; flex-wrap: wrap; }
  .tab {
    padding: 10px 16px;
    border: none;
    background: transparent;
    color: var(--tc-gray-dark);
    border-bottom: 3px solid transparent;
    border-radius: 0;
  }
  .tab[aria-selected="true"] { color: #000000; border-bottom-color: var(--tc-orange); }
  .tab[disabled] { background: transparent; color: var(--tc-gray-light); }

  .steps { display: flex; gap: 8px; align-items: center; margin-bottom: 20px; flex-wrap: wrap; font-size: 13px; }
  .step { display: flex; align-items: center; gap: 7px; color: var(--tc-gray-light); }
  .step[data-state="current"] { color: #000000; font-weight: 500; }
  .step[data-state="done"] { color: var(--tc-gray-dark); }
  .step__dot {
    width: 20px; height: 20px; border-radius: 50%;
    display: inline-flex; align-items: center; justify-content: center;
    font-size: 11px; background: #ECECEE; color: var(--tc-gray-dark);
  }
  .step[data-state="current"] .step__dot { background: var(--tc-orange); color: var(--tc-white); }
  .step[data-state="done"] .step__dot { background: var(--tc-gray-dark); color: var(--tc-white); }

  .counts { display: flex; gap: 22px; flex-wrap: wrap; margin: 4px 0 18px 0; }
  .count__value { font-size: 26px; font-weight: 500; }
  .count__label { font-size: 12px; color: var(--tc-gray-dark); text-transform: uppercase; letter-spacing: 0.04em; }
  .count--created .count__value { color: var(--tc-orange); }
  .count--updated .count__value { color: var(--tc-blue); }
  .count--unchanged .count__value { color: var(--tc-gray-dark); }
  .count--error .count__value { color: var(--tc-red-orange); }

  /* Neutral by default -- used for counts and for "new", which is not a problem and must not read as one. */
  .badge { display: inline-block; padding: 2px 7px; border-radius: 10px; font-size: 11px; font-weight: 500;
           background: #EFEFF1; color: #4A4A4D; }
  .badge--error { background: #FDE7E2; color: #A32410; }
  .badge--warning { background: #FEF3D6; color: #7A5600; }
  .badge--unsafe { background: #FDE9D6; color: #8A3D00; }

  .note {
    border-left: 3px solid var(--tc-blue);
    background: #F4F7FC;
    padding: 12px 14px;
    margin-bottom: 16px;
    font-size: 13px;
    color: var(--tc-gray-dark);
  }
  .note--warn { border-left-color: var(--tc-yellow); background: #FFFBF0; }

  .muted { color: var(--tc-gray-dark); font-size: 13px; }
  .hint { font-size: 12px; color: var(--tc-gray-dark); font-weight: 400; }
  .mono { font-family: 'Roboto Mono', Consolas, monospace; font-size: 12px; }
  .row { display: flex; gap: 12px; align-items: center; flex-wrap: wrap; }
  .grow { flex: 1 1 auto; }

  @media (prefers-color-scheme: dark) {
    :host { color: #F2F2F3; }
    p, .muted, th { color: #B9B9BD; }
    .card { background: #1D1D20; border-color: #33333A; }
    select, input[type="text"] { background: #26262B; color: #F2F2F3; border-color: #45454E; }
    th, td { border-bottom-color: #2E2E34; }
    .badge { background: #2E2E34; color: #D6D6DA; }
    .note { background: #16202E; }
    .note--warn { background: #241E10; }
    button.secondary { background: transparent; color: #7FA6E0; border-color: #7FA6E0; }
  }
`
