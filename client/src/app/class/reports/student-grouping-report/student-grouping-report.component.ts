import { UserService } from 'src/app/shared/_services/user.service';
import {Component, Inject, OnInit} from '@angular/core';
import {TeachApiService} from '../../_services/teach-api.service';
import {ActivatedRoute} from '@angular/router';
import {ClassGroupingReport} from './class-grouping-report';
import {Feedback} from '../../feedback';
import { tNumber } from 'src/app/t-number.util';
import {MAT_DIALOG_DATA, MatDialog, MatDialogRef} from "@angular/material/dialog";
import {AppConfigService} from '../../../shared/_services/app-config.service';

/**
 * Student Grouping report: subject overview, then one block per subtask with students banded by percentile.
 * Tapping a band card opens that band's feedback; the data model lives in the facade (getGroupingReportAll).
 */
@Component({
  standalone: false,
  selector: 'app-student-grouping-report',
  templateUrl: './student-grouping-report.component.html',
  styleUrls: ['./student-grouping-report.component.css']
})
export class StudentGroupingReportComponent implements OnInit {

  classId: string;
  report: any;
  today = '';
  ready = false;
  // Colour filter: when set, only this percentile band's row is shown per subtask.
  selectedBand: number | null = null;
  // Off by default: hide the empty band placeholder cards. Toggle on to reveal
  // them so a teacher can open generic (student-less) feedback for any band.
  showFeedbackCards = false;

  toggleBandFilter(percentile: number) {
    this.selectedBand = this.selectedBand === percentile ? null : percentile;
  }

  /** Filtering by a band hides subtasks with no students in it, unless "Show feedback cards" is on. */
  subtaskVisible(sub: any): boolean {
    if (this.selectedBand === null) { return true; }
    const band = (sub.bands || []).find((b: any) => b.percentile === this.selectedBand);
    if (!band) { return false; }
    return band.students.length > 0 || this.showFeedbackCards;
  }

  constructor(
    private route: ActivatedRoute,
    private teach: TeachApiService,
    private userService: UserService,
    private appConfigService: AppConfigService,
    public dialog: MatDialog
  ) { }

  tNumber(fragment) {
    return tNumber(fragment);
  }

  async ngOnInit() {
    const appConfig = await this.appConfigService.getAppConfig();
    this.today = this.tNumber(window['moment'](Date.now()).format(appConfig.dateFormat));

    this.classId = this.route.snapshot.paramMap.get('classId');

    this.report = await this.teach.getGroupingReportAll(this.classId);
    this.ready = true;
  }

  /** Open the feedback for a subject + subtask + percentile band (fullscreen).
   *  Works with or without a student — empty band cards pass an empty name/id so
   *  a teacher can still read the band-level feedback. */
  async openFeedback(curriculumId: string, itemId: string, percentile: number, name: string, studentId: string) {
    const feedback: Feedback = await this.teach.getFeedback(percentile, curriculumId, itemId);
    if (feedback) {
      feedback.percentileRange = this.teach.calculatePercentileRange(percentile);
    }
    const classGroupReport: any = { feedback };
    this.dialog.open(FeedbackDialog, {
      data: { classGroupReport, name, studentId },
      width: '92vw',
      maxWidth: '92vw',
      maxHeight: '85vh',
      autoFocus: false,
      panelClass: 'feedback-dialog-panel',
    });
  }
}

export interface DialogData {
  classGroupReport: ClassGroupingReport;
  name: string;
  studentId;
}

@Component({
  standalone: false,
  selector: 'feedback-dialog',
  templateUrl: 'feedback-dialog.html',
})
export class FeedbackDialog implements OnInit {
  constructor(
    public dialogRef: MatDialogRef<FeedbackDialog>,
    @Inject(MAT_DIALOG_DATA) public data: DialogData,
  ) {
  }
  async ngOnInit(){
    if(this.data.classGroupReport?.feedback?.customJSCode){
      eval(this.data.classGroupReport?.feedback?.customJSCode)
    }
  }
  tNumber(fragment) {
    return tNumber(fragment)
  }
  onNoClick(): void {
    this.dialogRef.close();
  }
}
