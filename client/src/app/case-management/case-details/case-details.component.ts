import { AfterContentInit, OnInit, ElementRef, Component, ViewChild } from '@angular/core';
import { UserService } from '../../shared/_services/user.service';
import { ActivatedRoute } from '@angular/router';
import { HttpClient } from '@angular/common/http';

@Component({
  standalone: false,
  selector: 'app-case-details',
  templateUrl: './case-details.component.html',
  styleUrls: ['./case-details.component.css']
})
export class CaseDetailsComponent implements OnInit, AfterContentInit {
  locationId;
  // When opened from the bottom-nav Reports item we pass ?view=reports so only the
  // Reports tab is shown (no Observations tab).
  reportsOnly = false;
  constructor(
    private userService: UserService,
    private http: HttpClient,
    private route: ActivatedRoute) { }
  @ViewChild('reports_container', {static: true}) reportsContainer: ElementRef;

  ngOnInit() {
    this.route.queryParams.subscribe(params => {
      this.locationId = params['locationId'];
      this.reportsOnly = params['view'] === 'reports';
      this.setURL();
    });
  }

  async ngAfterContentInit() {
    try {
      const container = this.reportsContainer.nativeElement
      let formHtml =  await this.http.get('./assets/reports/form.html', {responseType: 'text'}).toPromise();
      container.innerHTML = formHtml
    } catch (e) {
      // Do nothing.
    }
  }

  async setURL() {
    const userDbName = await this.userService.getUserDatabase();
  }

}
