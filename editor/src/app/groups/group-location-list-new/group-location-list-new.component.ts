import { Component, OnInit, Input } from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';
import { Breadcrumb } from './../../shared/_components/breadcrumb/breadcrumb.component';
import { GroupsService, LocationList } from '../services/groups.service';
import { _TRANSLATE } from 'src/app/shared/_services/translation-marker';
import { AppDialogService } from 'src/app/shared/_services/app-dialog.service';

@Component({
  standalone: false,
  selector: 'app-group-location-list-new',
  templateUrl: './group-location-list-new.component.html',
  styleUrls: ['./group-location-list-new.component.css']
})
export class GroupLocationListNewComponent implements OnInit {

  title = _TRANSLATE('New Location List')
  breadcrumbs:Array<Breadcrumb> = [
    <Breadcrumb>{
      label: _TRANSLATE('Location Lists'),
      url: `location-lists/new`
    }
  ]

  // Mat form field control type implied
  locationListTitle

  groupId:string
  generatedLocationId:string

  constructor(
    private groupsService: GroupsService,
    private route: ActivatedRoute,
    private router: Router,
    private appDialog: AppDialogService
  ) { }

  async ngOnInit() {
    this.route.params.subscribe(async params => {
      this.groupId = params['groupId'];
      this.generatedLocationId = params['locationListId'];
    });
  }

  async onSubmit() {
    if (!this.locationListTitle) {
      await this.appDialog.alert(_TRANSLATE('Please provide a title for this location list.'))
      return
    }
    
    const locationList = new LocationList(
      {
        id: this.generatedLocationId,
        name: this.locationListTitle,
        locationsLevels: [],
        locations: {},
        metadata: {}
      }
    )
    try { 
      await this.groupsService.createLocationList(this.groupId, locationList)
      this.router.navigate(['groups', this.groupId, 'configure', 'location-lists', this.generatedLocationId])
    } catch (err) {
      await this.appDialog.alert(_TRANSLATE('Failed to create new location list.'))
    }
  }
}
