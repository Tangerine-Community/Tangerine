import { MenuService } from './../../_services/menu.service';
import { GroupsService } from './../../../groups/services/groups.service';
import { Component, OnInit, Input } from '@angular/core';
import { cleanTitleHtml } from '../../html-escape';

export interface Breadcrumb {
  url:string
  label:string
}

@Component({
  standalone: false,
  selector: 'app-breadcrumb',
  templateUrl: './breadcrumb.component.html',
  styleUrls: ['./breadcrumb.component.css']
})
export class BreadcrumbComponent {

  @Input() set breadcrumbs(crumbs:Array<Breadcrumb>) {
    if (typeof crumbs !== 'undefined') {
      this.bakeCrumbs(crumbs)
    }
  }
  bakedCrumbs:Array<Breadcrumb> = []
  @Input() help?: string

  // Titles and labels carry writer-controlled text (route parameters, group labels), so they are
  // reduced to text plus <t-lang> and inline formatting before the bypass pipe sees them.
  titleHtml = ''
  @Input() set title(value: string) {
    this.titleHtml = cleanTitleHtml(value)
  }

  constructor(
    private groupsService:GroupsService,
    private menuService:MenuService
  ) { }

  async bakeCrumbs(crumbs) {
    const params = window.location.hash.split('/')
    const bakedCrumbs = []
    let contextUrl = ''
    // Group context.
    if (params[1] === 'groups') {
      const group = await this.groupsService.getGroupInfo(params[2])
      contextUrl = `#/groups/${params[2]}`
      bakedCrumbs.push(<Breadcrumb>{
        label: cleanTitleHtml(group.label),
        url: contextUrl
      })
    }
    // Group Section.
    if (params[1] === 'groups' && params[3]) {
      contextUrl = `${contextUrl}/${params[3]}`
      bakedCrumbs.push(<Breadcrumb>{
        label: params[3].charAt(0).toUpperCase() + params[3].slice(1),
        url: contextUrl
      })
    }
    this.bakedCrumbs = [
      ...bakedCrumbs,
      ...crumbs.map(crumb => {
        // A crumb may opt out of the auto group/section prefix by giving an ABSOLUTE hash/path url
        // (starts with '#' or '/') — used when a screen's breadcrumb points into a different section
        // than the one it lives under (e.g. a deploy-hosted screen linking back to configure/sync).
        const isAbsolute = typeof crumb.url === 'string' && (crumb.url.charAt(0) === '#' || crumb.url.charAt(0) === '/')
        return {
          ...crumb,
          label: cleanTitleHtml(crumb.label),
          url: isAbsolute ? crumb.url : (contextUrl ? `${contextUrl}/${crumb.url}` : crumb.url)
        }
      })
    ]
    // Update menu.
    if (params[1] === 'groups' && !params[3]) {
      const group = await this.groupsService.getGroupInfo(params[2])
      this.menuService.setContext(group.label, group._id, '')
    } else if (params[1] === 'groups' && params[3]) {
      const group = await this.groupsService.getGroupInfo(params[2])
      this.menuService.setContext(group.label, group._id, params[3])
    }
  }

}
