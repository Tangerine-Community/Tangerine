// Export of a form to plain XLSForm: labels as Markdown, section skips and
// incorrect-threshold skips inside a screen.
//
// Callers: none -- test file, run by jest.
const assert = require('node:assert/strict')
const { readForm } = require('../tangerine/read.js')

const rowNamed = (survey, name) => survey.find((r) => r.name === name)
const form = (body, onChange = '') =>
  `<tangy-form id="f" title="F" on-change="${onChange}">${body}</tangy-form>`

describe('exported labels are text, not HTML', () => {
  const { survey } = readForm(form(`
    <tangy-form-item id="s1" title="One"><template>
      <tangy-box name="intro"><p>Here are <strong>some</strong> <i>problems</i>&nbsp;now.</p>
<p>  Say&nbsp;&nbsp;each   one.</p><p><strong>&nbsp;</strong>Ready?</p></tangy-box>
      <tangy-radio-buttons name="q1" label="1) Which is bigger? <br>
7	5 [7]"><option value="1">Correct &amp; fast</option></tangy-radio-buttons>
    </template></tangy-form-item>`))

  test('paragraphs become lines, bold and italic become Markdown, entities decode', () => {
    assert.equal(rowNamed(survey, 'intro').label[''], 'Here are **some** *problems* now.\nSay each one.\nReady?')
  })

  test('a <br> in a question label becomes a line break and the tag is gone', () => {
    assert.equal(rowNamed(survey, 'q1').label[''], '1) Which is bigger?\n7\t5 [7]')
  })
})

describe('a section skip on how far the student got carries over without being asked', () => {
  const html = form(`
    <tangy-form-item id="add1" title="Add"><template>
      <tangy-timed name="add" label="Add" duration="60"><option value="1">1+1</option><option value="2">2+2</option></tangy-timed>
      <tangy-timed name="other" label="Other" duration="60"><option value="1">a</option></tangy-timed>
    </template></tangy-form-item>
    <tangy-form-item id="add2" title="Add more"><template>
      <tangy-input name="x" label="X"></tangy-input>
    </template></tangy-form-item>`,
  "if (typeof inputs.add != 'undefined' &amp;&amp; ( numberOfCorrectItems(inputs.add) &lt; 1) ) { sectionDisable('add2') } else { sectionEnable('add2') }")

  test('the gate becomes the screen relevant, reading an added last-item question', () => {
    const { survey, report } = readForm(html)
    assert.equal(rowNamed(survey, 'add2').relevant, 'not(((${add_attempted} - count-selected(${add})) < 1))')
    assert.ok(rowNamed(survey, 'add_attempted'))
    assert.ok(!report.some((r) => r.status === 'logic-dropped'))
  })

  test('a grid no rule reads gets no added question', () => {
    const { survey, report } = readForm(html)
    assert.equal(rowNamed(survey, 'other_attempted'), undefined)
    assert.ok(!report.some((r) => r.name === 'other_attempted'))
    // Row numbers stay consecutive once the unused question is gone.
    assert.deepEqual(survey.map((r) => r.__row), survey.map((_, i) => i + 2))
  })
})

describe('incorrect-threshold on a screen carries over as relevant on its questions', () => {
  const q = (n, extra = '') =>
    `<tangy-radio-buttons name="q${n}" label="Q${n}" required ${extra}><option value="1" correct>Correct</option><option value="0">Incorrect</option></tangy-radio-buttons>`
  const { survey } = readForm(form(`
    <tangy-form-item id="s" title="S" incorrect-threshold="2"><template>
      ${q(1)}${q(2)}${q(3)}${q(4, `show-if="getValue('q1') === '1'"`)}
    </template></tangy-form-item>`))
  const wrong = (n) => `(\${q${n}} != '' and \${q${n}} != '1')`

  test('the first questions, before any run could be complete, are always shown', () => {
    assert.equal(rowNamed(survey, 'q1').relevant, undefined)
    assert.equal(rowNamed(survey, 'q2').relevant, undefined)
  })

  test('a later question hides once any two questions in a row before it were wrong', () => {
    assert.equal(rowNamed(survey, 'q3').relevant, `not((${wrong(1)} and ${wrong(2)}))`)
  })

  test('the threshold joins a show-if the question already had', () => {
    assert.equal(rowNamed(survey, 'q4').relevant,
      `(\${q1} = '1') and not((${wrong(1)} and ${wrong(2)}) or (${wrong(2)} and ${wrong(3)}))`)
  })

  test('a screen with no answer marked correct gets no threshold rule', () => {
    const { survey: plain } = readForm(form(`
      <tangy-form-item id="s" incorrect-threshold="1"><template>
        <tangy-radio-buttons name="a" label="A"><option value="1">x</option></tangy-radio-buttons>
        <tangy-radio-buttons name="b" label="B"><option value="1">x</option></tangy-radio-buttons>
      </template></tangy-form-item>`))
    assert.equal(rowNamed(plain, 'b').relevant, undefined)
  })
})

describe('export hardening (review of e36a23186)', () => {
  test('a quote in a correct answer value is escaped as the emitter escapes literals', () => {
    const { survey } = readForm(form(`
      <tangy-form-item id="s" incorrect-threshold="1"><template>
        <tangy-radio-buttons name="a" label="A"><option value="it's" correct>x</option></tangy-radio-buttons>
        <tangy-radio-buttons name="b" label="B"><option value="1">x</option></tangy-radio-buttons>
      </template></tangy-form-item>`))
    assert.equal(rowNamed(survey, 'b').relevant, "not(((${a} != '' and ${a} != 'it''s')))")
  })

  test('a question whose name would break a ${} reference drops the whole screen threshold, reported once', () => {
    // Leaving only that question out would make its neighbours count as in a row.
    const { survey, report } = readForm(form(`
      <tangy-form-item id="s" incorrect-threshold="2"><template>
        <tangy-radio-buttons name="a" label="A"><option value="1" correct>x</option></tangy-radio-buttons>
        <tangy-radio-buttons name="x}y" label="X"><option value="1" correct>x</option></tangy-radio-buttons>
        <tangy-radio-buttons name="b" label="B"><option value="1" correct>x</option></tangy-radio-buttons>
        <tangy-radio-buttons name="c" label="C"><option value="1" correct>x</option></tangy-radio-buttons>
      </template></tangy-form-item>`))
    assert.ok(survey.every((r) => r.relevant === undefined))
    const dropped = report.filter((r) => r.status === 'logic-dropped' && /incorrect-threshold/.test(r.reason))
    assert.equal(dropped.length, 1)
    assert.equal(dropped[0].name, 's')
  })

  test('dropping an unused last-item question keeps a screen with the same name', () => {
    const { survey } = readForm(form(`
      <tangy-form-item id="g"><template>
        <tangy-timed name="g" label="G" duration="60"><option value="1">a</option></tangy-timed>
      </template></tangy-form-item>
      <tangy-form-item id="g_attempted" title="Next"><template>
        <tangy-input name="x" label="X"></tangy-input>
      </template></tangy-form-item>`))
    assert.equal(survey.filter((r) => r.name === 'g_attempted').length, 2)
    assert.deepEqual(survey.filter((r) => r.name === 'g_attempted').map((r) => r.type), ['begin_group', 'end_group'])
  })
})

// The import turns the **bold**, *italic* and line breaks the export writes back into HTML.
describe('import turns the Markdown the export writes back into HTML', () => {
  const { buildForm } = require('../tangerine/write.js')
  const { parse } = require('node-html-parser')
  const built = (rows) => buildForm({ survey: rows, choices: {}, settings: { form_id: 'f' } })
  const labelOf = (html, name) => parse(html).querySelector(`[name="${name}"]`).getAttribute('label')

  test('bold, italic and new lines in a question label become strong, em and br', () => {
    const { html } = built([{ __row: 2, type: 'text', name: 'q', label: { '': 'Here are **some** *problems*\nSay each one.' } }])
    assert.equal(labelOf(html, 'q'), 'Here are <strong>some</strong> <em>problems</em><br>Say each one.')
  })

  test('a note keeps the formatting in its element content', () => {
    const { html } = built([{ __row: 2, type: 'note', name: 'n', label: { '': '**Ready?**\nGo' } }])
    assert.match(html, /<strong>Ready\?<\/strong><br>Go/)
  })

  test('a lone asterisk or one with spaces inside stays text, and HTML in the cell stays text', () => {
    const { html } = built([{ __row: 2, type: 'text', name: 'q', label: { '': '2 * 3 * 4 <b>x</b> ** y **' } }])
    assert.equal(labelOf(html, 'q'), '2 * 3 * 4 &lt;b&gt;x&lt;/b&gt; ** y **')
  })
})

// The import drops the <grid>_attempted question the export adds for a timed grid
// and points the rules at the grid's own count. Timed grids only.
describe('import reads a timed grid\'s own count where the export added a last-item question', () => {
  const { buildForm } = require('../tangerine/write.js')
  const { parse } = require('node-html-parser')
  const rows = [
    { __row: 2, type: 'begin_group', name: 's1', label: { '': 'One' } },
    { __row: 3, type: 'select_multiple items', name: 'orf', label: { '': 'Read' }, appearance: 'literacy' },
    { __row: 4, type: 'integer', name: 'orf_attempted', label: { '': 'Last item the student reached (number)' } },
    { __row: 5, type: 'end_group', name: 's1' },
    { __row: 6, type: 'begin_group', name: 's2', label: { '': 'Two' }, relevant: 'not(((${orf_attempted} - count-selected(${orf})) < 1))' },
    { __row: 7, type: 'text', name: 'q1', label: { '': 'Q1' }, relevant: '${orf_attempted} >= 7' },
    { __row: 8, type: 'end_group', name: 's2' }
  ]
  const choices = { items: [{ name: 'a', label: { '': 'a' } }, { name: 'b', label: { '': 'b' } }] }
  const built = (element) => buildForm({ survey: rows, choices, settings: { form_id: 'f' } },
    element ? { overrides: { orf: element } } : {})
  const showIf = (html) => parse(html).querySelector('[name="q1"]').getAttribute('show-if')

  test('the last-item question is dropped and reported', () => {
    const { html, report } = built('tangy-timed')
    assert.equal(parse(html).querySelector('[name="orf_attempted"]'), null)
    assert.ok(report.some((r) => r.name === 'orf_attempted' && /orf/.test(r.reason)))
  })

  test('a rule on it reads how far the student got in the grid', () => {
    assert.equal(showIf(built('tangy-timed').html), 'numberOfItemsAttempted(inputs.orf) >= 7')
  })

  test('last item minus items marked wrong becomes the grid\'s correct count', () => {
    const { html } = built('tangy-timed')
    assert.match(html, /numberOfCorrectItems\(inputs\.orf\)\) &lt; 1/)
    assert.doesNotMatch(html, /orf_attempted/)
  })

  test('an untimed grid or checkboxes keep the question and the rule as they were', () => {
    for (const element of ['tangy-untimed-grid', undefined]) {
      const { html } = built(element)
      assert.ok(parse(html).querySelector('[name="orf_attempted"]'))
      assert.equal(showIf(html), "parseInt(getValue('orf_attempted'), 10) >= 7")
    }
  })
})

// Owner, 2026-12-09: a question matrix is just radio buttons, and a dateTime
// becomes a date input and a time input.
describe('import of a question matrix and a date-and-time question', () => {
  const { buildForm } = require('../tangerine/write.js')
  const { parse } = require('node-html-parser')
  const choices = { condition: [{ name: 'good', label: { '': 'Good' } }, { name: 'bad', label: { '': 'Bad' } }] }
  const built = (rows) => buildForm({ survey: rows, choices, settings: { form_id: 'f' } })

  test('a question matrix keeps each row as radio buttons and is reported as approximated', () => {
    const { html, report } = built([
      { __row: 2, type: 'begin_kobomatrix', name: 'facilities', label: { '': 'Facilities' } },
      { __row: 3, type: 'select_one condition', name: 'toilets', label: { '': 'Toilets' } },
      { __row: 4, type: 'select_one condition', name: 'water', label: { '': 'Water' } },
      { __row: 5, type: 'end_kobomatrix', name: 'facilities' }
    ])
    assert.equal(parse(html).querySelectorAll('tangy-radio-buttons').length, 2)
    const entry = report.find((r) => r.name === 'facilities')
    assert.equal(entry.status, 'approximated')
    assert.ok(!report.some((r) => r.status === 'unconvertible'))
  })

  test('a dateTime becomes a date input and a time input, reported as approximated', () => {
    const { html, report } = built([
      { __row: 2, type: 'dateTime', name: 'visit', label: { '': 'Visit' }, required: 'yes', relevant: '${x} = 1' },
      { __row: 3, type: 'integer', name: 'x', label: { '': 'X' } }
    ])
    const doc = parse(html)
    const date = doc.querySelector('[name="visit_date"]')
    const time = doc.querySelector('[name="visit_time"]')
    assert.equal(date.getAttribute('type'), 'date')
    assert.equal(time.getAttribute('type'), 'time')
    assert.equal(date.getAttribute('label'), 'Visit')
    for (const el of [date, time]) {
      assert.ok(el.hasAttribute('required'))
      assert.equal(el.getAttribute('show-if'), "parseInt(getValue('x'), 10) === 1")
    }
    assert.equal(report.find((r) => r.name === 'visit').status, 'approximated')
    assert.ok(!report.some((r) => r.status === 'unconvertible'))
  })
})

// Owner, 2026-12-09: a repeat becomes tangy-input-groups.
describe('import of a repeat', () => {
  const { buildForm } = require('../tangerine/write.js')
  const { parse } = require('node-html-parser')
  const built = (rows) => buildForm({ survey: rows, choices: {}, settings: { form_id: 'f' } })
  const repeat = (extra = {}, inner = []) => [
    { __row: 2, type: 'begin_group', name: 's', label: { '': 'S' } },
    { __row: 3, type: 'begin_repeat', name: 'member', label: { '': 'Household member' }, ...extra },
    { __row: 4, type: 'text', name: 'member_name', label: { '': 'Name' } },
    { __row: 5, type: 'integer', name: 'member_age', label: { '': 'Age' } },
    ...inner,
    { __row: 9, type: 'end_repeat', name: 'member' },
    { __row: 10, type: 'text', name: 'after', label: { '': 'After' } },
    { __row: 11, type: 'end_group', name: 's' }
  ]

  test('its questions go inside a tangy-input-groups named after it', () => {
    const { html, report } = built(repeat())
    const groups = parse(html).querySelector('tangy-input-groups')
    assert.equal(groups.getAttribute('name'), 'member')
    assert.equal(groups.getAttribute('label'), 'Household member')
    assert.deepEqual(groups.querySelectorAll('[name]').map((e) => e.getAttribute('name')), ['member_name', 'member_age'])
    assert.equal(groups.querySelector('[name="after"]'), null)
    assert.ok(parse(html).querySelector('[name="after"]'))
    assert.equal(report.find((r) => r.name === 'member').status, 'approximated')
    assert.ok(!report.some((r) => r.status === 'unconvertible'))
  })

  test('a fixed repeat_count sets the starting and the largest number of copies', () => {
    const { html, report } = built(repeat({ repeat_count: '3' }))
    const groups = parse(html).querySelector('tangy-input-groups')
    assert.equal(groups.getAttribute('initial-count'), '3')
    assert.equal(groups.getAttribute('max-count'), '3')
    assert.ok(!report.some((r) => r.status === 'column-dropped'))
  })

  test('a repeat inside a repeat is reported and its questions join the outer copy', () => {
    const { html, report } = built(repeat({}, [
      { __row: 6, type: 'begin_repeat', name: 'child', label: { '': 'Child' } },
      { __row: 7, type: 'text', name: 'child_name', label: { '': 'Child name' } },
      { __row: 8, type: 'end_repeat', name: 'child' }
    ]))
    const doc = parse(html)
    assert.equal(doc.querySelectorAll('tangy-input-groups').length, 1)
    assert.ok(doc.querySelector('tangy-input-groups [name="child_name"]'))
    assert.equal(report.find((r) => r.name === 'child').status, 'unconvertible')
  })
})

// Owner, 2026-12-10: rank maps to tangy-rank, and tangy-input-groups exports as a repeat.
describe('rank and tangy-rank', () => {
  const { buildForm } = require('../tangerine/write.js')
  const { parse } = require('node-html-parser')
  const fruit = [{ name: 'apple', label: { '': 'Apple' } }, { name: 'pear', label: { '': 'Pear' } }]

  test('import: a rank question becomes tangy-rank with its choices as options', () => {
    const { html, report } = buildForm({
      survey: [{ __row: 2, type: 'rank fruit', name: 'fav', label: { '': 'Rank them' }, required: 'yes' }],
      choices: { fruit },
      settings: { form_id: 'f' }
    })
    const rank = parse(html).querySelector('tangy-rank')
    assert.equal(rank.getAttribute('name'), 'fav')
    assert.equal(rank.getAttribute('label'), 'Rank them')
    assert.ok(rank.hasAttribute('required'))
    assert.deepEqual(rank.querySelectorAll('option').map((o) => o.getAttribute('value')), ['apple', 'pear'])
    assert.ok(!report.some((r) => r.status === 'unconvertible'))
  })

  test('export: tangy-rank becomes a rank question with its options as the choice list', () => {
    const { survey, choices, report } = readForm(form(`
      <tangy-form-item id="s1" title="One"><template>
        <tangy-rank name="fav" label="Rank them" required><option value="apple">Apple</option><option value="pear">Pear</option></tangy-rank>
      </template></tangy-form-item>`))
    const row = rowNamed(survey, 'fav')
    assert.equal(row.type, 'rank fav')
    assert.equal(row.required, 'yes')
    assert.deepEqual(choices.fav.map((c) => c.name), ['apple', 'pear'])
    assert.ok(!report.some((r) => r.name === 'fav'))
  })

  test('export: at-least and at-most are reported, since XLSForm rank has no limits', () => {
    const { survey, report } = readForm(form(`
      <tangy-form-item id="s1" title="One"><template>
        <tangy-rank name="fav" label="Rank" at-least="1" at-most="2"><option value="apple">Apple</option><option value="pear">Pear</option></tangy-rank>
      </template></tangy-form-item>`))
    assert.equal(rowNamed(survey, 'fav').type, 'rank fav')
    const entry = report.find((r) => r.name === 'fav')
    assert.equal(entry.status, 'approximated')
    assert.match(entry.reason, /at-least="1" at-most="2"/)
  })
})

describe('export of tangy-input-groups', () => {
  const { buildForm } = require('../tangerine/write.js')
  const { parse } = require('node-html-parser')
  const groups = (attrs = '') => form(`
    <tangy-form-item id="s1" title="One"><template>
      <tangy-input-groups name="member" label="Household member"${attrs}>
        <tangy-input name="member_name" label="Name" type="text"></tangy-input>
        <tangy-input name="member_age" label="Age" type="number" allowed-pattern="[0-9]"></tangy-input>
      </tangy-input-groups>
      <tangy-input name="after" label="After" type="text"></tangy-input>
    </template></tangy-form-item>`)

  test('becomes a repeat holding its questions', () => {
    const { survey, report } = readForm(groups())
    assert.deepEqual(survey.map((r) => r.type + ' ' + r.name), [
      'begin_group s1', 'begin_repeat member', 'text member_name', 'integer member_age',
      'end_repeat member', 'text after', 'end_group s1'])
    assert.equal(rowNamed(survey, 'member').label[''], 'Household member')
    assert.ok(!report.some((r) => r.status === 'unconvertible'))
  })

  test('the same initial-count and max-count become repeat_count', () => {
    const { survey } = readForm(groups(' initial-count="3" max-count="3"'))
    assert.equal(rowNamed(survey, 'member').repeat_count, '3')
  })

  test('different counts are not carried, and that is reported', () => {
    const { survey, report } = readForm(groups(' initial-count="1" max-count="4"'))
    assert.equal(rowNamed(survey, 'member').repeat_count, undefined)
    assert.equal(report.find((r) => r.name === 'member').status, 'approximated')
  })

  test('round trip: export then import gives tangy-input-groups again', () => {
    const { html } = buildForm(readForm(groups(' initial-count="2" max-count="2"')))
    const back = parse(html).querySelector('tangy-input-groups')
    assert.equal(back.getAttribute('name'), 'member')
    assert.equal(back.getAttribute('initial-count'), '2')
    assert.deepEqual(back.querySelectorAll('[name]').map((e) => e.getAttribute('name')), ['member_name', 'member_age'])
  })
})

// Owner, 2026-12-10: a choice file travels as a sheet of the workbook and becomes a new
// location list named after the file; each column is a level and each row a location.
describe('import of a choice file as a location list', () => {
  const { buildForm } = require('../tangerine/write.js')
  const { parse } = require('node-html-parser')
  const question = { __row: 2, type: 'select_one_from_file schools.csv', name: 'school', label: { '': 'School' }, required: 'yes' }
  const sheet = (columns, rows) => ({ columns, rows: rows.map((r, i) => Object.assign({ __row: i + 2 }, r)) })
  const built = (sheets, opts = {}, survey = [question]) =>
    buildForm({ survey, choices: {}, settings: { form_id: 'f' }, sheets }, opts)

  test('name and label are the last level, named after the file; other columns are the levels above it', () => {
    const { html, report, locationLists } = built({
      schools: sheet(['region', 'name', 'label'], [
        { region: 'North', name: 's1', label: 'Hill School' },
        { region: 'North', name: 's2', label: 'Lake School' },
        { region: 'South', name: 's3', label: 'Bay School' }
      ])
    })
    const el = parse(html).querySelector('tangy-location')
    assert.equal(el.getAttribute('name'), 'school')
    assert.equal(el.getAttribute('location-src'), './assets/locations/schools.json')
    assert.equal(el.getAttribute('show-levels'), 'region,schools')
    assert.ok(el.hasAttribute('required'))
    assert.equal(locationLists.length, 1)
    const { id, list } = locationLists[0]
    assert.equal(id, 'schools')
    assert.equal(list.name, 'schools')
    assert.deepEqual(list.locationsLevels, ['region', 'schools'])
    const regions = Object.values(list.locations)
    assert.deepEqual(regions.map((r) => r.label), ['North', 'South'])
    assert.deepEqual(Object.values(regions[0].children).map((s) => [s.id, s.label]), [['s1', 'Hill School'], ['s2', 'Lake School']])
    assert.equal(report.find((r) => r.name === 'school').status, 'approximated')
  })

  test('without name and label, every column is a level and the values are the labels', () => {
    const { locationLists } = built({
      schools: sheet(['district', 'school'], [{ district: 'East', school: 'Oak' }, { district: 'West', school: 'Elm' }])
    })
    const { list } = locationLists[0]
    assert.deepEqual(list.locationsLevels, ['district', 'school'])
    const east = Object.values(list.locations)[0]
    assert.equal(east.label, 'East')
    assert.deepEqual(Object.values(east.children).map((s) => s.label), ['Oak'])
    const ids = [east.id, ...Object.values(list.locations).flatMap((d) => Object.keys(d.children))]
    assert.equal(new Set(ids).size, ids.length)
  })

  test('the sheet may be named with the file extension too', () => {
    const { locationLists } = built({ 'schools.csv': sheet(['name', 'label'], [{ name: 'a', label: 'A' }]) })
    assert.equal(locationLists[0].id, 'schools')
  })

  test('no sheet for the file: the question is dropped and the report asks for the sheet', () => {
    const { html, report, locationLists } = built({})
    assert.equal(parse(html).querySelector('tangy-location'), null)
    assert.deepEqual(locationLists, [])
    const entry = report.find((r) => r.name === 'school')
    assert.equal(entry.status, 'unconvertible')
    assert.match(entry.reason, /add .*sheet named schools/)
  })

  test('a list id the group already has gets a suffix, and the question points at it', () => {
    const { html, locationLists } = built({ schools: sheet(['name', 'label'], [{ name: 'a', label: 'A' }]) },
      { takenLists: new Set(['schools']) })
    assert.equal(locationLists[0].id, 'schools-2')
    assert.equal(parse(html).querySelector('tangy-location').getAttribute('location-src'), './assets/locations/schools-2.json')
  })

  test('two questions on one file share one list', () => {
    const { locationLists, html } = built({ schools: sheet(['name', 'label'], [{ name: 'a', label: 'A' }]) }, {},
      [question, { ...question, __row: 3, name: 'school2' }])
    assert.equal(locationLists.length, 1)
    assert.equal(parse(html).querySelectorAll('tangy-location').length, 2)
  })
})

describe('a choice-file sheet is untrusted', () => {
  const { buildForm } = require('../tangerine/write.js')
  const question = { __row: 2, type: 'select_one_from_file schools.csv', name: 'school', label: { '': 'School' } }
  const built = (columns, rows) => buildForm({
    survey: [question], choices: {}, settings: { form_id: 'f' },
    sheets: { schools: { columns, rows: rows.map((r, i) => Object.assign({ __row: i + 2 }, r)) } }
  })

  test('a name that is not a choice code is left out and reported; the other rows stay', () => {
    const { locationLists, report } = built(['name', 'label'], [
      { name: '__proto__', label: 'Bad' }, { name: 'a b', label: 'Space' }, { name: 's1', label: 'Good' }])
    assert.deepEqual(Object.keys(locationLists[0].list.locations), ['s1'])
    assert.match(report.find((r) => r.name === 'school' && /rows/.test(r.reason)).reason, /rows 2, 3/)
  })

  test('markup in a label or a level value is stored as text', () => {
    const { locationLists } = built(['region', 'name', 'label'], [{ region: '<b>N</b>', name: 's1', label: '<img src=x onerror=alert(1)>' }])
    const region = Object.values(locationLists[0].list.locations)[0]
    assert.equal(region.label, '&lt;b&gt;N&lt;/b&gt;')
    assert.equal(Object.values(region.children)[0].label, '&lt;img src=x onerror=alert(1)&gt;')
  })
})
