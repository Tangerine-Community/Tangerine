// Ambient only. Must NOT be a real `const`: esbuild minifies the name (e.g. to `Rc`)
// and the map functions below are stored via `.toString()`, so the renamed identifier
// leaks into the stored view and throws `ReferenceError` when PouchDB runs the map.
declare const emit: (key: any, value?: any) => any;

export const AppDocs = [
  {
    _id: '_design/byType',
    views: {
      'byType': {
        map: function (doc) {
          emit(doc.type, true)
        }.toString()
      }
    }
  }
]
