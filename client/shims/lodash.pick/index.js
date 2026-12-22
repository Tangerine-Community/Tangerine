// Dependency-free, prototype-pollution-safe replacement for the abandoned
// `lodash.pick` micro-package (advisory GHSA-p6mc-m468-83gw, no fixed release).
//
// Signature matches lodash.pick: pick(object, [paths]) where paths may be passed
// as a single array or as variadic arguments, and each path may use dot notation
// for nested values (e.g. 'a.b.c'). Only own, non-prototype keys are copied, so
// __proto__ / constructor / prototype paths can never pollute the result.

'use strict';

function isObject(value) {
  return value != null && (typeof value === 'object' || typeof value === 'function');
}

function flattenPaths(args) {
  const out = [];
  for (const arg of args) {
    if (Array.isArray(arg)) {
      for (const p of arg) out.push(p);
    } else if (arg != null) {
      out.push(arg);
    }
  }
  return out;
}

const UNSAFE_KEYS = new Set(['__proto__', 'prototype', 'constructor']);

function getDeep(object, segments) {
  let current = object;
  for (const seg of segments) {
    if (!isObject(current) || UNSAFE_KEYS.has(seg) || !Object.prototype.hasOwnProperty.call(current, seg)) {
      return { found: false, value: undefined };
    }
    current = current[seg];
  }
  return { found: true, value: current };
}

function setDeep(target, segments, value) {
  let current = target;
  for (let i = 0; i < segments.length - 1; i++) {
    const seg = segments[i];
    if (UNSAFE_KEYS.has(seg)) return;
    if (!isObject(current[seg])) current[seg] = {};
    current = current[seg];
  }
  const last = segments[segments.length - 1];
  if (!UNSAFE_KEYS.has(last)) current[last] = value;
}

module.exports = function pick(object, ...rest) {
  const result = {};
  if (object == null) return result;
  for (const path of flattenPaths(rest)) {
    const segments = String(path).split('.');
    const { found, value } = getDeep(object, segments);
    if (found) setDeep(result, segments, value);
  }
  return result;
};
