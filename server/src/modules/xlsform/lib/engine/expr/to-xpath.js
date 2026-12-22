// Translates the canonical JavaScript this tool emits back into an XLSForm
// expression. The inverse of expr/from-xpath.js.
//
// It recognises ONLY the shapes from-xpath.js produces. That restriction is
// the whole design: a Tangerine form may carry hand-written on-change code,
// and guessing at what an arbitrary JavaScript block "means" in XLSForm would
// produce a relevant or constraint that looks right and silently hides
// questions. Anything unrecognised is refused by name -- { ok: false, reason }
// -- so the caller drops the rule and says so in the conversion report.
//
// Callers: src/tangerine/read.js.

class RefuseError extends Error {}

// --- tokenizer -------------------------------------------------------------

// Longest first, or "===" tokenizes as "==" + "=", and "**" as "*" + "*".
// Authored forms write loose == and != as often as ===; both mean XLSForm =.
const OPERATORS = ['===', '!==', '==', '!=', '&&', '||', '<=', '>=', '**', '<', '>', '+',
  '-', '*', '/', '%', '(', ')', '[', ']', ',', '.', '!', '?', ':']

function tokenize (src) {
  const tokens = []
  let i = 0
  while (i < src.length) {
    const ch = src[i]
    if (/\s/.test(ch)) { i++; continue }

    if (ch === "'" || ch === '"') {
      // The forward direction escapes \ and ' inside a JavaScript literal, so
      // an escaped quote must not end the string here.
      let j = i + 1
      let value = ''
      while (j < src.length && src[j] !== ch) {
        // from-xpath.js writes < and line breaks as \uXXXX.
        if (src[j] === '\\' && src[j + 1] === 'u' && /^[0-9a-fA-F]{4}$/.test(src.slice(j + 2, j + 6))) {
          value += String.fromCharCode(parseInt(src.slice(j + 2, j + 6), 16)); j += 6; continue
        }
        if (src[j] === '\\') { value += src[j + 1]; j += 2; continue }
        value += src[j]; j++
      }
      if (j >= src.length) throw new RefuseError('unclosed string literal')
      tokens.push({ type: 'string', value })
      i = j + 1
      continue
    }

    // A regex literal, /.../.test(x), which authored validations use. A slash
    // is a regex only where an operand can start; after a value it divides.
    const prev = tokens[tokens.length - 1]
    if (ch === '/' && (!prev || (prev.type === 'op' && prev.value !== ')' && prev.value !== ']'))) {
      let j = i + 1
      let inClass = false
      while (j < src.length && (src[j] !== '/' || inClass)) {
        if (src[j] === '\\') j++
        else if (src[j] === '[') inClass = true
        else if (src[j] === ']') inClass = false
        j++
      }
      if (j >= src.length) throw new RefuseError('unclosed regex literal')
      const flags = src.slice(j + 1).match(/^[a-z]*/)[0]
      if (flags) throw new RefuseError('regex flags /' + flags + ' have no XLSForm equivalent')
      tokens.push({ type: 'regex', value: src.slice(i + 1, j) })
      i = j + 1
      continue
    }

    if (/[0-9]/.test(ch) || (ch === '.' && /[0-9]/.test(src[i + 1] || ''))) {
      const m = src.slice(i).match(/^[0-9]*\.?[0-9]+/)
      tokens.push({ type: 'number', value: m[0] })
      i += m[0].length
      continue
    }

    if (/[A-Za-z_$]/.test(ch)) {
      const word = src.slice(i).match(/^[A-Za-z_$][A-Za-z0-9_$]*/)[0]
      tokens.push({ type: 'name', value: word })
      i += word.length
      continue
    }

    const op = OPERATORS.find((o) => src.startsWith(o, i))
    if (op) { tokens.push({ type: 'op', value: op }); i += op.length; continue }

    throw new RefuseError('unexpected character "' + ch + '"')
  }
  return tokens
}

// --- parser ----------------------------------------------------------------

// Identical ordering to from-xpath.js, and to XPath's own: `and` binds tighter
// than `or`, comparison tighter than either. Because the two languages agree,
// the parentheses in the source carry across unchanged and precedence cannot
// shift on the way back.
const PRECEDENCE = {
  '||': 1, '&&': 2, '===': 3, '!==': 3, '==': 3, '!=': 3,
  '<': 4, '>': 4, '<=': 4, '>=': 4,
  '+': 5, '-': 5, '*': 6, '/': 6, '%': 6
}

const GRID_COUNTS = new Set(['numberOfItemsAttempted', 'numberOfCorrectItems',
  'numberOfIncorrectItems'])

function parse (tokens) {
  let pos = 0
  const peek = () => tokens[pos]
  const next = () => tokens[pos++]
  const expect = (value, what) => {
    const token = next()
    if (!token || token.value !== value) throw new RefuseError('expected ' + what)
    return token
  }
  // A comma-separated list up to `close`: array items and call arguments.
  const parseList = (close, what) => {
    const items = []
    if (peek() && peek().value !== close) {
      for (;;) {
        items.push(parseExpression(0))
        if (peek() && peek().value === ',') { next(); continue }
        break
      }
    }
    expect(close, what)
    return items
  }

  function parsePrimary () {
    const token = next()
    if (!token) throw new RefuseError('expression ended early')

    if (token.type === 'string') return { kind: 'string', value: token.value }
    if (token.type === 'number') return { kind: 'number', value: token.value }
    if (token.type === 'regex') return { kind: 'regex', value: token.value }

    if (token.type === 'op' && token.value === '(') {
      const inner = parseExpression(0)
      expect(')', 'a closing paren')
      return { kind: 'group', body: inner }
    }
    if (token.type === 'op' && token.value === '!') {
      return { kind: 'not', body: parsePrimary() }
    }
    if (token.type === 'op' && token.value === '-') {
      return { kind: 'negate', body: parsePrimary() }
    }

    if (token.type === 'op' && token.value === '[') {
      // An array literal appears only as the [a, b].join('') that concat()
      // becomes, and as the empty [] in the (X || []) guards.
      return { kind: 'array', items: parseList(']', 'a closing bracket') }
    }

    if (token.type === 'name') {
      // new Date() and new RegExp(x) -- today(), now() and regex().
      if (token.value === 'new') {
        const ctor = next()
        if (!ctor || (ctor.value !== 'Date' && ctor.value !== 'RegExp')) {
          throw new RefuseError('unrecognised constructor new ' +
            (ctor ? ctor.value : '?'))
        }
        expect('(', 'a paren after new ' + ctor.value)
        const args = parseList(')', 'a closing paren after new ' + ctor.value)
        return { kind: 'new', ctor: ctor.value, args }
      }

      // String(x) and the three Math calls are emitted verbatim by
      // from-xpath.js; nothing else on those objects ever is.
      if (token.value === 'String') {
        expect('(', 'a paren after String')
        const body = parseExpression(0)
        expect(')', 'a closing paren after String')
        return { kind: 'call', name: 'String', args: [body] }
      }
      if (token.value === 'Math') {
        expect('.', 'a dot after Math')
        const method = next()
        if (!method || !['round', 'max', 'min'].includes(method.value)) {
          throw new RefuseError('unrecognised Math.' + (method ? method.value : '?'))
        }
        expect('(', 'a paren after Math.' + method.value)
        const args = parseList(')', 'a closing paren after Math.' + method.value)
        return { kind: 'call', name: 'Math.' + method.value, args }
      }

      // input.value inside a valid-if is the answer being validated: XLSForm's
      // `.`.
      if (token.value === 'input') {
        expect('.', 'input.value')
        expect('value', 'input.value')
        return { kind: 'self' }
      }
      // getValue('x') is the only way a field is ever read.
      if (token.value === 'getValue') {
        expect('(', 'a paren after getValue')
        const name = next()
        if (!name || name.type !== 'string') {
          throw new RefuseError('getValue() takes a quoted field name')
        }
        expect(')', 'a closing paren after getValue')
        return { kind: 'field', name: name.value }
      }
      // parseInt(x, 10) and parseFloat(x) exist only to undo getValue()
      // returning a string. XLSForm needs no such wrapper, so they unwrap.
      if (token.value === 'parseInt' || token.value === 'parseFloat') {
        expect('(', 'a paren after ' + token.value)
        // The radix in parseInt(x, 10) is parsed and ignored.
        const [body] = parseList(')', 'a closing paren after ' + token.value)
        if (!body) throw new RefuseError(token.value + '() with nothing to convert')
        return { kind: 'coerce', body }
      }
      // The timed-grid counts authored EGRA/EGMA forms gate sections on.
      // Their argument is the input element itself, inputs.X, not a value.
      if (GRID_COUNTS.has(token.value)) {
        expect('(', 'a paren after ' + token.value)
        expect('inputs', 'inputs.<grid> inside ' + token.value)
        expect('.', 'inputs.<grid> inside ' + token.value)
        const grid = next()
        if (!grid || grid.type !== 'name') throw new RefuseError('expected a grid name')
        expect(')', 'a closing paren after ' + token.value)
        return { kind: 'gridCount', fn: token.value, grid: grid.value }
      }
      throw new RefuseError('unrecognised JavaScript: ' + token.value +
        ' is not something this converter emits')
    }

    throw new RefuseError('unexpected token "' + (token.value ?? token.type) + '"')
  }

  // The property accesses from-xpath.js emits, and nothing else. `.length` is
  // a property; the rest are calls; `[i]` is the index inside selected-at().
  const METHODS = new Set(['includes', 'slice', 'join', 'test', 'toISOString'])

  function parsePostfix () {
    let node = parsePrimary()
    for (;;) {
      const token = peek()
      if (token && token.value === '.') {
        next()
        const method = next()
        if (!method || method.type !== 'name') {
          throw new RefuseError('expected a property name after "."')
        }
        if (method.value === 'length') {
          node = { kind: 'length', body: node }
          continue
        }
        if (!METHODS.has(method.value)) {
          throw new RefuseError('unrecognised method .' + method.value + '()')
        }
        expect('(', 'a paren after .' + method.value)
        const args = parseList(')', 'a closing paren after .' + method.value)
        node = { kind: 'method', name: method.value, target: node, args }
        continue
      }
      if (token && token.value === '[') {
        next()
        const index = parseExpression(0)
        expect(']', 'a closing bracket')
        node = { kind: 'index', target: node, index }
        continue
      }
      break
    }
    return node
  }

  function parseExpression (minPrecedence) {
    let left = parsePostfix()
    for (;;) {
      const token = peek()
      if (!token || token.type !== 'op') break
      const precedence = PRECEDENCE[token.value]
      if (precedence == null || precedence < minPrecedence) break
      next()
      const right = parseExpression(precedence + 1)
      left = { kind: 'binary', op: token.value, left, right }
    }
    // The ternary from-xpath.js emits for if(). Lowest precedence, so it is
    // read after the binary chain above has been consumed.
    if (minPrecedence === 0 && peek() && peek().value === '?') {
      next()
      const consequent = parseExpression(0)
      expect(':', 'a colon in the ternary')
      const alternate = parseExpression(0)
      return { kind: 'ternary', test: left, consequent, alternate }
    }
    return left
  }

  const ast = parseExpression(0)
  if (pos < tokens.length) {
    throw new RefuseError('unexpected trailing "' + tokens[pos].value + '"')
  }
  return ast
}

// --- emitter ---------------------------------------------------------------

const XLSFORM_OPERATOR = {
  '===': '=', '!==': '!=', '==': '=', '!=': '!=', '&&': 'and', '||': 'or',
  '/': 'div', '%': 'mod',
  '<': '<', '>': '>', '<=': '<=', '>=': '>=', '+': '+', '-': '-', '*': '*'
}

const unwrap = (node) => (node && node.kind === 'group' ? unwrap(node.body) : node)

// `(X || [])` is the guard from-xpath.js puts round every list before reading
// it. The empty array literal is what makes the shape distinctive -- a user's
// own parenthesised `or` can never produce one. Returns X, or null.
function listGuard (node) {
  const inner = unwrap(node)
  if (!inner || inner.kind !== 'binary' || inner.op !== '||') return null
  const right = unwrap(inner.right)
  if (!right || right.kind !== 'array' || right.items.length !== 0) return null
  return inner.left
}

// `(X === 'true' || X === '1')` is boolean-from-string(X).
function booleanFromString (node) {
  const inner = unwrap(node)
  if (!inner || inner.kind !== 'binary' || inner.op !== '||') return null
  const left = unwrap(inner.left)
  const right = unwrap(inner.right)
  const isEq = (n, literal) => n && n.kind === 'binary' && n.op === '===' &&
    unwrap(n.right).kind === 'string' && unwrap(n.right).value === literal
  if (!isEq(left, 'true') || !isEq(right, '1')) return null
  if (emit(left.left) !== emit(right.left)) return null
  return left.left
}

// `((X || [])[i] || '')` is selected-at(X, i).
function selectedAt (node) {
  const inner = unwrap(node)
  if (!inner || inner.kind !== 'binary' || inner.op !== '||') return null
  const right = unwrap(inner.right)
  if (!right || right.kind !== 'string' || right.value !== '') return null
  const left = unwrap(inner.left)
  if (!left || left.kind !== 'index') return null
  const list = listGuard(left.target)
  return list ? { list, index: left.index } : null
}

const isNewDate = (node) => {
  const n = unwrap(node)
  return n && n.kind === 'new' && n.ctor === 'Date' && n.args.length === 0
}
const isIsoNow = (node) => {
  const n = unwrap(node)
  return n && n.kind === 'method' && n.name === 'toISOString' && isNewDate(n.target)
}

// A select_multiple stores which items were ticked (Tangerine: marked
// incorrect) but not where the student stopped, so "attempted" -- and
// "correct", which is attempted minus incorrect -- only exist once the
// assessor types the last item reached into <grid>_attempted.
// `gridAttempted` says whether the export adds that question (read.js).
function emitGridCount (node, gridAttempted) {
  const ticked = 'count-selected(${' + node.grid + '})'
  const attempted = '${' + node.grid + '_attempted}'
  if (!gridAttempted) {
    throw new RefuseError(node.fn + ' needs to know how far the student got in the ' +
      node.grid + ' grid; tick "Add a last item reached question" to carry it over')
  }
  if (node.fn === 'numberOfIncorrectItems') return ticked
  if (node.fn === 'numberOfItemsAttempted') return attempted
  return '(' + attempted + ' - ' + ticked + ')'
}

// Grid counts are the one node whose translation depends on an option, so
// they are resolved to finished text before emit() runs. emit() itself then
// needs nothing but the tree.
function resolveGridCounts (node, gridAttempted) {
  if (Array.isArray(node)) return node.map((n) => resolveGridCounts(n, gridAttempted))
  if (!node || typeof node !== 'object') return node
  if (node.kind === 'gridCount') return { kind: 'raw', text: emitGridCount(node, gridAttempted) }
  return Object.fromEntries(Object.entries(node).map(([k, v]) => [k, resolveGridCounts(v, gridAttempted)]))
}

function emit (node) {
  switch (node.kind) {
    case 'raw': return node.text
    // A quoted choice code stays quoted. The forward pass quotes it because
    // getValue() hands back a string, but XLSForm reads '1' and 1 differently
    // too, so unquoting here would change what the expression means.
    case 'string': return "'" + node.value.replace(/'/g, "''") + "'"
    case 'number': return node.value
    case 'field': return '${' + node.name + '}'
    case 'self': return '.'
    case 'regex': throw new RefuseError('a regex literal outside .test() is not translated')
    case 'group': {
      const bool = booleanFromString(node)
      if (bool) return 'boolean-from-string(' + emit(bool) + ')'
      const at = selectedAt(node)
      if (at) return 'selected-at(' + emit(at.list) + ', ' + emit(at.index) + ')'
      // if() brings its own parentheses, so the ones round the ternary that
      // from-xpath.js emits are dropped rather than doubled into (if(...)).
      if (unwrap(node).kind === 'ternary') return emit(node.body)
      // ⚠️ coalesce(a, b) is deliberately NOT recognised. from-xpath.js emits
      // it as (a || b), which is byte-for-byte what a parenthesised `or`
      // emits too, so the two are indistinguishable here. `or` is far the
      // commoner of the two, so (a || b) comes back as `or` and a coalesce()
      // in the original workbook is spelled `or` in the exported one. The JS
      // is identical either way, so the Tangerine form is unaffected.
      return '(' + emit(node.body) + ')'
    }
    // not() brings its own parentheses, so the ones from !( ... ) are dropped
    // rather than doubled up into not((...)).
    case 'not': return 'not(' +
      emit(node.body.kind === 'group' ? node.body.body : node.body) + ')'
    case 'negate': return '-' + emit(node.body)
    case 'coerce': return emit(node.body)

    case 'ternary':
      return 'if(' + emit(node.test) + ', ' + emit(node.consequent) + ', ' +
        emit(node.alternate) + ')'

    case 'length': {
      const list = listGuard(node.body)
      if (list) return 'count(' + emit(list) + ')'
      const inner = unwrap(node.body)
      if (inner && inner.kind === 'self') return 'string-length(.)'
      if (inner && inner.kind === 'call' && inner.name === 'String') {
        return 'string-length(' + emit(inner.args[0]) + ')'
      }
      throw new RefuseError('.length on something this converter does not emit')
    }

    case 'method': {
      if (node.name === 'includes') {
        return 'selected(' + emit(node.target) + ', ' + emit(node.args[0]) + ')'
      }
      if (node.name === 'join') {
        const target = unwrap(node.target)
        // [a, b].join('') is concat(a, b).
        if (target.kind === 'array') {
          return 'concat(' + target.items.map(emit).join(', ') + ')'
        }
        const list = listGuard(node.target)
        // (X || []).join(sep) is join(sep, X) -- the arguments swap over.
        if (list) return 'join(' + emit(node.args[0]) + ', ' + emit(list) + ')'
        throw new RefuseError('.join() on something this converter does not emit')
      }
      if (node.name === 'test') {
        const target = unwrap(node.target)
        if (target.kind === 'new' && target.ctor === 'RegExp') {
          return 'regex(' + emit(node.args[0]) + ', ' + emit(target.args[0]) + ')'
        }
        if (target.kind === 'regex') {
          return 'regex(' + emit(node.args[0]) + ', ' + emit({ kind: 'string', value: target.value }) + ')'
        }
        throw new RefuseError('.test() on something this converter does not emit')
      }
      if (node.name === 'slice') {
        // new Date().toISOString().slice(0, 10) is today().
        if (isIsoNow(node.target)) return 'today()'
        const target = unwrap(node.target)
        if (target.kind === 'call' && target.name === 'String') {
          return 'substr(' + emit(target.args[0]) + ', ' +
            node.args.map(emit).join(', ') + ')'
        }
        throw new RefuseError('.slice() on something this converter does not emit')
      }
      if (node.name === 'toISOString' && isNewDate(node.target)) return 'now()'
      throw new RefuseError('unrecognised method .' + node.name + '()')
    }

    case 'call': {
      if (node.name === 'String') return 'string(' + emit(node.args[0]) + ')'
      if (node.name === 'Math.round') return 'round(' + emit(node.args[0]) + ')'
      if (node.name === 'Math.max') return 'max(' + node.args.map(emit).join(', ') + ')'
      if (node.name === 'Math.min') return 'min(' + node.args.map(emit).join(', ') + ')'
      throw new RefuseError('unrecognised call ' + node.name + '()')
    }

    case 'array':
      throw new RefuseError('a bare array literal is not something this converter emits')

    case 'new':
      throw new RefuseError('a bare new ' + node.ctor + '() is not something this converter emits')

    case 'index':
      throw new RefuseError('a bare index is not something this converter emits')

    case 'binary':
      return emit(node.left) + ' ' + XLSFORM_OPERATOR[node.op] + ' ' + emit(node.right)
    default:
      throw new RefuseError('unsupported node "' + node.kind + '"')
  }
}

// The forward direction wraps every constraint so a blank answer is not a
// failure (tangerine/write.js: "an unanswered question is not a failed
// constraint"). XLSForm already behaves that way, so the guard is stripped
// rather than carried back as part of the constraint.
function stripBlankGuard (js, name) {
  const field = 'getValue\\(\'' + name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\'\\)'
  const guard = new RegExp('^\\s*' + field + " === ''\\s*\\|\\|\\s*" +
    field + ' == null\\s*\\|\\|\\s*\\(([\\s\\S]*)\\)\\s*$')
  const m = js.match(guard)
  return m ? m[1] : js
}

// Authored forms open a condition with `typeof inputs.X != 'undefined' &&`
// so it does not throw before X is on screen. Every XLSForm field always
// exists, so the guard is always true there and is dropped.
const TYPEOF_GUARD = /^(\s*typeof\s+inputs\.[A-Za-z0-9_]+\s*!==?\s*['"]undefined['"]\s*&&\s*)+/

/**
 * @param {string} js canonical JavaScript emitted by expr/from-xpath.js
 * @param {object} opts { stripBlankGuard: fieldName } for a valid-if attribute;
 *   { gridAttempted: true } when the export adds <grid>_attempted questions
 * @returns {{ok: boolean, expr: string|null, reason?: string}}
 */
function untranspile (js, opts = {}) {
  let source = String(js == null ? '' : js).trim()
  if (source === '') return { ok: true, expr: null }
  if (opts.stripBlankGuard) source = stripBlankGuard(source, opts.stripBlankGuard)
  source = source.replace(TYPEOF_GUARD, '')

  try {
    const ast = resolveGridCounts(parse(tokenize(source)), Boolean(opts.gridAttempted))
    return { ok: true, expr: emit(ast) }
  } catch (err) {
    if (err instanceof RefuseError) return { ok: false, expr: null, reason: err.message }
    throw err
  }
}

module.exports = { untranspile }
