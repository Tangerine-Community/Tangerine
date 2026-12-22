/**
 * The `tangy-class` design doc views: every view must honour `doc.archive`.
 * Runs the real map strings off the exported design doc (`mapOf` injects `emit`, as CouchDB does).
 * The archive sweep loops over all declared views, so a new view without the guard fails.
 */
import { tangyClassDesignDoc } from './class-form.service';

type Emitted = Array<[any, any]>;

/** Rebuild a stored map function with `emit` in scope, the way CouchDB evaluates it. */
function mapOf(source: string): (doc: any) => Emitted {
  return (doc: any) => {
    const emitted: Emitted = [];
    const emit = (key: any, value: any) => { emitted.push([key, value]); };
    // eslint-disable-next-line no-new-func
    const fn = new Function('emit', 'return (' + source + ')')(emit);
    fn(doc);
    return emitted;
  };
}

const views = () => (tangyClassDesignDoc as any).views as Record<string, { map: string }>;

/** A document shaped to satisfy each view's own conditions, so "no emit" can only mean the archive guard. */
const FIXTURES: Record<string, any> = {
  placementByGroupStudent: {
    _id: 'placement-log_s1_0_seed1', collection: 'TangyFormResponse', type: 'placement-log',
    studentId: 's1', groupNodeId: 'grade2-awali', at: 0, toClassId: 'class-1', fromClassId: ''
  },
  teachRegistersByTypeClassCurriculumDate: {
    _id: 'r1', collection: 'TangyFormResponse', type: 'attendance',
    classId: 'class-1', curriculumId: 'form-maths', reportDate: '2026-08-25'
  },
  responsesForStudentRegByClassId: {
    _id: 'stu1', collection: 'TangyFormResponse', form: { id: 'student-registration' },
    items: [{ inputs: [{ name: 'student_name', value: 'Amina' }, { name: 'classId', value: 'class-1' }] }]
  },
  responsesByClassIdCurriculumId: {
    _id: 'r2', collection: 'TangyFormResponse', form: { id: 'form-maths' }, classId: 'class-1', items: []
  },
  responsesByClassId: {
    _id: 'r3', collection: 'TangyFormResponse', form: { id: 'form-maths' }, classId: 'class-1', items: []
  },
  responsesByStudentId: {
    _id: 'r4', collection: 'TangyFormResponse', form: { id: 'form-maths' }, items: [],
    metadata: { studentRegistrationDoc: { id: 'stu1' } }
  },
  responsesByFormId: {
    _id: 'r5', collection: 'TangyFormResponse', form: { id: 'form-maths' }, items: []
  }
};

describe('tangy-class design doc', () => {
  it('declares a fixture for every view, so the sweep below cannot silently skip one', () => {
    // Guards the guard: a new view with no fixture would otherwise be "covered" by testing nothing.
    expect(Object.keys(views()).sort()).toEqual(Object.keys(FIXTURES).sort());
  });

  it('has a version, and it is a string -- a bump replaces the WHOLE doc and rebuilds every view', () => {
    expect(typeof (tangyClassDesignDoc as any).version).toBe('string');
  });

  describe('every view emits for a live document', () => {
    Object.keys(FIXTURES).forEach(name => {
      it(name + ' emits', () => {
        // If this fails the fixture has drifted from the map, which would make the archive sweep vacuous.
        expect(mapOf(views()[name].map)(FIXTURES[name]).length).toBeGreaterThan(0);
      });
    });
  });

  describe('NO view emits for an archived document', () => {
    // THE POINT OF THIS FILE. Archiving is how a record is hidden from a tablet; a view that ignores the
    // flag delivers it anyway.
    Object.keys(FIXTURES).forEach(name => {
      it(name + ' is silent when doc.archive is true', () => {
        const archived = Object.assign({}, FIXTURES[name], { archive: true });
        expect(mapOf(views()[name].map)(archived)).toEqual([]);
      });
    });
  });

  describe('NO view emits for a document archived by `archived` alone', () => {
    // TWO FLAGS, ONE STATE (owner, 2026-11-09): the editor's Archive button sets only `archived`, and
    // `archive` is to be retired in favour of it (TBD, parked). Either flag hides the record.
    Object.keys(FIXTURES).forEach(name => {
      it(name + ' is silent when doc.archived is true', () => {
        const archived = Object.assign({}, FIXTURES[name], { archived: true });
        expect(mapOf(views()[name].map)(archived)).toEqual([]);
      });
      it(name + ' still emits when archived is false', () => {
        expect(mapOf(views()[name].map)(Object.assign({}, FIXTURES[name], { archived: false })).length)
          .toBeGreaterThan(0);
      });
    });
  });

  describe('only a literal true archives -- the flag is deleted, never set false', () => {
    // `applyStatus` DELETES the key when a record goes active again, and `enableDoc` does the same. A view
    // that treated `false` as archived would hide every record a device had ever re-enabled, so both the
    // false and the absent shape must still render.
    Object.keys(FIXTURES).forEach(name => {
      it(name + ' still emits when archive is false or absent', () => {
        expect(mapOf(views()[name].map)(Object.assign({}, FIXTURES[name], { archive: false })).length)
          .toBeGreaterThan(0);
        const doc = Object.assign({}, FIXTURES[name]);
        delete doc.archive;
        expect(mapOf(views()[name].map)(doc).length).toBeGreaterThan(0);
      });
    });
  });

  describe('enrolment is a LIST as well as a scalar', () => {
    // Per-subject teaching: one child, one class per subject. A regression to scalar-only would drop every
    // class after the first, which looks like a child who left her other subjects.
    it('responsesForStudentRegByClassId emits one row per class', () => {
      const doc = {
        _id: 'stu1', collection: 'TangyFormResponse', form: { id: 'student-registration' },
        items: [{ inputs: [
          { name: 'student_name', value: 'Amina' },
          { name: 'classId', value: ['class-maths', 'class-science'] }
        ] }]
      };
      const keys = mapOf(views()['responsesForStudentRegByClassId'].map)(doc).map(e => e[0][0]);
      expect(keys).toEqual(['class-maths', 'class-science']);
    });

    it('and emits nothing for that same multi-class child once archived', () => {
      const doc = {
        _id: 'stu1', collection: 'TangyFormResponse', form: { id: 'student-registration' }, archive: true,
        items: [{ inputs: [
          { name: 'student_name', value: 'Amina' },
          { name: 'classId', value: ['class-maths', 'class-science'] }
        ] }]
      };
      expect(mapOf(views()['responsesForStudentRegByClassId'].map)(doc)).toEqual([]);
    });
  });

  describe('a record OWN classId wins over the embedded enrolment snapshot', () => {
    // The snapshot is a copy of the child's enrolment, not the class the work was done under, and it is
    // known to go stale. Reading it first is what puts another subject's class on this subject's row.
    it('responsesByClassId prefers doc.classId', () => {
      const doc = {
        _id: 'r3', collection: 'TangyFormResponse', form: { id: 'form-maths' }, classId: 'class-actual',
        items: [], metadata: { studentRegistrationDoc: { classId: 'class-stale' } }
      };
      expect(mapOf(views()['responsesByClassId'].map)(doc).map(e => e[0])).toEqual(['class-actual']);
    });

    it('and falls back to the snapshot only when the record carries none', () => {
      const doc = {
        _id: 'r3', collection: 'TangyFormResponse', form: { id: 'form-maths' },
        items: [], metadata: { studentRegistrationDoc: { classId: 'class-stale' } }
      };
      expect(mapOf(views()['responsesByClassId'].map)(doc).map(e => e[0])).toEqual(['class-stale']);
    });
  });

  describe('non-Tangerine documents are ignored', () => {
    it('a doc with no collection field emits from no view', () => {
      Object.keys(FIXTURES).forEach(name => {
        const doc = Object.assign({}, FIXTURES[name]);
        delete doc.collection;
        expect(mapOf(views()[name].map)(doc)).toEqual([]);
      });
    });
  });
});
