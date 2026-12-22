import { TangerineFormsService } from './../services/tangerine-forms.service';
import { Component, OnInit, ElementRef, ViewChild} from '@angular/core';
import { ActivatedRoute } from '@angular/router';
import { GroupsService } from '../services/groups.service';
import { HttpClient } from '@angular/common/http';
import { markGridItems } from './stimuli-grids';
import { inertFormHtml } from '../print-form-inert';

@Component({
  standalone: false,
  selector: 'app-print-stimuli-screen',
  templateUrl: './print-stimuli-screen.component.html',
  styleUrls: ['./print-stimuli-screen.component.css']
})
export class PrintStimuliScreenComponent implements OnInit {
  @ViewChild('container', {static: true}) container: ElementRef;
  groupDetails;
  meta;
  constructor(private route: ActivatedRoute,
    private http: HttpClient,
    private tangerineFormsService: TangerineFormsService,
    private groupsService: GroupsService) { }

  async ngOnInit() {
    const groupId = this.route.snapshot.paramMap.get('groupId');
    const formId = this.route.snapshot.paramMap.get('formId');
    this.groupDetails = await this.groupsService.getGroupInfo(groupId);
    const forms = await this.tangerineFormsService.getFormsInfo(groupId);
    const myForm = forms.find(e => e['id'] === formId);
    const formHtml = await this.http.get(`/editor/${groupId}/content/${myForm.id}/form.html`, { responseType: 'text' }).toPromise();
    const container = this.container.nativeElement;
    container.innerHTML = `
    <div style="margin:15px; display:none;" print>${inertFormHtml(formHtml)}</div>
    `;
    this.meta = markGridItems((container.querySelector('tangy-form')).getMeta());
  }
}
