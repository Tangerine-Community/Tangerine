// Ambient only. Must NOT be a real `const`: esbuild minifies the name (e.g. to `Rc`)
// and the map functions below are stored via `.toString()`, so the renamed identifier
// leaks into the stored view and throws `ReferenceError` when PouchDB runs the map.
declare const emit: (key: any, value?: any) => any;

export const CaseHomeDocs = [
  {
    _id: '_design/case-events-by-all-days',
    views: {
      'case-events-by-all-days': {
        map: function (doc) {
          if (doc.collection === 'TangyFormResponse' && doc.type === 'case' && doc.events && doc.events.length > 0) {
            for (let event of doc.events) {
              if (event.scheduledDay) {
                emit(event.scheduledDay, { caseId: doc._id, eventId: event.id })
              }
              if (event.occuredOnDay) {
                emit(event.occuredOnDay, { caseId: doc._id, eventId: event.id })
              }
              if (event.estimatedDay) {
                emit(event.estimatedDay, { caseId: doc._id, eventId: event.id })
              }
            }
          }
        }.toString()
      }
    }
  }
]
