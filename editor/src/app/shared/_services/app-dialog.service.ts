import { Injectable } from '@angular/core';
import { MatDialog } from '@angular/material/dialog';
import { firstValueFrom } from 'rxjs';
import { AppDialogComponent, AppDialogData, AppDialogOptions } from '../_components/app-dialog/app-dialog.component';

/**
 * In-app replacement for window.confirm / window.alert. Unlike those, the answer is asynchronous:
 * `if (!await this.appDialog.confirm(...)) return`.
 */
@Injectable({ providedIn: 'root' })
export class AppDialogService {
  constructor(private dialog: MatDialog) {
    // Form markup run by tangy-form (outside Angular) reaches the dialog here.
    (window as any).appDialog = this;
  }

  /** Resolves true only when the confirm button is pressed; Cancel, Escape and backdrop give false. */
  async confirm(message: string, options: AppDialogOptions = {}): Promise<boolean> {
    return (await this.open({ ...options, message })) === true;
  }

  /** Like confirm, plus `options.extraLabel`: resolves true (confirm), 'extra', or false (anything else). */
  async ask(message: string, options: AppDialogOptions = {}): Promise<boolean | 'extra'> {
    const answer = await this.open({ ...options, message });
    return answer === true || answer === 'extra' ? answer : false;
  }

  /** Info only, one OK button. Resolves when the dialog closes. */
  async alert(message: string, options: AppDialogOptions = {}): Promise<void> {
    await this.open({ ...options, message, alert: true });
  }

  private open(data: AppDialogData): Promise<any> {
    const ref = this.dialog.open(AppDialogComponent, { data, width: '480px', maxWidth: '90vw', role: 'alertdialog' });
    return firstValueFrom(ref.afterClosed());
  }
}
