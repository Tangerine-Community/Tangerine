import { Component, OnInit } from '@angular/core';
import {_TRANSLATE} from "../../../shared/translation-marker";
import {Router, ActivatedRoute} from "@angular/router";
import { TangySnackbarService } from 'src/app/shared/_services/tangy-snackbar.service';
import { TeachApiService } from "../../_services/teach-api.service";

/**
 * Scores screen — migrated to consume ONLY the TeachApiService facade
 * (strict re-export): getScores/saveScores encapsulate the register lifecycle,
 * getContext supplies the current class/subject. No direct DashboardService.
 */
@Component({
  standalone: false,
  selector: 'app-attendance-scores',
  templateUrl: './attendance-scores.component.html',
  styleUrls: ['../../dashboard/dashboard.component.css', './attendance-scores.component.css']
})
export class AttendanceScoresComponent implements OnInit {

  scoreList: any[] = []
  register: any
  units: string[] = []
  activeUnitIndex = 0
  wizardActive = false
  // Optional grade filter carried in the query string (cross-grade view).
  selectedGradeId = ''

  constructor(
    private teach: TeachApiService,
    private router: Router,
    private route: ActivatedRoute,
    private tangySnackbarService: TangySnackbarService
  ) { }

  get filteredScoreList() {
    if (!this.scoreList) return [];
    if (!this.selectedGradeId) return this.scoreList;
    return this.scoreList.filter(student => {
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

  /** (Re)load the score list for the current class/subject context. */
  private async load(): Promise<void> {
    const ctx = await this.teach.getContext();
    if (!ctx.classId || !ctx.curriculumId) { return; }
    const s = await this.teach.getScores(ctx.classId, ctx.curriculumId);
    this.scoreList = s.list;
    this.units = s.units;
    this.register = s.register;
  }

  /** Reload when the class/subject is changed from the class-header. */
  async onSelectionChanged(): Promise<void> {
    await this.load();
  }

  async updateScore(student, unitIndex: string) {
    if (student['score_' + unitIndex] < 0 || student['score_' + unitIndex] > 100) {
      alert(_TRANSLATE('Score must be between 0 and 100'));
      student['score_' + unitIndex] = 0;
      return;
    }
    this.register.scoreList = this.scoreList;
    const result = await this.teach.saveScores(this.register);
    if (result) {
      this.tangySnackbarService.showText(_TRANSLATE('Saved'));
    } else {
      this.tangySnackbarService.showText(_TRANSLATE('Error saving. Please try again.'));
    }
  }

  /** View the student's registration record (read-only). */
  selectStudentName(column) {
    this.teach.openStudentRecord(column.classId, column.id);
  }
}
