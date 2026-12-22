import { TangerineFormsService } from './../services/tangerine-forms.service';
import { Component, OnInit, ElementRef, ViewChild } from '@angular/core';
import { ActivatedRoute } from '@angular/router';
import { GroupsService } from '../services/groups.service';
import { HttpClient } from '@angular/common/http';
import { AppConfigService } from 'src/app/shared/_services/app-config.service';
import {Breadcrumb} from "../../shared/_components/breadcrumb/breadcrumb.component";
import {_TRANSLATE} from "../../shared/_services/translation-marker";
import * as XLSX from "xlsx";
import { inertFormHtml, formHooks } from "../print-form-inert";

@Component({
  standalone: false,
  selector: 'app-print-form-as-table',
  templateUrl: './print-form-as-table.component.html',
  styleUrls: ['./print-form-as-table.component.css']
})
export class PrintFormAsTableComponent implements OnInit {
  @ViewChild('container', {static: true}) container: ElementRef;
  groupDetails;
  groupLabel;
  meta;
  myForm;
  breadcrumbs:Array<Breadcrumb> = []
  title = _TRANSLATE("Form Metadata")
  isExporting: boolean;
  formsArray
  formMetadata
  onSubmit: string;
  onReSubmit: string;
  onChange: string;
  onOpen: string;
  sectionHooksArray
  formId
  
  constructor(private route: ActivatedRoute,
    private http: HttpClient,
    private tangerineFormsService:TangerineFormsService,
    private appConfigService: AppConfigService,
    private groupsService: GroupsService) { }

  async ngOnInit() {
    
    const groupId = this.route.snapshot.paramMap.get('groupId');
    this.groupDetails = await this.groupsService.getGroupInfo(groupId);
    this.groupLabel = this.groupDetails.label;
    this.formId = this.route.snapshot.paramMap.get('formId');
    this.breadcrumbs = [
      <Breadcrumb>{
        label: this.formId,
        url: this.formId
      }
    ]
    
    const forms = await this.tangerineFormsService.getFormsInfo(groupId);
    this.myForm = forms.find(e => e['id'] === this.formId);
    const formHtml = await this.http.get(`/editor/${groupId}/content/${this.myForm.id}/form.html`, { responseType: 'text' }).toPromise();
    const container = this.container.nativeElement;
    // Render an inert copy so the form's own logic never runs here; the hooks listed below are
    // read as text from the original markup.
    container.innerHTML = inertFormHtml(formHtml);
    const hooks = formHooks(formHtml);
    this.formMetadata = {
      groupLabel: this.groupDetails?.label,
      groupId: this.groupDetails?._id,
      title: this.myForm.title,
      id: this.myForm.id,
    }
    const tangyForm = container.querySelector('tangy-form')
    this.onSubmit = hooks.form.onSubmit
    this.onReSubmit = hooks.form.onReSubmit
    this.onChange = hooks.form.onChange
    this.onOpen = hooks.form.onOpen
    
    this.meta = tangyForm.getMeta()
    this.formsArray = []
    this.sectionHooksArray = hooks.sections
      this.meta.items.forEach(section => {
      const sectionId = section.id
        
      section.inputs.forEach(input => {
        let inputItem = {
          sectionId: sectionId,
          name: input.name,
          label: input.label,
          hintText: input.hintText,
          required: input.required,
          disabled: input.disabled,
          hidden: input.hidden,
          dataType: undefined,
          options: undefined,
          inputType: undefined
        }
        let inputType
        if (input.tagName==='TANGY-SELECT') {
          inputType = 'single'
        } else if (input.tagName==='TANGY-RADIO-BUTTONS') {
          inputType = 'single'
        } else if (input.tagName==='TANGY-CHECKBOX') {
          inputType = 'single'
        } else if (input.tagName==='TANGY-CHECKBOXES') {
          inputType = 'multiple'
        }
        inputItem.inputType = inputType
        inputItem.dataType = input.type
        let options = ''
        if (inputType && input.value.length>0) {
          input.value.forEach((option, index) => {
            const showComma = index+1===input.value.length?'':' ,'
            options += `${option.value} "${option.label}" ${showComma}`
          })
        }
        inputItem.options = options
        this.formsArray.push(inputItem)
      })
    })
  }

  isArray(obj : any ) {
    return Array.isArray(obj)
  }

  async export() {
    this.isExporting = true;
    const worksheet1 = XLSX.utils.json_to_sheet(this.formsArray);
    const worksheet2 = XLSX.utils.json_to_sheet(Object.entries(this.formMetadata));
    const hooks = []
    hooks.push({
      onSubmit: this.onSubmit,
      onReSubmit: this.onReSubmit,
      onChange: this.onChange,
      onOpen: this.onOpen,
    })
    const worksheet3 = XLSX.utils.json_to_sheet(hooks);
    const worksheet4 = XLSX.utils.json_to_sheet(this.sectionHooksArray);
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, worksheet1, 'form inputs');
    XLSX.utils.book_append_sheet(workbook, worksheet2, 'form metadata');
    XLSX.utils.book_append_sheet(workbook, worksheet3, 'form hooks');
    XLSX.utils.book_append_sheet(workbook, worksheet4, 'section hooks');
    const sanitizedFileName = this.formId.replace(/[&\/\\#,+()$~%'":*?<>^{}_ ]+/g, '_')
    const fileName = 'data_dictionary-' + sanitizedFileName + '.xlsx' 
    XLSX.writeFile(workbook, fileName);
    this.isExporting = false;
  }

}
