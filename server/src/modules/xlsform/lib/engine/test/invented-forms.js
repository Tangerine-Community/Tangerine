// Invented Tangerine forms for the conversion tests and the conversion report.
// Written for this purpose -- not copied from any content set or rig group --
// but in the shapes real authored forms use: inputs inside <template>, gates
// with and without braces, typeof guards, hand-written on-change code.
//
// Callers: test/invented-forms.test.js, and scratch report scripts.

// A library visit survey: every kind of rule an author writes by hand.
const LIBRARY_VISIT = `<tangy-form id="library_visit" title="Library visit"
  on-change="if (typeof inputs.visited != 'undefined' &amp;&amp; getValue('visited') === 'yes')
  sectionEnable('books')
else
  sectionDisable('books')
if (getValue('age') &gt; 90) { console.log('check age') }
if (getValue('books_read') == '0') { sectionDisable('opinion') } else { sectionEnable('opinion') }">
  <tangy-form-item id="about" title="About you">
    <template>
      <h2>About you</h2>
      <div class="row">
        <tangy-input name="reader id" label="Library card number" required
          valid-if="input.value.length == 8 &amp;&amp; /^[A-Z]{2}[0-9]{6}$/.test(input.value)"
          error-text="Two letters then six digits"></tangy-input>
      </div>
      <tangy-input name="age" type="number" allowed-pattern="[0-9]" label="Age"
        valid-if="parseInt(getValue('age')) &gt;= 5 &amp;&amp; parseInt(getValue('age')) &lt;= 99"></tangy-input>
      <tangy-radio-buttons name="visited" label="Did you visit this month?">
        <option value="yes">Yes</option>
        <option value="no">No</option>
      </tangy-radio-buttons>
      <tangy-input name="why_not" label="Why not?" show-if="getValue('visited') === 'no'"></tangy-input>
      <tangy-input name="member_since" type="date" label="Member since" disabled></tangy-input>
    </template>
  </tangy-form-item>
  <tangy-form-item id="books" title="Books"
    on-change="if (inputs.books_total) inputs.books_total.value = parseInt(getValue('books_read'), 10) + parseInt(getValue('books_borrowed'), 10)">
    <template>
      <tangy-input name="books_read" type="number" allowed-pattern="[0-9]" label="Books read"></tangy-input>
      <tangy-input name="books_borrowed" type="number" allowed-pattern="[0-9]" label="Books borrowed"
        valid-if="parseInt(getValue('books_borrowed')) &lt;= parseInt(getValue('books_read'))"
        error-text="Cannot borrow more than you read"></tangy-input>
      <tangy-input name="books_total" type="text" hidden label="Total"></tangy-input>
      <tangy-checkboxes name="genres" label="Genres">
        <option value="fiction">Fiction</option>
        <option value="science">Science</option>
        <option value="history">History</option>
      </tangy-checkboxes>
      <tangy-input name="science_topic" label="Which science topic?"
        show-if="getValue('genres').includes('science')"
        skip-if="getValue('age') &lt; 10"></tangy-input>
    </template>
  </tangy-form-item>
  <tangy-form-item id="opinion" title="Opinion">
    <template>
      <tangy-input name="age" label="Age again"></tangy-input>
      <tangy-input name="favourite" label="Favourite book" disable-if="getValue('visited') === 'no'"></tangy-input>
      <tangy-input name="next_visit" label="Next visit" skip-if="getValue('visited') !== 'yes'"></tangy-input>
    </template>
  </tangy-form-item>
</tangy-form>`

// A reading check: a timed grid whose result gates the comprehension page,
// in the EGRA shape, plus a consent screen and an untimed grid.
const READING_CHECK = `<tangy-form id="reading_check" title="Reading check"
  on-change="if (numberOfItemsAttempted(inputs.passage) &gt;= 4) {
  sectionEnable('comprehension')
} else {
  sectionDisable('comprehension')
}
if (numberOfCorrectItems(inputs.letters) &lt; 1) sectionDisable('passage_page') else sectionEnable('passage_page')">
  <tangy-form-item id="start" title="Start">
    <template>
      <tangy-consent name="consent" prompt="Is the child happy to begin?"></tangy-consent>
      <tangy-untimed-grid name="letters" columns="4">
        <option value="1">m</option><option value="2">a</option>
        <option value="3">t</option><option value="4">s</option>
      </tangy-untimed-grid>
    </template>
  </tangy-form-item>
  <tangy-form-item id="passage_page" title="Passage">
    <template>
      <tangy-timed name="passage" label="Read the story" duration="60" auto-stop="3">
        <option value="1">The</option><option value="2">cat</option>
        <option value="3">sat</option><option value="4">on</option>
        <option value="5">the</option><option value="6">mat</option>
      </tangy-timed>
    </template>
  </tangy-form-item>
  <tangy-form-item id="comprehension" title="Questions">
    <template>
      <tangy-radio-buttons name="q1" label="Where did the cat sit?">
        <option value="1">On the mat</option>
        <option value="2">On the chair</option>
      </tangy-radio-buttons>
      <tangy-radio-buttons name="q2" label="What sat?"
        show-if="numberOfItemsAttempted(inputs.passage) &gt;= 2">
        <option value="1">A cat</option>
        <option value="2">A dog</option>
      </tangy-radio-buttons>
    </template>
  </tangy-form-item>
</tangy-form>`

// An invented XLSForm survey for the import direction: the cases the review
// found broken (a dashed calculate name, readonly=yes) next to ordinary ones.
const CLINIC_ROWS = {
  survey: [
    { __row: 2, type: 'begin_group', name: 'visit', label: { en: 'Visit', fr: 'Visite' } },
    { __row: 3, type: 'integer', name: 'weight-kg', label: { en: 'Weight (kg)', fr: 'Poids (kg)' }, required: 'yes', constraint: '. > 0 and . < 200' },
    { __row: 4, type: 'integer', name: 'height_cm', label: { en: 'Height (cm)', fr: 'Taille (cm)' } },
    { __row: 5, type: 'calculate', name: 'bmi-score', calculation: '${weight-kg} * 10000 div (${height_cm} * ${height_cm})' },
    { __row: 6, type: 'text', name: 'clinic_code', label: { en: 'Clinic', fr: 'Clinique' }, readonly: 'yes' },
    { __row: 7, type: 'select_one yn', name: 'fever', label: { en: 'Fever?', fr: 'Fièvre ?' }, appearance: 'horizontal' },
    { __row: 8, type: 'decimal', name: 'temperature', label: { en: 'Temperature', fr: 'Température' }, relevant: "${fever} = 'yes'" },
    { __row: 9, type: 'end_group' },
    { __row: 10, type: 'begin_group', name: 'follow_up', label: { en: 'Follow-up', fr: 'Suivi' }, relevant: '${temperature} > 38' },
    { __row: 11, type: 'date', name: 'return_date', label: { en: 'Return on', fr: 'Retour le' } },
    { __row: 12, type: 'end_group' }
  ],
  choices: {
    yn: [
      { name: 'yes', label: { en: 'Yes', fr: 'Oui' } },
      { name: 'no', label: { en: 'No', fr: 'Non' } }
    ]
  },
  settings: { form_id: 'clinic_visit', form_title: 'Clinic visit' }
}

module.exports = { LIBRARY_VISIT, READING_CHECK, CLINIC_ROWS }
