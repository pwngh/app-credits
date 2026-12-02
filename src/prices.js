// @ts-check
// Provider prices and the app's rates, and the exact cost of one model call in both.
// All math is integer math with @pwngh/money: every category of a call is summed first, then
// rounded once.

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

import { divRound } from '@pwngh/money';

/** @import { Rounding } from '@pwngh/money' */

/**
 * A provider price table, in Flow's format plus optional App Credits rules. Prices are integers in
 * the currency's minor units per `per_tokens` tokens.
 * @typedef {object} PriceTable
 * @property {string} version
 * @property {string} currency Such as `USD`.
 * @property {bigint} perTokens
 * @property {Readonly<Record<string, Readonly<Record<string, bigint>>>>} models By model ID. A key
 *   with ` fast` or ` long` after the ID prices fast mode or a long prompt.
 * @property {Readonly<Record<string, string>>} aliases Other IDs for a model, such as a dated one.
 * @property {Readonly<Record<string, number>>} longPrompt Models priced higher above this many prompt tokens.
 * @property {Readonly<Record<string, Ratio>>} geo Multipliers by `usage.inference_geo`, such as `us`.
 * @property {string} sha256 SHA-256 of the table's canonical JSON.
 */

/**
 * What the app charges its users, in credits.
 * @typedef {object} Rates
 * @property {string} version
 * @property {Ratio} creditUsd What one credit is worth in USD.
 * @property {string} creditUsdText The same, as the decimal string the rates gave.
 * @property {Ratio | null} multiplier The default markup on provider cost, or null for none.
 * @property {Readonly<Record<string, RateRow>>} models By model ID.
 * @property {Rounding} rounding How the one rounding per call goes. Default `ceil`.
 * @property {string} sha256 SHA-256 of the rates' canonical JSON.
 */

/**
 * One model's rates: absolute credits per `perTokens` tokens for some categories, and a markup on
 * the provider cost for the rest.
 * @typedef {object} RateRow
 * @property {Ratio | null} multiplier
 * @property {bigint} perTokens
 * @property {Readonly<Record<string, Ratio>>} credits Absolute credits per `perTokens`, by category.
 */

/**
 * An exact non-negative rational.
 * @typedef {{ readonly num: bigint, readonly den: bigint }} Ratio
 */

/**
 * The price of one call.
 * @typedef {object} Quote
 * @property {number} credits What the user is charged, rounded once.
 * @property {bigint} minor The same in economy-lab minor units, 0.01 credit each.
 * @property {string} providerUsd What the provider charges the app, as an exact decimal in USD.
 * @property {string} priceKey The price table row that priced the call.
 * @property {{ version: string, sha256: string }} prices
 * @property {{ version: string, sha256: string }} rates
 */

/**
 * Token counts from a model response. Anthropic's `usage` fits as it is.
 * @typedef {object} Usage
 */

/** The token counts every response reports. Present, each must be a count. */
const KNOWN = ['input_tokens', 'output_tokens', 'cache_creation_input_tokens', 'cache_read_input_tokens'];

/** Keys that could reach an object's prototype. Tables never have them. */
const UNSAFE = new Set(['__proto__', 'constructor', 'prototype']);

/** Credits have two decimals, so one credit is 100 minor units. */
const CREDIT_MINOR = 100n;

/** Rounding modes @pwngh/money offers. */
const ROUNDINGS = /** @type {const} */ (['floor', 'ceil', 'trunc', 'halfEven', 'halfUp']);

/** A refused price lookup or a malformed table. */
export class PriceError extends Error {
  /**
   * @param {'MISSING_PRICE' | 'INVALID_USAGE' | 'INVALID_TABLE'} code
   * @param {string} message
   */
  constructor(code, message) {
    super(message);
    this.name = 'PriceError';
    this.code = code;
  }
}

/**
 * @param {string} message
 * @returns {never}
 */
const invalid = (message) => {
  throw new PriceError('INVALID_TABLE', message);
};

/**
 * @param {unknown} value
 * @returns {value is Record<string, unknown>}
 */
const isObject = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * The object's own entries, refusing keys that could reach a prototype.
 * @param {Record<string, unknown>} value
 * @param {string} where
 * @returns {Array<[string, unknown]>}
 */
function entries(value, where) {
  const list = Object.entries(value);
  for (const [key] of list) if (UNSAFE.has(key)) invalid(`${where} has the key ${key}.`);
  return list;
}

/**
 * An exact decimal string as a ratio. Refuses exponents, signs and anything else.
 * @param {unknown} text
 * @param {string} where
 * @returns {Ratio}
 */
export function decimal(text, where) {
  if (typeof text !== 'string' || !/^\d{1,15}(\.\d{1,15})?$/.test(text)) invalid(`${where} must be a decimal string such as "1.5".`);
  const [whole, fraction = ''] = text.split('.');
  return Object.freeze({ num: BigInt(whole + fraction), den: 10n ** BigInt(fraction.length) });
}

/**
 * A safe non-negative integer from JSON.
 * @param {unknown} value
 * @param {string} where
 * @returns {bigint}
 */
function count(value, where) {
  if (!Number.isSafeInteger(value) || /** @type {number} */ (value) < 0) invalid(`${where} must be a non-negative integer.`);
  return BigInt(/** @type {number} */ (value));
}

/**
 * RFC 8785 canonical JSON for values made of objects, arrays, strings, integers and booleans.
 * @param {unknown} value
 * @returns {string}
 */
export function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (isObject(value)) {
    const keys = Object.keys(value).sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${canonical(value[k])}`).join(',')}}`;
  }
  if (typeof value === 'number' && !Number.isSafeInteger(value)) invalid(`${value} is not a safe integer.`);
  return JSON.stringify(value);
}

/** @param {unknown} value */
const sha256 = (value) => createHash('sha256').update(canonical(value)).digest('hex');

/**
 * Whether `source` is a table this module already read: frozen, with its hash and a parsed field.
 * @param {unknown} source
 * @param {string} field
 * @returns {boolean}
 */
const isTable = (source, field) => isObject(source) && Object.isFrozen(source) && typeof source.sha256 === 'string' && field in source;

/**
 * Reads JSON from a path or file URL, or takes an object as it is.
 * @param {string | URL | object} source
 * @returns {unknown}
 */
const load = (source) => (typeof source === 'string' || source instanceof URL ? JSON.parse(readFileSync(source, 'utf8')) : source);

/**
 * Reads and checks a provider price table.
 * @param {string | URL | object} source A path or file URL to a JSON file, or the parsed object.
 * @returns {PriceTable}
 */
export function priceTable(source) {
  if (isTable(source, 'perTokens')) return /** @type {PriceTable} */ (source);
  const raw = load(source);
  if (!isObject(raw)) invalid('A price table is a JSON object.');
  const { version, currency, per_tokens: perTokens, models, aliases = {}, long_prompt: longPrompt = {}, inference_geo: geo = {} } = raw;
  if (typeof version !== 'string' || version === '') invalid('version must be a non-empty string.');
  if (currency !== 'USD') invalid('currency must be USD: prices are US cents.');
  const per = count(perTokens, 'per_tokens');
  // A power of ten keeps every cost an exact decimal of dollars.
  if (!/^10*$/.test(per.toString())) invalid('per_tokens must be a power of ten, such as 1000000.');
  if (!isObject(models)) invalid('models must be an object.');
  /** @type {Record<string, Readonly<Record<string, bigint>>>} */
  const rows = Object.create(null);
  for (const [model, prices] of entries(models, 'models')) {
    if (!isObject(prices)) invalid(`models.${model} must be an object.`);
    /** @type {Record<string, bigint>} */
    const row = Object.create(null);
    for (const [category, price] of entries(prices, `models.${model}`)) row[category] = count(price, `models.${model}.${category}`);
    rows[model] = Object.freeze(row);
  }
  if (!isObject(aliases) || !isObject(longPrompt) || !isObject(geo)) invalid('aliases, long_prompt and inference_geo must be objects.');
  /** @type {Record<string, string>} */
  const alias = Object.create(null);
  for (const [id, model] of entries(aliases, 'aliases')) {
    if (typeof model !== 'string' || !(model in rows)) invalid(`aliases.${id} must name a model in the table.`);
    alias[id] = model;
  }
  /** @type {Record<string, number>} */
  const long = Object.create(null);
  for (const [model, over] of entries(longPrompt, 'long_prompt')) {
    if (!(`${model} long` in rows)) invalid(`long_prompt.${model} needs a "${model} long" row.`);
    long[model] = Number(count(over, `long_prompt.${model}`));
  }
  /** @type {Record<string, Ratio>} */
  const geos = Object.create(null);
  for (const [where, multiplier] of entries(geo, 'inference_geo')) geos[where] = decimal(multiplier, `inference_geo.${where}`);
  return Object.freeze({
    version,
    currency,
    perTokens: per,
    models: Object.freeze(rows),
    aliases: Object.freeze(alias),
    longPrompt: Object.freeze(long),
    geo: Object.freeze(geos),
    sha256: sha256(raw),
  });
}

/**
 * Reads and checks the app's rates.
 *
 * ```json
 * { "version": "r1", "credit_usd": "0.01", "multiplier": "1.5", "rounding": "ceil",
 *   "models": { "claude-haiku-5-5": { "per_tokens": 1000000, "input_tokens": "10", "output_tokens": "50" } } }
 * ```
 * @param {string | URL | object} source A path or file URL to a JSON file, or the parsed object.
 * @returns {Rates}
 */
export function rateTable(source) {
  if (isTable(source, 'creditUsd')) return /** @type {Rates} */ (source);
  const raw = load(source);
  if (!isObject(raw)) invalid('Rates are a JSON object.');
  const { version, credit_usd: creditUsd, multiplier, models = {}, rounding = 'ceil' } = raw;
  if (typeof version !== 'string' || version === '') invalid('version must be a non-empty string.');
  const credit = decimal(creditUsd, 'credit_usd');
  if (credit.num === 0n) invalid('credit_usd must be above zero.');
  if (typeof rounding !== 'string' || !(/** @type {readonly string[]} */ (ROUNDINGS).includes(rounding))) {
    invalid(`rounding must be one of ${ROUNDINGS.join(', ')}.`);
  }
  if (!isObject(models)) invalid('models must be an object.');
  /** @type {Record<string, RateRow>} */
  const rows = Object.create(null);
  for (const [model, row] of entries(models, 'models')) {
    if (!isObject(row)) invalid(`models.${model} must be an object.`);
    const { multiplier: own, per_tokens: perTokens, ...categories } = row;
    /** @type {Record<string, Ratio>} */
    const absolute = Object.create(null);
    for (const [category, credits] of entries(categories, `models.${model}`)) absolute[category] = decimal(credits, `models.${model}.${category}`);
    const per = perTokens === undefined ? 1n : count(perTokens, `models.${model}.per_tokens`);
    if (per === 0n) invalid(`models.${model}.per_tokens must be positive.`);
    if (Object.keys(absolute).length > 0 && perTokens === undefined) invalid(`models.${model} needs per_tokens for its absolute rates.`);
    rows[model] = Object.freeze({
      multiplier: own === undefined ? null : decimal(own, `models.${model}.multiplier`),
      perTokens: per,
      credits: Object.freeze(absolute),
    });
  }
  return Object.freeze({
    version,
    creditUsd: credit,
    creditUsdText: /** @type {string} */ (creditUsd),
    multiplier: multiplier === undefined ? null : decimal(multiplier, 'multiplier'),
    models: Object.freeze(rows),
    rounding: /** @type {Rounding} */ (rounding),
    sha256: sha256(raw),
  });
}

/**
 * A usage count, which must be a safe non-negative integer when present.
 * @param {unknown} value
 * @param {string} name
 * @returns {bigint}
 */
function tokens(value, name) {
  if (value === undefined || value === null) return 0n;
  if (!Number.isSafeInteger(value) || /** @type {number} */ (value) < 0) {
    throw new PriceError('INVALID_USAGE', `usage.${name} must be a non-negative integer.`);
  }
  return BigInt(/** @type {number} */ (value));
}

/**
 * Splits a response's usage into priced categories. Cache writes split into 5-minute
 * (`cache_creation_input_tokens`) and 1-hour (`cache_creation_1h_input_tokens`) writes when the
 * response breaks them down. Any other count, such as `server_tool_use.web_search_requests`, is
 * its own category and needs its own price.
 * @param {Usage} usage
 * @returns {Map<string, bigint>}
 */
export function categories(usage) {
  if (!isObject(usage)) throw new PriceError('INVALID_USAGE', 'usage must be an object.');
  /** @type {Map<string, bigint>} */
  const out = new Map();
  for (const [name, value] of Object.entries(usage)) {
    if (typeof value === 'number' || KNOWN.includes(name)) out.set(name, tokens(value, name));
  }
  const written = out.get('cache_creation_input_tokens') ?? 0n;
  const split = usage.cache_creation;
  if (isObject(split)) {
    const fiveMinutes = tokens(split.ephemeral_5m_input_tokens, 'cache_creation.ephemeral_5m_input_tokens');
    const hour = tokens(split.ephemeral_1h_input_tokens, 'cache_creation.ephemeral_1h_input_tokens');
    if (fiveMinutes + hour !== written) {
      throw new PriceError('INVALID_USAGE', 'usage.cache_creation does not add up to cache_creation_input_tokens.');
    }
    out.set('cache_creation_input_tokens', fiveMinutes);
    out.set('cache_creation_1h_input_tokens', hour);
  }
  const tools = usage.server_tool_use;
  if (isObject(tools)) {
    for (const [name, value] of Object.entries(tools)) {
      if (typeof value === 'number') out.set(name, tokens(value, `server_tool_use.${name}`));
    }
  }
  return out;
}

/** @param {bigint} a @param {bigint} b @returns {bigint} */
const gcd = (a, b) => (b === 0n ? a : gcd(b, a % b));

/**
 * The sum of two ratios, reduced.
 * @param {Ratio} a
 * @param {Ratio} b
 * @returns {Ratio}
 */
export function plus(a, b) {
  const num = a.num * b.den + b.num * a.den;
  const den = a.den * b.den;
  const g = gcd(num < 0n ? -num : num, den) || 1n;
  return { num: num / g, den: den / g };
}

/**
 * A non-negative ratio as an exact decimal string, rounded half-even at 12 places if it does not end.
 * @param {Ratio} value
 * @returns {string}
 */
export function toDecimal(value) {
  let places = 0n;
  let den = value.den;
  while (den % 2n === 0n || den % 5n === 0n) {
    den /= den % 2n === 0n ? 2n : 5n;
    places += 1n;
  }
  const scale = 10n ** (den === 1n ? places : 12n);
  const scaled = divRound(value.num * scale, value.den, 'halfEven');
  if (scale === 1n) return scaled.toString();
  const text = scaled.toString().padStart(Number(scale.toString().length), '0');
  const cut = text.length - (scale.toString().length - 1);
  const out = `${text.slice(0, cut)}.${text.slice(cut)}`.replace(/\.?0+$/, '');
  return out === '' ? '0' : out;
}

/**
 * The provider row that prices a call: the model, or its alias, with ` fast` for fast mode and
 * ` long` for a prompt over the table's threshold.
 * @param {PriceTable} table
 * @param {string} model
 * @param {Record<string, unknown>} usage
 * @param {Map<string, bigint>} counts
 * @returns {string}
 */
function priceKey(table, model, usage, counts) {
  const base = Object.hasOwn(table.aliases, model) ? table.aliases[model] : model;
  const prompt =
    (counts.get('input_tokens') ?? 0n) +
    (counts.get('cache_read_input_tokens') ?? 0n) +
    (counts.get('cache_creation_input_tokens') ?? 0n) +
    (counts.get('cache_creation_1h_input_tokens') ?? 0n);
  const long = Object.hasOwn(table.longPrompt, base) && prompt > BigInt(table.longPrompt[base]);
  const speed = usage.speed ?? 'standard';
  if (speed !== 'standard' && speed !== 'fast') throw new PriceError('MISSING_PRICE', `No price for speed ${String(speed)}.`);
  // Batch and Priority Tier calls are billed differently, and the table has no prices for them.
  const tier = usage.service_tier ?? 'standard';
  if (tier !== 'standard') throw new PriceError('MISSING_PRICE', `No price for service_tier ${String(tier)}.`);
  return `${base}${speed === 'fast' ? ' fast' : ''}${long ? ' long' : ''}`;
}

/**
 * Prices one call: what the provider charges the app and what the app charges the user. Every
 * category is summed first and rounded once. A model, category or modifier with no price is
 * refused with `MISSING_PRICE`, never priced at zero.
 * @param {{ prices: PriceTable, rates: Rates }} tables
 * @param {string} model The model ID the call used.
 * @param {Usage} usage The response's `usage`, or a worst case in the same shape.
 * @returns {Quote}
 */
export function quote({ prices, rates }, model, usage) {
  const counts = categories(usage);
  const fields = /** @type {Record<string, unknown>} */ (usage);
  const key = priceKey(prices, model, fields, counts);
  if (!Object.hasOwn(prices.models, key)) throw new PriceError('MISSING_PRICE', `No ${prices.currency} price for ${key}.`);
  const provider = prices.models[key];
  const base = key.split(' ')[0];
  const rate = Object.hasOwn(rates.models, base) ? rates.models[base] : null;
  const multiplier = rate?.multiplier ?? rates.multiplier;
  const geo = fields.inference_geo ?? 'global';
  /** @type {Ratio} */
  let geoFactor = { num: 1n, den: 1n };
  if (geo !== 'global' && geo !== 'not_available') {
    if (typeof geo !== 'string' || !Object.hasOwn(prices.geo, geo)) throw new PriceError('MISSING_PRICE', `No price for inference_geo ${String(geo)}.`);
    geoFactor = prices.geo[geo];
  }
  // The provider cost in the table's minor units, and the charge in credit minor units, both exact.
  /** @type {Ratio} */
  let cost = { num: 0n, den: 1n };
  /** @type {Ratio} */
  let charge = { num: 0n, den: 1n };
  for (const [category, n] of counts) {
    if (n === 0n) continue;
    const price = Object.hasOwn(provider, category) ? provider[category] : null;
    if (price === null) throw new PriceError('MISSING_PRICE', `No ${prices.currency} price for ${category} on ${key}.`);
    const spent = { num: n * price * geoFactor.num, den: prices.perTokens * geoFactor.den };
    cost = plus(cost, spent);
    const absolute = rate && Object.hasOwn(rate.credits, category) ? rate.credits[category] : null;
    if (absolute !== null && rate !== null) {
      charge = plus(charge, { num: n * absolute.num * CREDIT_MINOR, den: rate.perTokens * absolute.den });
    } else if (multiplier !== null) {
      // credits = cost in USD x multiplier / USD per credit; the table's minor unit is a cent.
      charge = plus(charge, {
        num: spent.num * multiplier.num * rates.creditUsd.den * CREDIT_MINOR,
        den: spent.den * multiplier.den * rates.creditUsd.num * 100n,
      });
    } else {
      throw new PriceError('MISSING_PRICE', `No rate for ${category} on ${base}.`);
    }
  }
  const minor = divRound(charge.num, charge.den, rates.rounding);
  return {
    credits: Number(minor) / Number(CREDIT_MINOR),
    minor,
    providerUsd: toDecimal({ num: cost.num, den: cost.den * 100n }),
    priceKey: key,
    prices: { version: prices.version, sha256: prices.sha256 },
    rates: { version: rates.version, sha256: rates.sha256 },
  };
}

/**
 * The Anthropic price table App Credits ships, built from Anthropic's pricing page.
 * @type {URL}
 */
export const ANTHROPIC_PRICES = new URL('../prices/anthropic.json', import.meta.url);

/** Rates when the app names none: one credit is one US cent, charged at the provider's cost. */
export const AT_COST = Object.freeze({ version: 'at-cost', credit_usd: '0.01', multiplier: '1', rounding: 'ceil' });
