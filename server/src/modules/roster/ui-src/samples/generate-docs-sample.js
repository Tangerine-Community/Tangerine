/**
 * Writes the roster sample workbook used by the docs: two invented schools, Grade 3 taught in three
 * groups (Language, Mathematics, Science), the same rows as the tables in the roster guide.
 * Run: node server/src/modules/roster/ui-src/samples/generate-docs-sample.js [out.xlsx]
 */

const path = require('path')
const XLSX = require(path.join(__dirname, '..', 'editor', 'node_modules', 'xlsx'))

const schools = [
  { 'School Name': 'Hill View Primary', 'School Reg Number': 'SCH001', 'Region Code': 'R01', Region: 'North Region', 'District Code': 'D011', District: 'Lake District' },
  { 'School Name': 'River Side Primary', 'School Reg Number': 'SCH002', 'Region Code': 'R01', Region: 'North Region', 'District Code': 'D012', District: 'Hill District' }
]

const teachers = [
  { 'Emp No': 'T1001', 'Full Name': 'Ana Lopez', Sex: 'F', 'School Reg Number': 'SCH001', Phone: '0700000001', username: 'ana.lopez', password: 'change-me-1' },
  { 'Emp No': 'T1002', 'Full Name': 'Ben Okafor', Sex: 'M', 'School Reg Number': 'SCH001', Phone: '0700000002', username: 'ben.okafor', password: 'change-me-1' },
  { 'Emp No': 'T1003', 'Full Name': 'Chen Wei', Sex: 'F', 'School Reg Number': 'SCH001', Phone: '0700000003', username: 'chen.wei', password: 'change-me-1' },
  { 'Emp No': 'T1003', 'Full Name': 'Chen Wei', Sex: 'F', 'School Reg Number': 'SCH002', Phone: '0700000003', username: 'chen.wei', password: 'change-me-1' },
  { 'Emp No': 'T2001', 'Full Name': 'Dina Haddad', Sex: 'F', 'School Reg Number': 'SCH002', Phone: '0700000004', username: 'dina.haddad', password: 'change-me-1' }
]

const students = [
  ['Eva', 'Morris', 'F', 'S5001', 'A', 'SCH001'],
  ['Femi', 'Adeyemi', 'M', 'S5002', 'A', 'SCH001'],
  ['Grace', 'Kim', 'F', 'S5003', 'A', 'SCH001'],
  ['Hugo', 'Silva', 'M', 'S5004', 'B', 'SCH001'],
  ['Iris', 'Novak', 'F', 'S5005', 'B', 'SCH001'],
  ['Jon', 'Berg', 'M', 'S5006', 'A', 'SCH002'],
  ['Kira', 'Patel', 'F', 'S5007', 'A', 'SCH002']
].map(([first, surname, sex, id, stream, school], i) => ({
  'First Name': first,
  Surname: surname,
  Sex: sex,
  'Reg/SIS No': id,
  Grade: 'grade3',
  Stream: stream,
  'Date of Birth': `2018-0${1 + (i % 9)}-1${i % 9}`,
  'School Reg Number': school
}))

const assignments = [
  ['SCH001', 'T1001', 'A', 'grade3-language'],
  ['SCH001', 'T1001', 'B', 'grade3-language'],
  ['SCH001', 'T1002', 'A', 'grade3-math'],
  ['SCH001', 'T1002', 'B', 'grade3-math'],
  ['SCH001', 'T1003', 'A', 'grade3-science'],
  ['SCH001', 'T1003', 'B', 'grade3-science'],
  ['SCH002', 'T2001', 'A', '*']
].map(([school, teacher, stream, group]) => ({
  'School Reg Number': school, 'Emp No': teacher, Grade: 'grade3', Stream: stream, Group: group
}))

const book = XLSX.utils.book_new()
XLSX.utils.book_append_sheet(book, XLSX.utils.json_to_sheet(schools), '1SCHOOL')
XLSX.utils.book_append_sheet(book, XLSX.utils.json_to_sheet(teachers), '1Teachers')
XLSX.utils.book_append_sheet(book, XLSX.utils.json_to_sheet(students), '1Students')
XLSX.utils.book_append_sheet(book, XLSX.utils.json_to_sheet(assignments), '1Assignment')

const out = process.argv[2] ||
  path.join(__dirname, '..', '..', '..', '..', '..', '..', 'docs', 'editor', 'getting-started-editor', 'assets', 'roster-import-sample.xlsx')
XLSX.writeFile(book, out)
console.log(`Wrote ${out}`)
