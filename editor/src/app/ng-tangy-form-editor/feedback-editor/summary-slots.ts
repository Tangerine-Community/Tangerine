/**
 * The coach summary item's message boxes, fitted to the "Messages in total" setting.
 * Box count = messages offered (the client fills `feedback_<n>_slot` in order).
 * Text edits only, never a DOM round trip: every other byte of the form stays untouched.
 */

/** An opening tangy-form-item tag, reading quoted attribute values whole so a `>` inside one does not end it. */
const ITEM_OPEN = /<tangy-form-item\b(?:[^>"']|"[^"]*"|'[^']*')*>/g
/** One message box, from the start of its line to its closing tag. A box holds only inputs, never another box. */
const SLOT = /[ \t]*<tangy-box\b[^>]*\bname="feedback_(\d+)_slot"[^>]*>[\s\S]*?<\/tangy-box>/g

const HOOK = 'window.coach.buildSummary()'

/** A box for a form that has none to copy. The same markup docs/coach-authoring.md gives. */
function freshSlot(n: number, nl: string) {
  return [
    `      <tangy-box name="feedback_${n}_slot">`,
    `        <tangy-input name="feedback_${n}_topic"></tangy-input>`,
    `        <tangy-input name="feedback_${n}_id"></tangy-input>`,
    `        <tangy-input name="feedback_${n}_tag"></tangy-input>`,
    `        <tangy-checkbox name="feedback_${n}_discussed" label=""></tangy-checkbox>`,
    `        <tangy-input name="feedback_${n}_comment" label="What did you agree?"></tangy-input>`,
    `      </tangy-box>`
  ].join(nl)
}

/** Where the summary item sits: its opening tag's end and its closing tag's start. Null if none. */
function findSummaryItem(html: string): {bodyStart: number, bodyEnd: number} | null {
  ITEM_OPEN.lastIndex = 0
  let match
  while ((match = ITEM_OPEN.exec(html))) {
    // `summary` as an attribute NAME: blank out the quoted values first, so an on-open that
    // happens to mention the word does not count.
    const names = match[0].replace(/"[^"]*"|'[^']*'/g, '""')
    if (/\ssummary(?=[\s=>/])/.test(names)) {
      const bodyStart = match.index + match[0].length
      const bodyEnd = html.indexOf('</tangy-form-item>', bodyStart)
      if (bodyEnd !== -1) { return {bodyStart, bodyEnd} }
    }
  }
  return null
}

function slotsIn(body: string): Array<{n: number, start: number, end: number, text: string}> {
  const out = []
  SLOT.lastIndex = 0
  let match
  while ((match = SLOT.exec(body))) {
    out.push({n: Number(match[1]), start: match.index, end: match.index + match[0].length, text: match[0]})
  }
  return out
}

/** How many message boxes the form's summary item holds. Zero when it has no summary item. */
export function slotCount(formHtml: string): number {
  const item = findSummaryItem(formHtml)
  return item ? slotsIn(formHtml.slice(item.bodyStart, item.bodyEnd)).length : 0
}

/**
 * The form with exactly `total` message boxes in its summary item.
 * Too few: the last box is copied and renumbered; too many: the highest-numbered go.
 * No summary item: one is added at the end. Already right: returned unchanged.
 */
export function fitSummarySlots(formHtml: string, total: number): string {
  if (typeof total !== 'number' || !Number.isInteger(total) || total < 1) {
    throw new Error(`A summary needs at least one message box; got ${total}`)
  }
  const nl = formHtml.indexOf('\r\n') !== -1 ? '\r\n' : '\n'
  const item = findSummaryItem(formHtml)
  if (!item) { return addSummaryItem(formHtml, total, nl) }

  let body = formHtml.slice(item.bodyStart, item.bodyEnd)
  const slots = slotsIn(body)
  if (slots.length === total) { return formHtml }

  if (slots.length > total) {
    // Highest numbers first, cut from the end of the body backwards so earlier offsets hold.
    const cut = slots.slice().sort((a, b) => b.n - a.n).slice(0, slots.length - total)
      .sort((a, b) => b.start - a.start)
    for (const slot of cut) {
      // Take the line break before the box with it, or every removal leaves a blank line behind.
      const from = body.lastIndexOf(nl, slot.start)
      const start = from === -1 ? slot.start : from
      body = body.slice(0, start) + body.slice(slot.end)
    }
  } else {
    const last = slots.slice().sort((a, b) => a.n - b.n)[slots.length - 1]
    let next = last ? last.n : 0
    const added = []
    for (let count = slots.length; count < total; count++) {
      next++
      added.push(last
        ? last.text.replace(new RegExp(`feedback_${last.n}_`, 'g'), `feedback_${next}_`)
        : freshSlot(next, nl))
    }
    // After the last box, or -- for a summary item with no boxes yet -- before its </template>.
    const at = last ? last.end : body.lastIndexOf('</template>')
    const insertAt = at === -1 ? body.length : at
    const joined = (last ? nl : '') + added.join(nl) + (last ? '' : nl)
    body = body.slice(0, insertAt) + joined + body.slice(insertAt)
  }
  return formHtml.slice(0, item.bodyStart) + body + formHtml.slice(item.bodyEnd)
}

function addSummaryItem(formHtml: string, total: number, nl: string): string {
  // `feedback` is the id the coach forms use; a different item already holding it keeps it.
  const id = /\bid="feedback"/.test(formHtml) ? 'feedback-summary' : 'feedback'
  const boxes = Array.from({length: total}, (_, i) => freshSlot(i + 1, nl))
  const item = [
    `  <tangy-form-item id="${id}" title="Feedback" summary on-open="${HOOK}">`,
    `    <template>`,
    `      <tangy-box name="feedback_intro"><p>Tick what you discussed with the teacher, and note what you agreed.</p></tangy-box>`,
    ...boxes,
    `    </template>`,
    `  </tangy-form-item>`
  ].join(nl)
  const close = formHtml.lastIndexOf('</tangy-form>')
  if (close === -1) { return formHtml + nl + item + nl }
  return formHtml.slice(0, close) + item + nl + formHtml.slice(close)
}
