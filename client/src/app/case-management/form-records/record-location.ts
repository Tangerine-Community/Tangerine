export interface RecordLocation {
  /** Same for all records of one place, whatever its name is. Empty when no location was answered. */
  key: string;
  label: string;
  parentLabel: string;
}

const MAIN_LIST = 'location-list.json';

/** The first location question of a response, or undefined. */
function locationInput(doc: any): any {
  for (const item of doc.items || []) {
    const input = (item.inputs || []).find(candidate => candidate && candidate.tagName === 'TANGY-LOCATION');
    if (input) { return input; }
  }
}

/**
 * The file name of the location list a response's location question is linked to.
 * @returns the main list's file name when the question names none
 */
export function locationListName(doc: any): string {
  const input = locationInput(doc);
  return `${input && input.locationSrc || ''}`.split('/').pop() || MAIN_LIST;
}

export const isMainLocationList = (name: string) => name === MAIN_LIST;

/**
 * The place a response is about: the lowest level that was answered.
 * Names come from the linked list, then from the response, then from the same ID elsewhere in the list.
 * @param doc a TangyFormResponse
 * @param list the location list the question is linked to, null when it is not available
 * @param labelById all names of that list by place ID, read only when the response has no name
 */
export function recordLocation(doc: any, list: any, labelById: () => { [id: string]: string }): RecordLocation {
  const input = locationInput(doc);
  const levels = input && Array.isArray(input.value) ? input.value : [];
  let children = list && list.locations;
  const answered = [];
  for (const level of levels) {
    const place = children ? children[level.value] : undefined;
    children = place ? place.children : undefined;
    if (level.value) {
      answered.push({ id: level.value, label: (place && place.label) || level.label || labelById()[level.value] || level.value });
    }
  }
  if (answered.length === 0) { return { key: '', label: '', parentLabel: '' }; }
  const lowest = answered[answered.length - 1];
  const parent = answered[answered.length - 2];
  return {
    key: JSON.stringify([locationListName(doc), answered.length, lowest.id]),
    label: lowest.label,
    parentLabel: parent ? parent.label : ''
  };
}
