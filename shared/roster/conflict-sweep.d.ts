/** Types for `conflict-sweep.js`. See `placement-fold.d.ts` for why a hand-written .d.ts exists. */

export interface AllDocsRow {
  id?: string;
  key?: any;
  doc?: any;
}

export function planConflictPage(rows: AllDocsRow[], pageSize: number): {
  /** Documents that really carry conflicting revisions, in row order. */
  merge: any[];
  /** Where the next page starts, or null on the last page. */
  nextStartkey: any;
  /** True when fewer rows came back than were asked for. */
  lastPage: boolean;
};
