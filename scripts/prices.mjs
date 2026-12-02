// @ts-check
// npm run prices:check reads Anthropic's pricing page and Models API (with ANTHROPIC_API_KEY) and
// prints how they differ from the shipped table. It never writes the table.
// npm run prices:verify recomputes the price hash chains in DATABASE_URL and checks that every
// charged call names stored tables.
// `node scripts/prices.mjs build <page.md> <YYYY-MM-DD> <models.json>` builds the shipped table
// from a saved copy of the page and a saved Models API response.

import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';

import { pricesFromPage } from '../src/anthropic-page.js';
import { pricing } from '../src/credits.js';
import { openEconomy } from '../src/helpers.js';
import { parseJson } from '../src/json.js';
import { listModels } from '../src/live/anthropic.js';
import { get } from '../src/live/fetch.js';
import { postgresPriceStore, verify } from '../src/live/store.js';
import { presets } from '../src/presets/index.js';
import { ANTHROPIC_PRICES, canonical } from '../src/prices.js';

/** @import { Reference } from '../src/live/store.js' */

/** @param {Uint8Array | string} bytes */
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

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

const [command = 'check', page, read, models] = process.argv.slice(2);
if (command === 'build') {
  if (!page || !/^\d{4}-\d{2}-\d{2}$/.test(read ?? '') || !models) throw new Error('Usage: node scripts/prices.mjs build <page.md> <YYYY-MM-DD> <models.json>');
  const markdown = readFileSync(page, 'utf8');
  const list = /** @type {{ data: Array<{ id: string, display_name: string }> }} */ (parseJson(readFileSync(models, 'utf8')));
  const names = new Map(list.data.map((m) => [m.display_name, m.id]));
  const table = pricesFromPage(markdown, { read, sha256: sha256(markdown), names });
  writeFileSync(ANTHROPIC_PRICES, `${JSON.stringify(JSON.parse(canonical(table)), null, 2)}\n`);
  console.log(`Wrote prices/anthropic.json from ${page}`);
} else if (command === 'verify') {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('Set DATABASE_URL to the PostgreSQL database App Credits uses.');
  const store = await postgresPriceStore({ url });
  const { economy, ports } = await openEconomy(presets.ai, { env: { DATABASE_URL: url } });
  try {
    /** @type {Reference[]} */
    const receipts = [];
    for await (const posting of economy.read.postings()) {
      const order = posting.meta.orderId;
      if (posting.meta.kind !== 'spend' || typeof order !== 'string') continue;
      const sale = await ports.store.sales.get(order);
      const call = sale && pricing(sale.sku);
      if (call) receipts.push({ prices: call.prices.sha256, ...(call.basis && { basis: call.basis }), rates: call.rates.sha256 });
    }
    const result = await verify(store, receipts);
    console.log(`${result.tables} tables and ${result.log} log records: both chains recomputed.`);
    console.log(`${result.receipts} charged calls checked against the stored tables.`);
    for (const problem of result.problems) console.log(`Problem: ${problem}`);
    console.log(result.problems.length === 0 ? 'Verified.' : `${result.problems.length} problems.`);
    process.exitCode = result.problems.length === 0 ? 0 : 1;
  } finally {
    await store.close();
    await economy.close();
  }
} else {
  const key = process.env.ANTHROPIC_API_KEY;
  if (!key) throw new Error('Set ANTHROPIC_API_KEY: the Models API joins the page to model IDs.');
  const { body } = await get('https://platform.claude.com/docs/en/about-claude/pricing.md', { accept: 'text/markdown' });
  const { names } = await listModels(get, key);
  const shipped = /** @type {Record<string, unknown>} */ (parseJson(readFileSync(ANTHROPIC_PRICES, 'utf8')));
  const live = pricesFromPage(new TextDecoder().decode(body), { read: '', sha256: sha256(body), names });
  const lines = differences({ ...shipped, source: undefined, version: undefined }, { ...live, source: undefined, version: undefined });
  console.log(lines.length === 0 ? `The shipped table (${String(shipped.version)}) matches the pricing page.` : lines.join('\n'));
  process.exitCode = lines.length === 0 ? 0 : 1;
}
