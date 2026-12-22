/**
 * Single decision point for legacy vs improved sync (legacy is the default and changes nothing).
 * A legacy->improved flip is detected via `previousSyncCompatibilityMode` and raises `syncUpgradeRequired`.
 */
import { Injectable } from '@angular/core'
import { AppConfigService } from '../shared/_services/app-config.service'
import { VariableService } from '../shared/_services/variable.service'
import { SyncCompatibilityMode } from '../shared/_classes/app-config.class'

const PREV_MODE_KEY = 'previousSyncCompatibilityMode'
const UPGRADE_REQUIRED_KEY = 'syncUpgradeRequired'

@Injectable({
  providedIn: 'root'
})
export class SyncCompatibilityService {

  constructor(
    private appConfigService: AppConfigService,
    private variableService: VariableService
  ) {}

  async getMode(): Promise<SyncCompatibilityMode> {
    const appConfig = await this.appConfigService.getAppConfig()
    return appConfig.syncCompatibilityMode || SyncCompatibilityMode.Legacy
  }

  /** True only when the group has opted into the new two-way paths. */
  async isImproved(): Promise<boolean> {
    return (await this.getMode()) === SyncCompatibilityMode.Improved
  }

  /**
   * Detect a legacy->improved transition since last run and, if found, latch
   * `syncUpgradeRequired`. Call on app start / before sync. Returns whether compliance is
   * now required. Idempotent: the flag is cleared only by `markUpgradeComplete()`.
   */
  async reconcileModeTransition(): Promise<boolean> {
    const current = await this.getMode()
    const previous = await this.variableService.get(PREV_MODE_KEY)
    if (
      previous === SyncCompatibilityMode.Legacy &&
      current === SyncCompatibilityMode.Improved
    ) {
      await this.variableService.set(UPGRADE_REQUIRED_KEY, true)
    }
    await this.variableService.set(PREV_MODE_KEY, current)
    return this.isUpgradeRequired()
  }

  async isUpgradeRequired(): Promise<boolean> {
    return (await this.variableService.get(UPGRADE_REQUIRED_KEY)) === true
  }

  /** Call once the user has re-established credential + escrow to clear the gate. */
  async markUpgradeComplete(): Promise<void> {
    await this.variableService.set(UPGRADE_REQUIRED_KEY, false)
  }
}
