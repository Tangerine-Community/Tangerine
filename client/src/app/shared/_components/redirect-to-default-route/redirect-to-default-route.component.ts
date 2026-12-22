import { Component, OnInit } from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';
import { TangyFormService } from 'src/app/tangy-forms/tangy-form.service';

import { AppConfigService } from '../../_services/app-config.service';
import {VariableService} from "../../_services/variable.service";

@Component({
  standalone: false,
  selector: 'app-redirect-to-default-route',
  templateUrl: './redirect-to-default-route.component.html',
  styleUrls: ['./redirect-to-default-route.component.css']
})
export class RedirectToDefaultRouteComponent implements OnInit {
  window:any;
  constructor(
    private router: Router, 
    private appConfigService: AppConfigService, 
    private activatedRoute: ActivatedRoute,
    private variableService: VariableService,
    private formsService: TangyFormService
  ) {
    this.window = window;
  }

  async ngOnInit() {
    const defaultUrl = '/forms-list';
    
    const incompleteResponseId = await this.variableService.get('incomplete-response-id');
    const currentForm = await this.formsService.getResponse(incompleteResponseId);
    if (this.window.T.appConfig.config.forceCompleteForms&& incompleteResponseId&&!currentForm.complete) {
      this.router.navigate([`/tangy-forms/resume/${incompleteResponseId}`]);
    } else {
      const home_url = await this.appConfigService.getDefaultURL();
      /**
       * Only navigate to the configured home URL (app-config.json homeUrl) if it
       * actually matches a registered route. If it does not (e.g. 'case-management',
       * which has no route), navigating there hits the '**' wildcard, which redirects
       * back to '/redirect' and re-runs this component — an infinite navigation loop
       * that pegs the CPU and shows a white screen. So we validate up front and fall
       * back to the default route instead of relying on a post-navigation check
       * (which the router can outrun by re-activating this component first).
       */
      const firstSegment = (home_url || '').replace(/^\//, '').split(/[/?#]/)[0];
      const knownFirstSegments = this.router.config
        .filter(route => typeof route.path === 'string' && route.path !== '**')
        .map(route => route.path.split('/')[0]);
      const targetUrl = firstSegment && knownFirstSegments.includes(firstSegment)
        ? home_url
        : defaultUrl;
      this.router.navigate([targetUrl]);
    }
    
  }

}
