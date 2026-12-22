import { Router, ActivatedRoute } from '@angular/router';
import { AppConfigService } from 'src/app/shared/_services/app-config.service';
import { generateFlatResponse } from './tangy-form-response-flatten';
import { TangerineFormsService } from './../services/tangerine-forms.service';
import { Component, OnInit, Input,ViewChild, ElementRef } from '@angular/core';
import { GroupsService } from '../services/groups.service';
import { HttpClient } from '@angular/common/http';
import moment from 'moment'
import { t } from 'tangy-form/util/t.js'
import { Subject } from 'rxjs';
import { debounceTime } from 'rxjs/operators';
import { _TRANSLATE } from 'src/app/shared/translation-marker';
import { AppDialogService } from 'src/app/shared/_services/app-dialog.service';

@Component({
  standalone: false,
  selector: 'app-responses',
  templateUrl: './responses.component.html',
  styleUrls: ['./responses.component.css']
})
export class ResponsesComponent implements OnInit {

  @Input() groupId = '';
  @Input() filterBy:string = '*'
  @Input() excludeForms:Array<string> = []
  @Input() excludeColumns:Array<string> = []
  @Input() hideFilterBy = false
  @Input() hideActionBar = false
  @Input() showArchiveButton = false
  // Improved SP1 (feat/sp1-two-way-sync) — opt-in for the Device Users listing: adds a read-only
  // "Sync Scope" summary column + a quick "Sync scope" row action. Inert (default off) everywhere
  // else this generic list is reused (uploads, cases, …).
  @Input() showSyncScope = false
  @ViewChild('searchBar', {static: true}) searchBar: ElementRef
  @ViewChild('searchResults', {static: true}) searchResults: ElementRef
  onSearch$ = new Subject()

  ready = false

  moment;
  responses;
  skip = 0;
  limit = 30;
  forms = [];
  locationLists
  searchString
  initialResults = []

  constructor(
    private groupsService: GroupsService,
    private tangerineFormsService:TangerineFormsService,
    private appConfigService:AppConfigService,
    private route:ActivatedRoute,
    private http: HttpClient,
    private router:Router,
    private appDialog: AppDialogService
  ) {
    this.moment = moment
  }

  async ngOnInit() {
    this.forms = (await this.tangerineFormsService.getFormsInfo(this.groupId))
      .filter(formInfo => !this.excludeForms.includes(formInfo.id) )
    await this.getResponses()
    this.ready = true;
    this.onSearch$
      .pipe(debounceTime(300))
      .subscribe((searchString:string) => {
        this.responses.length <= 0 ? this.searchResults.nativeElement.innerHTML = 'Searching...' : null
        this.onSearch(searchString)
      });
    this
      .searchBar
      .nativeElement
      .addEventListener('keyup', async event => {
        const searchString = event.target.value.trim()
        if (searchString.length > 2) {
          if (this.searchString === searchString) return;
          this.searchResults.nativeElement.innerHTML = 'Searching...'
          this.skip = 0
          this.limit = 30
          this.onSearch$.next(event.target.value)
        } if(searchString.length <= 2 && searchString.length !==0 ) {
          this.searchResults.nativeElement.innerHTML = `
            <span style="padding: 25px">
              ${t('Enter more than two characters...')}
            </span>
          `
        } if(searchString.length===0){
          this.searchResults.nativeElement.innerHTML = ''
          this.searchString = ''
          this.skip = 0
          this.limit = 30
          await this.getResponses()
        }
      })
  }

  async getResponses() {
    this.locationLists = await this.groupsService.getLocationLists(this.groupId);
    let responses = []
    if (this.filterBy === '*') {
      responses = <Array<any>>await this.http.get(`/group-responses/responses/${this.groupId}?limit=${this.limit}&skip=${this.skip}`).toPromise()
    } else {
      responses = <Array<any>>await this.http.get(`/group-responses/byFormId/${this.groupId}/${encodeURIComponent(this.filterBy)}?limit=${this.limit}&skip=${this.skip}`).toPromise()
    }
    const flatResponses = []
    for (let response of responses) {
      const flatResponse = await generateFlatResponse(response, this.locationLists, false)
      this.excludeColumns.forEach(column => delete flatResponse[column])
      if (this.showSyncScope) { flatResponse['Sync Scope'] = this.syncScopeSummaryFor(response) }
      flatResponses.push(flatResponse)
    }
    this.responses = flatResponses
    this.initialResults = flatResponses
  }

  /**
   * One-line sync-scope summary for a user-profile response (from `syncScope` / `syncCreatedByMe`),
   * shown in the Device Users listing. Scope only, not trust.
   */
  syncScopeSummaryFor(response:any):string {
    const scope = Array.isArray(response && response.syncScope) ? response.syncScope : []
    const createdByMe = !(response && response.syncCreatedByMe === false)
    if (scope.length === 0) {
      return createdByMe ? _TRANSLATE('Upload-only · +own records') : _TRANSLATE('Upload-only')
    }
    const hasDown = scope.some(e => e && (e.direction === 'down' || e.direction === 'both'))
    const hasUp = scope.some(e => e && (e.direction === 'up' || e.direction === 'both'))
    const dir = hasDown && hasUp ? _TRANSLATE('two-way') : hasDown ? _TRANSLATE('download-only') : _TRANSLATE('upload-only')
    const loc = scope.length === 1 ? _TRANSLATE('1 location') : `${scope.length} ${_TRANSLATE('locations')}`
    return createdByMe ? `${loc} · ${dir} · ${_TRANSLATE('+own records')}` : `${loc} · ${dir}`
  }

  async onSearch(searchString) {
    this.searchString = searchString
    this.responses = []
    if (searchString === '') {
      this.searchResults.nativeElement.innerHTML = ''
      this.responses = this.initialResults
      return 
    }
    const responses = <Array<any>>await this.http.get(`/group-responses/responses/${this.groupId}?limit=${this.limit}&skip=${this.skip}&id=${encodeURIComponent(searchString)}`).toPromise()
    const flatResponses = []
    for (let response of responses) {
      const flatResponse = await generateFlatResponse(response, this.locationLists, false)
      this.excludeColumns.forEach(column => delete flatResponse[column])
      if (this.showSyncScope) { flatResponse['Sync Scope'] = this.syncScopeSummaryFor(response) }
      flatResponses.push(flatResponse)
    }
    this.responses = flatResponses
    this.responses.length > 0 ? this.searchResults.nativeElement.innerHTML = '': this.searchResults.nativeElement.innerHTML = 'No results matching the criteria.'
  }

  async filterByForm(event) {
    this.filterBy = event.target['value'];
    this.skip = 0;
    this.getResponses();
  }
  async archiveResponse(id) {
   try {
    if(await this.appDialog.confirm(_TRANSLATE('Are you sure you want to archive this form response?'))) {
      const result = await this.http.patch(`/group-responses/patch/${this.groupId}/${id}`,{archive:true, archived:true}).toPromise()
      if(result){
        await this.appDialog.alert(_TRANSLATE('Archived successfully.'))
        this.getResponses()
      }else{
        await this.appDialog.alert(_TRANSLATE('Archival was unsuccessful. Please try again.'))
      }
    }
   } catch (error) {
    await this.appDialog.alert(_TRANSLATE('Archival was unsuccessful. Please try again.'))
    console.log(error)
   }
  }
  nextPage() {
    this.skip = this.skip + this.limit
    if(this.searchString){
      this.onSearch(this.searchString)
    } else{
      this.getResponses();
    }
  }

  previousPage() {
    this.skip = this.skip - this.limit
    if(this.searchString){
      this.onSearch(this.searchString)
    } else{
    this.getResponses();
    }
  }

  onRowEdit(row) {
    this.router.navigate([row._id ? row._id : row.id], {relativeTo: this.route})
  }
  onRowArchive(row) {
    this.archiveResponse(row._id ? row._id : row.id)
  }
  onRowClick(row){
    this.router.navigate([row._id ? row._id : row.id], {relativeTo: this.route})
  }
  // Improved SP1 — quick jump to the user's sync-scope screen (child route of Device Users).
  onRowSyncScope(row){
    this.router.navigate([row._id ? row._id : row.id, 'sync-scope'], {relativeTo: this.route})
  }
}
