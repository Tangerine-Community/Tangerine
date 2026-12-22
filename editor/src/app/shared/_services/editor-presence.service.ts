import { Injectable } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { BehaviorSubject } from 'rxjs';

export interface FormPresence {
  primary: string | null;
  editors: string[];
}

export interface PrimaryEditor {
  user: string;
  tabId: string | null;
}

export interface GroupPresence {
  viewers: string[];
  forms: { [formId: string]: FormPresence };
  // Owner of forms.json mutations (add / reorder / archive) for the whole group.
  primaryGroupEditor?: PrimaryEditor | null;
}

export interface HeartbeatResult extends GroupPresence {
  users: Array<{ user: string; formId: string | null; firstSeen: number }>;
  primaryEditor: PrimaryEditor | null;
}

// A per-tab identity so two tabs/windows of the SAME logged-in user are distinct editors.
// sessionStorage is unique per tab and survives reloads within that tab; falls back to a
// module-level id if sessionStorage is unavailable.
let fallbackTabId: string | null = null;
export function getTabId(): string {
  try {
    let id = sessionStorage.getItem('editor_tab_id');
    if (!id) {
      id = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
      sessionStorage.setItem('editor_tab_id', id);
    }
    return id;
  } catch (e) {
    if (!fallbackTabId) fallbackTabId = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
    return fallbackTabId;
  }
}

/**
 * Client side of editor collaboration presence: one heartbeat at a time for the current group or form.
 * The latest server snapshot is surfaced via `presence$` (indicators and the save lock).
 */
@Injectable({ providedIn: 'root' })
export class EditorPresenceService {

  private readonly HEARTBEAT_MS = 15000;
  readonly tabId = getTabId();
  private timer: any = null;
  private currentGroupId: string | null = null;
  private currentFormId: string | null = null;

  // Latest heartbeat snapshot for the thing currently being watched.
  presence$ = new BehaviorSubject<HeartbeatResult | null>(null);

  constructor(private http: HttpClient) {}

  // Begin (or retarget) the heartbeat. Safe to call repeatedly; only restarts when the
  // watched group/form actually changes.
  start(groupId: string, formId: string | null = null) {
    if (this.timer && this.currentGroupId === groupId && this.currentFormId === (formId || null)) {
      return;
    }
    this.stop(false);
    this.currentGroupId = groupId;
    this.currentFormId = formId || null;
    this.beat();
    this.timer = setInterval(() => this.beat(), this.HEARTBEAT_MS);
  }

  // Stop heartbeating and (by default) tell the server to release our presence now, so the
  // next author can take over the lock without waiting out the TTL.
  stop(sendLeave = true) {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    if (sendLeave && this.currentGroupId) {
      const body = JSON.stringify({ groupId: this.currentGroupId, formId: this.currentFormId, tabId: this.tabId });
      // Prefer sendBeacon so it survives page unload; fall back to a normal POST.
      if (navigator.sendBeacon) {
        navigator.sendBeacon('/editor/presence/leave', new Blob([body], { type: 'application/json' }));
      } else {
        this.http.post('/editor/presence/leave', JSON.parse(body)).subscribe({ error: () => {} });
      }
    }
    this.currentGroupId = null;
    this.currentFormId = null;
    this.presence$.next(null);
  }

  private async beat() {
    try {
      const result = await this.http
        .post<HeartbeatResult>('/editor/presence/heartbeat', {
          groupId: this.currentGroupId,
          formId: this.currentFormId,
          tabId: this.tabId
        })
        .toPromise();
      this.presence$.next(result);
    } catch (e) {
      // Presence is best-effort; a failed beat shouldn't disrupt editing.
    }
  }

  // One-off polls for screens that display presence but aren't the primary heartbeat
  // source (groups listing, group header, forms listing).
  async getGroupsPresence(): Promise<Array<{ groupId: string; users: string[] }>> {
    try {
      return await this.http.get<Array<{ groupId: string; users: string[] }>>('/editor/presence/groups').toPromise();
    } catch (e) {
      return [];
    }
  }

  async getGroupPresence(groupId: string): Promise<GroupPresence> {
    try {
      return await this.http.get<GroupPresence>(`/editor/presence/${groupId}`).toPromise();
    } catch (e) {
      return { viewers: [], forms: {} };
    }
  }
}
