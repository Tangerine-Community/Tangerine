// Translates an XLSForm expression (relevant / constraint / calculation) into
// JavaScript that a Tangerine form can run in a show-if or on-change handler.
//
// Nothing is guessed at. An expression using a construct outside the supported
// set is refused -- { ok: false, reason } -- so the caller can drop the logic
// and name the row in the conversion report. Emitting plausible-looking but
// wrong JavaScript would be far worse than emitting none.

// --- tokenizer -------------------------------------------------------------

const OPERATORS = ['!=', '<=', '>=', '=', '<', '>', '+', '-', '*', ',', '(', ')']

// Word operators must match as whole words, or "android" tokenizes as a + nd.
const WORD_OPERATORS = { and: '&&', or: '||', div: '/', mod: '%' }

class ParseError extends Error {}

function tokenize (src) {
  const tokens = []
  let i = 0
  while (i < src.length) {
    const ch = src[i]

    if (/\s/.test(ch)) { i++; continue }

    // ${field}
    if (ch === '$' && src[i + 1] === '{') {
      const end = src.indexOf('}', i + 2)
      if (end === -1) throw new ParseError('unclosed field reference')
      tokens.push({ type: 'field', value: src.slice(i + 2, end).trim() })
      i = end + 1
      continue
    }

    // 'string' or "string"
    if (ch === "'" || ch === '"') {
      const end = src.indexOf(ch, i + 1)
      if (end === -1) throw new ParseError('unclosed string literal')
      tokens.push({ type: 'string', value: src.slice(i + 1, end) })
      i = end + 1
      continue
    }

    // A number is checked before "." so that .5 is a number and a lone . is self.
    if (/[0-9]/.test(ch) || (ch === '.' && /[0-9]/.test(src[i + 1] || ''))) {
      const m = src.slice(i).match(/^[0-9]*\.?[0-9]+/)
      tokens.push({ type: 'number', value: m[0] })
      i += m[0].length
      continue
    }

    // A lone "." is the field the expression is attached to.
    if (ch === '.') { tokens.push({ type: 'self' }); i++; continue }

    // An identifier: either a function name or a word operator.
    if (/[A-Za-z_]/.test(ch)) {
      const word = src.slice(i).match(/^[A-Za-z_][A-Za-z0-9_.-]*/)[0]
      tokens.push(Object.hasOwn(WORD_OPERATORS, word)
        ? { type: 'op', value: word }
        : { type: 'name', value: word })
      i += word.length
      continue
    }

    const op = OPERATORS.find((o) => src.startsWith(o, i))
    if (op) { tokens.push({ type: 'op', value: op }); i += op.length; continue }

    throw new ParseError('unexpected character "' + ch + '"')
  }
  return tokens
}

// --- parser ----------------------------------------------------------------
// Precedence climbing. A lower number binds more loosely.

const PRECEDENCE = {
  or: 1,
  and: 2,
  '=': 3,
  '!=': 3,
  '<': 4,
  '>': 4,
  '<=': 4,
  '>=': 4,
  '+': 5,
  '-': 5,
  '*': 6,
  div: 6,
  mod: 6
}

const JS_OPERATOR = {
  '=': '===',
  '!=': '!==',
  '<': '<',
  '>': '>',
  '<=': '<=',
  '>=': '>=',
  '+': '+',
  '-': '-',
  '*': '*',
  ...WORD_OPERATORS
}

// Operators whose operands are numbers. Recorded because these are exactly the
// operators that misbehave silently on strings.
const NUMERIC_CONTEXT = new Set(['<', '>', '<=', '>=', '+', '-', '*', 'div', 'mod'])

function parse (tokens) {
  let pos = 0
  const peek = () => tokens[pos]
  const next = () => tokens[pos++]

  function parsePrimary () {
    const token = next()
    if (!token) throw new ParseError('expression ended early')

    if (token.type === 'field') return { kind: 'field', name: token.value }
    if (token.type === 'self') return { kind: 'self' }
    if (token.type === 'string') return { kind: 'string', value: token.value }
    if (token.type === 'number') return { kind: 'number', value: token.value }

    if (token.type === 'op' && token.value === '(') {
      const inner = parseExpression(0)
      const close = next()
      if (!close || close.value !== ')') throw new ParseError('missing closing paren')
      return { kind: 'group', body: inner }
    }

    if (token.type === 'op' && token.value === '-') {
      return { kind: 'negate', body: parsePrimary() }
    }

    if (token.type === 'name') {
      const open = peek()
      if (!open || open.value !== '(') {
        throw new ParseError('bare name "' + token.value + '"')
      }
      next()
      const args = []
      if (peek() && peek().value !== ')') {
        for (;;) {
          args.push(parseExpression(0))
          if (peek() && peek().value === ',') { next(); continue }
          break
        }
      }
      const close = next()
      if (!close || close.value !== ')') {
        throw new ParseError('missing closing paren after ' + token.value + '()')
      }
      return { kind: 'call', name: token.value, args }
    }

    throw new ParseError('unexpected token "' + (token.value ?? token.type) + '"')
  }

  function parseExpression (minPrecedence) {
    let left = parsePrimary()
    for (;;) {
      const token = peek()
      if (!token || token.type !== 'op') break
      const precedence = PRECEDENCE[token.value]
      if (precedence == null || precedence < minPrecedence) break
      next()
      const right = parseExpression(precedence + 1)
      left = { kind: 'binary', op: token.value, left, right }
    }
    return left
  }

  const ast = parseExpression(0)
  if (pos < tokens.length) {
    throw new ParseError('unexpected trailing "' + tokens[pos].value + '"')
  }
  return ast
}

// --- emitter ---------------------------------------------------------------

// < is written as a backslash-u-003c escape, so a literal cannot read as markup in the attribute
// (tangy-form renders some attributes with innerHTML); a raw line break would
// end the literal and break the whole handler.
const quote = (s) => "'" + String(s).replace(/\\/g, '\\\\').replace(/'/g, "\\'")
  .replace(/[<\n\r\u2028\u2029]/g, (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0')) + "'"

// The whole point of the numeric table: getValue() returns a string, so
// '9' > '18' is true and adding two fields concatenates them.
function numericWrapper (type) {
  if (type === 'integer') return (inner) => 'parseInt(' + inner + ', 10)'
  if (type === 'decimal' || type === 'range') return (inner) => 'parseFloat(' + inner + ')'
  return null
}

// Functions with a faithful JavaScript equivalent. Anything absent is refused
// by name, so the report can say exactly what stopped the conversion.
const FUNCTIONS = {
  selected: (args, emit) => emit(args[0]) + '.includes(' + emit(args[1]) + ')',
  not: (args, emit) => '!(' + emit(args[0]) + ')',
  count: (args, emit) => '(' + emit(args[0]) + ' || []).length',
  'string-length': (args, emit) => 'String(' + emit(args[0]) + ').length',
  int: (args, emit) => 'parseInt(' + emit(args[0]) + ', 10)',
  number: (args, emit) => 'parseFloat(' + emit(args[0]) + ')',
  today: () => 'new Date().toISOString().slice(0, 10)',
  now: () => 'new Date().toISOString()',
  concat: (args, emit) => '[' + args.map(emit).join(', ') + "].join('')",
  'boolean-from-string': (args, emit) =>
    '(' + emit(args[0]) + " === 'true' || " + emit(args[0]) + " === '1')",
  coalesce: (args, emit) => '(' + emit(args[0]) + ' || ' + emit(args[1]) + ')',
  if: (args, emit) =>
    '(' + emit(args[0]) + ' ? ' + emit(args[1]) + ' : ' + emit(args[2]) + ')',
  regex: (args, emit) => 'new RegExp(' + emit(args[1]) + ').test(' + emit(args[0]) + ')',
  'count-selected': (args, emit) => '(' + emit(args[0]) + ' || []).length',
  'selected-at': (args, emit) => '((' + emit(args[0]) + ' || [])[' + emit(args[1]) + "] || '')",
  join: (args, emit) => '(' + emit(args[1]) + ' || []).join(' + emit(args[0]) + ')',
  // once() exists to stop a calculation re-running on reload. A Tangerine
  // on-change handler does not run on load, so the guard is redundant here and
  // the inner expression stands on its own.
  once: (args, emit) => emit(args[0]),
  substr: (args, emit) => 'String(' + emit(args[0]) + ').slice(' + emit(args[1]) +
    (args.length > 2 ? ', ' + emit(args[2]) : '') + ')',
  string: (args, emit) => 'String(' + emit(args[0]) + ')',
  round: (args, emit) => args.length > 1
    ? '(Math.round(' + emit(args[0]) + ' * 10 ** ' + emit(args[1]) + ') / 10 ** ' + emit(args[1]) + ')'
    : 'Math.round(' + emit(args[0]) + ')',
  max: (args, emit) => 'Math.max(' + args.map(emit).join(', ') + ')',
  min: (args, emit) => 'Math.min(' + args.map(emit).join(', ') + ')'
}

// Equality against a choice code is the other half of the getValue() problem.
// A select answer is the string '1', so `${consent}=1` emitted as
// `getValue('consent') === 1` is false forever -- and a section gated on it
// silently never appears. If neither side of the comparison is a numeric
// field, the number literal is a code, not a quantity, and is compared as a
// string.
// The export adds an integer <grid>_attempted after a timed grid so XLSForm
// can skip on how far the student got (read.js). On import, when that grid is
// a tangy-timed again, write.js gives the question this type: the grid counts
// it itself, so a reference reads the grid's own count instead.
const GRID_ATTEMPTED = 'tangerine-grid-attempted'
const SUFFIX = '_attempted'
const inputOf = (grid) => /^[A-Za-z_$][\w$]*$/.test(grid) ? 'inputs.' + grid : 'inputs[' + quote(grid) + ']'
const attemptedGrid = (node, types) => node && node.kind === 'field' &&
  types[node.name] === GRID_ATTEMPTED ? node.name.slice(0, -SUFFIX.length) : null

function isNumericNode (node, types, self) {
  if (!node) return false
  if (node.kind === 'group') return isNumericNode(node.body, types, self)
  if (node.kind === 'self') return !!numericWrapper(types[self])
  if (node.kind === 'field') return !!numericWrapper(types[node.name]) || types[node.name] === GRID_ATTEMPTED
  // A function result or arithmetic is a quantity; only a bare literal on its
  // own is ambiguous, and a literal alone never decides the comparison.
  return node.kind === 'call' || node.kind === 'binary' || node.kind === 'negate'
}

function emitter (types, self) {
  // `stringy` says a bare number literal in this position is a choice code.
  function emit (node, numeric = false, stringy = false) {
    switch (node.kind) {
      case 'string': return quote(node.value)
      case 'number': return stringy ? quote(node.value) : node.value
      case 'negate': return '-' + emit(node.body, true)
      case 'group': return '(' + emit(node.body, numeric, stringy) + ')'

      case 'self':
        if (!self) throw new ParseError('"." used with no field to attach it to')
        return emit({ kind: 'field', name: self }, numeric)

      case 'field': {
        const grid = attemptedGrid(node, types)
        if (grid) return 'numberOfItemsAttempted(' + inputOf(grid) + ')'
        const raw = 'getValue(' + quote(node.name) + ')'
        const wrap = numericWrapper(types[node.name])
        // A numeric field is coerced in every context: it is never wrong for a
        // numeric field, and it is what makes + add instead of concatenate.
        return wrap ? wrap(raw) : raw
      }

      case 'binary': {
        // The export writes a grid's correct count as last item reached
        // minus items marked wrong; the grid has that count of its own.
        const grid = attemptedGrid(node.left, types)
        if (grid && node.op === '-' && node.right.kind === 'call' && node.right.name === 'count-selected' &&
          node.right.args.length === 1 && node.right.args[0].kind === 'field' && node.right.args[0].name === grid) {
          return 'numberOfCorrectItems(' + inputOf(grid) + ')'
        }
        const js = JS_OPERATOR[node.op]
        if (!js) throw new ParseError('unsupported operator "' + node.op + '"')
        if (node.op === '=' || node.op === '!=') {
          // One numeric side makes the whole comparison numeric; otherwise
          // both sides are compared as the strings getValue() hands back.
          const asNumber = isNumericNode(node.left, types, self) ||
            isNumericNode(node.right, types, self)
          return emit(node.left, asNumber, !asNumber) + ' ' + js + ' ' +
            emit(node.right, asNumber, !asNumber)
        }
        const inNumeric = NUMERIC_CONTEXT.has(node.op)
        return emit(node.left, inNumeric) + ' ' + js + ' ' + emit(node.right, inNumeric)
      }

      case 'call': {
        const fn = Object.hasOwn(FUNCTIONS, node.name) ? FUNCTIONS[node.name] : null
        if (!fn) throw new ParseError('unsupported function "' + node.name + '()"')
        return fn(node.args, (a) => emit(a, false))
      }

      default:
        throw new ParseError('unsupported node "' + node.kind + '"')
    }
  }
  return emit
}

/**
 * @param {string} expr the XLSForm expression
 * @param {object} opts { types: {fieldName: xlsformType}, self: fieldName }
 * @returns {{ok: boolean, js: string|null, reason?: string}}
 */
function transpile (expr, opts = {}) {
  const source = String(expr == null ? '' : expr).trim()
  if (source === '') return { ok: true, js: null }

  try {
    const js = emitter(opts.types || {}, opts.self)(parse(tokenize(source)))
    return { ok: true, js }
  } catch (err) {
    if (err instanceof ParseError) return { ok: false, js: null, reason: err.message }
    throw err
  }
}

// Builds the name -> XLSForm type map the transpiler needs, from every survey
// row at once. Called before transpiling anything, so a reference to a field
// declared further down the sheet still resolves.
function typeMapOf (surveyRows) {
  const types = Object.create(null)
  for (const row of surveyRows) {
    if (!row.name) continue
    types[row.name] = String(row.type || '').trim().split(/\s+/)[0]
  }
  return types
}

module.exports = { transpile, typeMapOf, GRID_ATTEMPTED }
