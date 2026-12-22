// Ambient only. Must NOT be a real `const`: esbuild minifies the name (e.g. to `Rc`)
// and map functions stored via `.toString()` would leak the renamed identifier.
declare const emit: (key: any, value?: any) => any;

export const CaseDocs = [

]