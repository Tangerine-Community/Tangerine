/**
 * User-centric scope resolver (Improved mode): a shared tablet syncs the union of its users'
 * `syncScope` entries. `resolveUserScope` throws on a failed read; `resolveDeviceScope` degrades to [].
 */
import { Injectable } from '@angular/core'
import { UserService } from '../shared/_services/user.service'
import { ImprovedCredentialService } from './improved-credential.service'
import { SyncScope, SyncScopeEntry, unionScopes } from './sync-scope.types'

@Injectable({
  providedIn: 'root'
})
export class SyncScopeService {

  constructor(
    private userService: UserService,
    private improvedCredentialService: ImprovedCredentialService
  ) {}

  /**
   * The union scope for the whole device: the merged scopes of every authorized user profile
   * present on this device. Returns `[]` when no user carries a `syncScope` (⇒ inert).
   */
  async resolveDeviceScope(): Promise<SyncScope> {
    let usernames: string[]
    try {
      usernames = await this.userService.getUsernames()
    } catch (e) {
      return []
    }
    const scopes: SyncScope[] = []
    for (const username of usernames || []) {
      // The legacy/SP2 device-union path keeps its old degrade-to-empty behavior (do-not-touch).
      const scope = await this.resolveUserScope(username).catch(() => [])
      if (scope.length > 0) {
        scopes.push(scope)
      }
    }
    return scopes.length > 0 ? unionScopes(scopes) : []
  }

  /**
   * The scope for one user: the server-delivered scope, falling back to the local profile's
   * `syncScope` until the first issue. Returns `[]` if absent or malformed, but a failed read
   * throws (`[]` would look like a scope change and trigger a records-DB rebuild).
   */
  async resolveUserScope(username?: string): Promise<SyncScope> {
    const delivered = username ? await this.improvedCredentialService.getDeliveredScope(username) : null
    if (delivered) {
      return this.sanitize(delivered.syncScope)
    }
    const profile: any = await this.userService.getUserProfile(username)
    const raw = profile && (profile.syncScope || (profile.doc && profile.doc.syncScope))
    return this.sanitize(raw)
  }

  /** Defensive: keep only well-formed `{ path, direction }` entries. */
  private sanitize(raw: any): SyncScope {
    if (!Array.isArray(raw)) {
      return []
    }
    return raw.filter((entry: any): entry is SyncScopeEntry =>
      entry &&
      Array.isArray(entry.path) &&
      entry.path.length > 0 &&
      typeof entry.direction === 'string'
    )
  }
}
