// The single seam to the core app: the public TeachApiService, exposed by the
// core on window.T.teach. Every data/navigation call in this app goes through it.
export function teach() { return window.T && window.T.teach; }
