import { Component, OnInit } from '@angular/core';
import {_TRANSLATE} from "../../../shared/translation-marker";
import {ActivatedRoute, Router} from '@angular/router';
import { TeachApiService } from "../../_services/teach-api.service";

/**
 * Attendance dashboard — migrated to consume ONLY the TeachApiService facade
 * (strict re-export): getAttendanceDashboard returns the fully-aggregated
 * per-student summary + thresholds; getContext supplies the class/subject.
 */
@Component({
  standalone: false,
  selector: 'app-attendance-dashboard',
  templateUrl: './attendance-dashboard.component.html',
  styleUrls: ['./attendance-dashboard.component.css']
})
export class AttendanceDashboardComponent implements OnInit {

  window: any = window
  wizardActive = false;
  ready = false;
  selectedClass: any = null;         // truthy (classId) once a class is chosen
  attendanceReport: any;             // { attendanceList }
  currArray: any[] = [];
  ignoreCurriculumsForTracking = false;
  classRegistrationParams = { curriculum: 'class-registration' };

  // Which of the three summary badges to render, per feature toggle.
  useAttendanceFeature = false;
  useBehaviorFeature = false;
  useScoresFeature = false;

  attendancePrimaryThreshold: number;
  attendanceSecondaryThreshold: number;
  scoringPrimaryThreshold: number;
  scoringSecondaryThreshold: number;
  behaviorPrimaryThreshold: number;
  behaviorSecondaryThreshold: number;
  cutoffRange: number;

  constructor(
    private teach: TeachApiService,
    private router: Router,
    private route: ActivatedRoute,
  ) { }

  async ngOnInit(): Promise<void> {
    this.route.queryParams.subscribe(async () => { await this.load(); });
  }

  private async load(): Promise<void> {
    const cfg = await this.teach.getTeachConfig();
    this.useAttendanceFeature = cfg.useAttendanceFeature;
    this.useBehaviorFeature = cfg.useBehaviorFeature;
    this.useScoresFeature = cfg.useScoresFeature;

    const ctx = await this.teach.getContext();
    if (!ctx.classId) { this.selectedClass = null; this.ready = true; return; }

    const m = await this.teach.getAttendanceDashboard(ctx.classId, ctx.curriculumId);
    this.selectedClass = ctx.classId;
    this.attendanceReport = { attendanceList: m.attendanceList };
    this.currArray = m.currArray;
    this.ignoreCurriculumsForTracking = m.ignoreCurriculumsForTracking;

    const t = m.thresholds;
    this.attendancePrimaryThreshold = t.attendancePrimary;
    this.attendanceSecondaryThreshold = t.attendanceSecondary;
    this.scoringPrimaryThreshold = t.scoringPrimary;
    this.scoringSecondaryThreshold = t.scoringSecondary;
    this.behaviorPrimaryThreshold = t.behaviorPrimary;
    this.behaviorSecondaryThreshold = t.behaviorSecondary;
    this.cutoffRange = t.cutoffRange;
    this.ready = true;
  }

  sendText(student, type) {
    if (this.window.isCordovaApp) {
      const phone = student.phone
      if (!phone) {
        alert(_TRANSLATE('This student does not have a phone number'))
        return
      }

      let messageList = [];
      const message = _TRANSLATE('Report for') + ' ' + student.student_name + ': '
      messageList.push(message)

      if (student.presentPercentage) {
        let attendanceMessage = _TRANSLATE('Attendance') + ':' + student.presentPercentage + '%'
        messageList.push(attendanceMessage)
      }

      let behaviorMessage = ""
      if (student.behaviorPercentage) {
        behaviorMessage = _TRANSLATE('Behaviour') + ':' + student.behaviorPercentage + '%'
        messageList.push(behaviorMessage)
      }

      if (!this.ignoreCurriculumsForTracking) {
        if (student.score) {
          let scoresMessage = _TRANSLATE('Score average') + ':' + student.score + '%'
          messageList.push(scoresMessage)
        }
      } else {
        if (student.scores) {
          let scoresMessage = _TRANSLATE('Subject scores') + ':';
          messageList.push(scoresMessage)
          Object.entries(student.scores).forEach((scoreArr, _) => {
            const label = scoreArr[0];
            const score = scoreArr[1];
            const curriculum = this.currArray.find(c => c.labelSafe == label)
            if (curriculum && curriculum.label) {
              messageList.push(curriculum.label + ": " + score + "%")
            }
          })
        }
      }

      const fullMessage = messageList.join("\n")

      const onSuccess = (result) => {
        console.log("Shared to app: " + result);
      };
      const onError = (msg) => {
        console.log("Sharing failed with message: " + msg)
        alert( _TRANSLATE('Something went wrong, please try again.'));
      };

      let options = {
        message: fullMessage,
        subject: _TRANSLATE('Student Report'),
        phone: phone
      };

      if (type == 'sms') {
        this.window.plugins.socialsharing.shareViaSMS(options, phone, onSuccess, onError)
      } else if (type == 'whatsapp') {
        this.window.plugins.socialsharing.shareViaWhatsAppToPhone(phone, fullMessage, null, null, onSuccess, onError)
      } else {
        this.window.plugins.socialsharing.shareWithOptions(options, onSuccess, onError);
      }

    } else {
      alert(_TRANSLATE('This feature is only available on a mobile device.'))
    }
  }

  /** View the student's registration record (read-only). */
  selectStudentName(column) {
    this.teach.openStudentRecord(column.classId, column.id);
  }
}
