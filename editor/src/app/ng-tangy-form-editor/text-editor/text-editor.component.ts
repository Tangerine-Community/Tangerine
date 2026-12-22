import { Component, Input, OnInit } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { getTabId } from '../../shared/_services/editor-presence.service';
import { fileVersionOf, isStaleSave } from '../../shared/file-version';

/**
 * Attributes on tangy-* widgets that are never display text (variable name, validation and
 * visibility rules, time limits, structural/media config); excluded from the generic attribute pass.
 */
const EXCLUDED_ATTRS = new Set([
  'name', 'id', 'class', 'style', 'type', 'disabled', 'required', 'hidden', 'tabindex',
  'role', 'aria-disabled', 'href', 'src', 'target', 'onclick', 'lang', 'dir', 'value',
  'on-open', 'on-change', 'on-submit', 'on-resubmit',
  'valid-if', 'warn-if', 'show-if', 'skip-if', 'tangy-if', 'allowed-pattern',
  'time-limit', 'duration', 'min-duration', 'warning-time', 'auto-stop', 'auto-stop-mode', 'go-next-on-time-limit',
  'min', 'max', 'max-size-in-kb', 'width', 'height', 'video-width', 'video-height',
  'option-font-size', 'elevation', 'transition-delay',
  'columns', 'row-markers', 'question-number', 'capture-item-at', 'cycle-sequences',
  'exit-clicks', 'fullscreen-nav-align', 'show-levels', 'show-labels', 'show-meta-data',
  'scoring-fields', 'scoring-section', 'custom-scoring-logic', 'category',
  'location-src', 'sound', 'image', 'open-sound', 'input-sound', 'transition-sound',
  'codec', 'front-camera', 'record-audio', 'play-on-open', 'controls', 'autoplay', 'loop', 'animated',
  'keys', 'disable-after-selection', 'go-next-on-selection', 'incorrect-threshold',
  'basepath', 'pathtotranslationdefinitions', 'prompt-for', 'amh', 'en', 'wf', 'orientation'
]);

// Widgets whose <option> children are a long word list, edited as one space-separated textarea;
// split back into options on whitespace at save.
const GRID_TAGS = ['tangy-timed', 'tangy-untimed-grid'];

// Tags that are structural, not an editable question/widget in their own right —
// skipped when scanning for widgets to group (tangy-box is handled separately above).
const NON_WIDGET_TAGS = ['tangy-box', 'tangy-form', 'tangy-form-item'];

interface TextField {
  // Read-only descriptor shown above the editable box (e.g. 'label', 'hint-text', 'option').
  descriptor: string;
  // For 'option' fields, the option's value attribute. Blank for other kinds (the
  // question's own variable is already shown once on the enclosing card's header).
  variable: string;
  // 'attr' -> an attribute value, 'option' -> a single <option>'s text, 'html' -> tangy-box
  // inner content, 'group' -> a grid widget's option list (space-joined).
  kind: 'attr' | 'option' | 'html' | 'group';
  // textarea vs single-line input. Only 'html' and 'group' use a textarea.
  multiline: boolean;
  value: string;
  // Live reference(s) back into the parsed form so we can write the edit back on save.
  node?: Element;
  nodes?: Element[];
  attr?: string;
}

// One card per question/widget: type + variable header, with its label/hint/option fields beneath.
interface QuestionGroup {
  descriptor: string;
  variable: string;
  fields: TextField[];
}

interface TextSection {
  id: string;
  title: string;
  itemEl: Element;
  groups: QuestionGroup[];
}

@Component({
  standalone: false,
  selector: 'form-text-editor',
  templateUrl: './text-editor.component.html',
  styleUrls: ['./text-editor.component.css']
})
export class TextEditorComponent implements OnInit {

  @Input() groupName: string;
  @Input() formId: string;
  // Set by the parent editor from the first-opener lock: false when another author holds
  // this form, in which case saving is blocked (the parent shows the lock banner).
  @Input() canSave = true;

  ready = false;
  saving = false;
  statusMessage = '';
  // True once the user edits any field but before those edits are saved. Guards the
  // on-activate reload so switching tabs and back doesn't silently discard unsaved work.
  dirty = false;

  // Parsed form, kept live so edits can be written back and re-serialized.
  private root: HTMLTemplateElement;
  private formEl: Element;
  private originalFormTitle = '';
  // Version of form.html at the last load; sent as baseVersion so a stale save is refused.
  private formVersion: number | null = null;

  formTitle = '';
  sections: TextSection[] = [];

  // Whole-value find & replace across all fields (see replaceAll).
  searchText = '';
  replaceText = '';
  replaceStatus = '';

  constructor(private http: HttpClient) {}

  async ngOnInit() {
    await this.load();
    this.ready = true;
  }

  // (Re)fetch the form from disk and rebuild the editable view. Called on init and
  // again after a save, so the on-screen fields reflect exactly what was written to
  // disk without the user having to reload the whole page.
  private async load() {
    const response = await this.http
      .get(`/editor/${this.groupName}/content/${this.formId}/form.html`, { responseType: 'text', observe: 'response' })
      .toPromise();
    this.formVersion = fileVersionOf(response.headers);
    this.build(response.body);
  }

  private build(formHtml: string) {
    this.root = document.createElement('template');
    this.root.innerHTML = formHtml;
    const content = this.root.content;

    this.formEl = content.querySelector('tangy-form');
    this.formTitle = this.formEl ? (this.formEl.getAttribute('title') || '') : '';
    this.originalFormTitle = this.formTitle;

    const items = Array.from(content.querySelectorAll('tangy-form-item'));
    this.sections = items.map(itemEl => {
      const scope = this.getItemScope(itemEl);
      return {
        id: itemEl.getAttribute('id') || '',
        title: itemEl.getAttribute('title') || '',
        itemEl,
        groups: this.collectGroups(scope)
      };
    });
    // Fresh from disk — no unsaved edits.
    this.dirty = false;
  }

  // Called by the parent when the user switches into the Text Editor tab. Reload from
  // disk so edits saved in the Form Editor tab are reflected here — but only if there
  // are no unsaved edits in this tab, so we never clobber in-progress work.
  async onActivate() {
    if (this.saving || this.dirty) return;
    try {
      await this.load();
    } catch (e) {
      console.log(e);
    }
  }

  // Any keystroke in a field marks the view dirty (see onActivate guard). Bound once on
  // the root container so it catches every input/textarea without per-field wiring.
  markDirty() {
    this.dirty = true;
  }

  // Widgets live inside the item's <template>; fall back to the item itself for older forms.
  private getItemScope(itemEl: Element): ParentNode {
    const tpl = itemEl.querySelector('template') as HTMLTemplateElement | null;
    return tpl ? tpl.content : itemEl;
  }

  private collectGroups(scope: ParentNode): QuestionGroup[] {
    const groups: QuestionGroup[] = [];
    // Options already claimed by a tangy-box (verbatim) or a widget's own option pass,
    // so an option is never listed twice under two different cards.
    const claimedOptions = new Set<Element>();

    // tangy-box holds free rich text (paragraphs, tables, even nested widgets). It gets
    // its own card, its inner content shown verbatim as one editable textarea, and is
    // NOT descended into, so nothing inside it is also picked up as a separate widget.
    Array.from(scope.querySelectorAll('tangy-box')).forEach(box => {
      const html = box.innerHTML;
      if (!this.isMeaningful(box.textContent) && !/<t(able|angy)/i.test(html)) return;
      box.querySelectorAll('option').forEach(opt => claimedOptions.add(opt));
      groups.push({
        descriptor: 'tangy-box',
        variable: box.getAttribute('name') || '—',
        fields: [{
          descriptor: 'content',
          variable: '',
          kind: 'html',
          multiline: true,
          value: html.trim(),
          node: box
        }]
      });
    });

    // Every other tangy-* widget gets its own card (type + variable header, text fields beneath).
    const widgets = Array.from(scope.querySelectorAll('*')).filter(el => {
      const tag = el.tagName.toLowerCase();
      if (!tag.startsWith('tangy-') || NON_WIDGET_TAGS.includes(tag)) return false;
      return !el.closest('tangy-box');
    });

    widgets.forEach(widget => {
      const tag = widget.tagName.toLowerCase();
      const fields: TextField[] = [];

      Array.from(widget.attributes).forEach(attr => {
        const attrName = attr.name.toLowerCase();
        if (EXCLUDED_ATTRS.has(attrName)) return;
        const val = attr.value || '';
        if (val.trim() === '') return;
        fields.push({
          descriptor: attrName,
          variable: '',
          kind: 'attr',
          multiline: false,
          value: val,
          node: widget,
          attr: attr.name
        });
      });

      const options = Array.from(widget.querySelectorAll('option')).filter(opt => !claimedOptions.has(opt));
      if (options.length > 0) {
        if (GRID_TAGS.includes(tag)) {
          options.forEach(opt => claimedOptions.add(opt));
          fields.push({
            descriptor: 'options (paste as space-separated text)',
            variable: '',
            kind: 'group',
            multiline: true,
            value: options.map(opt => (opt.textContent || '').trim()).join(' '),
            nodes: options
          });
        } else {
          options.forEach(opt => {
            claimedOptions.add(opt);
            fields.push({
              descriptor: 'option',
              variable: opt.getAttribute('value') || '',
              kind: 'option',
              multiline: false,
              value: (opt.textContent || '').trim(),
              node: opt
            });
          });
        }
      }

      groups.push({
        descriptor: tag,
        variable: widget.getAttribute('name') || '—',
        fields
      });
    });

    return groups;
  }

  // Grid/passage fields are edited as one space-separated paragraph, not a list of
  // lines, so a pasted line break is normalized to a space rather than kept literal.
  onGroupInput(field: TextField, value: string) {
    field.value = value.replace(/[\r\n]+/g, ' ');
  }

  private isMeaningful(text: string | null): boolean {
    if (!text) return false;
    return text.replace(/ /g, '').trim() !== '';
  }

  async save() {
    // Respect the first-opener lock — another author has priority on this form. Don't
    // disable the button; just tell them to wait until the other author saves and exits.
    if (!this.canSave) {
      this.statusMessage = 'This form is already open in another session (another user, or you in another tab/window). Save from that session and close it before saving here.';
      return;
    }
    this.saving = true;
    this.statusMessage = '';

    // Write every edited value back into the live DOM.
    if (this.formEl) {
      this.formEl.setAttribute('title', this.formTitle);
    }
    for (const section of this.sections) {
      section.itemEl.setAttribute('title', section.title);
      for (const group of section.groups) {
        for (const field of group.fields) {
          if (field.kind === 'html' && field.node) {
            field.node.innerHTML = field.value;
          } else if (field.kind === 'option' && field.node) {
            field.node.textContent = field.value;
          } else if (field.kind === 'group' && field.nodes) {
            // Map whitespace-split words back to options by position; extra words are ignored.
            const words = field.value.split(/\s+/).filter(w => w.length > 0);
            field.nodes.forEach((node, i) => {
              node.textContent = words[i] !== undefined ? words[i] : (node.textContent || '').trim();
            });
          } else if (field.attr && field.node) {
            field.node.setAttribute(field.attr, field.value);
          }
        }
      }
    }

    // Serialize the form back to HTML. Trim form-level handler whitespace so blank
    // lines don't accumulate in on-open/on-change/on-submit/on-resubmit (same fix as
    // the main Form Editor's save path).
    const formHtml = (this.root.innerHTML || '').replace(
      /(\son-(?:open|change|submit|resubmit)=")([\s\S]*?)(")/g,
      (_m, pre, value, post) => pre + value.trim() + post
    );

    const files: Array<any> = [{
      groupId: this.groupName,
      tabId: getTabId(),
      filePath: `./${this.formId}/form.html`,
      fileContents: formHtml,
      baseVersion: this.formVersion
    }];

    let errorDetected = false;
    // Keep forms.json title in sync if the form title changed.
    if (this.formTitle !== this.originalFormTitle) {
      try {
        const formsJson = await this.http
          .get<Array<any>>(`/editor/${this.groupName}/content/forms.json`)
          .toPromise();
        const updated = formsJson.map(info =>
          info.id === this.formId ? Object.assign({}, info, { title: this.formTitle }) : Object.assign({}, info)
        );
        files.push({
          groupId: this.groupName,
          tabId: getTabId(),
          filePath: `./forms.json`,
          fileContents: JSON.stringify(updated)
        });
      } catch (e) {
        // The title cannot be written without the current forms.json, so this save is incomplete.
        console.log(e);
        errorDetected = true;
      }
    }

    for (const file of files) {
      try {
        await this.http.post('/editor/file/save', file).toPromise();
      } catch (e) {
        console.log(e);
        // form.html goes first: refused as stale, the forms.json title must not be written either.
        if (isStaleSave(e)) {
          this.saving = false;
          this.statusMessage = 'Your changes were not saved. Someone else saved this form after you opened it. Reload the page to see their version, then make your changes again.';
          return;
        }
        errorDetected = true;
      }
    }

    if (errorDetected) {
      this.saving = false;
      this.statusMessage = 'Some changes could not be saved. Please try again.';
      return;
    }

    // Re-read the saved form so the view reflects what's now on disk (whitespace
    // trimming, grid re-assembly, etc.), refreshing the form context in place
    // instead of requiring a full page reload.
    this.originalFormTitle = this.formTitle;
    try {
      await this.load();
    } catch (e) {
      console.log(e);
    }
    this.saving = false;
    this.statusMessage = 'Saved.';
  }

  // Find-and-replace across editable fields; case-sensitive, only where the ENTIRE trimmed value
  // matches, never a substring.
  replaceAll() {
    const find = (this.searchText || '').trim();
    if (find === '') {
      this.replaceStatus = 'Enter text to find.';
      return;
    }
    let count = 0;
    for (const section of this.sections) {
      for (const group of section.groups) {
        for (const field of group.fields) {
          if ((field.value || '').trim() === find) {
            field.value = this.replaceText;
            count++;
          }
        }
      }
    }
    this.replaceStatus = count === 0
      ? `No fields exactly match "${find}".`
      : `Replaced ${count} field${count === 1 ? '' : 's'}. Review, then Save texts to persist.`;
  }

}
