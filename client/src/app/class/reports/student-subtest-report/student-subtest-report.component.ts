import { UserService } from 'src/app/shared/_services/user.service';
import {Component, OnInit} from '@angular/core';
import {ActivatedRoute} from '@angular/router';
import {TeachApiService} from '../../_services/teach-api.service';
import {ClassUtils} from '../../class-utils';
import {AppConfigService} from '../../../shared/_services/app-config.service';
import {StudentResult} from '../student-grouping-report/student-result';
import {TangyFormService} from '../../../tangy-forms/tangy-form.service';
import { TangyFormsInfoService } from 'src/app/tangy-forms/tangy-forms-info-service';
import { _TRANSLATE } from 'src/app/shared/translation-marker';
import { tNumber } from 'src/app/t-number.util';

export class SubtestReport {
  curriculumId: any;
  label: any;
  categories: any;
  totals: any;
  studentCategorizedResults: any;
  noCategories: any;
  usingPercentages = false;
  cssName: string;
}

@Component({
  standalone: false,
  selector: 'app-student-subtest-report',
  templateUrl: './student-subtest-report.component.html',
  styleUrls: ['./student-subtest-report.component.css']
})
export class StudentSubtestReportComponent implements OnInit {

  classUtils: ClassUtils;
  curriculumFormsList;
  students: any;
  studentCategorizedResults: any;
  categories: any;
  noCategories: any;
  usingPercentages: any;
  totals: any;
  curriculums: any;
  subtestReports: any;
  today:string
  selectedStudentId: string;

  constructor(
    private route: ActivatedRoute,
    private teach: TeachApiService,
    private userService: UserService,
    private appConfigService: AppConfigService,
    private tangyFormService: TangyFormService,
    private tangyFormsInfoService: TangyFormsInfoService
  ) { }

  tNumber(fragment) {
    return tNumber(fragment)
  }

  async ngOnInit() {
    const appConfig = await this.appConfigService.getAppConfig()
    this.today = this.tNumber(window['moment'](Date.now()).format(appConfig.dateFormat))
    const currentUser = this.userService.getCurrentUser();
    if (currentUser) {
      this.classUtils = new ClassUtils();
    }
    const classId = this.route.snapshot.paramMap.get('classId');
    // Top bar = the students of this class, via the reusable facade API.
    this.students = (await this.teach.getReportBarItems('students', 'current', { classId }))
      .sort((a, b) => a.label.localeCompare(b.label));
  }

  async onStudentSelect(event) {
    if (event.value && event.value !== 'none') {
      await this.getReport(event.value);
    }
  }

  async getReport(studentId) {
    const classId = this.route.snapshot.paramMap.get('classId');
    // The full per-subject categorised-results assembly now lives in the facade,
    // so a differently-styled subtest report can reuse the identical model.
    this.subtestReports = await this.teach.getSubtestReport(classId, studentId);
  }

  generateArray(obj) {
    const result =  Object.keys(obj).map((key) => ({key: key, value: obj[key]}));
    // console.log("result: " + JSON.stringify(result))
    return result;
  }

  isEmpty(obj) {
    const stringy = JSON.stringify(obj);
    if (Object.keys(obj).length === 0) {
      return true;
    } else {
      return false;
    }
  }

  async getMyStudents(classId: any) {
    const observations = [];
    try {
      // find which class is selected
      const studentResults = await this.teach.listStudents(classId);
      for (const result of studentResults) {
        const student = {};
        result.doc['items'][0].inputs.forEach(item => {
          // inputs = [...inputs, ...item.value]
          if (item.value !== '') {
            student[item.name] = item.value;
            // if (item.name === curriculumFormsList[i]['id'] + "_score") {
            //   score = item.value
            // }
          }
        });
        student['id'] = result.doc['_id'];
        observations.push(student);
      }
    } catch (error) {
      console.error(error);
    }
    return observations;
  }

  async getResultsByClass(selectedClass: any, curriculum, curriculumFormsList) {
    try {
      // find which class is selected
      return await this.teach.getResultsByClass(selectedClass, curriculum, curriculumFormsList, null);
    } catch (error) {
      console.error(error);
    }
  }

}
