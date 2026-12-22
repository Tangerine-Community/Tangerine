/**
 * Generates the roster-import sample workbook (invented people). Seeded, no Math.random, so the
 * output is byte-identical. Adds an ASSIGNMENT sheet and drops the export's `Position` column.
 * Run: node content-sets/roster-import/samples/generate-sample.js
 */

const path = require('path')
const XLSX = require(path.join(__dirname, '..', 'editor', 'node_modules', 'xlsx'))

// ---------------------------------------------------------------------------------------------------------
// Deterministic pseudo-randomness. A 32-bit LCG is plenty for picking names out of a list.
// ---------------------------------------------------------------------------------------------------------
let seed = 20260806
function next () {
  seed = (seed * 1103515245 + 12345) & 0x7fffffff
  return seed / 0x7fffffff
}
function pick (list) { return list[Math.floor(next() * list.length)] }

// Invented people, three-part like the export (given, patronymic, family); usernames are never
// derived from "first.last", which would collide unrelated people.
const GIRLS = ['Amina', 'Fatma', 'Zainab', 'Halima', 'Mwanaidi', 'Asha', 'Rehema', 'Salma', 'Khadija',
  'Mariam', 'Zuhura', 'Bahati', 'Neema', 'Tatu', 'Maimuna', 'Siti', 'Raya', 'Mwajuma', 'Hidaya', 'Subira']
const BOYS = ['Juma', 'Hamisi', 'Salim', 'Rashid', 'Bakari', 'Omari', 'Yusuf', 'Ali', 'Hassan', 'Mohamed',
  'Abdalla', 'Said', 'Iddi', 'Shabani', 'Mussa', 'Haji', 'Kassim', 'Ramadhani', 'Suleiman', 'Tofiki']
const PATRONYMICS = ['Juma', 'Ali', 'Hamisi', 'Said', 'Salim', 'Omari', 'Bakari', 'Mohamed', 'Rashid',
  'Abdalla', 'Hassan', 'Yusuf', 'Kassim', 'Haji', 'Mussa']
const FAMILY = ['Suleiman', 'Mwinyi', 'Khamis', 'Makame', 'Simai', 'Vuai', 'Kombo', 'Faki', 'Mzee',
  'Nassor', 'Shauri', 'Jecha', 'Ameir', 'Chum', 'Bilali']

function personName (sex) {
  const given = sex === 'F' ? pick(GIRLS) : pick(BOYS)
  return `${given} ${pick(PATRONYMICS)} ${pick(FAMILY)}`
}

// Geography: Region > District > Shehia > School. Obviously invented; replace with your own list's codes.
const REGION = { code: 'R01', label: 'Sample Region' }
const DISTRICTS = [
  { code: 'D01', label: 'Sample District One' },
  { code: 'D02', label: 'Sample District Two' }
]
const SHEHIAS = [
  { code: 'S001', label: 'Sample Shehia One', district: DISTRICTS[0] },
  { code: 'S002', label: 'Sample Shehia Two', district: DISTRICTS[1] }
]

// Three deliberately asymmetrical schools. Streams per (school, grade) are open-ended (1 to 3
// here); nothing downstream may assume a fixed count, hence the student sheet's Stream column.
const SCHOOLS = [
  {
    code: '90010001',
    name: 'Sample Primary School One',
    shehia: SHEHIAS[0],
    streamsByGrade: { 'Standard II': ['A', 'B'], 'Standard III': ['A', 'B', 'C'] }
  },
  {
    code: '90010002',
    name: 'Sample Primary School Two',
    shehia: SHEHIAS[0],
    streamsByGrade: { 'Standard II': ['A'], 'Standard III': ['A', 'B'] }
  },
  {
    code: '90020003',
    name: 'Sample Primary School Three',
    shehia: SHEHIAS[1],
    streamsByGrade: { 'Standard II': ['A'] }
  }
]

const STUDENTS_PER_CLASS = 20
const SCHOOL_YEAR = 2026

function locationColumns (school) {
  return {
    reg_code: REGION.code,
    reg: REGION.label,
    dicode: school.shehia.district.code,
    dic: school.shehia.district.label,
    shekiaid: school.shehia.code,
    shekia: school.shehia.label
  }
}

// Ages 6-11, matching the identity form's age select. Written as a real date AND as a derived age: the
// export carried date of birth only, which left `age` -- a REQUIRED input -- empty on every record.
function birthDate (age) {
  const year = SCHOOL_YEAR - age
  const month = 1 + Math.floor(next() * 12)
  const day = 1 + Math.floor(next() * 28)
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
}

// A STRING, NOT A NUMBER. A phone number in a numeric cell loses its leading zero on the way out of a
// spreadsheet, and the identity form validates /^[0-9]{10}$/, so the value silently fails to match. The
// sample stores text so an implementer copying its format inherits the fix rather than the bug.
function phoneNumber () {
  let digits = ''
  for (let i = 0; i < 8; i++) digits += Math.floor(next() * 10)
  return `07${digits}`
}

// The SETS: one (school, grade, stream) covering the whole curriculum ladder for that grade.
// Built first; the student and assignment rows are both derived from it.
const sets = []
for (const school of SCHOOLS) {
  for (const [grade, streams] of Object.entries(school.streamsByGrade)) {
    for (const stream of streams) {
      sets.push({ school, grade, stream })
    }
  }
}

// A set can be shared by several teachers, so the assignment sheet is many-to-one (rows identical
// but for the employee number). Two sets here are shared on purpose.
const SHARED_SET_INDEXES = [0, 3]

const teachers = []
sets.forEach((set, i) => {
  const howMany = SHARED_SET_INDEXES.includes(i) ? 2 : 1
  for (let n = 0; n < howMany; n++) {
    const sex = teachers.length % 2 === 0 ? 'F' : 'M'
    teachers.push({
      empNo: String(700100 + teachers.length * 7),
      name: personName(sex),
      sex: sex === 'F' ? 'Female' : 'Male',
      set
    })
  }
})

const students = []
sets.forEach((set, setIndex) => {
  for (let i = 0; i < STUDENTS_PER_CLASS; i++) {
    const sex = next() < 0.5 ? 'F' : 'M'
    const age = set.grade === 'Standard II' ? 7 + Math.floor(next() * 2) : 8 + Math.floor(next() * 3)
    students.push({
      name: personName(sex),
      sex,
      sisNo: `${set.school.code}-${String(setIndex + 1).padStart(2, '0')}${String(i + 1).padStart(2, '0')}`,
      grade: set.grade,
      stream: set.stream,
      age,
      dob: birthDate(age),
      school: set.school,
      // Three children with no number on file. Contact detail is genuinely patchy, and an importer that has
      // never seen a blank cell is an importer nobody has tested against a real export.
      phone: students.length % 67 === 0 ? '' : phoneNumber()
    })
  }
})

// Sheets. The "1" prefix marks the sheets an import run should read (the real export's convention).
const schoolRows = SCHOOLS.map(school => Object.assign({
  'School Name': school.name,
  'School Reg Number': school.code
}, locationColumns(school)))

const studentRows = students.map((s, i) => Object.assign({
  'S/N': i + 1,
  'Full Name': s.name,
  Sex: s.sex,
  'Reg/SIS No': s.sisNo,
  Grade: s.grade,
  Stream: s.stream,
  'Date of Birth': s.dob,
  Age: s.age,
  'School Name': s.school.name,
  'School Reg Number': s.school.code,
  Phone: s.phone
}, locationColumns(s.school)))

const teacherRows = teachers.map((t, i) => Object.assign({
  'S/N': i + 1,
  'Emp No': t.empNo,
  'Full Name': t.name,
  Sex: t.sex,
  'School Name': t.set.school.name,
  'School Reg Number': t.set.school.code,
  Phone: phoneNumber()
}, locationColumns(t.set.school)))

// The join: which school, which teacher, which SET. No group column -- a set is the whole ladder, so there
// is nothing to choose. Grade and stream are NOT repeated onto the teacher sheet on purpose: a teacher who
// takes two sets would make any single grade on her identity record a lie.
const assignmentRows = teachers.map((t, i) => ({
  'S/N': i + 1,
  'School Reg Number': t.set.school.code,
  'Emp No': t.empNo,
  Grade: t.set.grade,
  Stream: t.set.stream
}))

const book = XLSX.utils.book_new()
XLSX.utils.book_append_sheet(book, XLSX.utils.json_to_sheet(schoolRows), '1SCHOOL')
XLSX.utils.book_append_sheet(book, XLSX.utils.json_to_sheet(studentRows), '1Students')
XLSX.utils.book_append_sheet(book, XLSX.utils.json_to_sheet(teacherRows), '1Teachers')
XLSX.utils.book_append_sheet(book, XLSX.utils.json_to_sheet(assignmentRows), '1Assignment')

// Output path is overridable because the default lands on a file people open in Excel, and Excel holds an
// exclusive lock -- the write then fails with EBUSY and the sample silently stays stale.
const out = process.argv[2] || path.join(__dirname, 'roster-import-sample.xlsx')
XLSX.writeFile(book, out)

console.log(`Wrote ${out}`)
console.log(`  1SCHOOL      ${schoolRows.length} schools`)
console.log(`  1Students    ${studentRows.length} students`)
console.log(`  1Teachers    ${teacherRows.length} teachers`)
console.log(`  1Assignment  ${assignmentRows.length} teacher-set rows over ${sets.length} sets`)
console.log(`  ${students.filter(s => s.phone === '').length} students with no phone on file (deliberate)`)
