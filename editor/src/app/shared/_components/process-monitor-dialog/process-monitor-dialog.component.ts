import { Component, Inject, Input, OnInit } from '@angular/core';
import { MatDialog, MAT_DIALOG_DATA } from '@angular/material/dialog';
import { ProcessMonitorService } from '../../_services/process-monitor.service';
import { _TRANSLATE } from '../../_services/translation-marker';
import { AppDialogService } from 'src/app/shared/_services/app-dialog.service';

interface DialogData {
  messages: Array<string>
}

@Component({
  standalone: false,
  selector: 'app-process-monitor-dialog',
  templateUrl: 'process-monitor-dialog.component.html',
})
export class ProcessMonitorDialogComponent {
  constructor(
    @Inject(MAT_DIALOG_DATA) public data: DialogData,
    public processMonitorService: ProcessMonitorService,
    public dialog: MatDialog,
    private appDialog: AppDialogService
  ) {}

  async cancel() {
    const confirmation = await this.appDialog.confirm(_TRANSLATE('Warning: Interrupting a process may lead to data corruption and data loss. Are you sure you want to continue?'))
    if (confirmation) {
      this.processMonitorService
        .processes
        .forEach(process => this.processMonitorService.stop(process.id))
    }
  }

}
