import { Component, OnInit } from '@angular/core';
import { _TRANSLATE } from 'src/app/shared/_services/translation-marker';

@Component({
  standalone: false,
  selector: 'app-form-submitted-success',
  templateUrl: './form-submitted-success.component.html',
  styleUrls: ['./form-submitted-success.component.css']
})
export class FormSubmittedSuccessComponent implements OnInit {

  get message() { return _TRANSLATE('Thank you. Your form response has been submitted.') }

  constructor() { }

  ngOnInit(): void {
  }

}
