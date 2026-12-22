import { UserService } from 'src/app/shared/_services/user.service';
import {Component, OnInit} from '@angular/core';
import {ActivatedRoute} from '@angular/router';
import {TeachApiService} from '../../_services/teach-api.service';
import {AppConfigService} from '../../../shared/_services/app-config.service';
import { tNumber } from 'src/app/t-number.util';

/**
 * Task report: all enabled subjects stacked, each with overview, per-subtask cards and
 * students grouped by percentile. Data model lives in the facade (getTaskReportAll).
 */
@Component({
  standalone: false,
  selector: 'app-task-report',
  templateUrl: './task-report.component.html',
  styleUrls: ['./task-report.component.css']
})
export class TaskReportComponent implements OnInit {

  classId: string;
  report: any;
  today = '';
  ready = false;
  // Colour filter: when set, only this percentile band's row is shown per subject.
  selectedBand: number | null = null;

  toggleBandFilter(percentile: number) {
    this.selectedBand = this.selectedBand === percentile ? null : percentile;
  }

  constructor(
    private route: ActivatedRoute,
    private teach: TeachApiService,
    private userService: UserService,
    private appConfigService: AppConfigService
  ) { }

  tNumber(fragment) {
    return tNumber(fragment);
  }

  async ngOnInit() {
    const appConfig = await this.appConfigService.getAppConfig();
    this.today = this.tNumber(window['moment'](Date.now()).format(appConfig.dateFormat));

    this.classId = this.route.snapshot.paramMap.get('classId');

    this.report = await this.teach.getTaskReportAll(this.classId);
    this.ready = true;
  }
}
