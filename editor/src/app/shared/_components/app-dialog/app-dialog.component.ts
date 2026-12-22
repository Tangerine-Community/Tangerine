import { Component, Inject } from '@angular/core';
import { MAT_DIALOG_DATA } from '@angular/material/dialog';

export interface AppDialogOptions {
  title?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  /** A third, left-hand button; AppDialogService.ask resolves 'extra' for it. */
  extraLabel?: string;
}

export interface AppDialogData extends AppDialogOptions {
  message: string;
  /** Info only: one button, no Cancel. */
  alert?: boolean;
}

/**
 * The editor's in-app confirm/alert popup. Open it through AppDialogService, not directly.
 * Every string is a translation key (call sites mark them with _TRANSLATE) and is rendered as text.
 */
@Component({
  standalone: false,
  selector: 'app-dialog',
  template: `
    <h2 mat-dialog-title *ngIf="data.title">{{ data.title | translate }}</h2>
    <mat-dialog-content>
      <p class="app-dialog-message">{{ data.message | translate }}</p>
    </mat-dialog-content>
    <mat-dialog-actions align="end">
      <button mat-button *ngIf="data.extraLabel" class="app-dialog-extra" [mat-dialog-close]="'extra'">{{ data.extraLabel | translate }}</button>
      <button mat-button *ngIf="!data.alert" class="app-dialog-cancel" [mat-dialog-close]="false">{{ (data.cancelLabel || 'Cancel') | translate }}</button>
      <button mat-flat-button class="app-dialog-confirm" [mat-dialog-close]="true" cdkFocusInitial>{{ (data.confirmLabel || 'OK') | translate }}</button>
    </mat-dialog-actions>
  `,
  styles: [`
    :host { display: block; border-top: 4px solid #F26F10; font-family: Roboto, 'Helvetica Neue', sans-serif; }
    h2 { color: #000; }
    .app-dialog-message { margin: 0; color: #000; white-space: pre-line; line-height: 1.5; }
    /* Black on Deep Orange is 7:1; white on it fails AA. Dark Gray on white is 5.1:1. */
    .app-dialog-confirm { background: #F26F10; color: #000; }
    .app-dialog-cancel { color: #6D6E71; }
    .app-dialog-extra { color: #1E4F96; margin-right: auto; }
  `]
})
export class AppDialogComponent {
  constructor(@Inject(MAT_DIALOG_DATA) public data: AppDialogData) {}
}
