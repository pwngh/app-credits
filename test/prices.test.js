// @ts-check
// Provider prices, rates and the exact cost of a call. Prices in the synthetic tables are made up.

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { PriceError, appCredits, presets, priceTable, rateTable } from '@pwngh/app-credits';

import { pricesFromPage } from '../src/anthropic-page.js';
import { ANTHROPIC_PRICES, canonical, quote } from '../src/prices.js';
import { NAMES } from './fakes.js';
import { eachCredits } from './stores.js';

const PAGE = new URL('./fixtures/anthropic-pricing-2026-12-02.md', import.meta.url);

/** A synthetic table: cents per million tokens. */
const prices = priceTable({
  version: 'synthetic-1',
  currency: 'USD',
  per_tokens: 1_000_000,
  models: {
    'model-a': { input_tokens: 300, output_tokens: 1500, cache_creation_input_tokens: 375, cache_creation_1h_input_tokens: 600, cache_read_input_tokens: 30 },
    'model-a fast': { input_tokens: 600, output_tokens: 3000 },
    'model-cent': { input_tokens: 1, output_tokens: 1 },
    'model-long': { input_tokens: 100 },
    'model-long long': { input_tokens: 500 },
  },
  aliases: { 'model-a-20260101': 'model-a' },
  long_prompt: { 'model-long': 1000 },
  inference_geo: { us: '1.1' },
});

/** One credit is one cent, at cost, rounded up. */
const atCost = rateTable({ version: 'r1', credit_usd: '0.01', multiplier: '1' });

/**
 * Asserts that `call` throws a PriceError with `code`.
 * @param {() => unknown} call
 * @param {string} code
 */
function refused(call, code) {
  assert.throws(call, (error) => error instanceof PriceError && error.code === code);
}

test('the shipped Anthropic table is the pricing page read on December 2, 2026', () => {
  const markdown = readFileSync(PAGE, 'utf8');
  const sha256 = createHash('sha256').update(markdown).digest('hex');
  const shipped = JSON.parse(readFileSync(ANTHROPIC_PRICES, 'utf8'));
  assert.equal(canonical(pricesFromPage(markdown, { read: '2026-12-02', sha256, names: NAMES })), canonical(shipped));
  assert.equal(shipped.source.url, 'https://platform.claude.com/docs/en/about-claude/pricing.md');
  assert.equal(shipped.source.read, '2026-12-02');
  // The table parses and every model it lists has all five prices.
  const table = priceTable(ANTHROPIC_PRICES);
  const categories = ['cache_creation_1h_input_tokens', 'cache_creation_input_tokens', 'cache_read_input_tokens', 'input_tokens', 'output_tokens'];
  for (const [model, row] of Object.entries(table.models)) assert.deepEqual(Object.keys(row).sort(), categories, model);
  // 17 models, Haiku 5.5's long-prompt prices and four fast-mode rows.
  assert.equal(Object.keys(table.models).length, 22);
  // Spot checks against the page: Opus 5.5 is $4 in and $20 out per million tokens.
  assert.equal(quote({ prices: table, rates: atCost }, 'claude-opus-5-5', { input_tokens: 1_000_000, output_tokens: 1_000_000 }).providerUsd, '24');
  assert.equal(quote({ prices: table, rates: atCost }, 'claude-haiku-5-5', { input_tokens: 100_001 }).providerUsd, '0.0500005');
  assert.equal(quote({ prices: table, rates: atCost }, 'claude-haiku-4-5-20251001', { output_tokens: 1_000_000 }).providerUsd, '5');
});

test('a pricing page that changed is refused, not guessed at', () => {
  const markdown = readFileSync(PAGE, 'utf8');
  const source = { read: '2026-12-02', sha256: 'x', names: NAMES };
  const mutations = {
    'a renamed column': markdown.replace('| Cache hits and refreshes |', '| Cache reads |'),
    'a missing column': markdown.replace('| Model | Base input tokens | 5m cache writes |', '| Model | Base input tokens |'),
    'a new modifier section': markdown.replace('### Batch processing', '### Priority Tier pricing\n\nA 2x multiplier.\n\n### Batch processing'),
    'a modifier section gone': markdown.replace('### Long context pricing', 'Long context pricing'),
    'exponent notation': markdown.replace('| Claude Opus 5.5 | $4 / MTok', '| Claude Opus 5.5 | $4e0 / MTok'),
    'a price per thousand tokens': markdown.replace('| Claude Opus 5.5 | $4 / MTok', '| Claude Opus 5.5 | $4 / KTok'),
    'a reworded data residency rule': markdown.replace('incurs a 1.1x multiplier', 'incurs a multiplier'),
  };
  for (const [name, page] of Object.entries(mutations)) {
    assert.notEqual(page, markdown, name);
    assert.throws(() => pricesFromPage(page, source), /The pricing page changed/, name);
  }
});

test('a call is summed over every category and rounded once', () => {
  // 1,000 input and 200 output tokens of model-a cost 0.6 cents: 0.6 credits at cost.
  const q = quote({ prices, rates: atCost }, 'model-a', { input_tokens: 1000, output_tokens: 200 });
  assert.equal(q.providerUsd, '0.006');
  assert.equal(q.credits, 0.6);
  assert.equal(q.minor, 60n);
  assert.deepEqual(q.prices, { version: 'synthetic-1', sha256: prices.sha256 });
  // Each category alone is 0.004 credits, which rounds up to 0.01. Summed first, the call is 0.01, not 0.02.
  const small = quote({ prices, rates: atCost }, 'model-cent', { input_tokens: 4000, output_tokens: 4000 });
  assert.equal(small.providerUsd, '0.00008');
  assert.equal(small.minor, 1n);
  // 0.004 credits rounds up to 0.01 by default, and to 0 with halfEven.
  const halfEven = rateTable({ version: 'r2', credit_usd: '0.01', multiplier: '1', rounding: 'halfEven' });
  assert.equal(quote({ prices, rates: atCost }, 'model-cent', { input_tokens: 4000 }).minor, 1n);
  assert.equal(quote({ prices, rates: halfEven }, 'model-cent', { input_tokens: 4000 }).minor, 0n);
  // Labels and nested breakdowns are not counts; zero tokens need no price.
  assert.equal(quote({ prices, rates: atCost }, 'model-cent', { input_tokens: 1_000_000, cache_read_input_tokens: 0, service_tier: 'standard' }).minor, 100n);
});

test('derived rates follow the provider price, absolute rates do not', () => {
  const rates = rateTable({
    version: 'r3',
    credit_usd: '0.001',
    multiplier: '1.5',
    models: { 'model-a': { per_tokens: 1000, output_tokens: '2' } },
  });
  // Input is derived: 3 cents x 1.5 / 0.1 cent per credit = 45 credits. Output is absolute: 2 per 1,000 tokens.
  const q = quote({ prices, rates }, 'model-a', { input_tokens: 10_000, output_tokens: 3000 });
  assert.equal(q.credits, 45 + 6);
  assert.equal(q.providerUsd, '0.075');
  const marked = rateTable({ version: 'r4', credit_usd: '0.01', models: { 'model-a': { multiplier: '2' } } });
  assert.equal(quote({ prices, rates: marked }, 'model-a', { input_tokens: 1000 }).credits, 0.6);
  // A model with no multiplier and no absolute rate for a category is refused.
  refused(() => quote({ prices, rates: marked }, 'model-cent', { input_tokens: 1 }), 'MISSING_PRICE');
});

test('a missing price is refused, never priced at zero', () => {
  refused(() => quote({ prices, rates: atCost }, 'model-b', { input_tokens: 10 }), 'MISSING_PRICE');
  refused(() => quote({ prices, rates: atCost }, 'model-cent', { input_tokens: 10, cache_read_input_tokens: 5 }), 'MISSING_PRICE');
  refused(() => quote({ prices, rates: atCost }, 'model-cent', { input_tokens: 10, speed: 'fast' }), 'MISSING_PRICE');
  refused(() => quote({ prices, rates: atCost }, 'model-a', { input_tokens: 10, inference_geo: 'eu' }), 'MISSING_PRICE');
  refused(() => quote({ prices, rates: atCost }, 'model-a', { input_tokens: 10, server_tool_use: { web_search_requests: 1 } }), 'MISSING_PRICE');
  refused(() => quote({ prices, rates: atCost }, 'model-b', { input_tokens: 0 }), 'MISSING_PRICE');
  refused(() => quote({ prices, rates: atCost }, 'model-a', { input_tokens: 10, service_tier: 'batch' }), 'MISSING_PRICE');
  refused(() => quote({ prices, rates: atCost }, 'model-a', { input_tokens: '1000', output_tokens: 10 }), 'INVALID_USAGE');
  refused(() => quote({ prices, rates: atCost }, 'model-a', { input_tokens: -1 }), 'INVALID_USAGE');
  refused(() => quote({ prices, rates: atCost }, 'model-a', { input_tokens: 1.5 }), 'INVALID_USAGE');
});

test('cache writes by TTL, fast mode, long prompts, aliases and US-only inference', () => {
  const tables = { prices, rates: atCost };
  const usage = { input_tokens: 0, cache_creation_input_tokens: 3000, cache_creation: { ephemeral_5m_input_tokens: 1000, ephemeral_1h_input_tokens: 2000 } };
  // 1,000 x 375 + 2,000 x 600 per million: 1.575 cents.
  assert.equal(quote(tables, 'model-a', usage).providerUsd, '0.01575');
  refused(() => quote(tables, 'model-a', { ...usage, cache_creation_input_tokens: 2999 }), 'INVALID_USAGE');
  assert.equal(quote(tables, 'model-a', { input_tokens: 1_000_000, speed: 'fast' }).priceKey, 'model-a fast');
  assert.equal(quote(tables, 'model-a', { input_tokens: 1_000_000, speed: 'fast' }).providerUsd, '6');
  assert.equal(quote(tables, 'model-long', { input_tokens: 1000 }).priceKey, 'model-long');
  assert.equal(quote(tables, 'model-long', { input_tokens: 1001 }).priceKey, 'model-long long');
  assert.equal(quote(tables, 'model-a-20260101', { input_tokens: 1000 }).priceKey, 'model-a');
  // 1.1x of 3 dollars is exactly 3.3.
  assert.equal(quote(tables, 'model-a', { input_tokens: 1_000_000, inference_geo: 'us' }).providerUsd, '3.3');
  assert.equal(quote(tables, 'model-a', { input_tokens: 1_000_000, inference_geo: 'global' }).providerUsd, '3');
});

test('malformed tables are refused', () => {
  const base = { version: 'v', currency: 'USD', per_tokens: 1000, models: { m: { input_tokens: 1 } } };
  const bad = {
    'a fraction': { ...base, models: { m: { input_tokens: 1.5 } } },
    'a negative price': { ...base, models: { m: { input_tokens: -1 } } },
    'a string price': { ...base, models: { m: { input_tokens: '1' } } },
    'a __proto__ key': JSON.parse('{"version":"v","currency":"USD","per_tokens":1000,"models":{"__proto__":{"input_tokens":1}}}'),
    'zero per_tokens': { ...base, per_tokens: 0 },
    'per_tokens not a power of ten': { ...base, per_tokens: 3 },
    'a currency other than USD': { ...base, currency: 'EUR' },
    'an alias to nothing': { ...base, aliases: { x: 'nope' } },
    'a long prompt with no long row': { ...base, long_prompt: { m: 10 } },
    'an exponent multiplier': { ...base, inference_geo: { us: '1e1' } },
  };
  for (const [name, table] of Object.entries(bad)) {
    assert.throws(() => priceTable(table), (error) => error instanceof PriceError && error.code === 'INVALID_TABLE', name);
  }
  for (const rates of [
    { version: 'r', credit_usd: 0.01 },
    { version: 'r', credit_usd: '0' },
    { version: 'r', credit_usd: '0.01', multiplier: '-1' },
    { version: 'r', credit_usd: '0.01', rounding: 'up' },
    { version: 'r', credit_usd: '0.01', models: { m: { input_tokens: '1' } } },
  ]) {
    assert.throws(() => rateTable(rates), (error) => error instanceof PriceError && error.code === 'INVALID_TABLE', JSON.stringify(rates));
  }
  // The hash is of canonical JSON, so key order does not change it.
  assert.equal(rateTable({ credit_usd: '0.01', version: 'r' }).sha256, rateTable({ version: 'r', credit_usd: '0.01' }).sha256);
});

test('appCredits quotes with the shipped Anthropic table and at-cost rates by default', async () => {
  const credits = await appCredits({ prices: { worker: false } });
  try {
    // Opus 5.5: 1,000 input tokens at $4 and 500 output tokens at $20 per million is 1.4 cents.
    const q = credits.quote('claude-opus-5-5', { input_tokens: 1000, output_tokens: 500 });
    assert.equal(q.providerUsd, '0.014');
    assert.equal(q.credits, 1.4);
    assert.equal(q.prices.version, 'anthropic-2026-12-02');
    assert.equal(q.rates.version, 'at-cost');
    assert.throws(() => credits.quote('claude-opus-9', { input_tokens: 1 }), /No USD price/);
  } finally {
    await credits.close();
  }
  // Tables already read by priceTable and rateTable are taken as they are.
  const own = await appCredits({ prices: { pin: priceTable(ANTHROPIC_PRICES) }, rates: rateTable({ version: 'mine', credit_usd: '0.001', multiplier: '3' }) });
  try {
    assert.equal(own.quote('claude-opus-5-5', { input_tokens: 1000, output_tokens: 500 }).credits, 42);
  } finally {
    await own.close();
  }
});

eachCredits('charge prices a call from its usage and keeps the pricing in the journal', presets.ai, async (credits, clock) => {
  await credits.add('u1', 10, { key: 'evt_1' });
  const usage = { input_tokens: 1000, output_tokens: 500 };
  const charged = await credits.charge('u1', 'claude-opus-5-5', usage, { key: 'call_1' });
  assert.equal(charged.credits, -1.4);
  assert.equal(charged.item, 'claude-opus-5-5');
  assert.deepEqual(charged.call, {
    model: 'claude-opus-5-5',
    providerUsd: '0.014',
    creditUsd: '0.01',
    prices: { version: 'anthropic-2026-12-02', sha256: credits.prices.current().prices.sha256 },
    rates: { version: 'at-cost', sha256: credits.rates.sha256 },
  });
  assert.deepEqual(await credits.charge('u1', 'claude-opus-5-5', usage, { key: 'call_1' }), { ...charged, replayed: true });
  assert.deepEqual((await credits.history('u1'))[0], charged);
  // An unpriced model is refused before anything is written.
  await assert.rejects(() => credits.charge('u1', 'claude-opus-9', usage, { key: 'call_2' }), /No USD price/);
  // The key names this call: other usage, or another wallet, is refused rather than replayed.
  await assert.rejects(() => credits.charge('u1', 'claude-opus-5-5', { input_tokens: 2000 }, { key: 'call_1' }), /different call/);
  await assert.rejects(() => credits.charge('u2', 'claude-opus-5-5', usage, { key: 'call_1' }), /different call/);
  clock.advance(1000);
  await credits.charge('u1', 'claude-haiku-5-5', { input_tokens: 20_000, output_tokens: 2000 }, { key: 'call_3' });
  await credits.refund('call_3', undefined, { key: 'r_1' });
  assert.deepEqual(await credits.balance('u1'), { available: 8.6, held: 0, pending: 0 });
  // Haiku 5.5 cost 0.3 cents, refunded; Opus 5.5 cost 1.4 cents and was charged 1.4 credits at cost.
  assert.deepEqual(await credits.margin({ from: 0, to: clock.now() + 1 }), {
    calls: 2,
    refunded: 1,
    credits: 1.4,
    chargedUsd: '0.014',
    providerUsd: '0.017',
    marginUsd: '-0.003',
  });
  assert.equal((await credits.margin({ from: clock.now(), to: clock.now() + 1 })).calls, 1);
  assert.deepEqual(await credits.margin({ from: 0, to: 1 }), { calls: 0, refunded: 0, credits: 0, chargedUsd: '0', providerUsd: '0', marginUsd: '0' });
});
