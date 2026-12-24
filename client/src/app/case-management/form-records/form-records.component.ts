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
    return this.inPeriod.filter(r => r.pending).length;
  }
  get completeCount(): number {
    return this.inPeriod.filter(r => !r.pending).length;
  }

  // Records in the selected time window: the counts and the lists both read these.
  private get inPeriod(): any[] {
    const cutoff = Date.now() - this.rangeDays * 86400000;
    return this.records.filter(r => r.date && r.date >= cutoff);
  }

  // Records matching the active status segment and the selected time window.
  get filtered(): any[] {
    return this.inPeriod.filter(r => this.status === 'pending' ? r.pending : !r.pending);
  }

  // Filtered records grouped by place, "No location" at the end. Places that share a name also show the level above.
  get groups(): { location: string, records: any[] }[] {
    const byPlace = new Map<string, any[]>();
    this.filtered.forEach(r => {
      if (!byPlace.has(r.locationKey)) { byPlace.set(r.locationKey, []); }
      byPlace.get(r.locationKey).push(r);
    });
    const groups = Array.from(byPlace.values());
    const shared = (label: string) => groups.filter(records => records[0].locationLabel === label).length > 1;
    return groups
      .map(records => {
        const { locationKey, locationLabel, parentLabel } = records[0];
        const location = !locationKey ? this.NO_LOCATION
          : parentLabel && shared(locationLabel) ? `${locationLabel} (${parentLabel})` : locationLabel;
        return { location, records };
      })
      .sort((a, b) => Number(!a.records[0].locationKey) - Number(!b.records[0].locationKey) || a.location.localeCompare(b.location));
  }
}
