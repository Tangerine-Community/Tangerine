import { isArchived } from '../../shared/_services/is-archived';
import { Component, OnInit } from '@angular/core';
import { TangyFormResponse } from 'src/app/tangy-forms/tangy-form-response.class';
import { _TRANSLATE } from 'src/app/shared/translation-marker';
import { TeachApiService } from "../_services/teach-api.service";

/** Class config / manage screen; talks only to the TeachApiService facade. */
@Component({
  standalone: false,
  selector: 'app-class-config',
  templateUrl: './class-config.component.html',
  styleUrls: ['./class-config.component.css']
})
export class ClassConfigComponent implements OnInit {
  isArchived = isArchived;
  classes: any;

  constructor(
    private teach: TeachApiService,
  ) { }

  async ngOnInit(): Promise<void> {
    (<any>window).Tangy = {};
    await this.teach.initForms();
    this.classes = await this.teach.listAllClasses();
  }

  async toggleClass(id) {
    try {
      const doc = await this.teach.getClassResponse(id);
      // Currently archived → enable; currently enabled → archive.
      await this.teach.setClassArchived(id, !isArchived(doc));
    } catch (error) {
      console.error('Could not toggle class', error);
      alert(_TRANSLATE('Error saving. Please try again.'));
      // The switch already flipped on click; re-read so it shows what is actually stored.
      this.classes = await this.teach.listAllClasses();
    }
    // Selection may now point at an archived/removed class → clear it.
    await this.teach.clearSelection();
  }

  getClassTitle(classResponse: TangyFormResponse) {
    // Show the class NAME (class_name, with fallbacks); the grade field's value can
    // be an object, which rendered as "[object Object]". Fall back to the resolved
    // grade LABEL (a string) so we never print an object.
    return this.teach.getClassLabel(classResponse) || this.teach.getGradeLabel(classResponse) || '';
  }
}
