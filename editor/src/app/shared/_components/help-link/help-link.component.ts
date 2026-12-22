import { Component, Input } from '@angular/core';
import { helpUrl } from '../../help-url';

/**
 * Help icon linking to the docs page for a help id; renders nothing without an id.
 */
@Component({
  standalone: false,
  selector: 'app-help-link',
  templateUrl: './help-link.component.html',
  styleUrls: ['./help-link.component.css']
})
export class HelpLinkComponent {
  @Input() help: string
  get url() { return helpUrl(this.help) }
}
