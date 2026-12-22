/**
 * flatten / unflatten / descendant counts for location lists, in CommonJS: ports of `Loc.*` in `tangy-form/util/loc.js`
 * (an ES module the server cannot import). Semantics must stay identical to Loc's; the editor and client read the same files.
 * Node metadata is flat properties on the node (`sisId`, `formId`, ...), not under `.metadata`. Top-level nodes have `parent: 'root'`.
 */

const ROOT = 'root'

/** nested -> flat. Every node gains `level` and `parent`; `children` is emptied. */
function flatten (locationList = { locations: {}, locationsLevels: [] }) {
  const levels = [...(locationList.locationsLevels || [])]
  const locations = []

  function dig (node, levelIndex = 0) {
    if (!node.children) return
    const level = levels[levelIndex]
    for (const id of Object.keys(node.children)) {
      const child = Object.assign({}, node.children[id], { level })
      locations.push(Object.assign({}, child, { parent: node.id, children: {} }))
      dig(child, levelIndex + 1)
    }
  }

  dig({ children: locationList.locations || {}, id: ROOT }, 0)
  return Object.assign({}, locationList, { locations })
}

/** flat -> nested. Rebuilds `children` bottom-up, then keeps only the top level as the root map. */
function unflatten (flatLocationList = { locations: [], locationsLevels: [] }) {
  const levels = [...(flatLocationList.locationsLevels || [])]
  const nodes = (flatLocationList.locations || []).map(node => Object.assign({}, node))
  const childrenByParent = new Map()
  for (const node of nodes) {
    if (!childrenByParent.has(node.parent)) childrenByParent.set(node.parent, [])
    childrenByParent.get(node.parent).push(node)
  }

  for (const level of [...levels].reverse()) {
    for (const node of nodes) {
      if (node.level !== level) continue
      const children = childrenByParent.get(node.id) || []
      node.children = children.reduce((byId, child) => Object.assign(byId, { [child.id]: child }), {})
    }
  }

  const top = nodes
    .filter(node => node.level === levels[0])
    .reduce((byId, node) => Object.assign(byId, { [node.id]: node }), {})

  // The deep clone matches Loc's behaviour and, more importantly, severs the shared references the
  // bottom-up pass created, so callers cannot mutate one node through two paths.
  return JSON.parse(JSON.stringify(Object.assign({}, flatLocationList, { locations: top })))
}

/**
 * Recompute `descendantsCount` on every node: a leaf is 0, otherwise it counts leaves beneath
 * (not all descendants), matching the existing lists and the editor.
 */
function calculateDescendantCounts (locationList = {}) {
  const flat = flatten(locationList)
  const levels = [...(locationList.locationsLevels || [])]
  const childrenByParent = new Map()
  for (const node of flat.locations) {
    if (!childrenByParent.has(node.parent)) childrenByParent.set(node.parent, [])
    childrenByParent.get(node.parent).push(node)
  }

  for (const level of [...levels].reverse()) {
    for (const node of flat.locations) {
      if (node.level !== level) continue
      const children = childrenByParent.get(node.id) || []
      node.descendantsCount = children.length === 0
        ? 0
        : children.reduce((total, child) => total + (child.descendantsCount === 0 ? 1 : child.descendantsCount), 0)
    }
  }

  return unflatten(flat)
}

/**
 * A sync-scope element `{level, value}` is real only if the flattened list holds that node; a scope
 * naming a non-existent node would become a live grant once it is added, so the write boundary rejects it.
 * `flatLocations` is `flatten(list).locations`.
 */
function nodeExists (flatLocations, level, value) {
  return Array.isArray(flatLocations) && flatLocations.some(n => n.level === level && n.id === value)
}

function scopeEntryOnList (flatLocations, entry) {
  return !!entry && Array.isArray(entry.path) && entry.path.length > 0
    && entry.path.every(el => !!el && nodeExists(flatLocations, el.level, el.value))
}

module.exports = { flatten, unflatten, calculateDescendantCounts, ROOT, nodeExists, scopeEntryOnList }
