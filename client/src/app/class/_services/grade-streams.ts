/** A class's stream as a comparable key: trimmed and upper-cased, '' when the class has none. */
export function streamKey(value: any): string {
  return value === undefined || value === null ? '' : String(value).trim().toUpperCase();
}

/**
 * The grade choices: one per grade and stream, grades in first-seen order, streams sorted.
 * A choice is labelled with the class name its stream's classes all share, else "<grade>-<stream>";
 * a one-stream grade and the classes without a stream keep the grade's label.
 * @param rows one per class: its grade id and label, stream and class name
 * @returns `{id: grade id, label, stream: stream key}` per choice
 */
export function gradeStreamChoices(
  rows: Array<{ gradeId: string; gradeLabel: string; stream: any; name: any }>
): Array<{ id: string; label: string; stream: string }> {
  const grades = new Map<string, { label: string; names: Map<string, Set<string>> }>();
  for (const r of rows || []) {
    if (!r || !r.gradeId) { continue; }
    if (!grades.has(r.gradeId)) { grades.set(r.gradeId, { label: r.gradeLabel, names: new Map() }); }
    const names = grades.get(r.gradeId).names;
    const s = streamKey(r.stream);
    if (!names.has(s)) { names.set(s, new Set()); }
    names.get(s).add(String(r.name || '').trim());
  }
  const out = [];
  grades.forEach((g, id) => {
    const streams = Array.from(g.names.keys()).sort();
    streams.forEach(s => {
      const names = g.names.get(s);
      const shared = names.size === 1 ? Array.from(names)[0] : '';
      const fallback = streams.length > 1 && s ? `${g.label}-${s}` : g.label;
      out.push({ id, label: shared || fallback, stream: s });
    });
  });
  return out;
}

/**
 * The classes of one grade that belong to a stream. No stream given, or a grade with one stream,
 * returns them all.
 * @param classes the grade's classes
 * @param docOf the class doc of an entry
 * @param stream the stream to keep
 */
export function classesInStream<T>(classes: T[], docOf: (c: T) => any, stream?: string): T[] {
  const keyOf = (c: T) => streamKey(docOf(c) && docOf(c).stream);
  if (stream === undefined || stream === null || new Set(classes.map(keyOf)).size < 2) { return classes; }
  return classes.filter(c => keyOf(c) === streamKey(stream));
}

/**
 * A class's grade title: "<grade>-<stream>" when its grade has more than one stream, else the grade label.
 * @param gradeLabel the grade's label
 * @param doc the class doc
 * @param gradeDocs the class docs of the same grade
 */
export function gradeTitle(gradeLabel: string, doc: any, gradeDocs: any[]): string {
  const s = streamKey(doc && doc.stream);
  const streams = new Set((gradeDocs || []).map(d => streamKey(d && d.stream)));
  return s && streams.size > 1 ? `${gradeLabel}-${s}` : gradeLabel;
}
