/**
 * Marks the grid inputs in a tangy-form getMeta() result and splits each grid's options into rows of
 * `columns`, for the print stimuli screen. Kept outside the component so a jest spec can run it.
 */
export function markGridItems(meta) {
  meta?.items.forEach(section => section.inputs.forEach(input => {
    if (input.tagName === 'TANGY-TIMED' || input.tagName === 'TANGY-UNTIMED-GRID') {
      input.gridItem = true;
      input.gridParts = splitArray(input.value, input.columns);
    }
  }));
  return meta;
}

const splitArray = (arr, length) => Array.from({ length: arr.length % length === 0 ?
  arr.length / length : (arr.length / length) + 1}, (_, i) => arr.splice(0, length));
