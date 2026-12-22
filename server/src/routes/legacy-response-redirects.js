// Run-5 #6: response reads live only in GroupResponsesService (Nest, gated in core.module.ts). These
// old URLs exist in copies outside this repo -- links in CSV files already exported, and each existing
// group's dashboard -- so they redirect to the gated route. They read nothing themselves.
const e = encodeURIComponent

const query = (pairs) => {
  const qs = new URLSearchParams(pairs.filter(([, v]) => v !== undefined && v !== '')).toString()
  return qs ? `?${qs}` : ''
}

module.exports = {
  variableValue (req, res) {
    const { groupId, responseId, variableName } = req.params
    const part = typeof req.query.part === 'string' ? req.query.part : undefined
    res.redirect(308, `/group-responses/variable/${e(groupId)}/${e(responseId)}/${e(variableName)}${query([['part', part]])}`)
  },
  byMonthAndFormId (req, res) {
    const { groupId, keys, limit, skip } = req.params
    res.redirect(308, `/group-dashboard/byMonthAndFormId/${e(groupId)}/${e(keys)}${query([['limit', limit], ['skip', skip]])}`)
  },
}
