// @ts-check
// Reads Anthropic's Models API, which joins the pricing page's model names to model IDs, and its
// usage and cost reports, which say what this account was billed per token.

import { createHash } from 'node:crypto';

import { DATED_IDS } from '../anthropic-page.js';
import { parseJson } from '../json.js';
import { decimal, plus } from '../prices.js';
import { FetchError } from './fetch.js';

/** @import { PriceTable, Ratio } from '../prices.js' */
/** @import { GetOptions, Got } from './fetch.js' */

/**
 * How live prices read a URL: `get` from fetch.js, or a stand-in in tests.
 * @typedef {(url: string, options?: GetOptions) => Promise<Got>} Get
 */

/**
 * What the bill says for one price row, region and token category over a window.
 * @typedef {object} Billed
 * @property {string} row A price table row, such as `claude-opus-5-5` or `claude-opus-5-5 fast`.
 * @property {string} geo `global` or `us`.
 * @property {string} category A usage category, such as `input_tokens`.
 * @property {bigint} tokens
 * @property {Ratio} amount What was billed, in cents, after discounts.
 * @property {number} parts How many report rows were summed, each rounded on its own.
 */

/** The Anthropic API. The API key and the Admin key are only ever sent here. */
export const API = 'https://api.anthropic.com';

const HEADERS = Object.freeze({ 'anthropic-version': '2026-10-21' });
const ANALYTICS_BETA = 'analytics-usage-cost-2026-08-24';

/** Each token type in the cost report, and the usage category it prices. */
const TOKEN_TYPES = Object.freeze({
  uncached_input_tokens: 'input_tokens',
  output_tokens: 'output_tokens',
  cache_read_input_tokens: 'cache_read_input_tokens',
  'cache_creation.ephemeral_5m_input_tokens': 'cache_creation_input_tokens',
  'cache_creation.ephemeral_1h_input_tokens': 'cache_creation_1h_input_tokens',
});

/** The dimensions a report row is split by. Rows split this way hold one price each. */
const DIMENSIONS = ['model', 'service_tier', 'context_window', 'inference_geo', 'speed'];

/**
 * @param {unknown} value
 * @returns {value is Record<string, unknown>}
 */
const isObject = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * A refused response.
 * @param {string} message
 * @returns {never}
 */
const bad = (message) => {
  throw new FetchError(`The Anthropic API answered something unexpected: ${message}`);
};

/**
 * Reads one JSON response from the Anthropic API. `key` goes in `x-api-key`, and only to the API host.
 * @param {Get} get
 * @param {string} path
 * @param {string} key
 * @param {Record<string, string>} [extra]
 * @returns {Promise<{ json: Record<string, unknown>, body: Uint8Array }>}
 */
async function api(get, path, key, extra = {}) {
  const url = new URL(path, API);
  if (url.origin !== API) bad(`${path} leaves ${API}.`);
  const { body } = await get(url.href, { hosts: ['api.anthropic.com'], accept: 'application/json', headers: { ...HEADERS, ...extra, 'x-api-key': key } });
  const json = parseJson(new TextDecoder('utf-8', { fatal: true }).decode(body));
  if (!isObject(json)) bad(`${url.pathname} is not an object.`);
  return { json, body };
}

/**
 * Every model the Models API lists for this API key: display names to IDs, and the SHA-256 of the
 * exact responses. A dated ID joins as the model it prices as. Two IDs under one name are refused.
 * @param {Get} get
 * @param {string} key An Anthropic API key.
 * @returns {Promise<{ names: Map<string, string>, ids: Set<string>, sha256: string }>}
 */
export async function listModels(get, key) {
  /** @type {Map<string, string>} */
  const names = new Map();
  /** @type {Set<string>} */
  const ids = new Set();
  const hash = createHash('sha256');
  let after = '';
  for (let page = 0; page < 10; page += 1) {
    const { json, body } = await api(get, `/v1/models?limit=1000${after && `&after_id=${encodeURIComponent(after)}`}`, key);
    hash.update(body);
    if (!Array.isArray(json.data)) bad('the model list has no data.');
    for (const model of json.data) {
      if (!isObject(model)) bad('a model is not an object.');
      const { id, display_name: name } = model;
      if (typeof id !== 'string' || !/^[a-z0-9][a-z0-9.-]{0,99}$/.test(id)) bad('a model ID is malformed.');
      if (typeof name !== 'string' || !/^[^|\n]{1,100}$/.test(name)) bad(`the display name of ${id} is malformed.`);
      const base = Object.hasOwn(DATED_IDS, id) ? DATED_IDS[/** @type {keyof typeof DATED_IDS} */ (id)] : id;
      if (names.has(name) && names.get(name) !== base) bad(`two models are named ${name}.`);
      names.set(name, base);
      ids.add(base);
    }
    if (json.has_more !== true) return { names, ids, sha256: hash.digest('hex') };
    if (typeof json.last_id !== 'string' || json.last_id === '') bad('a page has more but no last_id.');
    after = json.last_id;
  }
  return bad('the model list is over 10 pages.');
}

/**
 * Every row of one report, following `next_page`.
 * @param {Get} get
 * @param {string} key
 * @param {string} path
 * @returns {Promise<{ rows: Array<Record<string, unknown>>, refreshed: number }>}
 */
async function report(get, key, path) {
  /** @type {Array<Record<string, unknown>>} */
  const rows = [];
  let refreshed = Infinity;
  let page = '';
  for (let n = 0; n < 50; n += 1) {
    const { json } = await api(get, `${path}${page && `&page=${encodeURIComponent(page)}`}`, key, { 'anthropic-beta': ANALYTICS_BETA });
    if (!Array.isArray(json.data)) bad('a report has no data.');
    for (const row of json.data) rows.push(isObject(row) && isObject(row.group) ? row : bad('a report row is malformed.'));
    const at = typeof json.data_refreshed_at === 'string' ? Date.parse(json.data_refreshed_at) : NaN;
    refreshed = Math.min(refreshed, Number.isNaN(at) ? -Infinity : at);
    if (json.has_more !== true) return { rows, refreshed };
    if (typeof json.next_page !== 'string' || json.next_page === '') bad('a page has more but no next_page.');
    page = json.next_page;
  }
  return bad('a report is over 50 pages.');
}

/**
 * A token count from a report.
 * @param {unknown} value
 * @returns {bigint}
 */
function count(value) {
  if (value === undefined || value === null) return 0n;
  if (!Number.isSafeInteger(value) || /** @type {number} */ (value) < 0) bad('a token count is not a non-negative integer.');
  return BigInt(/** @type {number} */ (value));
}

/**
 * The price row and region a report row's group belongs to, or null when no price row covers it:
 * no model, a tier other than standard, or a region the table has no multiplier for.
 * @param {Record<string, unknown>} group
 * @returns {string | null}
 */
function where(group) {
  const { model, service_tier: tier, inference_geo: geo, speed } = group;
  if (typeof model !== 'string' || tier !== 'standard') return null;
  if (geo !== null && geo !== 'global' && geo !== 'us') return null;
  if (speed !== null && speed !== 'standard' && speed !== 'fast') return null;
  const base = Object.hasOwn(DATED_IDS, model) ? DATED_IDS[/** @type {keyof typeof DATED_IDS} */ (model)] : model;
  return `${base}${speed === 'fast' ? ' fast' : ''}\u0000${geo === 'us' ? 'us' : 'global'}`;
}

/**
 * Reads this account's bill for a window: tokens from the usage report and amounts from the cost
 * report, per price row, region and token category. Only the standard tier is read.
 * @param {Get} get
 * @param {string} key An Admin API key.
 * @param {{ from: number, to: number }} window Milliseconds, on whole hours.
 * @returns {Promise<{ rows: Billed[], complete: boolean }>}
 */
export async function readBill(get, key, { from, to }) {
  const range = `starting_at=${new Date(from).toISOString()}&ending_at=${new Date(to).toISOString()}&limit=1000`;
  const split = DIMENSIONS.map((d) => `group_by[]=${d}`).join('&');
  const usage = await report(get, key, `/v1/organizations/analytics/usage?${range}&${split}`);
  const cost = await report(get, key, `/v1/organizations/analytics/cost?${range}&${split}&group_by[]=cost_type&group_by[]=token_type`);
  /** @type {Map<string, Billed>} */
  const out = new Map();
  /**
   * @param {string} place
   * @param {string} category
   */
  const entry = (place, category) => {
    const id = `${place}\u0000${category}`;
    const [row, geo] = place.split('\u0000');
    if (!out.has(id)) out.set(id, { row, geo, category, tokens: 0n, amount: { num: 0n, den: 1n }, parts: 0 });
    return /** @type {Billed} */ (out.get(id));
  };
  for (const { group, usage: counts } of usage.rows) {
    const place = where(/** @type {Record<string, unknown>} */ (group));
    if (place === null) continue;
    if (!isObject(counts)) bad('a usage row has no usage.');
    const written = isObject(counts.cache_creation) ? counts.cache_creation : {};
    entry(place, 'input_tokens').tokens += count(counts.uncached_input_tokens);
    entry(place, 'output_tokens').tokens += count(counts.output_tokens);
    entry(place, 'cache_read_input_tokens').tokens += count(counts.cache_read_input_tokens);
    entry(place, 'cache_creation_input_tokens').tokens += count(written.ephemeral_5m_input_tokens);
    entry(place, 'cache_creation_1h_input_tokens').tokens += count(written.ephemeral_1h_input_tokens);
  }
  for (const { group, cost: amounts } of cost.rows) {
    const g = /** @type {Record<string, unknown>} */ (group);
    const place = where(g);
    if (place === null || g.cost_type !== 'tokens') continue;
    if (typeof g.token_type !== 'string' || !Object.hasOwn(TOKEN_TYPES, g.token_type)) bad(`the token type ${String(g.token_type)} is new.`);
    if (!isObject(amounts) || amounts.currency !== 'USD') bad('a cost row is not in USD.');
    const billed = entry(place, TOKEN_TYPES[/** @type {keyof typeof TOKEN_TYPES} */ (g.token_type)]);
    billed.amount = plus(billed.amount, decimal(amounts.amount, 'cost.amount'));
    billed.parts += 1;
  }
  return { rows: [...out.values()], complete: usage.refreshed >= to && cost.refreshed >= to };
}

/**
 * What a table prices a billed row at, in cents at list price, or null when it has no price for it.
 * @param {PriceTable} table
 * @param {Billed} billed
 * @returns {Ratio | null}
 */
function listed(table, billed) {
  const row = Object.hasOwn(table.models, billed.row) ? table.models[billed.row] : null;
  const price = row && Object.hasOwn(row, billed.category) ? row[billed.category] : null;
  const geo = billed.geo === 'us' ? table.geo.us : { num: 1n, den: 1n };
  if (price === null || geo === undefined) return null;
  return { num: billed.tokens * price * geo.num, den: table.perTokens * geo.den };
}

/**
 * Whether `a` is within `tolerance` of `b`, relative to `b`, plus the rounding of `parts` amounts
 * reported to six decimals.
 * @param {Ratio} a
 * @param {Ratio} b
 * @param {Ratio} tolerance
 * @param {number} parts
 */
function near(a, b, tolerance, parts) {
  const gap = a.num * b.den - b.num * a.den;
  const abs = gap < 0n ? -gap : gap;
  // |a - b| <= b * tolerance + parts * 0.0000005, all over a.den * b.den.
  const allowed = { num: b.num * tolerance.num * 2_000_000n + BigInt(parts) * b.den * tolerance.den, den: b.den * tolerance.den * 2_000_000n };
  return abs * allowed.den <= allowed.num * a.den * b.den;
}

/**
 * Judges a table against the bill, per row: the factor the bill confirms the account pays (`1`, or
 * `discount`), `disagree` when a category with enough volume matches neither, or nothing when no
 * category had enough volume. Rows priced by prompt length are skipped: the bill's context tiers
 * don't split them where the table does.
 * @param {PriceTable} table
 * @param {readonly Billed[]} rows
 * @param {{ discount: string | null, tolerance: string, minTokens: number }} settings
 * @returns {Map<string, { factor: string | null, disagree: boolean }>}
 */
export function judge(table, rows, { discount, tolerance, minTokens }) {
  const factors = ['1', ...(discount === null ? [] : [discount])];
  const tol = decimal(tolerance, 'tolerance');
  /** @type {Map<string, { factor: string | null, disagree: boolean }>} */
  const out = new Map();
  /** @type {Map<string, Set<string>>} */
  const fits = new Map();
  for (const billed of rows) {
    if (billed.tokens < BigInt(minTokens) || Object.hasOwn(table.longPrompt, billed.row.split(' ')[0])) continue;
    if (!Object.hasOwn(table.models, billed.row)) continue;
    const list = listed(table, billed);
    const fit = new Set(
      factors.filter((f) => {
        const k = decimal(f, 'factor');
        return list !== null && near(billed.amount, { num: list.num * k.num, den: list.den * k.den }, tol, billed.parts);
      }),
    );
    const seen = fits.get(billed.row);
    fits.set(billed.row, seen ? new Set([...seen].filter((f) => fit.has(f))) : fit);
  }
  for (const [row, fit] of fits) {
    const factor = fit.has('1') ? '1' : ([...fit][0] ?? null);
    out.set(row, { factor, disagree: factor === null });
  }
  return out;
}

/**
 * What the table says the billed rows should have cost, at each row's confirmed factor, against
 * what was billed. Rows the table can't price are left out of both.
 * @param {PriceTable} table
 * @param {readonly Billed[]} rows
 * @returns {{ computed: Ratio, billed: Ratio }}
 */
export function drift(table, rows) {
  let computed = { num: 0n, den: 1n };
  let billed = { num: 0n, den: 1n };
  for (const row of rows) {
    const list = listed(table, row);
    if (list === null || Object.hasOwn(table.longPrompt, row.row.split(' ')[0])) continue;
    const paid = Object.hasOwn(table.confirmed, row.row) ? table.confirmed[row.row] : { num: 1n, den: 1n };
    computed = plus(computed, { num: list.num * paid.num, den: list.den * paid.den });
    billed = plus(billed, row.amount);
  }
  return { computed, billed };
}
