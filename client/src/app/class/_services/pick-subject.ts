/**
 * The subject a class opens with: `wanted` if the class has it, else the class's only subject, else none.
 * @param subjectIds the class's own subjects (curriculum form ids), as this release resolves them
 * @param wanted a saved, URL or caller subject id
 * @returns a subject id of this class, or '' when the teacher must pick one
 */
export function pickSubject(subjectIds: string[], wanted?: string | null): string {
  if (wanted && subjectIds.includes(wanted)) { return wanted; }
  return subjectIds.length === 1 ? subjectIds[0] : '';
}
