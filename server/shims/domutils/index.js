// domutils 4, plus the node type checks that domutils 3 re-exported from domhandler.

'use strict';

const { isTag, isCDATA, isText, isComment, isDocument, hasChildren } = require('domhandler');

module.exports = { ...require('domutils-4'), isTag, isCDATA, isText, isComment, isDocument, hasChildren };
