/**
 * Types for `placement-fold.js` (plain CommonJS, shared by the server and the Angular build); lets the client import it without `allowJs`.
 */

export interface DeclaredSet {
  /** `<gradeId>::<setName>` — scoped to the grade, so two grades declaring `levels` are not alternatives. */
  setKey: string;
  /** Position within the set. `null` when the group declares none; it then never beats a declared order. */
  order: number | null;
}

export interface PlacementRow {
  _id?: string;
  studentId?: string;
  groupNodeId?: string;
  fromClassId?: string;
  toClassId?: string;
  /** Epoch milliseconds, or an ISO string — both are tolerated. */
  at?: number | string;
}

export type GroupOf = (classId: string) => string;
export type SetOf = (groupNodeId: string) => DeclaredSet | null;

export function atMs(value: any): number;

export function beatsInSet(
  row: PlacementRow, declared: DeclaredSet | null,
  heldRow: PlacementRow, heldDeclared: DeclaredSet | null
): boolean;

export function collapseExclusiveSets(
  moved: PlacementRow[], setOf: SetOf | null
): { moved: PlacementRow[], placedSetKeys: Set<string> };

export function foldEnrolments(args: {
  base: string[],
  moved: PlacementRow[],
  groupOf: GroupOf,
  setOf: SetOf | null
}): string[];

/** The class an assessment sent the child to, scoped to the assessed group's set. `''` = none held. */
export function destinationInSet(args: {
  assessedGroup: string,
  current: string[],
  groupOf: GroupOf,
  setOf: SetOf | null
}): string;

export function winnersInSetByStudent(
  rows: PlacementRow[], setOf: SetOf | null, setKey: string
): Map<string, PlacementRow>;
