/**
 * The webpack config every release uses to build a group's custom scripts (client/index.js to custom-scripts.js).
 * The group's client/ is editor-writable, so no loader may run: no rules, `!` requests refused, resolveLoader empty.
 * Self-contained (only `path`): it runs under the group's own webpack.
 */
const path = require('path')

class RefuseInlineLoaders {
  apply (compiler) {
    const refuse = (data) => {
      const request = data && data.request
      if (typeof request === 'string' && request.includes('!')) {
        throw new Error(`group-build: inline webpack loader refused: ${request}`)
      }
    }
    compiler.hooks.normalModuleFactory.tap('RefuseInlineLoaders', (nmf) => nmf.hooks.beforeResolve.tap('RefuseInlineLoaders', refuse))
    compiler.hooks.contextModuleFactory.tap('RefuseInlineLoaders', (cmf) => cmf.hooks.beforeResolve.tap('RefuseInlineLoaders', refuse))
  }
}

const groupDir = process.cwd()

/** Refuses any module whose file lies outside the group's client/ and node_modules/ (`data:` modules allowed). */
class ContainModules {
  apply (compiler) {
    const roots = ['client', 'node_modules'].map(d => path.join(groupDir, d) + path.sep)
    compiler.hooks.normalModuleFactory.tap('ContainModules', (nmf) => nmf.hooks.afterResolve.tap('ContainModules', (data) => {
      const resource = (data && data.createData && data.createData.resource) || ''
      if (resource.startsWith('data:')) return
      const file = path.resolve(resource.replace(/[?#].*$/, ''))
      if (!roots.some(root => file.startsWith(root))) {
        throw new Error(`group-build: module outside client/ and node_modules/ refused: ${resource}`)
      }
    }))
  }
}

/** Refuses any module that uses `import.meta` in any form (it would bake the server build path into the release). */
class RefuseImportMeta {
  apply (compiler) {
    const findMeta = (node) => {
      if (!node || typeof node !== 'object') return null
      if (Array.isArray(node)) { for (const n of node) { const f = findMeta(n); if (f) return f } return null }
      if (node.type === 'MetaProperty' && node.meta && node.meta.name === 'import') return node
      for (const key of Object.keys(node)) {
        if (key === 'loc' || key === 'range') continue
        const f = findMeta(node[key])
        if (f) return f
      }
      return null
    }
    compiler.hooks.normalModuleFactory.tap('RefuseImportMeta', (nmf) => {
      for (const type of ['javascript/auto', 'javascript/dynamic', 'javascript/esm']) {
        nmf.hooks.parser.for(type).tap('RefuseImportMeta', (parser) => parser.hooks.program.tap('RefuseImportMeta', (ast) => {
          if (findMeta(ast)) throw new Error(`group-build: import.meta refused in ${parser.state.module.resource}`)
        }))
      }
    })
  }
}

module.exports = {
  context: groupDir,
  mode: 'production',
  entry: './client/index.js',
  output: { path: path.join(groupDir, 'client'), filename: 'custom-scripts.js' },
  devtool: 'source-map',
  optimization: { minimize: false },
  module: { rules: [], parser: { javascript: { url: false, worker: false } } },
  resolveLoader: { modules: [], alias: {} },
  plugins: [new RefuseInlineLoaders(), new ContainModules(), new RefuseImportMeta()]
}
