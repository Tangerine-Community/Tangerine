import { Component, OnInit, Input, ViewChild, ElementRef, EventEmitter, Output } from '@angular/core';
import { GroupsService } from '../services/groups.service';
import { TangerineFormsService } from '../services/tangerine-forms.service';
import { escapeHtml } from '../../shared/html-escape';
import { _TRANSLATE } from '../../shared/_services/translation-marker';

@Component({
  standalone: false,
  selector: 'app-copy-form',
  templateUrl: './copy-form.component.html',
  styleUrls: ['./copy-form.component.css']
})
export class CopyFormComponent implements OnInit {

  @Input('formId') formId:string
  @Input('sourceGroupId') sourceGroupId:string
  @Output('done') done = new EventEmitter();
  @ViewChild('selectElement', {static: true}) selectElement: ElementRef
  groups:Array<any> = []
  error = ''


  constructor(
    private groupsService:GroupsService,
    private tangerineForms:TangerineFormsService
  ) { }

  async ngOnInit() {
    this.groups = <Array<any>>await this.groupsService.getAllGroups()
    this.selectElement.nativeElement.innerHTML = `
      ${this.groups.map(group => `
        <option value="${escapeHtml(group._id)}">${escapeHtml(group.label)}</option>
      `).join('')}
    `
  }

  async onSelect() {
    this.error = ''
    try {
      await this.tangerineForms.copyForm(this.formId, this.sourceGroupId, this.selectElement.nativeElement.value)
    } catch (error) {
      // Keep the dialog open: closing it would read as "copied".
      this.error = error && error.partial ? error.message : _TRANSLATE('Could not copy the form.')
      return
    }
    this.selectElement.nativeElement.value = ''
    this.done.emit()
  }

}
