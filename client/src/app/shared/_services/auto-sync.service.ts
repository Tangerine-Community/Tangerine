import { Injectable } from '@angular/core';
import { VariableService } from './variable.service';

// Device-local preference keys (stored via VariableService) controlling autonomous,
// periodic background sync. Form responses default on, media off; the user changes them in Settings.
export const VAR_AUTO_SYNC_FORM_RESULTS = 'autoSyncFormResults';
export const VAR_AUTO_SYNC_FILES = 'autoSyncFiles';

export interface AutoSyncSettings {
  autoSyncFormResults: boolean;
  autoSyncFiles: boolean;
}

@Injectable({
  providedIn: 'root'
})
export class AutoSyncService {

  constructor(private variableService: VariableService) { }

  async getSettings(): Promise<AutoSyncSettings> {
    // Form results default ON; media defaults OFF (manual). `undefined` means the user has
    // never touched the toggle, so apply the default; once set we honour their explicit choice.
    const formResults = await this.variableService.get(VAR_AUTO_SYNC_FORM_RESULTS);
    return {
      autoSyncFormResults: formResults === undefined ? true : !!formResults,
      autoSyncFiles: !!(await this.variableService.get(VAR_AUTO_SYNC_FILES))
    };
  }

  async setAutoSyncFormResults(enabled: boolean): Promise<void> {
    await this.variableService.set(VAR_AUTO_SYNC_FORM_RESULTS, !!enabled);
  }

  async setAutoSyncFiles(enabled: boolean): Promise<void> {
    await this.variableService.set(VAR_AUTO_SYNC_FILES, !!enabled);
  }
}
