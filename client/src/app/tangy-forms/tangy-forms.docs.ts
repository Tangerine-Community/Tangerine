// Ambient only. Must NOT be a real `const`: esbuild minifies the name (e.g. to `Rc`)
// and the map functions below are stored via `.toString()`, so the renamed identifier
// leaks into the stored view and throws `ReferenceError` when PouchDB runs the map.
declare const emit: (key: any, value?: any) => any;

export const TangyFormsDocs = [
  {
    _id: '_design/responsesUnLockedAndNotUploaded',
    views: {
      'responsesUnLockedAndNotUploaded': {
        map: function (doc) {
          if (doc.collection === 'TangyFormResponse' && doc.complete === false && (!doc.uploadDatetime || doc.lastModified > doc.uploadDatetime)) {
            emit(doc.form.id, true)
          }
        }.toString()
      }
    }
  }
]
