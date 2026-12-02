// @ts-check
// npm run prices:check reads Anthropic's pricing page and prints how it differs from the shipped
// table. It never writes the table. `node scripts/prices.mjs build <page.md> <YYYY-MM-DD>` builds
// the table from a saved copy of the page.

import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';

import { PRICING_PAGE, pricesFromPage } from '../src/anthropic-page.js';
import { ANTHROPIC_PRICES, canonical } from '../src/prices.js';

/** The most a page may be. */
const MAX_BYTES = 5_000_000;

/**
 * Reads the live page: HTTPS to the one host, no redirects, 15 seconds, at most 5 MB, Markdown only.
 * @returns {Promise<string>}
 */
async function readPage() {
  const response = await fetch(PRICING_PAGE, { redirect: 'error', signal: AbortSignal.timeout(15_000), headers: { 'accept-encoding': 'identity' } });
  if (!response.ok) throw new Error(`${PRICING_PAGE} answered ${response.status}.`);
  if (!/^text\/markdown\b/.test(response.headers.get('content-type') ?? '')) throw new Error('The pricing page is not Markdown.');
  const bytes = Buffer.from(await response.arrayBuffer());
  if (bytes.length > MAX_BYTES) throw new Error('The pricing page is larger than 5 MB.');
  return bytes.toString('utf8');
}

/**
 * Every leaf that differs between two tables, as `path: shipped -> live` lines.
 * @param {unknown} shipped
 * @param {unknown} live
 * @param {string} [path]
 * @returns {string[]}
 */
function differences(shipped, live, path = '') {
  if (typeof shipped === 'object' && shipped !== null && typeof live === 'object' && live !== null) {
    const keys = [...new Set([...Object.keys(shipped), ...Object.keys(live)])].sort();
    return keys.flatMap((key) =>
      differences(/** @type {Record<string, unknown>} */ (shipped)[key], /** @type {Record<string, unknown>} */ (live)[key], path ? `${path}.${key}` : key),
    );
  }
  return shipped === live ? [] : [`${path}: ${JSON.stringify(shipped)} -> ${JSON.stringify(live)}`];
}

const [command = 'check', page, read] = process.argv.slice(2);
if (command === 'build') {
  if (!page || !/^\d{4}-\d{2}-\d{2}$/.test(read ?? '')) throw new Error('Usage: node scripts/prices.mjs build <page.md> <YYYY-MM-DD>');
  const markdown = readFileSync(page, 'utf8');
  const sha256 = createHash('sha256').update(markdown).digest('hex');
  const table = pricesFromPage(markdown, { read, sha256 });
  writeFileSync(ANTHROPIC_PRICES, `${JSON.stringify(JSON.parse(canonical(table)), null, 2)}\n`);
  console.log(`Wrote prices/anthropic.json from ${page}`);
} else {
  const markdown = await readPage();
  const shipped = JSON.parse(readFileSync(ANTHROPIC_PRICES, 'utf8'));
  const live = pricesFromPage(markdown, { read: shipped.source.read, sha256: createHash('sha256').update(markdown).digest('hex') });
  const lines = differences({ ...shipped, source: undefined, version: undefined }, { ...live, source: undefined, version: undefined });
  console.log(lines.length === 0 ? `The shipped table (${shipped.version}) matches ${PRICING_PAGE}.` : lines.join('\n'));
  process.exitCode = lines.length === 0 ? 0 : 1;
}
