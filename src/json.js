// @ts-check
// Reads JSON from outside the process strictly: no floats, no keys that reach a prototype, and
// limits on depth and size.

/** Keys that could reach an object's prototype. */
export const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

/** A plain integer, as JSON writes one. */
const INTEGER = /^-?(?:0|[1-9]\d*)$/;

/** Refused JSON. */
export class JsonError extends Error {
  /** @param {string} message */
  constructor(message) {
    super(message);
    this.name = 'JsonError';
  }
}

/**
 * Parses JSON text. Objects come back without a prototype. A number stays a number only when it
 * is a safe integer written as one; any other number comes back as its exact source text, such as
 * `"1.10"` or `"1e2"`, so it is never read as a float. Keys named `__proto__`, `constructor` or
 * `prototype` are refused, and so is nesting deeper than `maxDepth` or more than `maxValues` values.
 * @param {string} text
 * @param {{ maxDepth?: number, maxValues?: number }} [limits]
 * @returns {unknown}
 */
export function parseJson(text, { maxDepth = 32, maxValues = 200_000 } = {}) {
  // Depth is counted before parsing, so a deep document never reaches JSON.parse.
  let depth = 0;
  let quoted = false;
  let escaped = false;
  for (let i = 0; i < text.length; i += 1) {
    const c = text.charCodeAt(i);
    if (quoted) {
      if (escaped) escaped = false;
      else if (c === 92) escaped = true;
      else if (c === 34) quoted = false;
    } else if (c === 34) quoted = true;
    else if (c === 123 || c === 91) {
      depth += 1;
      if (depth > maxDepth) throw new JsonError(`JSON nests deeper than ${maxDepth} levels.`);
    } else if (c === 125 || c === 93) depth -= 1;
  }
  let values = 0;
  /**
   * @param {string} key
   * @param {unknown} value
   * @param {{ source?: string }} [context] Node 22 passes each primitive's source text.
   */
  const revive = (key, value, context) => {
    values += 1;
    if (values > maxValues) throw new JsonError(`JSON has more than ${maxValues} values.`);
    if (UNSAFE_KEYS.has(key)) throw new JsonError(`JSON has the key ${key}.`);
    if (typeof value === 'number') {
      const source = String(context?.source);
      return INTEGER.test(source) && Number.isSafeInteger(value) ? value : source;
    }
    if (typeof value === 'object' && value !== null && !Array.isArray(value)) return Object.assign(Object.create(null), value);
    return value;
  };
  try {
    return JSON.parse(text, /** @type {(key: string, value: unknown) => unknown} */ (revive));
  } catch (error) {
    if (error instanceof JsonError) throw error;
    // The parser's own message quotes the text, which could hold a secret a server echoed.
    throw new JsonError('Not JSON.');
  }
}
