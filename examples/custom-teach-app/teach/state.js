// Shared app state for the custom Teach app. One module, imported everywhere,
// so every page reads/writes the same selection + view state.
export const S = {
  mode: 'wizard',            // 'wizard' | 'view'
  step: 'grade',             // 'grade' | 'class' | 'subject'
  grades: [], classesInGrade: [], subjects: [],
  gradeId: '', gradeLabel: '',
  classId: '', classLabel: '',
  curriculumId: '', curriculumLabel: '',
  useAttendanceFeature: false,
  useBehaviorFeature: false,
  useScoresFeature: false,
  showAttendanceDashboard: false,   // any of the three → dashboard aggregates all
  editableAttendanceDate: true,
  attendanceDate: '',        // ISO YYYY-MM-DD; '' = today
  knownClassIds: null,       // snapshot before Add Class, to detect the new one
  activeTab: 'curriculum',   // 'curriculum' | 'attendance' | 'behavior' | 'scores' | 'dashboard' | 'reports'
  dialogStudent: null,       // eval modal target
  roster: null,              // cached roster { formList, students, thresholds }
  attendance: null,          // cached attendance model
  behavior: null,            // cached behavior model
  scores: null,              // cached scores model { list, units, register }
  dashboard: null,           // cached attendance-dashboard summary
  // Reports
  reportView: 'grouping',    // 'grouping' | 'task' | 'subtest'
  reportBand: null,          // percentile colour filter (null = All)
  reportShowFeedback: false, // grouping: show empty band feedback cards
  reportStudentId: '',       // subtest: selected student
  reportStudents: null,      // cached students bar for subtest
  reportGrouping: null,      // cached getGroupingReportAll model
  reportTask: null,          // cached getTaskReportAll model
  reportSubtest: null,       // cached getSubtestReport model (for reportSubtestFor)
  reportSubtestFor: ''       // studentId the cached subtest belongs to
};
