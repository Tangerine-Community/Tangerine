import { HttpClient } from '@angular/common/http';
import { Component, OnInit, OnDestroy, ViewChild, ElementRef } from '@angular/core';
import { ActivatedRoute } from '@angular/router';
import { Subscription } from 'rxjs';
import { Breadcrumb } from '../../shared/_components/breadcrumb/breadcrumb.component';
import { moduleHostTitle } from '../module-sections';

// Renders a module's UI inside the editor shell (no iframe) from /editor-modules/:groupId/:moduleId.
// Keep the group in the browser path: the module's currentGroupId() and the server's belongsToGroup gate read it.
@Component({
  standalone: false,
  selector: 'app-module-host',
  template: `
    <app-breadcrumb [title]="title" [breadcrumbs]="breadcrumbs"></app-breadcrumb>
    <div #container></div>
  `
})
export class ModuleHostComponent implements OnInit, OnDestroy {

  @ViewChild('container', { static: true }) container: ElementRef
  title = ''
  breadcrumbs: Array<Breadcrumb> = []
  private sub: Subscription

  constructor(private http: HttpClient, private route: ActivatedRoute) { }

  ngOnInit() {
    // Angular reuses this component instance when only the params change (module -> module nav), so
    // load off the paramMap observable, not the one-shot snapshot -- else the second module shows the
    // first module's markup.
    this.sub = this.route.paramMap.subscribe(params => {
      this.load(params.get('groupId'), params.get('moduleId'))
    })
  }

  ngOnDestroy() {
    if (this.sub) this.sub.unsubscribe()
  }

  private async load(groupId: string, moduleId: string) {
    this.container.nativeElement.innerHTML = ''
    // Route params arrive decoded: a crafted link could make `../`, `?` or `#` pick another
    // same-origin URL, whose body would be injected below. Group and module ids are plain names.
    const plainName = /^[A-Za-z0-9_-]+$/
    if (!plainName.test(groupId || '') || !plainName.test(moduleId || '')) {
      this.title = ''
      return
    }
    const base = `/editor-modules/${groupId}/${moduleId}`
    const html = await this.http.get(`${base}/index.html`, { responseType: 'text' }).toPromise()
    const doc = new DOMParser().parseFromString(html, 'text/html')
    this.title = moduleHostTitle(doc.title, moduleId)
    const scripts = Array.from(doc.querySelectorAll('script')) as HTMLScriptElement[]
    // Inject the body markup WITHOUT its <script> tags (innerHTML never runs those), then load the
    // scripts ourselves with the src resolved against the module UI route.
    scripts.forEach(s => s.remove())
    this.container.nativeElement.innerHTML = doc.body.innerHTML
    for (const src of scripts.map(s => s.getAttribute('src')).filter(Boolean)) {
      const url = /^https?:|^\//.test(src) ? src : `${base}/${src}`
      // Load a module bundle once per session: it calls customElements.define, which throws on a
      // second define. Once defined, a freshly injected <element> upgrades on its own -- no re-run.
      if (document.querySelector(`script[data-module-src="${url}"]`)) continue
      const el = document.createElement('script')
      el.src = url
      // Run in page order: a module's app.js reads the shared helpers loaded by the script before it.
      el.async = false
      el.setAttribute('data-module-src', url)
      document.body.appendChild(el)
    }
  }

}
