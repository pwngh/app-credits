// @ts-check
// Reads Anthropic's pricing page, in its Markdown form, into a price table. Model names on the page
// join to model IDs through Anthropic's Models API. It refuses a page whose tables, wording or
// modifier sections changed rather than guess.

import { units } from './prices.js';

/** Where the page lives. `.md` serves the same page as Markdown. */
export const PRICING_PAGE = 'https://platform.claude.com/docs/en/about-claude/pricing.md';

/** Dated IDs a response can report, and the model they price as. */
export const DATED_IDS = Object.freeze({
  'claude-opus-4-5-20251101': 'claude-opus-4-5',
  'claude-haiku-4-5-20251001': 'claude-haiku-4-5',
});

const MODEL_HEADER = '| Model | Base input tokens | 5m cache writes | 1h cache writes | Cache hits and refreshes | Output tokens |';
const FAST_HEADER = '| Model | Input | Output |';
const GEO = /specifying US-only inference through the `inference_geo` parameter incurs a (\d+(?:\.\d+)?)x multiplier on all token pricing categories/;
const PRICE = /^\$(\d+(?:\.\d+)?) (?:USD )?\/ MTok(?:<sup>\d+<\/sup>)?$/;
const LONG = /^(.+) \(for prompts (up to|over) ([\d,]+) tokens\)$/;

/**
 * The sections under "Feature-specific pricing". Caching, data residency, fast mode and long
 * prompts are priced; batch and tool prices are refused when a call uses them. Any other section
 * is a modifier App Credits does not know, so the page is refused.
 */
const MODIFIERS = [
  '### Prompt caching',
  '### Data residency pricing',
  '### Fast mode pricing',
  '### Batch processing',
  '### Long context pricing',
  '### Tool use pricing',
  '### Specific tool pricing',
];

/** A pricing page App Credits refuses to read. */
export class PageError extends Error {
  /** @param {string} message */
  constructor(message) {
    super(`The pricing page changed: ${message}`);
    this.name = 'PageError';
  }
}

/**
 * A refused page.
 * @param {string} message
 * @returns {never}
 */
const changed = (message) => {
  throw new PageError(message);
};

/**
 * The rows of the Markdown table under `header` in `section`.
 * @param {string[]} lines
 * @param {string} section A heading line, such as `## Model pricing`.
 * @param {string} header
 * @returns {string[][]}
 */
function table(lines, section, header) {
  const start = lines.indexOf(section);
  if (start === -1) changed(`no "${section}" heading.`);
  const at = lines.indexOf(header, start);
  const next = lines.findIndex((line, i) => i > start && /^#{1,3} /.test(line));
  if (at === -1 || (next !== -1 && at > next)) changed(`no table "${header}" under "${section}".`);
  if (!/^\|( :?-+:? \|)+$/.test(lines[at + 1])) changed(`the table under "${section}" has no separator line.`);
  const width = header.split('|').length;
  /** @type {string[][]} */
  const rows = [];
  for (let i = at + 2; lines[i]?.startsWith('|'); i += 1) {
    const cells = lines[i].split('|');
    if (cells.length !== width) changed(`a row under "${section}" has ${cells.length - 2} cells.`);
    rows.push(cells.slice(1, -1).map((cell) => cell.trim()));
  }
  if (rows.length === 0) changed(`the table under "${section}" is empty.`);
  return rows;
}

/**
 * A price cell as an exact decimal of dollars per million tokens.
 * @param {string} cell
 * @returns {string}
 */
function dollars(cell) {
  const match = PRICE.exec(cell);
  if (!match) changed(`"${cell}" is not a price such as "$4 / MTok".`);
  return match[1];
}

/**
 * The model ID for a name cell, or null for a retired model or one the Models API does not list.
 * @param {string} cell
 * @param {ReadonlyMap<string, string>} names Display names to model IDs, from the Models API.
 * @param {Record<string, string>} joined Collects each name used and its ID.
 * @returns {{ id: string, tier: 'up to' | 'over' | null, threshold: number } | null}
 */
function model(cell, names, joined) {
  const name = cell.replace(/ \(\[(?:limited availability|retired[^\]]*)\]\([^)]*\)\)$/, '');
  if (/\(\[retired/.test(cell)) return null;
  const long = LONG.exec(name);
  const plain = long ? long[1] : name;
  const id = names.get(plain);
  if (id === undefined) return null;
  joined[plain] = id;
  return {
    id,
    tier: long ? /** @type {'up to' | 'over'} */ (long[2]) : null,
    threshold: long ? Number(long[3].replaceAll(',', '')) : 0,
  };
}

/**
 * Dollars per million tokens as an integer of cents per `perTokens` tokens.
 * @param {string} decimal Exact decimal dollars, such as `0.125`.
 * @param {bigint} perTokens A power of ten, at least one million.
 * @returns {number}
 */
function cents(decimal, perTokens) {
  try {
    return Number(units(decimal, perTokens / 10_000n, 'price'));
  } catch {
    return changed(`${decimal} is not a whole number of cents per ${perTokens} tokens.`);
  }
}

/**
 * Where a page came from: when it was read, the SHA-256 of its exact bytes, the Models API's names
 * it was joined with, and the response's `ETag` and `Last-Modified` when sent.
 * @typedef {object} PageSource
 * @property {string} read
 * @property {string} sha256
 * @property {ReadonlyMap<string, string>} names Display names to model IDs.
 * @property {string} [url] Default: the pricing page.
 * @property {string} [models] SHA-256 of the Models API response the names came from.
 * @property {string} [etag]
 * @property {string} [lastModified]
 */

/**
 * Checks that the feature-specific sections are the ones App Credits prices or refuses.
 * @param {string[]} lines
 */
function modifiers(lines) {
  const start = lines.indexOf('## Feature-specific pricing');
  if (start === -1) changed('no "## Feature-specific pricing" heading.');
  const end = lines.findIndex((line, i) => i > start && /^## /.test(line));
  const found = lines.slice(start + 1, end === -1 ? undefined : end).filter((line) => /^### /.test(line));
  const extra = found.filter((heading) => !MODIFIERS.includes(heading));
  if (extra.length > 0 || found.length !== MODIFIERS.length) {
    changed(`the feature-specific sections differ (${extra.join(', ') || 'one is missing'}).`);
  }
}

/**
 * Builds a price table from the pricing page's Markdown. Rows for models the Models API does not
 * list are left out.
 * @param {string} markdown
 * @param {PageSource} source
 * @returns {object} A table `priceTable` reads.
 */
export function pricesFromPage(markdown, source) {
  const lines = markdown.split('\n').map((line) => line.trimEnd());
  modifiers(lines);
  /** @type {Record<string, string>} */
  const joined = {};
  /** @type {Map<string, Record<string, string>>} */
  const found = new Map();
  /** @type {Record<string, number>} */
  const longPrompt = {};
  for (const [name, input, write5m, write1h, read, output] of table(lines, '## Model pricing', MODEL_HEADER)) {
    const m = model(name, source.names, joined);
    if (m === null) continue;
    const key = m.tier === 'over' ? `${m.id} long` : m.id;
    if (m.tier !== null) longPrompt[m.id] = m.threshold;
    if (found.has(key)) changed(`${name} is listed twice.`);
    found.set(key, {
      input_tokens: dollars(input),
      cache_creation_input_tokens: dollars(write5m),
      cache_creation_1h_input_tokens: dollars(write1h),
      cache_read_input_tokens: dollars(read),
      output_tokens: dollars(output),
    });
  }
  // Fast mode lists input and output. Caching multipliers apply on top of it, the page says, so its
  // cache prices keep the model's own ratio of each cache price to its input price.
  for (const [name, input, output] of table(lines, '### Fast mode pricing', FAST_HEADER)) {
    const m = model(name, source.names, joined);
    if (m === null) continue;
    if (m.tier !== null) changed(`fast mode row "${name}" is not a current model.`);
    const standard = found.get(m.id);
    if (!standard) changed(`fast mode lists ${name}, which has no standard price.`);
    const fast = dollars(input);
    /** @param {string} cache */
    const scaled = (cache) => ratioTimes(fast, cache, standard.input_tokens);
    found.set(`${m.id} fast`, {
      input_tokens: fast,
      cache_creation_input_tokens: scaled(standard.cache_creation_input_tokens),
      cache_creation_1h_input_tokens: scaled(standard.cache_creation_1h_input_tokens),
      cache_read_input_tokens: scaled(standard.cache_read_input_tokens),
      output_tokens: dollars(output),
    });
  }
  if (found.size === 0) changed('no model on the page is in the Models API.');
  const geo = GEO.exec(markdown.replaceAll('\n', ' '));
  if (!geo) changed('the data residency multiplier is not where it was.');
  // The smallest per_tokens, a power of ten from one million, that makes every price whole cents.
  const places = Math.max(...[...found.values()].flatMap((row) => Object.values(row).map((d) => (d.split('.')[1] ?? '').length)));
  if (places > 6) changed('a price has more than six decimal places.');
  const perTokens = 1_000_000n * 10n ** BigInt(Math.max(0, places - 2));
  /** @type {Record<string, Record<string, number>>} */
  const models = {};
  for (const [key, row] of found) {
    models[key] = Object.fromEntries(Object.entries(row).map(([category, d]) => [category, cents(d, perTokens)]));
  }
  const { url = PRICING_PAGE, read, sha256, models: modelsSha, etag, lastModified } = source;
  return {
    version: `anthropic-${read}`,
    currency: 'USD',
    per_tokens: Number(perTokens),
    source: {
      url,
      read,
      sha256,
      ...(etag !== undefined && { etag }),
      ...(lastModified !== undefined && { last_modified: lastModified }),
      ...(modelsSha !== undefined && { models: { sha256: modelsSha, joined } }),
    },
    models,
    aliases: Object.fromEntries(Object.entries(DATED_IDS).filter(([, id]) => found.has(id))),
    long_prompt: longPrompt,
    inference_geo: { us: geo[1] },
  };
}

/**
 * `a * b / c` for exact decimal strings, as an exact decimal string. Refuses a result that does
 * not end within 12 places.
 * @param {string} a
 * @param {string} b
 * @param {string} c
 * @returns {string}
 */
function ratioTimes(a, b, c) {
  /** @param {string} d */
  const parts = (d) => {
    const [whole, fraction = ''] = d.split('.');
    return { num: BigInt(whole + fraction), den: 10n ** BigInt(fraction.length) };
  };
  const [x, y, z] = [parts(a), parts(b), parts(c)];
  if (z.num === 0n) changed(`a fast mode price is scaled by a zero input price.`);
  const scale = 10n ** 12n;
  const num = x.num * y.num * z.den * scale;
  const den = x.den * y.den * z.num;
  if (num % den !== 0n) changed(`${a} x ${b} / ${c} does not end within 12 places.`);
  const text = (num / den).toString().padStart(13, '0');
  return `${text.slice(0, -12)}.${text.slice(-12)}`.replace(/\.?0+$/, '');
}
