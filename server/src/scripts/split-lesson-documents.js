#!/usr/bin/env node
/**
 * Splits a level's feedback document into one item per lesson, game or writing task. Idempotent.
 * Usage: split-lesson-documents.js <group-content-dir> [--write]; backs up to <file>.before-lesson-split.
 * Word-pasted HTML is unbalanced: cut between parsed content nodes, never by string slicing.
 */
const fs = require('fs')
const path = require('path')
const cheerio = require('cheerio')

// The markers are hand-typed headings, so they vary: parentheses or brackets, "Mchezo" or
// "mchezo", "zinazohitajika" or "zinavyohitajika". Match loosely or a level silently fails to
// split — that is how the first pass left three of the six files as one item each.
const BLOCK = /^(?:Aina|Mfano) (?:ya|wa) Somo na Vitendo/
const ROW = /^Maelezo\s*[([]\s*Somo/i
const LESSON_TITLE = /Somo\s+(?:la|Na\.?)\s*\d+/i
const CARRY = /^Muda una(?:o|vyo)hitajika|^Nyenzo zina(?:zo|vyo)hitajika/
const WRITING = /^Kuandika\b/

const args = process.argv.slice(2)
const write = args.includes('--write')
const dir = args.find(a => a.indexOf('--') !== 0)

if (!dir || args.includes('--help')) {
  console.log('Split a level feedback document into one item per lesson / game / writing task.')
  console.log('Usage: split-lesson-documents.js <group-content-dir> [--write]')
  process.exit(dir ? 0 : 1)
}

// Word pastes non-breaking spaces into the middle of headings, so a marker only matches
// after they are folded into ordinary whitespace.
const NBSP = String.fromCharCode(160)
const clean = s => String(s || '').split(NBSP).join(' ').replace(/\s+/g, ' ').trim()

// The linear run of content nodes. A node that has a marker somewhere below it is a wrapper the
// source never meant as a unit, so we descend through it; anything else is emitted whole.
function flatten($, node, out) {
  for (const child of $(node).children().toArray()) {
    // Descend through anything with a marker still below it — including a node that is itself a
    // boundary, since some levels nest the whole run of games inside the div that opens the first
    // one. Emit only nodes that hold no further boundary.
    if (hasMarkerBelow($, child)) {
      flatten($, child, out)
    } else {
      out.push(child)
    }
  }
  return out
}
function hasMarkerBelow($, node) {
  for (const child of $(node).children().toArray()) {
    const text = clean($(child).text())
    if (BLOCK.test(text) || ROW.test(text)) return true
    if (hasMarkerBelow($, child)) return true
  }
  return false
}

// Title = the first node that reads like a heading rather than boilerplate — but a "Somo la N"
// heading anywhere in the piece wins, because the level intro that gets folded into the first
// lesson would otherwise name it.
function titleOf($, nodes) {
  const all = nodes.map(n => clean($(n).text()))
  // A game is named just after its marker; before the marker sits the materials list, which is
  // long and reads nothing like a name. So look after the marker first.
  const marker = all.findIndex(text => ROW.test(text))
  const usable = text => text &&
    !BLOCK.test(text) && !ROW.test(text) && !CARRY.test(text) &&
    !/^Dk\./.test(text) && !/^Your browser does not support/.test(text)
  const after = all.filter((text, i) => i > marker && usable(text))
  const texts = all.filter(usable)
  // A short line is a name; a long one is the body of a game whose name was never written down.
  const named = texts.find(text => LESSON_TITLE.test(text)) ||
    after.find(text => text.length <= 60) ||
    texts.find(text => text.length <= 60)
  const title = named || after[0] || texts[0] || ''
  if (title.length <= 60) return title
  // No heading was written, so name it from the opening words — up to the first sentence end.
  const stop = title.search(/[.:;]\s/)
  const short = stop > 15 && stop < 60 ? title.slice(0, stop) : title.slice(0, 57).replace(/\s\S*$/, '')
  return short + '…'
}

function splitMessage(message) {
  const $ = cheerio.load(message, null, false)
  const nodes = flatten($, $.root(), [])

  // Pass 1 — cut into blocks. Anything before the first marker is a level intro that belongs
  // with the first lesson.
  const blocks = []
  for (const node of nodes) {
    const text = clean($(node).text())
    if (BLOCK.test(text) || !blocks.length) blocks.push([])
    blocks[blocks.length - 1].push(node)
  }
  if (blocks.length > 1 && !BLOCK.test(clean($(blocks[0][0]).text()))) {
    blocks[1] = blocks[0].concat(blocks[1])
    blocks.shift()
  }

  // Pass 2 — a block holding more than one row marker is the games block; cut it per row.
  const pieces = []
  for (const block of blocks) {
    let current = []
    const flush = () => {
      if (!current.length) return
      const title = titleOf($, current)
      // Most levels head the writing task "Kuandika"; a couple just open with "practise writing",
      // so recognise that too rather than filing the writing task under games.
      const body = current.map(n => clean($(n).text())).join(' ').slice(0, 200)
      const writing = WRITING.test(title) || /mazoezi ya kuandika/i.test(body)
      const kind = LESSON_TITLE.test(title) ? 'lesson' : writing ? 'other' : 'activity'
      pieces.push({ nodes: current, title, kind })
      current = []
    }
    // A row starts at a "Maelezo (...)" marker, a "Muda / Nyenzo" pair, or the bare "Kuandika" heading;
    // cut at the preamble so each game keeps its own time and materials.
    let previous = ''
    for (const node of block) {
      const text = clean($(node).text())
      const started = current.some(n => ROW.test(clean($(n).text())) || CARRY.test(clean($(n).text())))
      const cut =
        (ROW.test(text) && current.some(n => ROW.test(clean($(n).text())))) ||
        (WRITING.test(text) && started) ||
        (CARRY.test(text) && !CARRY.test(previous) && current.some(n => ROW.test(clean($(n).text()))))
      if (cut) flush()
      current.push(node)
      previous = text
    }
    flush()
  }

  return pieces
    .map(p => ({ title: p.title, kind: p.kind, html: p.nodes.map(n => $.html(n)).join('\n') }))
    .filter(p => clean(p.html.replace(/<[^>]+>/g, ' ')).length > 40)
}

let names = []
try { names = fs.readdirSync(dir).filter(n => /^feedback-.*\.json$/.test(n)) } catch (e) {
  console.error('cannot read ' + dir + ': ' + e.message)
  process.exit(1)
}

let totalIn = 0
let totalOut = 0
for (const name of names) {
  const file = path.join(dir, name)
  let parsed
  try { parsed = JSON.parse(fs.readFileSync(file, 'utf8')) } catch (e) {
    console.log('FAIL ' + name + ': ' + e.message)
    continue
  }
  const items = Array.isArray(parsed) ? parsed : (parsed.items || [])
  const formId = (parsed && parsed.formId) || name.replace(/^feedback-|\.json$/g, '')
  if (items.some(i => i.title)) { console.log('skip ' + name + ' — already split'); continue }

  const out = []
  let n = 0
  for (const item of items) {
    const pieces = splitMessage(item.message || '')
    if (pieces.length < 2) { out.push(item); continue }
    console.log('')
    console.log(name + '  ' + item.id + ' (' + String(item.message.length) + ' chars) -> ' + pieces.length + ' items')
    for (const piece of pieces) {
      const next = Object.assign({}, item, {
        id: item.id + '-' + (++n),
        tag: piece.kind,
        title: piece.title,
        message: piece.html
      })
      if (piece.kind === 'other') next.tagLabel = 'Kuandika'
      else delete next.tagLabel
      out.push(next)
      console.log('   ' + piece.kind.padEnd(8) + String(piece.html.length).padStart(6) + ' ch  ' + piece.title)
    }
  }
  totalIn += items.length
  totalOut += out.length
  if (out.length === items.length) continue
  if (write) {
    fs.copyFileSync(file, file + '.before-lesson-split')
    fs.writeFileSync(file, JSON.stringify({ formId, items: out }))
  }
}

console.log('')
console.log(totalIn + ' item(s) in -> ' + totalOut + ' item(s) out.')
if (!write) console.log('DRY RUN — nothing written. Re-run with --write to apply.')
