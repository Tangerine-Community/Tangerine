/**
 * Replaces the four methods of the shared tangy-log `log` object once at startup so an Error prints its
 * stack instead of `{}`. Reimplemented, not wrapped: a wrapper adds a stack frame and every log line would point here.
 */
const path = require('path')
const tangyLog = require('tangy-log')
const chalk = require(require.resolve('chalk', { paths: [path.dirname(require.resolve('tangy-log'))] }))

const COLOUR = { INFO: chalk.green, WARNING: chalk.yellow, ERROR: chalk.red, DEBUG: chalk.magenta }

function text (level, message) {
  if (message instanceof Error) { return message.stack || `${message.name}: ${message.message}` }
  if (typeof message === 'object') {
    return level === 'DEBUG' ? `\n${JSON.stringify(message, null, 2)}` : JSON.stringify(message)
  }
  return message
}

function out (level, message) {
  // Stack: Error, out, the log method, the caller. Index 3, as in tangy-log.
  const where = new Error().stack.split('at ')[3].trim()
  console.log(COLOUR[level](`${new Date().toISOString()} ${level} ${where} ${text(level, message)}`))
}

Object.assign(tangyLog.log, {
  info: function (message) { out('INFO', message) },
  warn: function (message) { out('WARNING', message) },
  error: function (message) { out('ERROR', message) },
  debug: function (message) { out('DEBUG', message) }
})
