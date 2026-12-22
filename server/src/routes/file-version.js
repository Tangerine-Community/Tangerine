/**
 * express.static `setHeaders` for group content: sends mtimeMs as `X-File-Version`, which /editor/file/save compares
 * against `baseVersion`, so a save from an older copy is refused (409 stale).
 */
function setFileVersion (res, filePath, stat) {
  res.setHeader('X-File-Version', String(stat.mtimeMs))
}

module.exports = { setFileVersion }
