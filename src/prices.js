// @ts-check
// Provider prices and the app's rates, and the exact cost of one model call in both.
// All math is integer math with @pwngh/money: every category of a call is summed first, then
// rounded once.

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

import { divRound } from '@pwngh/money';

import { UNSAFE_KEYS, parseJson } from './json.js';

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
 * @property {Readonly<Record<string, Ratio>>} confirmed Rows the account's own bill confirmed, and the
 *   factor it pays on them: `1` for list price, or its discount.
 * @property {readonly string[]} unconfirmed New rows the bill has not confirmed yet.
 * @property {string} sha256 SHA-256 of the table's canonical JSON. A snapshot is named by it.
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
 * @property {'list' | 'actual'} cost What derived rates mark up: the list price, or what the
 *   account's bill confirmed it pays. Default `list`.
 * @property {Ratio | null} floor The least a call is charged, as a multiple of its provider cost.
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
 * What a call is priced at: the provider prices, the prices derived rates follow, and the rates.
 * `credits.prices.current()` returns one; a call held at it is charged at it.
 * @typedef {object} Pricing
 * @property {PriceTable} prices What the provider charges now.
 * @property {PriceTable} [basis] What derived rates follow. It lags `prices` while a rate increase
 *   waits out its notice. Default: `prices`.
 * @property {Rates} rates
 * @property {boolean} [refuseUnconfirmed] Refuse rows the bill has not confirmed yet.
 * @property {boolean} [expired] The prices are too old to charge with.
 */

/**
 * The price of one call.
 * @typedef {object} Quote
 * @property {number} credits What the user is charged, rounded once.
 * @property {bigint} minor The same in economy-lab minor units, 0.01 credit each.
 * @property {string} providerUsd What the provider charges the app, as an exact decimal in USD.
 * @property {string} priceKey The price table row that priced the call.
 * @property {{ version: string, sha256: string }} prices
 * @property {{ version: string, sha256: string }} basis The prices derived rates followed.
 * @property {{ version: string, sha256: string }} rates
 */

/**
 * Token counts from a model response. Anthropic's `usage` fits as it is.
 * @typedef {object} Usage
 */

/** The token counts every response reports. Present, each must be a count. */
const KNOWN = ['input_tokens', 'output_tokens', 'cache_creation_input_tokens', 'cache_read_input_tokens'];


/** Credits have two decimals, so one credit is 100 minor units. */
const CREDIT_MINOR = 100n;

/** Rounding modes @pwngh/money offers. */
const ROUNDINGS = /** @type {const} */ (['floor', 'ceil', 'trunc', 'halfEven', 'halfUp']);

/** A refused price lookup, a malformed table or a refused price command. */
export class PriceError extends Error {
  /**
   * @param {'MISSING_PRICE' | 'INVALID_USAGE' | 'INVALID_TABLE' | 'STALE_PRICES' | 'REFUSED'} code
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
  for (const [key] of list) if (UNSAFE_KEYS.has(key)) invalid(`${where} has the key ${key}.`);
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
 * A decimal string times `scale`, which must come out a whole number.
 * @param {unknown} text
 * @param {bigint} scale
 * @param {string} where
 * @returns {bigint}
 */
export function units(text, scale, where) {
  const { num, den } = decimal(text, where);
  if ((num * scale) % den !== 0n) invalid(`${where} is not a whole number of units.`);
  return (num * scale) / den;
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

/** Each table this module read, and the JSON it was read from. */
const RAW = new WeakMap();

/**
 * The JSON a price table or rates were read from, as a new object.
 * @param {PriceTable | Rates} table
 * @returns {object}
 */
export function rawTable(table) {
  const text = RAW.get(table);
  if (text === undefined) invalid('Only tables that priceTable or rateTable read have their JSON.');
  return /** @type {object} */ (parseJson(text));
}

/**
 * Whether `source` is a table this module already read, with a field only that kind has.
 * @param {unknown} source
 * @param {string} field
 * @returns {boolean}
 */
const isTable = (source, field) => isObject(source) && RAW.has(source) && field in source;

/**
 * Reads JSON from a path or file URL strictly, or takes an object as it is.
 * @param {string | URL | object} source
 * @returns {unknown}
 */
function load(source) {
  if (typeof source !== 'string' && !(source instanceof URL)) return source;
  try {
    return parseJson(readFileSync(source, 'utf8'));
  } catch (error) {
    return invalid(`${String(source)} is not a price file: ${/** @type {Error} */ (error).message}`);
  }
}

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
  const { confirmed = {}, unconfirmed = [] } = raw;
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
  if (!isObject(confirmed) || !Array.isArray(unconfirmed)) invalid('confirmed must be an object and unconfirmed a list.');
  /** @type {Record<string, Ratio>} */
  const factors = Object.create(null);
  for (const [row, factor] of entries(confirmed, 'confirmed')) {
    const f = decimal(factor, `confirmed.${row}`);
    if (!(row in rows) || f.num === 0n || f.num > f.den) invalid(`confirmed.${row} must name a row and a factor above 0 and at most 1.`);
    factors[row] = f;
  }
  for (const row of unconfirmed) if (typeof row !== 'string' || !(row in rows)) invalid('unconfirmed must list rows in the table.');
  const table = Object.freeze({
    version,
    currency,
    perTokens: per,
    models: Object.freeze(rows),
    aliases: Object.freeze(alias),
    longPrompt: Object.freeze(long),
    geo: Object.freeze(geos),
    confirmed: Object.freeze(factors),
    unconfirmed: Object.freeze([.../** @type {string[]} */ (unconfirmed)]),
    sha256: sha256(raw),
  });
  RAW.set(table, canonical(raw));
  return table;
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
  const { version, credit_usd: creditUsd, multiplier, models = {}, rounding = 'ceil', cost = 'list', floor } = raw;
  if (typeof version !== 'string' || version === '') invalid('version must be a non-empty string.');
  const credit = decimal(creditUsd, 'credit_usd');
  if (credit.num === 0n) invalid('credit_usd must be above zero.');
  if (typeof rounding !== 'string' || !(/** @type {readonly string[]} */ (ROUNDINGS).includes(rounding))) {
    invalid(`rounding must be one of ${ROUNDINGS.join(', ')}.`);
  }
  if (cost !== 'list' && cost !== 'actual') invalid('cost must be list or actual.');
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
  const table = Object.freeze({
    version,
    creditUsd: credit,
    creditUsdText: /** @type {string} */ (creditUsd),
    multiplier: multiplier === undefined ? null : decimal(multiplier, 'multiplier'),
    models: Object.freeze(rows),
    rounding: /** @type {Rounding} */ (rounding),
    cost,
    floor: floor === undefined ? null : decimal(floor, 'floor'),
    sha256: sha256(raw),
  });
  RAW.set(table, canonical(raw));
  return table;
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
  const g = gcd(value.num, value.den) || 1n;
  const [num, den] = [value.num / g, value.den / g];
  let [twos, fives, rest] = [0n, 0n, den];
  for (; rest % 2n === 0n; twos += 1n) rest /= 2n;
  for (; rest % 5n === 0n; fives += 1n) rest /= 5n;
  const scale = 10n ** (rest === 1n ? (twos > fives ? twos : fives) : 12n);
  // A decimal that ends is exact at any size; one that doesn't is rounded at 12 places.
  const scaled = rest === 1n ? (num * scale) / den : divRound(num * scale, den, 'halfEven');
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

/** One, as a ratio. */
const ONE = Object.freeze({ num: 1n, den: 1n });

/**
 * The multiplier a table sets for where the call ran.
 * @param {PriceTable} table
 * @param {unknown} geo `usage.inference_geo`.
 * @returns {Ratio}
 */
function geoFactor(table, geo) {
  if (geo === undefined || geo === null || geo === 'global' || geo === 'not_available') return ONE;
  if (typeof geo !== 'string' || !Object.hasOwn(table.geo, geo)) throw new PriceError('MISSING_PRICE', `No price for inference_geo ${String(geo)}.`);
  return table.geo[geo];
}

/**
 * Prices one call: what the provider charges the app and what the app charges the user. Every
 * category is summed first and rounded once. A model, category or modifier with no price is
 * refused with `MISSING_PRICE`, never priced at zero.
 * @param {Pricing} pricing
 * @param {string} model The model ID the call used.
 * @param {Usage} usage The response's `usage`, or a worst case in the same shape.
 * @returns {Quote}
 */
export function quote(pricing, model, usage) {
  const { prices, basis = pricing.prices, rates } = pricing;
  const counts = categories(usage);
  const fields = /** @type {Record<string, unknown>} */ (usage);
  const key = priceKey(prices, model, fields, counts);
  if (!Object.hasOwn(prices.models, key)) throw new PriceError('MISSING_PRICE', `No ${prices.currency} price for ${key}.`);
  if (pricing.expired) throw new PriceError('STALE_PRICES', `The provider prices (${prices.version}) are too old to charge with.`);
  if (pricing.refuseUnconfirmed && prices.unconfirmed.includes(key)) {
    throw new PriceError('MISSING_PRICE', `The price for ${key} is not yet confirmed by your bill.`);
  }
  const provider = prices.models[key];
  const derivedRow = Object.hasOwn(basis.models, key) ? basis.models[key] : null;
  const base = key.split(' ')[0];
  const rate = Object.hasOwn(rates.models, base) ? rates.models[base] : null;
  const multiplier = rate?.multiplier ?? rates.multiplier;
  // What the provider charges: the list price, times the factor the bill confirmed for this row.
  const paid = Object.hasOwn(prices.confirmed, key) ? prices.confirmed[key] : ONE;
  const geo = geoFactor(prices, fields.inference_geo);
  const derivedGeo = geoFactor(basis, fields.inference_geo);
  const derivedPaid = rates.cost === 'actual' && Object.hasOwn(basis.confirmed, key) ? basis.confirmed[key] : ONE;
  // The provider cost in the table's minor units, and the charge in credit minor units, both exact.
  /** @type {Ratio} */
  let cost = { num: 0n, den: 1n };
  /** @type {Ratio} */
  let charge = { num: 0n, den: 1n };
  for (const [category, n] of counts) {
    if (n === 0n) continue;
    const price = Object.hasOwn(provider, category) ? provider[category] : null;
    if (price === null) throw new PriceError('MISSING_PRICE', `No ${prices.currency} price for ${category} on ${key}.`);
    cost = plus(cost, { num: n * price * geo.num * paid.num, den: prices.perTokens * geo.den * paid.den });
    const absolute = rate && Object.hasOwn(rate.credits, category) ? rate.credits[category] : null;
    if (absolute !== null && rate !== null) {
      charge = plus(charge, { num: n * absolute.num * CREDIT_MINOR, den: rate.perTokens * absolute.den });
    } else if (multiplier !== null) {
      const followed = derivedRow && Object.hasOwn(derivedRow, category) ? derivedRow[category] : null;
      if (followed === null) throw new PriceError('MISSING_PRICE', `No ${prices.currency} price for ${category} on ${key} in ${basis.version}.`);
      // credits = cost in USD x multiplier / USD per credit; the table's minor unit is a cent.
      charge = plus(charge, {
        num: n * followed * derivedGeo.num * derivedPaid.num * multiplier.num * rates.creditUsd.den * CREDIT_MINOR,
        den: basis.perTokens * derivedGeo.den * derivedPaid.den * multiplier.den * rates.creditUsd.num * 100n,
      });
    } else {
      throw new PriceError('MISSING_PRICE', `No rate for ${category} on ${base}.`);
    }
  }
  // The floor: never less than the provider cost times `floor`, in credits.
  if (rates.floor !== null) {
    const least = { num: cost.num * rates.floor.num * rates.creditUsd.den * CREDIT_MINOR, den: cost.den * rates.floor.den * rates.creditUsd.num * 100n };
    if (least.num * charge.den > charge.num * least.den) charge = least;
  }
  const minor = divRound(charge.num, charge.den, rates.rounding);
  return {
    credits: Number(minor) / Number(CREDIT_MINOR),
    minor,
    providerUsd: toDecimal({ num: cost.num, den: cost.den * 100n }),
    priceKey: key,
    prices: { version: prices.version, sha256: prices.sha256 },
    basis: { version: basis.version, sha256: basis.sha256 },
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
