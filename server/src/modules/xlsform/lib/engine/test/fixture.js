const ExcelJS = require('exceljs')

// Builds a small but representative XLSForm in memory, so the reader tests do
// not depend on a binary fixture checked into git.
async function buildWorkbook () {
  const wb = new ExcelJS.Workbook()

  const survey = wb.addWorksheet('survey')
  survey.addRow(['type', 'name', 'label::English (en)', 'label::Kiswahili (sw)',
    'hint::English (en)', 'required', 'relevant', 'constraint', 'calculation', 'appearance'])
  survey.addRow(['begin_group', 'intro', 'Introduction', 'Utangulizi', '', '', '', '', '', 'field-list'])
  survey.addRow(['text', 'pupil_name', 'Pupil name', 'Jina la mwanafunzi', 'Full name', 'yes', '', '', '', ''])
  survey.addRow(['integer', 'age', 'Age', 'Umri', '', 'yes', '', '. >= 4 and . <= 20', '', ''])
  survey.addRow(['select_one sex', 'sex', 'Sex', 'Jinsia', '', 'yes', '', '', '', ''])
  survey.addRow(['select_multiple subjects', 'subjects', 'Subjects', 'Masomo', '', '', "${age} > 6", '', '', ''])
  survey.addRow(['note', 'thanks', 'Thank you', 'Asante', '', '', '', '', '', ''])
  survey.addRow(['calculate', 'age_next', '', '', '', '', '', '', '${age} + 1', ''])
  survey.addRow(['geoshape', 'plot', 'Plot outline', '', '', '', '', '', '', ''])
  // New rows go BELOW geoshape: the report tests assert its spreadsheet row.
  // Some tools write required as a boolean true; the published template writes 'TRUE'.
  survey.addRow(['text', 'guardian', 'Guardian', 'Mlezi', '', true, '', '', '', ''])
  survey.addRow(['text', 'village', 'Village', 'Kijiji', '', 'TRUE', '', '', '', ''])
  survey.addRow(['select_one yesno', 'consent', 'Do you agree?', '', '', '', '', '', '', ''])
  survey.addRow(['select_multiple words', 'reading_test', 'Read these words', '', '', '', '', '', '', 'literacy'])
  survey.addRow(['end_group', 'intro', '', '', '', '', '', '', '', ''])

  const choices = wb.addWorksheet('choices')
  choices.addRow(['list_name', 'name', 'label::English (en)', 'label::Kiswahili (sw)'])
  choices.addRow(['sex', 'f', 'Female', 'Mke'])
  choices.addRow(['sex', 'm', 'Male', 'Mume'])
  choices.addRow(['subjects', 'math', 'Mathematics', 'Hisabati'])
  choices.addRow(['subjects', 'read', 'Reading', 'Kusoma'])
  choices.addRow(['yesno', '0', 'No', 'Hapana'])
  choices.addRow(['yesno', '1', 'Yes', 'Ndiyo'])
  // A word-reading list: many short choices, which is what makes it a grid
  // candidate rather than a real multi-select question.
  // 24 words: over the 20-choice threshold that makes this a grid candidate.
  for (let i = 1; i <= 24; i++) choices.addRow(['words', 'w' + i, 'word' + i, ''])

  const settings = wb.addWorksheet('settings')
  settings.addRow(['form_title', 'form_id', 'version', 'default_language'])
  settings.addRow(['Baseline survey', 'baseline_survey', '2026090101', 'English (en)'])

  return wb.xlsx.writeBuffer()
}

module.exports = { buildWorkbook }
