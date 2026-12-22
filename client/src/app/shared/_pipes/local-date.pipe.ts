import { Pipe, PipeTransform } from '@angular/core';
import { localDate } from '../date-locale';

/**
 * Formats a date in the Tangerine language: `{{ value | localDate:{month: 'short', day: 'numeric'} }}`.
 */
@Pipe({ name: 'localDate', standalone: false })
export class LocalDatePipe implements PipeTransform {
  transform(value: Date | string | number | null | undefined, options: Intl.DateTimeFormatOptions = {}): string {
    return localDate(value, options);
  }
}
