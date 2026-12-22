const util = require('util')
const readDir = util.promisify(require('fs').readdir)
const mkdir = util.promisify(require('fs').mkdir)
const stat = util.promisify(require('fs').stat)
// source: https://stackoverflow.com/questions/15900485/correct-way-to-convert-size-in-bytes-to-kb-mb-gb-in-javascript
function formatBytes(a,b){if(0==a)return"0 Bytes";var c=1024,d=b||2,e=["Bytes","KB","MB","GB","TB","PB","EB","ZB","YB"],f=Math.floor(Math.log(a)/Math.log(c));return parseFloat((a/Math.pow(c,f)).toFixed(d))+" "+e[f]}

module.exports = async (req, res) => {
  const mediaDir = `/tangerine/client/content/groups/${req.params.group}/media`
  let list
  try {
    list = await readDir(mediaDir, {withFileTypes: true})
  } catch (e) {
    // Only a missing directory is recoverable — a group that has never had media. Any other error
    // used to leave `list` undefined and crash on the loop below, which reported a permissions or
    // I/O fault as a generic 500 with no clue in it.
    if (e.code !== 'ENOENT') { throw e }
    await mkdir(mediaDir)
    list = []
  }
  const files = []
  for (let dirent of list) {
    files.push({
      path: `./assets/media/${dirent.name}`,
      size: formatBytes((await stat(`${mediaDir}/${dirent.name}`)).size)
    })
  }
  return res.send(files)
}
