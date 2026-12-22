import { _TRANSLATE } from '../../shared/_services/translation-marker';
import { Component, OnInit } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { Breadcrumb } from '../../shared/_components/breadcrumb/breadcrumb.component';
import { helpUrl } from '../../shared/help-url';

/**
 * Site Modules admin: one card per installable module, with its status, text and help link.
 * Group modules toggle per group or site-wide; system modules follow the server configuration.
 * Routes: /api/modules/available, /api/:groupId/modules[/:id/enable], /api/modules/:id/{enable,disable}-all.
 */
@Component({
  standalone: false,
  selector: 'app-modules-admin',
  templateUrl: './modules-admin.component.html',
  styleUrls: ['./modules-admin.component.css']
})
export class ModulesAdminComponent implements OnInit {

  title = _TRANSLATE('Modules')
  breadcrumbs: Array<Breadcrumb> = []
  modules: any[] = []
  groups: any[] = []
  selectedGroupId = ''
  enabledInGroup: string[] = []
  message = ''
  ready = false

  constructor(private http: HttpClient) { }

  async ngOnInit() {
    await this.loadModules()
    this.groups = <any[]>await this.http.get('/nest/group/list').toPromise()
    this.ready = true
  }

  async loadModules() {
    const modules = <any[]>await this.http.get('/api/modules/available').toPromise()
    this.modules = [...modules.filter(m => this.isSystem(m)), ...modules.filter(m => !this.isSystem(m))]
  }

  groupId(group: any): string { return group._id || group.id || group.name || group }

  groupName(group: any): string { return group.label || group.name || this.groupId(group) }

  async onGroupChange() {
    if (!this.selectedGroupId) { this.enabledInGroup = []; return }
    const enabled = <any[]>await this.http.get(`/api/${this.selectedGroupId}/modules`).toPromise()
    this.enabledInGroup = enabled.map(m => m.id)
  }

  isEnabled(module: any): boolean { return this.enabledInGroup.includes(module.id) }

  isSystem(module: any): boolean { return !!module.status && module.status.kind === 'system' }

  /**
   * @param module a catalogue entry.
   * @returns the chip state: system-on / system-off for system modules, else enabled / disabled for the selected group.
   */
  chip(module: any): 'system-on' | 'system-off' | 'enabled' | 'disabled' {
    if (this.isSystem(module)) return module.status.on ? 'system-on' : 'system-off'
    return this.isEnabled(module) ? 'enabled' : 'disabled'
  }

  /**
   * @param module a catalogue entry.
   * @returns true when the module can be enabled or disabled per group from this page.
   */
  canToggleGroup(module: any): boolean {
    if (!this.isSystem(module)) return true
    return module.status.perGroup && module.status.on
  }

  helpUrl = helpUrl

  async enableForGroup(module: any) {
    try {
      const res: any = await this.http.post(`/api/${this.selectedGroupId}/modules/${module.id}/enable`, {}).toPromise()
      this.message = `${module.id}: ${res.status}${res.restartRequired ? ` — ${_TRANSLATE('server restart required')}` : ''}`
    } catch (e: any) {
      const body = e && e.error
      this.message = body && body.code === 'PREREQ_MISSING'
        ? `${module.id}: ${_TRANSLATE('blocked, needs')} ${body.missingProvides.join(', ')}`
        : `${module.id}: ${_TRANSLATE('failed')}`
    }
    await this.onGroupChange()
  }

  async disableForGroup(module: any) {
    await this.http.delete(`/api/${this.selectedGroupId}/modules/${module.id}`).toPromise()
    this.message = `${module.id}: ${_TRANSLATE('disabled for this group')}`
    await this.onGroupChange()
  }

  async enableForAll(module: any) {
    const res: any = await this.http.post(`/api/modules/${module.id}/enable-all`, {}).toPromise()
    const enabled = res.results.filter((r: any) => r.status === 'enabled' || r.status === 'already-enabled').length
    this.message = `${module.id}: ${_TRANSLATE('enabled for')} ${enabled}/${res.results.length} ${_TRANSLATE('groups')}${res.restartRequired ? ` — ${_TRANSLATE('server restart required')}` : ''}`
    await this.loadModules()
  }

  async disableForAll(module: any) {
    const res: any = await this.http.post(`/api/modules/${module.id}/disable-all`, {}).toPromise()
    const disabled = res.results.filter((r: any) => r.status === 'disabled').length
    this.message = `${module.id}: ${_TRANSLATE('disabled for')} ${disabled}/${res.results.length} ${_TRANSLATE('groups')}`
    await this.loadModules()
  }
}
