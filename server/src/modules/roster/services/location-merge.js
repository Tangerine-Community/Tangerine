/**
 * Merge canonical `org` rows into a location list (pure, no I/O); also used for dimension lists.
 * Match by supplied id only, never by name. Never change an existing node's `id` or `parent`
 * (moves are reported). `tobedeleted` sets `inactive: true`, nothing is removed. Re-runs are `unchanged`.
 */

const { flatten, calculateDescendantCounts, ROOT } = require('./loc-tree')
const { shortIdFrom, collectTakenIds, usableAsNodeId } = require('./ids')
const {
  createReport, count, addError, addWarning, addUnsafe, addDiff, finalize, OUTCOME
} = require('./report')

const CODE = {
  UNKNOWN_LEVEL: 'UNKNOWN_LEVEL',
  MISSING_NAME: 'MISSING_NAME',
  MISSING_SOURCED_ID: 'MISSING_SOURCED_ID',
  PARENT_NOT_FOUND: 'PARENT_NOT_FOUND',
  PARENT_MISMATCH: 'PARENT_MISMATCH',
  PARENT_LEVEL_INVALID: 'PARENT_LEVEL_INVALID',
  ALREADY_INACTIVE: 'ALREADY_INACTIVE',
  NOT_FOUND_FOR_REMOVAL: 'NOT_FOUND_FOR_REMOVAL',
  DUPLICATE_ROW: 'DUPLICATE_ROW',
  // The add-on's level claim is checked against the level the parent ids actually resolve at;
  // a wrong claim is silent and destructive (creates bogus nodes).
  LEVEL_LIKELY_WRONG: 'LEVEL_LIKELY_WRONG',
  // The same sourcedId used at two levels. Lookup is level-scoped so it is never ambiguous to the
  // merge, but it is ambiguous to every human and to any other system reading the export.
  CROSS_LEVEL_DUPLICATE: 'CROSS_LEVEL_DUPLICATE',
  AMBIGUOUS_SOURCED_ID: 'AMBIGUOUS_SOURCED_ID',
  LIST_DUPLICATE_SOURCED_ID: 'LIST_DUPLICATE_SOURCED_ID',
  PARENT_INACTIVE: 'PARENT_INACTIVE',
  // A new node that looks like a sibling already there. Needs a decision, never a silent creation.
  POSSIBLE_DUPLICATE: 'POSSIBLE_DUPLICATE',
  // The supplied code could not be used as the node id, so one was generated.
  GENERATED_ID: 'GENERATED_ID'
}

/**
 * A node's own keys: `{parent, label, id, level, children, descendantsCount}`. The import adds
 * nothing here; the ministry code and mapped columns live under `metadata`.
 */
const RESERVED_NODE_KEYS = new Set(['id', 'label', 'level', 'parent', 'children', 'descendantsCount'])

/** Where a ministry code lives when it is not the node id itself. */
const SOURCED_ID_KEY = 'sisId'

const norm = value => String(value === undefined || value === null ? '' : value).trim()
const labelKey = value => norm(value).toLowerCase()

/**
 * A node's ministry code, wherever it is.
 *
 * `metadata.sisId` is where the import puts it. The top-level `sisId` is read too, because earlier
 * imports wrote it there and those nodes must keep matching rather than duplicate.
 */
function sourcedIdOf (node) {
  const fromMetadata = node.metadata && node.metadata[SOURCED_ID_KEY]
  return norm(fromMetadata !== undefined && fromMetadata !== '' ? fromMetadata : node[SOURCED_ID_KEY])
}

/**
 * @param {object}   args
 * @param {object}   args.locationList - nested list, as stored on disk
 * @param {object[]} args.rows - canonical `org` rows
 * @param {object}   [args.options]
 * @param {boolean}  [args.options.dryRun] - when true the returned list is still computed but callers
 *                                           are expected to discard it; the report is the point
 * @returns {{locationList: object, report: object, changed: boolean}}
 */
function mergeLocationList ({ locationList, rows = [], options = {} }) {
  const report = createReport()
  const levels = [...(locationList.locationsLevels || [])]
  const levelByLower = new Map(levels.map(level => [level.toLowerCase(), level]))

  const flat = flatten(locationList)
  // Work on copies so a caller's list is never mutated, even on the error paths.
  const nodes = flat.locations.map(node => Object.assign({}, node))
  const taken = collectTakenIds(nodes)

  const byId = new Map(nodes.map(node => [node.id, node]))
  const bySisId = new Map()          // `${level}::${sisId}` -> node
  const byNodeId = new Map()         // `${level}::${id}` -> node; the fallback, see below
  const byLabel = new Map()          // `${level}::${parent}::${label}` -> node
  // Every sourcedId, ignoring level, so we can say "that id is a District" instead of "not found".
  const anyLevel = new Map()         // sourcedId -> Map(level -> node)
  const noteAnyLevel = (sourcedId, node) => {
    const key = norm(sourcedId)
    if (key === '') return
    if (!anyLevel.has(key)) anyLevel.set(key, new Map())
    if (!anyLevel.get(key).has(node.level)) anyLevel.get(key).set(node.level, node)
  }
  for (const node of nodes) {
    const code = sourcedIdOf(node)
    if (code !== '') {
      bySisId.set(`${node.level}::${code}`, node)
      noteAnyLevel(code, node)
    }
    byNodeId.set(`${node.level}::${norm(node.id)}`, node)
    noteAnyLevel(node.id, node)
    byLabel.set(`${node.level}::${node.parent}::${labelKey(node.label)}`, node)
  }

  // Siblings, so a creation can be compared against what is already in the same place. Kept current
  // as rows are created, or two near-identical rows in one file would both go in.
  const siblings = new Map()   // `${level}::${parent}` -> node[]
  const siblingsOf = (level, parent) => siblings.get(`${level}::${parent}`) || []
  const noteSibling = node => {
    const key = `${node.level}::${node.parent}`
    if (!siblings.has(key)) siblings.set(key, [])
    siblings.get(key).push(node)
  }
  nodes.forEach(noteSibling)

  /** Levels, other than `except`, at which a sourcedId already exists. */
  const otherLevelsFor = (sourcedId, except) =>
    [...(anyLevel.get(norm(sourcedId)) || new Map()).keys()].filter(level => level !== except)

  // Ids the STORED list already reuses across levels. Reported once for the batch: it is a pre-existing
  // data problem the operator cannot see anywhere else, and it makes an id an unreliable key.
  for (const [sourcedId, levelsHere] of anyLevel) {
    if (levelsHere.size > 1) {
      addWarning(report, {
        code: CODE.LIST_DUPLICATE_SOURCED_ID, field: 'sourcedId', value: sourcedId,
        message:
          `The id "${sourcedId}" is already used at more than one level of this list ` +
          `(${[...levelsHere.keys()].join(', ')}). Matching stays level-by-level so this import is not ` +
          'ambiguous, but the id cannot identify a place on its own -- worth correcting at the source.'
      })
    }
  }

  /**
   * A sourcedId may be a node's own `id` (older lists carry the SIS code as the id, and the export
   * emits `sisId || id`). `sisId` still wins over an incidental id collision.
   */
  const findBySourcedId = (level, sourcedId) =>
    bySisId.get(`${level}::${sourcedId}`) || byNodeId.get(`${level}::${sourcedId}`)

  // Rows created during THIS merge, so a child can reference a parent from the same batch.
  const seenRowKeys = new Set()
  const seenSourcedIdLevels = new Map()   // sourcedId -> the level it was first claimed at
  // Rows whose parent id resolved at an unexpected level, keyed by that level. If a file does this
  // consistently, the picker is wrong rather than the data.
  const parentsAtWrongLevel = new Map()
  let changed = false

  // Order rows so a parent is always processed before its children. A file may list them in any
  // order, and repeated passes are cheaper than asking the caller to sort.
  const ordered = orderRowsParentsFirst(rows)

  for (const { row, rowIndex } of ordered) {
    const level = levelByLower.get(norm(row.type).toLowerCase())
    if (!level) {
      addError(report, {
        row, rowIndex, code: CODE.UNKNOWN_LEVEL, field: 'type', value: row.type,
        message: `"${row.type}" is not a level of this list. Expected one of: ${levels.join(', ')}.`
      })
      continue
    }

    const sisId = norm(row.sourcedId)
    if (sisId === '') {
      addError(report, {
        row, rowIndex, code: CODE.MISSING_SOURCED_ID, field: 'sourcedId',
        message: 'Every row needs a sourcedId -- it is the key re-import matches on.'
      })
      continue
    }

    const rowKey = `${level}::${sisId}`
    if (seenRowKeys.has(rowKey)) {
      addError(report, {
        row, rowIndex, code: CODE.DUPLICATE_ROW, field: 'sourcedId', value: sisId,
        message: `sourcedId "${sisId}" appears more than once at level ${level} in this batch.`
      })
      continue
    }
    seenRowKeys.add(rowKey)

    // The same id claimed at two levels within one file is a mistake in the file -- most often a wide
    // sheet mapped level by level where the wrong id column was picked on one of the passes.
    const claimedAt = seenSourcedIdLevels.get(sisId)
    if (claimedAt !== undefined && claimedAt !== level) {
      addError(report, {
        row, rowIndex, code: CODE.CROSS_LEVEL_DUPLICATE, field: 'sourcedId', value: sisId,
        message: `"${sisId}" is used in this batch as a ${claimedAt} as well as a ${level}. One id cannot be both.`
      })
      continue
    }
    seenSourcedIdLevels.set(sisId, level)

    // An id that exists at this level AND another is not ambiguous to us, but it is to a reader.
    const alsoAt = otherLevelsFor(sisId, level)
    if (alsoAt.length > 0) {
      addWarning(report, {
        row, rowIndex, code: CODE.AMBIGUOUS_SOURCED_ID, field: 'sourcedId', value: sisId,
        message: `"${sisId}" also names a ${alsoAt.join(' and a ')} in this list. Matched as a ${level}.`
      })
    }

    // --- resolve the parent -------------------------------------------------------------------
    const levelIndex = levels.indexOf(level)
    const parentSisId = norm(row.parentSourcedId)
    let parentId = ROOT

    if (levelIndex === 0) {
      if (parentSisId !== '') {
        addError(report, {
          row, rowIndex, code: CODE.PARENT_LEVEL_INVALID, field: 'parentSourcedId', value: parentSisId,
          message: `${level} is the top level of this list, so it cannot have a parent.`
        })
        continue
      }
    } else {
      if (parentSisId === '') {
        addError(report, {
          row, rowIndex, code: CODE.PARENT_NOT_FOUND, field: 'parentSourcedId',
          message: `${level} needs a parentSourcedId naming its ${levels[levelIndex - 1]}.`
        })
        continue
      }
      const expectedParentLevel = levels[levelIndex - 1]
      const parentNode = findBySourcedId(expectedParentLevel, parentSisId)
      if (!parentNode) {
        // Before saying "not found", look for that id anywhere. If it IS a place, just not the level
        // we expected, then the row's own level is almost certainly mis-declared -- and we can say
        // which level would have been right.
        const foundAt = otherLevelsFor(parentSisId, expectedParentLevel)
        if (foundAt.length > 0) {
          const impliedLevel = foundAt
            .map(level => levels[levels.indexOf(level) + 1])
            .filter(Boolean)
            .join(' or ')
          parentsAtWrongLevel.set(foundAt[0], (parentsAtWrongLevel.get(foundAt[0]) || 0) + 1)
          addError(report, {
            row, rowIndex, code: CODE.LEVEL_LIKELY_WRONG, field: 'parentSourcedId', value: parentSisId,
            message:
              `"${parentSisId}" is a ${foundAt.join(' and a ')} in this list, not a ${expectedParentLevel}. ` +
              (impliedLevel
                ? `These rows were declared as ${level}; on that parent they would be ${impliedLevel}. ` +
                  'Change "These rows describe" and preview again.'
                : `A ${foundAt[0]} is the deepest level of this list, so nothing can sit under it.`)
          })
          continue
        }
        addError(report, {
          row, rowIndex, code: CODE.PARENT_NOT_FOUND, field: 'parentSourcedId', value: parentSisId,
          message: `No ${expectedParentLevel} with sourcedId "${parentSisId}" exists or was created in this batch.`
        })
        continue
      }
      // Importing under a place someone deactivated is allowed -- reactivating is a separate decision --
      // but it is never what an operator meant to do silently.
      if (parentNode.inactive === true) {
        addWarning(report, {
          row, rowIndex, code: CODE.PARENT_INACTIVE, field: 'parentSourcedId', value: parentSisId,
          message: `${expectedParentLevel} "${parentNode.label}" is marked inactive, and this row is being placed under it.`
        })
      }
      parentId = parentNode.id
    }

    // Find the existing node: the id is the only key, never a name (a different id is a new place,
    // reported as POSSIBLE_DUPLICATE). `tobedeleted` may still match by name; it creates nothing.
    const existing = findBySourcedId(level, sisId)
    const removing = norm(row.status).toLowerCase() === 'tobedeleted'
    const existingForRemoval = existing ||
      (removing ? byLabel.get(`${level}::${parentId}::${labelKey(row.name)}`) : undefined)

    if (removing) {
      if (!existingForRemoval) {
        addWarning(report, {
          row, rowIndex, code: CODE.NOT_FOUND_FOR_REMOVAL, field: 'sourcedId', value: sisId,
          message: `Nothing to deactivate -- no ${level} matched "${row.name || sisId}".`
        })
        count(report, OUTCOME.SKIPPED)
        continue
      }
      if (existingForRemoval.inactive === true) {
        addWarning(report, {
          row, rowIndex, code: CODE.ALREADY_INACTIVE, field: 'sourcedId', value: sisId,
          message: `${level} "${existingForRemoval.label}" is already inactive.`
        })
        count(report, OUTCOME.UNCHANGED)
        continue
      }
      existingForRemoval.inactive = true
      changed = true
      count(report, OUTCOME.UPDATED)
      continue
    }

    const name = norm(row.name)
    if (name === '') {
      addError(report, {
        row, rowIndex, code: CODE.MISSING_NAME, field: 'name',
        message: `${level} needs a name.`
      })
      continue
    }

    if (existing) {
      // A node whose sisId matches but whose parent differs has MOVED. We report it and leave it
      // alone: silently re-parenting would relocate every document already stamped beneath it.
      if (existing.parent !== parentId) {
        addError(report, {
          row,
          rowIndex,
          code: CODE.PARENT_MISMATCH,
          field: 'parentSourcedId',
          value: parentSisId,
          message:
            `${level} "${existing.label}" already exists under a different parent. ` +
            'Moving a node would relocate every record stamped beneath it, so this is reported ' +
            'rather than applied -- use the transfer endpoint if the move is intended.'
        })
        continue
      }

      // Metadata copied separately: a shallow copy would share the container, and every metadata
      // change would then be invisible to the diff -- the exact class of silence we just fixed.
      const before = Object.assign({}, existing, { metadata: Object.assign({}, existing.metadata) })
      // Surrounding spaces are not a rename: the export trims names, so re-importing it must change nothing.
      if (norm(existing.label) !== name) existing.label = name
      applyMetadata(existing, row)
      // Only a row that states a status revives a deactivated node; no status leaves it as is.
      // A blank in a mapped status column means active.
      if (existing.inactive === true && 'status' in row) delete existing.inactive

      const changes = fieldChanges(before, existing)
      if (changes.length === 0) {
        count(report, OUTCOME.UNCHANGED)
      } else {
        changed = true
        count(report, OUTCOME.UPDATED)
        addDiff(report, {
          row, rowIndex, kind: 'updated', level, sourcedId: sisId, name,
          parentLabel: (byId.get(parentId) || {}).label,
          changes
        })
      }
      // Keep the indexes usable for later rows in this same batch.
      bySisId.set(rowKey, existing)
      byLabel.set(`${level}::${parentId}::${labelKey(name)}`, existing)
      continue
    }

    // Create: a distinct id is a distinct place. A similar sibling name is warned, never refused
    // or resolved by guessing.
    const twin = findSiblingTwin(siblingsOf(level, parentId), name)
    if (twin) {
      addWarning(report, {
        row, rowIndex, code: CODE.POSSIBLE_DUPLICATE, field: 'name', value: name,
        message:
          `Created next to "${twin.node.label}" (id ${twin.node.id}) under the same ` +
          `${levelIndex > 0 ? levels[levelIndex - 1] : 'parent'} -- ${twin.reason}. If they are the ` +
          'same place, deactivate one and re-import under the id it already has, which makes it a rename.'
      })
    }

    // Prefer the supplied code as the node id; fall back (and report it) only when the code is
    // already in use or not URL/index safe.
    let id = sisId
    if (!usableAsNodeId(sisId) || taken.has(sisId)) {
      id = shortIdFrom(rowKey, taken)
      addWarning(report, {
        row, rowIndex, code: CODE.GENERATED_ID, field: 'sourcedId', value: sisId,
        message: taken.has(sisId)
          ? `"${sisId}" is already the id of another node in this list, so "${id}" was generated. ` +
            'Your code is kept in this node\'s metadata and still matches on re-import.'
          : `"${sisId}" cannot be used as a node id (letters, digits, dot, dash and underscore only), ` +
            `so "${id}" was generated. Your code is kept in this node's metadata.`
      })
    }
    taken.add(id)
    // Stock keys only. `descendantsCount` is added by calculateDescendantCounts at the end.
    const node = { parent: parentId, label: name, id, level, children: {} }
    // Redundant when the id already IS the code; recorded when it differs so re-import still matches.
    if (id !== sisId) setMetadata(node, SOURCED_ID_KEY, sisId)
    applyMetadata(node, row)
    nodes.push(node)
    byId.set(id, node)
    bySisId.set(rowKey, node)
    byNodeId.set(`${level}::${norm(id)}`, node)
    byLabel.set(`${level}::${parentId}::${labelKey(name)}`, node)
    noteSibling(node)
    noteAnyLevel(id, node)
    if (id !== sisId) noteAnyLevel(sisId, node)
    changed = true
    count(report, OUTCOME.CREATED)
    addDiff(report, {
      row, rowIndex, kind: 'created', level, sourcedId: sisId, name,
      parentLabel: (byId.get(parentId) || {}).label
    })
  }

  // One sentence for the whole batch when the level looks wrong across it, so the operator reads a
  // diagnosis instead of counting 48 identical row errors.
  if (parentsAtWrongLevel.size > 0) {
    const [actualParentLevel, howMany] = [...parentsAtWrongLevel.entries()]
      .sort((a, b) => b[1] - a[1])[0]
    const impliedLevel = levels[levels.indexOf(actualParentLevel) + 1]
    addWarning(report, {
      code: CODE.LEVEL_LIKELY_WRONG, field: 'type',
      message:
        `${howMany} of ${rows.length} rows point at a ${actualParentLevel} as their parent. ` +
        (impliedLevel ? `On that parent they are ${impliedLevel}. ` : '') +
        'Nothing has been written -- change the level and preview again.'
    })
  }

  finalize(report, rows.length)

  const merged = calculateDescendantCounts(
    Object.assign({}, locationList, unflattenForOutput(locationList, nodes))
  )

  return { locationList: merged, report, changed }
}

/**
 * Does a name look like an existing sibling? Conservative: no rule may treat a single differing
 * token as noise (`... A` vs `... B` are different schools), and no fuzzy distance.
 */
function findSiblingTwin (siblingNodes, name) {
  const mine = normaliseName(name)
  const myTokens = new Set(mine.split(' ').filter(Boolean))
  for (const node of siblingNodes) {
    const theirs = normaliseName(node.label)
    if (theirs === '' || mine === '') continue
    if (theirs === mine) {
      return { node, reason: 'the names differ only in punctuation, spacing or accents' }
    }
    const theirTokens = new Set(theirs.split(' ').filter(Boolean))
    if (theirTokens.size === myTokens.size && [...myTokens].every(token => theirTokens.has(token))) {
      return { node, reason: 'the same words in a different order' }
    }
    const [small, large] = myTokens.size <= theirTokens.size
      ? [myTokens, theirTokens] : [theirTokens, myTokens]
    if (small.size > 0 && [...small].every(token => large.has(token))) {
      return { node, reason: `"${node.label}" is contained in the other name` }
    }
  }
  return null
}

/** Lowercase, strip accents, reduce anything that is not a letter or digit to one space. */
function normaliseName (value) {
  return norm(value)
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
}

/**
 * Which properties differ, so the report can say `label: MKOKOTONI -> MKOKOTONI PRIMARY`.
 *
 * `children` is skipped: it is structure, it is never touched by a merge, and stringifying a whole
 * subtree into a diff row would be useless to read.
 */
function fieldChanges (before, after) {
  const changes = []
  const compare = (from, to, prefix) => {
    for (const field of new Set([...Object.keys(from || {}), ...Object.keys(to || {})])) {
      if (prefix === '' && field === 'children') continue
      // Metadata is reported one key at a time -- `metadata: {...} -> {...}` would be unreadable, and
      // a single added column is exactly what an operator needs to see.
      if (prefix === '' && field === 'metadata') {
        compare(from.metadata, to.metadata, 'metadata.')
        continue
      }
      const a = (from || {})[field]
      const b = (to || {})[field]
      if (JSON.stringify(a) !== JSON.stringify(b)) changes.push({ field: prefix + field, from: a, to: b })
    }
  }
  compare(before, after, '')
  return changes
}

/** One roster-owned property, inside the node's metadata container. */
function setMetadata (node, key, value) {
  if (!node.metadata || typeof node.metadata !== 'object') node.metadata = {}
  node.metadata[key] = value
  return node
}

/**
 * Write a row's mapped columns into the node's `metadata`, never onto the node itself, so a
 * column named `level` or `parent` cannot collide with the node's own keys.
 */
function applyMetadata (node, row) {
  const metadata = row.metadata || {}
  for (const key of Object.keys(metadata)) {
    const value = metadata[key]
    if (value === undefined) continue
    setMetadata(node, key, value)
  }
  if (row.identifier !== undefined && norm(row.identifier) !== '') {
    setMetadata(node, 'identifier', norm(row.identifier))
  }
  return node
}

/** Rebuild the nested shape from our working array. Kept separate so `mergeLocationList` reads cleanly. */
function unflattenForOutput (locationList, nodes) {
  const { unflatten } = require('./loc-tree')
  return unflatten(Object.assign({}, locationList, { locations: nodes }))
}

/**
 * Stable sort so every parent precedes its children; rows with an unmet parent keep their
 * position and are reported as PARENT_NOT_FOUND.
 */
function orderRowsParentsFirst (rows) {
  const indexed = rows.map((row, rowIndex) => ({ row, rowIndex }))
  const produced = new Set()
  for (const { row } of indexed) {
    // Nothing is "produced" yet; this pass only records which sourcedIds the batch can satisfy.
    if (row && row.sourcedId !== undefined) produced.add(norm(row.sourcedId))
  }

  const emitted = []
  const remaining = [...indexed]
  const satisfied = new Set()
  let progress = true

  while (remaining.length > 0 && progress) {
    progress = false
    for (let i = 0; i < remaining.length; i++) {
      const entry = remaining[i]
      const parent = norm(entry.row && entry.row.parentSourcedId)
      // Ready when it has no parent in this batch at all (top level, or a parent that already exists
      // in the stored list) or when that parent has already been emitted.
      const ready = parent === '' || !produced.has(parent) || satisfied.has(parent)
      if (ready) {
        emitted.push(entry)
        satisfied.add(norm(entry.row && entry.row.sourcedId))
        remaining.splice(i, 1)
        i--
        progress = true
      }
    }
  }

  // Cycles or unsatisfiable parents: keep them, in order, so they are reported not dropped.
  return emitted.concat(remaining)
}

module.exports = {
  mergeLocationList, orderRowsParentsFirst, fieldChanges, findSiblingTwin, normaliseName, CODE, RESERVED_NODE_KEYS
}
