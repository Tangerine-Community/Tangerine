import { Injectable } from '@angular/core';
import { SyncingService } from '../core/sync-records/_services/syncing.service';
import { DeviceService } from '../device/services/device.service';
import { UserService } from '../shared/_services/user.service';
import { MigrationSession, runMigrationOp } from './migration-ops';

/** Bridge to the native TangerineMigration plugin; answers a verified migration call. */
@Injectable({ providedIn: 'root' })
export class MigrationService {
  constructor(
    private userService: UserService,
    private deviceService: DeviceService,
    private syncingService: SyncingService
  ) {}

  private exec(action: string, args: any[] = [], timeoutMs = 3000): Promise<any> {
    const cordova = window['cordova'];
    if (!cordova || typeof cordova.exec !== 'function') return Promise.reject('no cordova');
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject('timeout'), timeoutMs);
      cordova.exec(
        (r) => { clearTimeout(timer); resolve(r); },
        (e) => { clearTimeout(timer); reject(e); },
        'TangerineMigration', action, args
      );
    });
  }

  /** @returns the verified session, or null for a normal launch, a PWA, or an APK without the plugin */
  async getSession(): Promise<MigrationSession | null> {
    try {
      const session = await this.exec('getSession');
      return session && session.verified === true ? session : null;
    } catch (e) {
      return null;
    }
  }

  /**
   * Runs the op and hands the result back; the native side then closes the app.
   * @param session the verified session
   * @param appConfig the release app config
   */
  async answer(session: MigrationSession, appConfig: any): Promise<void> {
    const outcome = await runMigrationOp(session, {
      appConfig,
      appVersion: await this.deviceService.getTangerineVersion(),
      getUsers: () => this.userService.getAllUsers(),
      getDeviceId: async () => (await this.deviceService.getDevice())._id,
      getUploadQueue: (username) => this.syncingService.getUploadQueue(username)
    });
    if (outcome.ok === true) {
      await this.exec('complete', [JSON.stringify(outcome.result), null]).catch(() => {});
    } else {
      await this.exec('cancel', [outcome.error]).catch(() => {});
    }
  }

  /** @param error reason returned to the caller */
  async cancel(error: string): Promise<void> {
    await this.exec('cancel', [error]).catch(() => {});
  }
}
