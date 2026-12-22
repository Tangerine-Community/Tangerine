import { Component, OnInit } from '@angular/core';
import { ActivatedRoute } from '@angular/router';
import { CaseManagementService } from '../_services/case-management.service';

@Component({
  standalone: false,
  selector: 'app-form-records',
  templateUrl: './form-records.component.html',
  styleUrls: ['./form-records.component.css']
})
export class FormRecordsComponent implements OnInit {
  loading = true;
  records: any[] = [];
  status: 'pending' | 'complete' = 'complete';
  rangeDays = 30;           // 30 | 60 | 90 — capped windows keep the rendered list bounded on tablets
  groupByLocation = false;
  readonly NO_LOCATION = 'No location';

  constructor(
    private caseManagementService: CaseManagementService,
    private route: ActivatedRoute
  ) { }

  async ngOnInit() {
    const status = this.route.snapshot.queryParamMap.get('status');
    if (status === 'pending' || status === 'complete') {
      this.status = status;
    }
    try {
      this.records = await this.caseManagementService.getFormRecords();
    } catch (error) {
      console.error(error);
      this.records = [];
    }
    this.loading = false;
  }

  get pendingCount(): number {
    return this.records.filter(r => r.pending).length;
  }
  get completeCount(): number {
    return this.records.filter(r => !r.pending).length;
  }

  // Records matching the active status segment and the selected time window.
  get filtered(): any[] {
    const cutoff = Date.now() - this.rangeDays * 86400000;
    return this.records
      .filter(r => this.status === 'pending' ? r.pending : !r.pending)
      .filter(r => r.date && r.date >= cutoff);
  }

  // Filtered records bucketed by location label, "No location" pushed to the end.
  get groups(): { location: string, records: any[] }[] {
    const byLocation: { [k: string]: any[] } = {};
    this.filtered.forEach(r => {
      const key = r.locationLabel || this.NO_LOCATION;
      (byLocation[key] = byLocation[key] || []).push(r);
    });
    return Object.keys(byLocation)
      .sort((a, b) => {
        if (a === this.NO_LOCATION) { return 1; }
        if (b === this.NO_LOCATION) { return -1; }
        return a.localeCompare(b);
      })
      .map(location => ({ location, records: byLocation[location] }));
  }
}
