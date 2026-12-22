import { _TRANSLATE } from '../../shared/_services/translation-marker';
import {Component, EventEmitter, Inject, Input, OnInit, Output, ViewChild} from '@angular/core';
import { MAT_DIALOG_DATA, MatDialogRef } from "@angular/material/dialog";
import { MatTable } from "@angular/material/table";
import {FormMetadata} from "./form-metadata";
import {Feedback, FEEDBACK_ALL_PERCENTILES, FEEDBACK_ALL_FORM_ITEMS, FEEDBACK_TAGS} from "./feedback";
import {FeedbackService} from "./feedback.service";
import {ActivatedRoute} from "@angular/router";
import {HttpClient} from "@angular/common/http";
import { AppDialogService } from 'src/app/shared/_services/app-dialog.service';


/**
 * The two tag vocabularies as constants: a getter returning a fresh array on each access makes
 * the template's *ngFor re-render forever. Anything a template iterates must be reference-stable.
 */
const COACH_TAG_OPTIONS = [
  {id: 'praise', title: 'Praise'},
  {id: 'tip', title: 'Tip'},
  {id: 'other', title: 'Other'}
];

const TEACH_TAG_OPTIONS = [
  {id: 'activity', title: 'Activity'},
  {id: 'lesson', title: 'Lesson'},
  {id: 'other', title: 'Other'}
];

@Component({
  standalone: false,
  selector: 'feedback-editor',
  templateUrl: './feedback-editor.component.html',
  styleUrls: ['./feedback-editor.component.css']
})
export class FeedbackEditorComponent implements OnInit {

  showFeedbackForm = false;
  @Input() groupName:string
  @Input() formId:string
  // The group's `coachProperties` from app-config.json, or null for Teach; its presence means coach mode.
  @Input() coachProperties:any = null
  feedbackItems:Array<Feedback> = []
  feedback:Feedback
  percentile:number|string
  // True when the chosen subtask already has an ALL-ranges message, which rules out
  // adding band-specific ones.
  allInUse = false
  message:string = ""
  // Optional teacher-facing nudge, banded by this item's own percentile. See Feedback.nudge.
  nudge:string = ""
  customJSCode:string = ""
  // The trigger, when the item fires on the answers rather than on a score. See Feedback.condition.
  condition:string = ""
  // What this item is for. 'other' takes the author's own word in tagLabel — SEF's is
  // Kuandika (writing).
  tag:string = 'lesson'
  tagLabel:string = ""
  // Per-form coach settings: `rules` are history overrides past the quotas, `limits` cap messages per visit.
  rules:any = {}
  limits:any = {}
  settingsSaved = false
  settingsError = ''
  formItems:any
  formItem:string
  formItemName:string
  // Topics already used in this form's feedback file, offered as suggestions (the progression line groups by exact string).
  knownTopics:Array<string> = []
  // The id of the item being edited; empty when adding.
  editingId:string = ""
  displayedColumns: string[] = ['operations','formItemName','percentile', 'tag', 'example'];
  // The history rules a coach group can switch on.
  ruleOptions = [
    {id: 'regression', title: 'Always show when a topic was a praise last visit and is a tip now'},
    {id: 'unresolved', title: 'Always show when a topic was discussed last visit and is still a tip'},
    // Reserves one of the total slots; praise fills first, so tips would otherwise take none.
    {id: 'minTip', title: 'Always show at least 1 tip'},
    // Pushes a settled praise behind everything else; it still appears when nothing else matched.
    {id: 'settledPraise', title: 'Hold back a praise given on the last 2 visits, unless nothing else matched'}
  ];
  dataSource
  showFeedbackListing = true
  percentileOptions:any = []
  readonly ALL_FORM_ITEMS = FEEDBACK_ALL_FORM_ITEMS

  @ViewChild(MatTable, {static: true}) table: MatTable<any>;

  constructor(
    public feedbackService:FeedbackService,
    private route: ActivatedRoute,
    public data: FormMetadata,
    private http: HttpClient,
    private appDialog: AppDialogService) {}

  async ngOnInit() {
    this.feedback = this.getFeedback()
    let formHtml = await this.http.get(`/editor/${this.groupName}/content/${this.formId}/form.html`, {responseType: 'text'}).toPromise()
    this.formItems = await this.feedbackService.createFormItemsList(formHtml);
    // A message can be written once for the whole form instead of once per subtask, which is
    // what the same copy repeated across every subtask was standing in for.
    this.formItems = [{id: FEEDBACK_ALL_FORM_ITEMS, title: _TRANSLATE('The whole form (every subtask)')}].concat(this.formItems)
    this.percentileOptions = this.createPercentileOptions(null)
    const file = await this.feedbackService.getFile(this.groupName, this.formId)
    this.rules = file.rules
    this.limits = file.limits
    this.tag = this.defaultTag()
    await this.getFeedbackList();
  }

  /** Whether a history rule is switched on. Absent means off. */
  ruleEnabled(id:string) {
    return !!this.rules[id]
  }

  setRule(id:string, enabled:boolean) {
    this.rules = Object.assign({}, this.rules, {[id]: enabled})
    this.settingsSaved = false
  }

  /** A quota as a number or null; blank means no cap on this kind, not zero. */
  setLimit(key:string, value:any) {
    const parsed = parseInt(String(value), 10)
    const next = Object.assign({}, this.limits)
    if (isNaN(parsed)) { delete next[key] } else { next[key] = parsed }
    this.limits = next
    this.settingsSaved = false
  }

  /** Save the rules and caps, then fit the form's message boxes to the total; the total is required so form and setting cannot disagree. */
  async saveSettings() {
    this.settingsError = ''
    const total = this.limits && this.limits.total
    if (this.isCoach && !(Number.isInteger(total) && total >= 1)) {
      this.settingsError = _TRANSLATE('Enter how many messages in total, 1 or more.')
      return
    }
    await this.feedbackService.saveSettings(this.groupName, this.formId, this.rules, this.limits)
    this.settingsSaved = true
    if (!this.isCoach) { return }
    try {
      await this.feedbackService.fitSummarySlots(this.groupName, this.formId, total)
    } catch (e) {
      // The settings are saved; only the form write failed -- most often because another author
      // has the form open and the server's lock refused it.
      this.settingsError = _TRANSLATE('Settings saved, but the message boxes in the form could not be updated.')
        + ' ' + _TRANSLATE('If someone else has this form open, save again once they have closed it.')
    }
  }

  dynamicSortMultiple(...argu) {
    /*
     * save the arguments object as it will be overwritten
     * note that arguments object is an array-like object
     * consisting of the names of the properties to sort by
     */
    var props = argu;
    return function (obj1, obj2) {

      function dynamicSort(property) {
        var sortOrder = 1;
        if(property[0] === "-") {
          sortOrder = -1;
          property = property.substr(1);
        }
        return function (a,b) {
          var result = (a[property] < b[property]) ? -1 : (a[property] > b[property]) ? 1 : 0;
          return result * sortOrder;
        }
      }

      var i = 0, result = 0, numberOfProperties = props.length;
      /* try getting a different result from 0 (equal)
       * as long as we have extra properties to compare
       */
      while(result === 0 && i < numberOfProperties) {
        result = dynamicSort(props[i])(obj1, obj2);
        i++;
      }
      return result;
    }
  }

  private async getFeedbackList() {
    const items = await this.feedbackService.getItems(this.groupName, this.formId)
    let denormed = items.map(fb => {
      let formItem = this.formItems.find(item => item.id === fb['formItem'])
      // A feedback item can outlive the subtask it was written for (form edited, item
      // renamed), and items added before tagging carry no tag — neither should blank the
      // whole listing.
      fb.formItemName = formItem ? formItem.title : fb['formItem']
      fb.messageTruncated = String(fb.message || '').substring(0,30)

      let percentileOption = this.createPercentileOptions(null).find(item => item.id === String(fb['percentile']))
      if (percentileOption) {
        fb.percentileTitle = percentileOption.title
      }
      return fb
    });
    // ORDER_BY formItem, percentile
    this.feedbackItems = denormed.sort(this.dynamicSortMultiple("formItem", "percentile"));
    // Built here rather than in a getter: the template iterates it, and an array allocated per
    // call hands Angular a new collection identity on every change-detection pass — the hang the
    // tagOptions regression test pins.
    this.knownTopics = this.feedbackItems
      .map(fb => String(fb.formItem || '').trim())
      .filter((topic, index, all) => topic && all.indexOf(topic) === index)
      .sort()
    this.dataSource = this.feedbackItems
    this.showFeedbackListing = this.feedbackItems.length > 0
  }

  /** The kinds on offer: praise/tip/other for coach, activity/lesson/other for Teach; same `tag` field, fixed per mode. */
  get tagOptions() {
    return this.isCoach ? COACH_TAG_OPTIONS : TEACH_TAG_OPTIONS;
  }

  /** The kind a new item starts on: 'lesson' for Teach, the first configured kind for coach. */
  defaultTag() {
    return this.isCoach ? this.tagOptions[0].id : 'lesson';
  }

  /** True when this screen is authoring coach feedback rather than Teach feedback. */
  get isCoach() {
    return !!this.coachProperties;
  }

  /** Whether the item may be saved: a subtask is required, plus a band (Teach) or a band or condition (coach). */
  canSave() {
    if (!this.formItem) { return false }
    if (this.percentile !== null && this.percentile !== undefined && this.percentile !== '') { return true }
    return this.isCoach && !!String(this.condition || '').trim()
  }

  /** The kind, as shown in the listing: the author's own word when they gave one. */
  tagTitle(fb:Feedback) {
    if (!fb.tag) { return '' }
    if (fb.tag === 'other') { return fb.tagLabel || 'Other' }
    const option = this.tagOptions.find(o => o.id === fb.tag)
    return option ? option.title : fb.tag
  }

  onNoClick(): void {
    // this.dialogRef.close();
    this.showFeedbackForm = false
    this.showFeedbackListing = true
  }

  async showAddFeedbackForm() {
    await this.getFeedbackList()
    this.percentile = null
    this.message = ""
    this.nudge = ""
    this.customJSCode = ""
    this.condition = ""
    this.formItem = ""
    this.tag = this.defaultTag()
    this.tagLabel = ""
    this.editingId = ""
    this.feedback = this.getFeedback()

    this.showFeedbackForm = true
    this.showFeedbackListing = false
  }

  getFeedback() {
    // this.feedbackService.getFeedback().subscribe(feedback => this.feedback = feedback);
    return this.feedbackService.getFeedback()
  }

  save(): void {
    if (this.canSave()) {
      this.feedback.id = this.editingId || undefined
      this.feedback.percentile = this.percentile
      this.feedback.message = this.message
      this.feedback.nudge = this.nudge
      this.feedback.customJSCode = this.customJSCode
      this.feedback.condition = this.condition
      this.feedback.formItem = this.formItem
      this.feedback.tag = this.tag
      this.feedback.tagLabel = this.tag === 'other' ? this.tagLabel : ''
      this.feedbackService.update(this.groupName, this.formId, this.feedback)
        .then(async () => {
          await this.getFeedbackList()
          this.showFeedbackForm = false
          this.showFeedbackListing = true
        });
    } else {
      this.appDialog.alert(this.isCoach
        ? _TRANSLATE('Please select a Subtask, and either a Percentile or a condition.')
        : _TRANSLATE('Please select a Subtask and a Percentile.'))
    }
  }

  editFeedback(id:string) {
    this.feedbackService.edit(this.groupName, this.formId, id)
      .then(async (data) => {
        this.feedback = data
        this.editingId = data.id
        this.percentile = this.feedback.percentile
        this.message = this.feedback.message
        this.nudge = this.feedback.nudge || ''
        this.customJSCode = this.feedback.customJSCode
        this.condition = this.feedback.condition || ''
        this.formItem = this.feedback.formItem
        this.tag = this.feedback.tag || this.defaultTag()
        this.tagLabel = this.feedback.tagLabel || ''

        this.percentileOptions = this.createPercentileOptions(null)

        this.showFeedbackForm = true
        this.showFeedbackListing = false
      });
  }

  async deleteFeedback(id:string) {
    const confirmDeletion = await this.appDialog.confirm(_TRANSLATE('Delete this feedback?'));
    if (confirmDeletion) {
      this.feedbackService.delete(this.groupName, this.formId, id)
        .then(async () => {
          await this.getFeedbackList()
          if (this.table) { this.table.renderRows(); }
        });
    }
  }

  changeFormItem(value) {
    this.formItem = value
    // Coach topics hold several messages per band (conditions discriminate), so no band is capped.
    if (this.isCoach) {
      this.allInUse = false
      this.percentileOptions = this.createPercentileOptions(null)
      return
    }
    // Only items of the SAME kind compete for a band: an activity and a lesson can both
    // answer for one subtask, which is the point of tagging.
    let sameScope:Array<Feedback> = this.feedbackItems.filter(item =>
      item.formItem === value && (item.tag || 'lesson') === this.tag && item.id !== this.editingId)
    // One message for all ranges, or one per range — never both, or the app would have
    // to guess which the author meant.
    this.allInUse = sameScope.some(fb => String(fb.percentile) === FEEDBACK_ALL_PERCENTILES)
    if (this.allInUse) { this.percentileOptions = []; return }
    let percentagesUsed = sameScope.map(feedback => parseInt(String(feedback.percentile)))
    let percentiles = [0,1,2,3,4]
    let intersection = percentiles.filter(x => !percentagesUsed.includes(x));
    this.percentileOptions = this.createPercentileOptions(intersection).filter(function(e){return e});
    // ALL is only offerable while no band of this kind has its own message.
    if (!sameScope.length) this.percentileOptions.push(this.allPercentilesOption())
  }

  // Changing the kind changes which items compete for a band, so the band options are rebuilt.
  changeTag(value) {
    this.tag = value
    if (this.formItem) { this.changeFormItem(this.formItem) }
  }

  createPercentileOptions(optionsToDisplay:Array<number>) {
    let percentileOptions:Array<any> = [
      {"id":"0", "title": "0% - 19%"},
      {"id":"1", "title": "20% - 39%"},
      {"id":"2", "title": "40% - 59%"},
      {"id":"3", "title": "60% - 79%"},
      {"id":"4", "title": "80% - 100%"}
    ]

    if (optionsToDisplay) {
      let filtered:Array<any> = optionsToDisplay.map(percentile => {
        return percentileOptions.find(option => parseInt(option.id) === percentile)
      })
      return filtered
    } else {
      return percentileOptions.concat([this.allPercentilesOption()])
    }
  }

  // The ALL-ranges option. Offered only while a subtask has no band-specific feedback of the
  // same kind, because the two are alternatives: one message for the whole subtask, or one
  // per band.
  allPercentilesOption() {
    return {"id": FEEDBACK_ALL_PERCENTILES, "title": "All ranges (0% - 100%)"}
  }

}
