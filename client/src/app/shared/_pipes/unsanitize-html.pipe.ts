import { Pipe, PipeTransform } from '@angular/core';
import { DomSanitizer, SafeHtml } from '@angular/platform-browser';

// NOTE: This pipe MUST be pure. It was previously `pure: false`, which under
// Angular 9 was harmless but under Angular 20's change detection causes an
// infinite synchronous loop (renderer freeze, no thrown error in a prod build):
// an impure pipe re-runs every CD pass and `bypassSecurityTrustHtml()` returns a
// brand-new SafeHtml reference each time, so the bound view is perpetually dirty.
// A pure pipe only re-runs when the input string changes, and we also memoize the
// result so the same input always yields the same SafeHtml reference.
@Pipe({
  standalone: false, name: 'unsanitizeHtml' })
export class UnsanitizeHtmlPipe implements PipeTransform {

  private cache = new Map<string, SafeHtml>();

  constructor(private sanitizer: DomSanitizer) {
  }

  transform(content) {
    const key = content == null ? '' : String(content);
    let safe = this.cache.get(key);
    if (!safe) {
      safe = this.sanitizer.bypassSecurityTrustHtml(content);
      this.cache.set(key, safe);
    }
    return safe;
  }

}
