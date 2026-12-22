import { Pipe, PipeTransform } from '@angular/core';
import { DomSanitizer, SafeHtml } from '@angular/platform-browser';
import { cleanTitleHtml } from '../../../../../shared/html/clean-title-html';

// Reduces an untrusted title to text, <t-lang> and inline formatting (Angular's sanitizer would drop <t-lang>).
// Pure and memoized: a fresh SafeHtml each pass loops change detection.
@Pipe({
  standalone: false, name: 'cleanTitleHtml' })
export class CleanTitleHtmlPipe implements PipeTransform {

  private cache = new Map<string, SafeHtml>();

  constructor(private sanitizer: DomSanitizer) {
  }

  transform(content) {
    const key = content == null ? '' : String(content);
    let safe = this.cache.get(key);
    if (!safe) {
      safe = this.sanitizer.bypassSecurityTrustHtml(cleanTitleHtml(key));
      this.cache.set(key, safe);
    }
    return safe;
  }

}
