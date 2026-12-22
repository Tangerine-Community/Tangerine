/**
 * Translating a file's vocabulary into a form's options — shared by every import tab.
 *
 * A field whose form input takes fixed options is offered one row per DISTINCT value found in the file,
 * with a dropdown of THE FORM'S OWN options, so a value the form does not accept cannot be chosen. It
 * exists because a file saying `F`/`M` against a radio group whose options are `1`/`0` wrote `F` — which
 * matched nothing, cleared the field on every record, and reported success.
 *
 * ⚠️ IT LIVES HERE BECAUSE IT WAS BUILT ONCE, ON THE STUDENTS TAB, AND THE TEACHERS TAB THEREFORE DID NOT
 * HAVE IT. The teacher import refused a `user-profile` gender column reading `Male` with
 * `OPTION_VALUE_UNMAPPED` and gave the operator nowhere to fix it — the second time a capability the
 * server already had was invisible on a screen that did not offer it. A tab now gets value mapping by
 * calling this, not by reimplementing it.
 */

import { html, css } from 'lit-element'

export const valueMapStyles = css`
  .value-map { margin-top: 8px; padding: 8px 10px; border-left: 3px solid var(--tc-orange); }
  .value-map__row { display: flex; align-items: center; gap: 8px; margin-top: 6px; }
  .value-map__row code { min-width: 70px; }
  .value-map__row select { flex: 1; }
`

/**
 * The distinct values a mapped column actually contains, in first-seen order.
 *
 * Capped: a column of free text mapped into an option field would list thousands of values. Stop at a
 * number a person can still map rather than rendering a wall.
 */
export function distinctValues (rows, { column, fixedValue, limit = 25 } = {}) {
  if (fixedValue !== undefined) return fixedValue === '' ? [] : [fixedValue]
  if (!column) return []
  const seen = []
  for (const row of (rows || [])) {
    const value = String(row[column] === undefined || row[column] === null ? '' : row[column]).trim()
    if (value === '' || seen.includes(value)) continue
    seen.push(value)
    if (seen.length >= limit) break
  }
  return seen
}

/**
 * The option a value obviously means, or `''`.
 *
 * Only exact matches on the option's value or label, case-insensitively. Nothing fuzzy: guessing that
 * `M` means `Mwanamke` rather than male is the kind of help that mis-sexes a roster.
 */
export function guessOption (options, value) {
  const hit = (options || []).find(option =>
    String(option.value).toLowerCase() === String(value).toLowerCase() ||
    String(option.label).toLowerCase() === String(value).toLowerCase())
  return hit ? hit.value : ''
}

/**
 * The mapping rows for one field. Returns '' when the field takes free text or nothing is mapped to it.
 *
 * @param {object} args
 * @param {Array<{value: string, label: string}>} args.options - the form's own options
 * @param {string[]} args.values   - the distinct values found in the file
 * @param {object}   args.chosen   - `{fileValue: optionValue}` already picked
 * @param {(fileValue: string, optionValue: string) => void} args.onChange
 */
export function renderValueMap ({ options = [], values = [], chosen = {}, onChange }) {
  if (options.length === 0 || values.length === 0) return ''
  return html`
    <div class="value-map">
      <div class="hint">
        This field only accepts the form's own options. Match each value in your file — anything left
        unmatched stops the import rather than being written as blank.
      </div>
      ${values.map(value => {
        const picked = chosen[value] !== undefined ? chosen[value] : guessOption(options, value)
        return html`
          <div class="value-map__row">
            <code>${value}</code>
            <span>→</span>
            <select @change="${event => onChange(value, event.target.value)}">
              <option value="" ?selected="${picked === ''}">— not matched —</option>
              ${options.map(option => html`
                <option value="${option.value}" ?selected="${String(picked) === String(option.value)}">
                  ${option.label}${option.label === option.value ? '' : ` (${option.value})`}
                </option>`)}
            </select>
          </div>`
      })}
    </div>
  `
}
