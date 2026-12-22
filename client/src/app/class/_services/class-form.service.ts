import {UserService} from '../../shared/_services/user.service';
import {Injectable} from '@angular/core';

// Ambient only. Must NOT be a real `const`: esbuild minifies the name (e.g. to `Rc`)
// and map functions stored via `.toString()` would leak the renamed identifier,
// throwing `ReferenceError` when PouchDB runs the map.
declare const emit: (key: any, value?: any) => any;

@Injectable({
  providedIn: 'root'
})
export class ClassFormService {

  db: any;
  databaseName: string;
  userDB: any;

  constructor(
    private userService: UserService
  ) {}

  async initialize() {
    try {
      // this.userDB  = await this.userService.getUserDatabase('tangy-class');
      this.userDB  = await this.userService.getUserDatabase();
      const designDoc = await this.userDB.get('_design/tangy-class');
      if (designDoc.version !== tangyClassDesignDoc.version) {
        console.log('Time to update _design/tangy-class');
        console.log('Removing _design/tangy-class');
        await this.userDB.remove(designDoc);
        console.log('Creating _design/tangy-class');
        await this.userDB.put(tangyClassDesignDoc);
      }
    } catch (e) {
      this.loadDesignDoc();
    }
  }
  
  // The cached database belongs to the user who opened it. On a shared tablet a different
  // user can sign in without an app restart, so a new user reopens it (2026-11-19).
  userDBFor = '';

  currentUser(): string {
    return this.userService.getCurrentUser() || '';
  }

  async initUserDB() {
    const who = this.currentUser();
    if (!this.userDB || this.userDBFor !== who) {
      this.userDB = await this.userService.getUserDatabase();
      this.userDBFor = who;
    }
  }

  async loadDesignDoc() {
    await this.initUserDB();
    await this.userDB.put(tangyClassDesignDoc);
  }

  // Would be nice if this was queue based so if two saves get called at the same time, the differentials are sequentials updated
  // into the database. Using a getter and setter for property fields, this would be one way to queue.
  async saveResponse(responseDoc) {
    let r;
    await this.initUserDB();
    if (!responseDoc._id) {
      r = await this.userDB.post(responseDoc);
    } else {
      r = await this.userDB.put(responseDoc);
    }
    return await this.userDB.get(r.id);

  }

  async getResponse(responseId) {
    await this.initUserDB();
    try {
      const doc = await this.userDB.get(responseId);
      return doc;
    } catch (e) {
      return false;
    }
  }
  async getResponsesByStudentId(studentId) {
    await this.initUserDB();
    const result = await this.userDB.query('tangy-class/responsesByStudentId', {
      key: studentId,
      include_docs: true
    });
    return result.rows;
  }
  async getResponsesByFormId(formId) {
    const r = await this.db.query('tangy-class/responsesByFormId', { key: formId, include_docs: true });
    return r.rows.map((row) => row.doc);
  }

}

const tangyClassDesignDoc = {
  // Bumped 29 -> 30 to force existing installs to recreate this design doc from the
  // corrected source: the Angular 20 build had minified the `emit` stub, corrupting the
  // stored map functions ("ReferenceError: Rc is not defined"). See updates.ts v3.32.2.
  _id: '_design/tangy-class',
  // Bumped 30 -> 31 to add teachRegistersByTypeClassCurriculumDate: attendance/
  // behavior/scores lookups now key on stable ids [type, classId, curriculumId,
  // reportDate] instead of the old free-text composite _id prefix.
  //
  // Bumped 31 -> 32 for per-subject enrolment. A student's `classId` is an ENROLMENT and may be a
  // LIST -- one class per subject, each with its own teachers. A record's `classId` is CONTEXT and
  // stays a scalar: it says which class the work was done under. So the enrolment view emits one
  // row per class a child belongs to, while the response views read the record's OWN `classId`
  // first and fall back to the embedded student snapshot only for documents written before this.
  // Reading class context out of the snapshot is what would put another subject's class on this
  // subject's result row.
  //
  // Bumped 32 -> 33 for the placement log. Reading it by scanning `responsesByFormId` with
  // `include_docs` meant parsing every row's full document on every boot to answer one question
  // per child; on a low-spec tablet that is the expensive part, and it grows with every year of
  // moves. `placementByGroupStudent` reduces to the winning row in the index instead, so the
  // device reads a three-element array per (group, student) and no documents at all.
  //
  // ⚠️ A bump replaces the WHOLE design doc, so every view here rebuilds — one pause at the first
  // query after the update, on a device that may hold a full records database.
  // Bumped 33 -> 34 to carry `fromClassId` in the placement value. A row names the group it
  // moves a child INTO, so folding on that group alone can never vacate the group she came
  // from: after a ladder promotion she read as enrolled in both. The origin is only knowable
  // from `fromClassId`, so the index has to carry it.
  version: '35',
  views: {
    /**
     * The placement log, reduced to the CURRENT placement.
     *
     * `[groupNodeId, studentId] -> [at, _id, toClassId]`, reduced with the winner. Query it with
     * `group_level: 2` and no `include_docs`; range-scan one group for a class roster, or take the
     * whole range to answer for every group at once.
     *
     * ⚠️ Ordering is the explicit `at`, then `_id` — NOT any automatic stamp, and NOT server
     * receipt order. `startUnixtime` is response-CREATION time on the device clock, so a row opened
     * Monday and finished Friday would sort as Monday. Receipt order is knowable only on the
     * server, and this has to agree exactly with `services/placement.js` or the device and the
     * server disagree about where a child is — which is the failure the placement log exists to
     * fix. See docs/roster/08-PLACEMENT-LOG.md.
     *
     * The reduce is safe to rereduce: values keep one shape in both passes, and "take the greatest
     * (at, _id)" is associative and commutative.
     */
    placementByGroupStudent: {
      map: function (doc) {
        if (doc.collection !== 'TangyFormResponse' || doc.archive || doc.archived) { return; }
        if (doc.type !== 'placement-log') { return; }
        if (!doc.studentId || !doc.groupNodeId) { return; }
        emit([doc.groupNodeId, doc.studentId], [Number(doc.at) || 0, doc._id, doc.toClassId || '', doc.fromClassId || '']);
      }.toString(),
      reduce: function (keys, values, rereduce) {
        var best = null;
        for (var i = 0; i < values.length; i++) {
          var v = values[i];
          if (!v) { continue; }
          if (!best || v[0] > best[0] || (v[0] === best[0] && v[1] > best[1])) { best = v; }
        }
        return best;
      }.toString()
    },
    teachRegistersByTypeClassCurriculumDate: {
      map: function (doc) {
        if (doc.hasOwnProperty('collection') && doc.collection === 'TangyFormResponse' && !doc.archive && !doc.archived) {
          if ((doc.type === 'attendance' || doc.type === 'behavior' || doc.type === 'scores') && doc.classId) {
            emit([doc.type, doc.classId, doc.curriculumId || '', doc.reportDate || ''], true);
          }
        }
      }.toString()
    },
    responsesForStudentRegByClassId: {
      map: function (doc) {
        if (doc.hasOwnProperty('collection') && doc.collection === 'TangyFormResponse' && !doc.archive && !doc.archived) {
          if (doc.form.id !== 'student-registration') { return; }
          let inputs = [];
          doc.items.forEach(item => inputs = [...inputs, ...item.inputs]);
          const classIdInput = inputs.find(input => (input.name === 'classId') ? true : false);
          if (classIdInput) {
            const studentNameInput = inputs.find(input => (input.name === 'student_name') ? true : false);
            // ENROLMENT is a list: one class per subject when subjects are taught by different
            // teachers, one class when a stream is taught together. A scalar is still the common
            // case and stays supported -- the array form is not a migration, both shapes coexist.
            const classIds = Array.isArray(classIdInput.value) ? classIdInput.value : [classIdInput.value];
            for (let i = 0; i < classIds.length; i++) {
              if (classIds[i]) { emit([classIds[i], studentNameInput.value], true); }
            }
          }
        }
      }.toString()
    },
    responsesByClassIdCurriculumId: {
      map: function (doc) {
        if (doc.hasOwnProperty('collection') && doc.collection === 'TangyFormResponse' && !doc.archive && !doc.archived) {
          // The record's OWN `classId` is the class the work was done under, and it wins. The
          // embedded student snapshot is a fallback for responses written before responses were
          // stamped -- it is a copy of the child's ENROLMENT, which is not the same question and is
          // already known to go stale (the Ward -> Shehia rename survived in these snapshots).
          var own = doc.classId;
          var snapshot = (doc.metadata && doc.metadata.studentRegistrationDoc)
            ? doc.metadata.studentRegistrationDoc.classId : null;
          var ids = own ? [own] : (Array.isArray(snapshot) ? snapshot : (snapshot ? [snapshot] : []));
          for (var i = 0; i < ids.length; i++) {
            if (ids[i]) { emit([ids[i], doc.form.id], true); }
          }
        }
      }.toString()
    },
    responsesByClassId: {
      map: function (doc) {
        if (doc.hasOwnProperty('collection') && doc.collection === 'TangyFormResponse' && !doc.archive && !doc.archived) {
          // See responsesByClassIdCurriculumId: record first, enrolment snapshot only as a fallback.
          var own = doc.classId;
          var snapshot = (doc.metadata && doc.metadata.studentRegistrationDoc)
            ? doc.metadata.studentRegistrationDoc.classId : null;
          var ids = own ? [own] : (Array.isArray(snapshot) ? snapshot : (snapshot ? [snapshot] : []));
          for (var i = 0; i < ids.length; i++) {
            if (ids[i]) { emit(ids[i], true); }
          }
        }
      }.toString()
    },
    responsesByStudentId: {
      map: function (doc) {
        if (doc.hasOwnProperty('collection') && doc.collection === 'TangyFormResponse' && !doc.archive && !doc.archived) {
          if (doc.hasOwnProperty('metadata') && doc.metadata.studentRegistrationDoc && doc.metadata.studentRegistrationDoc.id) {
            emit(doc.metadata.studentRegistrationDoc.id, true);
          }
        }
      }.toString()
    },
    responsesByFormId: {
      map: function (doc) {
        if (doc.collection !== 'TangyFormResponse') { return; }
        if (!doc.archive && !doc.archived) {
          emit(`${doc.form.id}`, true);
        }
      }.toString()
    }
  }
};
export { tangyClassDesignDoc };

