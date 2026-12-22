/**
 * What `GET /nest/group/read/:groupId` and `GET /nest/group/list` may carry out of a group document.
 * Those routes are ungated (any signed-in user), so this is an allow-list: new group fields stay hidden
 * until added here. Everything else is read through its own gated route.
 */
function publicGroupView (group) {
  if (!group) { return group }
  const view = { _id: group._id, label: group.label }
  if (group.created !== undefined) { view.created = group.created }
  const mode = group.config && group.config.improvedSync && group.config.improvedSync.mode
  // The sync mode decides which configure screens the editor offers; it is not a secret.
  if (mode !== undefined) { view.config = { improvedSync: { mode } } }
  return view
}

module.exports = { publicGroupView }
