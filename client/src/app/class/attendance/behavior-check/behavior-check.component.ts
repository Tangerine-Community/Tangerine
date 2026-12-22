import { Component, OnInit } from '@angular/core';
import {Router, ActivatedRoute} from "@angular/router";
import { TeachApiService } from "../../_services/teach-api.service";

/**
 * Behavior screen; reads only through the TeachApiService facade.
 * Form navigation stays Router-based.
 */
@Component({
  standalone: false,
  selector: 'app-behavior-check',
  templateUrl: './behavior-check.component.html',
  styleUrls: ['./behavior-check.component.css']
})
export class BehaviorCheckComponent implements OnInit {

  studentBehaviorList: any[] = []
  register: any
  wizardActive = false;
  curriculumLabel = '';
  behaviorPrimaryThreshold: number
  behaviorSecondaryThreshold: number
  selectedGradeId = '';
  studentHistoryMap: { [studentId: string]: { statusList: string[], overallPercentage: number } } = {};

  constructor(
    private teach: TeachApiService,
    private router: Router,
    private route: ActivatedRoute,
  ) { }

  get filteredBehaviorList() {
    if (!this.studentBehaviorList) return [];
    if (!this.selectedGradeId) return this.studentBehaviorList;
    return this.studentBehaviorList.filter(student => {
      const studentGrade = student['grade'] || student['Grade'] || '';
      return studentGrade
        ? studentGrade.toString().toLowerCase().includes(this.selectedGradeId.toLowerCase())
        : true;
    });
  }

  async ngOnInit(): Promise<void> {
    this.route.queryParams.subscribe(params => {
      this.selectedGradeId = params['grade'] || '';
    });
    await this.load();
  }

  private async load(): Promise<void> {
    const ctx = await this.teach.getContext();
    if (!ctx.classId || !ctx.curriculumId) { return; }
    const b = await this.teach.getBehavior(ctx.classId, ctx.curriculumId);
    this.studentBehaviorList = b.list;
    this.register = b.register;
    this.studentHistoryMap = b.history || {};
    this.curriculumLabel = b.curriculumLabel;
    this.behaviorPrimaryThreshold = b.primaryThreshold;
    this.behaviorSecondaryThreshold = b.secondaryThreshold;
  }

  /** Reload when the class/subject is changed from the class-header. */
  async onSelectionChanged(): Promise<void> {
    await this.load();
  }

  /** View the student's registration record (read-only). */
  selectStudentName(column) {
    this.teach.openStudentRecord(column.classId, column.id);
  }

  /** Open the behavior form for a student who already has a score (view/edit). */
  selectStudentFormResults(column, formId, event) {
    event.currentTarget.checked = true;
    const responseId = column.behavior?.formResponseId;
    this.router.navigate(['class-form'], { queryParams:
        { formId: null, curriculum: formId, studentId: column.id, classId: column.classId,
          itemId: null, src: "./assets/form-internal-behaviour/form.html", title: "Behavior",
          responseId: responseId, returnUrl: 'behavior-check' }
    });
  }

  /** Open a new behavior form for a student without a score yet. */
  async selectStudentForm(column, formId) {
    this.router.navigate(['class-form'], { queryParams:
        { formId: null, curriculum: formId, curriculumLabel: this.curriculumLabel,
          reportDate: this.register?.reportDate, studentId: column.id, classId: column.classId,
          src: null, title: null, responseId: null, newForm: true, returnUrl: 'behavior-check' }
    });
  }
}
