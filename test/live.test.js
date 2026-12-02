// @ts-check
// Live provider prices: the gate every change passes, the veto window, the notice on derived-rate
// increases, the account's bill, the operator commands and the hash-chained store. Every source is
// a local fake with synthetic data.

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { PriceError, appCredits, presets, priceTable, rateTable } from '@pwngh/app-credits';

import { livePrices } from '../src/live/index.js';
import { memoryPriceStore, verify } from '../src/live/store.js';
import { ANTHROPIC_PRICES, quote, rawTable, toDecimal } from '../src/prices.js';
import { KEYS, MODELS, PAGE, billFor, eachPriceStore, fakeAnthropic, pageWith } from './fakes.js';
import { eachCredits, testClock } from './stores.js';

/** @import { PriceStore } from '../src/live/store.js' */
/** @import { LiveSettings } from '../src/live/index.js' */
/** @import { Rates } from '../src/prices.js' */

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const SEED = priceTable(ANTHROPIC_PRICES);
const OPUS = '| Claude Opus 5.5 | $4 / MTok | $5 / MTok | $8 / MTok | $0.20 / MTok<sup>2</sup> | $20 / MTok |';
/** Opus 5.5 with every price times `k`, as the page would write it. */
const opus = (/** @type {number} */ k) =>
  `| Claude Opus 5.5 | $${4 * k} / MTok | $${5 * k} / MTok | $${8 * k} / MTok | $${(0.2 * k).toFixed(2)} / MTok<sup>2</sup> | $${20 * k} / MTok |`;
/** 1,000 input and 500 output tokens: 1.4 cents on the seed's Opus 5.5. */
const CALL = { input_tokens: 1000, output_tokens: 500 };
const atCost = rateTable({ version: 'at-cost', credit_usd: '0.01', multiplier: '1' });
const OPERATOR = { actor: 'ops@example.test', reason: 'synthetic test' };

/**
 * Opens live prices on a store with a fake Anthropic, a test clock and collected events.
 * @param {PriceStore} store
 * @param {{ fake?: ReturnType<typeof fakeAnthropic>, settings?: Partial<LiveSettings>, env?: Record<string, string>, clock?: ReturnType<typeof testClock>, rates?: Rates }} [options]
 */
async function open(store, { fake = fakeAnthropic(), settings = {}, env = KEYS, clock = testClock(Date.UTC(2026, 11, 3, 12)), rates = atCost } = {}) {
  /** @type {Array<[string, Record<string, any>]>} */
  const events = [];
  const prices = await livePrices({ store, seed: SEED, rates, clock, settings, emit: (name, detail) => events.push([name, detail]), get: fake.get, env });
  const named = (/** @type {string} */ name) => events.filter(([n]) => n === name).map(([, d]) => d);
  return { prices, events, named, fake, clock };
}

eachPriceStore('a lower list price is announced, waits out the veto window, then applies', async ({ store }) => {
  const { prices, named, fake, clock } = await open(store);
  const before = prices.current();
  fake.setPage(pageWith(OPUS, opus(0.75)));
  assert.deepEqual(await prices.refresh(), { status: 'announced' });
  const [announced] = named('prices.changed');
  assert.equal(announced.effectiveAt, new Date(clock.now() + HOUR).toISOString());
  assert.deepEqual(announced.changes.map((/** @type {{ key: string }} */ c) => c.key), ['models.claude-opus-5-5']);
  // In the veto window, calls still price at the old snapshot.
  clock.advance(HOUR - 1);
  await prices.tick();
  assert.equal(quote(prices.current(), 'claude-opus-5-5', CALL).providerUsd, '0.014');
  clock.advance(1);
  await prices.tick();
  const now = prices.current();
  assert.equal(quote(now, 'claude-opus-5-5', CALL).providerUsd, '0.0105');
  assert.equal(named('prices.applied').length, 1);
  // A decrease moves derived rates at once: the basis is the new snapshot.
  assert.equal(now.basis, now.prices);
  assert.equal(quote(now, 'claude-opus-5-5', CALL).credits, 1.05);
  // A call held before the change is still priced at what it was held at.
  assert.equal(quote(before, 'claude-opus-5-5', CALL).providerUsd, '0.014');
  // A second change to the same model within 24 hours waits for an operator.
  fake.setPage(pageWith(OPUS, opus(0.5)));
  assert.deepEqual(await prices.refresh(), { status: 'held' });
  assert.deepEqual(named('prices.held')[0].reasons, ['frequency']);
  const status = await prices.status();
  assert.equal(status.active, now.prices.sha256);
  assert.equal(status.held.length, 1);
  assert.deepEqual((await verify(store)).problems, []);
});

eachPriceStore('a 10x jump, a zero price, a removed model and a 1000x price are held', async ({ store }) => {
  const { prices, named, fake, clock } = await open(store);
  const page = pageWith(OPUS, opus(10))
    .replace('| Claude Sonnet 5.5 | $2 / MTok | $2.50 / MTok | $4 / MTok | $0.10 / MTok<sup>2</sup> | $10 / MTok |', '| Claude Sonnet 5.5 | $2 / MTok | $2.50 / MTok | $4 / MTok | $0.10 / MTok<sup>2</sup> | $0 / MTok |')
    .replace(/\| Claude Opus 4\.8 \|[^\n]*\n/, '')
    .replace('| Claude Opus 4.7 | $5 / MTok | $6.25 / MTok | $10 / MTok | $0.50 / MTok | $25 / MTok |', '| Claude Opus 4.7 | $5 / MTok | $6.25 / MTok | $10 / MTok | $0.50 / MTok | $25000 / MTok |');
  fake.setPage(page);
  assert.deepEqual(await prices.refresh(), { status: 'held' });
  const held = Object.fromEntries(named('prices.held').map((d) => [d.key, d.reasons]));
  assert.deepEqual(held, {
    'models.claude-opus-5-5': ['rise'],
    'models.claude-sonnet-5-5': ['zero', 'cut'],
    'models.claude-opus-4-8': ['removed'],
    'models.claude-opus-4-7': ['bounds', 'rise'],
  });
  assert.equal(named('prices.changed').length, 0);
  assert.equal(prices.current().prices.sha256, SEED.sha256);
  // The same page again holds nothing new.
  await prices.refresh();
  assert.equal(named('prices.held').length, 4);
  // An operator approves one, with a reason; it waits out the veto window, then derived rates follow at once.
  const id = named('prices.held').find((d) => d.key === 'models.claude-opus-5-5')?.id;
  await assert.rejects(() => prices.approve(id, { actor: 'ops', reason: '' }), (e) => e instanceof PriceError && e.code === 'REFUSED');
  await prices.approve(id, OPERATOR);
  clock.advance(HOUR);
  await prices.tick();
  const now = prices.current();
  assert.equal(quote(now, 'claude-opus-5-5', CALL).providerUsd, '0.14');
  assert.equal(now.basis, now.prices);
  assert.deepEqual((await prices.status()).held.map((h) => h.key).sort(), ['models.claude-opus-4-7', 'models.claude-opus-4-8', 'models.claude-sonnet-5-5']);
  // A held change for a model that is gone from the Models API too is no change: the row stays.
  fake.routes['/v1/models'] = { type: 'application/json', body: JSON.stringify({ ...MODELS, data: MODELS.data.filter((/** @type {{ id: string }} */ m) => m.id !== 'claude-opus-4-8') }) };
  await prices.refresh();
  assert.ok(!(await prices.status()).held.some((h) => h.key === 'models.claude-opus-4-8'));
  assert.ok(Object.hasOwn(prices.current().prices.models, 'claude-opus-4-8'));
});

eachPriceStore('a derived-rate increase waits out its notice, above the margin floor', async ({ store }) => {
  const rates = rateTable({ version: 'r', credit_usd: '0.01', multiplier: '1.2', floor: '1.1' });
  const { prices, named, fake, clock } = await open(store, { rates });
  fake.setPage(pageWith(OPUS, opus(1.5)));
  await prices.refresh();
  clock.advance(HOUR);
  await prices.tick();
  const now = prices.current();
  assert.notEqual(now.basis?.sha256, now.prices.sha256);
  assert.equal(named('prices.changed').at(-1)?.rates, true);
  const q = quote(now, 'claude-opus-5-5', CALL);
  // The provider charges the new price at once: 1,000 x $6 + 500 x $30 per million.
  assert.equal(q.providerUsd, '0.021');
  // Derived on the old $4/$20 it would be 0.014 x 1.2 = 1.68 credits; the floor makes it 0.021 x 1.1.
  assert.equal(q.credits, 2.31);
  assert.equal(q.basis.sha256, now.basis?.sha256);
  // Rows that didn't go up follow the new snapshot even during the notice: 0.035 cents x 1.2, rounded up.
  assert.equal(quote(now, 'claude-haiku-5-5', CALL).credits, 0.05);
  clock.advance(7 * DAY - 1);
  await prices.tick();
  assert.notEqual(prices.current().basis, prices.current().prices);
  clock.advance(1);
  await prices.tick();
  assert.equal(prices.current().basis, prices.current().prices);
  assert.equal(quote(prices.current(), 'claude-opus-5-5', CALL).credits, 2.52);
  // An operator can end a notice early.
  fake.setPage(pageWith(OPUS, opus(2)));
  clock.advance(DAY);
  await prices.refresh();
  clock.advance(HOUR);
  await prices.tick();
  assert.notEqual(prices.current().basis, prices.current().prices);
  await prices.approve('notice', OPERATOR);
  assert.equal(prices.current().basis, prices.current().prices);
  await assert.rejects(() => prices.approve('notice', OPERATOR), /No rate increase is on notice/);
});

eachPriceStore('the bill confirms prices, releases held changes it agrees with and reports drift', async ({ store }) => {
  const clock = testClock(Date.UTC(2026, 11, 5, 12));
  // When the fake reports are complete to: after every window this test reads.
  const end = Date.UTC(2026, 11, 10);
  const settings = { discount: '0.8', minTokens: 1000, freezeOnDrift: true };
  const { prices, named, fake } = await open(store, { clock, settings, rates: rateTable({ version: 'r', credit_usd: '0.01', multiplier: '1', cost: 'actual' }) });
  const used = { input_tokens: 2_000_000, output_tokens: 1_000_000 };
  fake.setBill(billFor(SEED, [{ model: 'claude-opus-5-5', tokens: used, factor: '0.8' }], end));
  assert.deepEqual(await prices.reconcile(), { status: 'announced' });
  clock.advance(HOUR);
  await prices.tick();
  const confirmed = prices.current();
  assert.equal(toDecimal(confirmed.prices.confirmed['claude-opus-5-5']), '0.8');
  // Provider cost and, with cost: 'actual', derived rates both use the confirmed discount.
  assert.equal(quote(confirmed, 'claude-opus-5-5', CALL).providerUsd, '0.0112');
  assert.equal(quote(confirmed, 'claude-opus-5-5', CALL).credits, 1.12);
  // A page change to a row the bill confirmed waits for the bill.
  fake.setPage(pageWith(OPUS, opus(1.25)));
  await prices.refresh();
  assert.deepEqual(named('prices.held').at(-1)?.reasons, ['bill']);
  // The bill still shows the old price: nothing changes and nothing disagrees.
  assert.deepEqual(await prices.reconcile(), { status: 'checked' });
  assert.equal(named('prices.disagree').length, 0);
  // The bill shows the new price at the same discount: the change is released.
  const seed = /** @type {Record<string, any>} */ (rawTable(SEED));
  const raised = priceTable({ ...seed, models: { ...seed.models, 'claude-opus-5-5': { input_tokens: 5000, output_tokens: 25000 } } });
  fake.setBill(billFor(raised, [{ model: 'claude-opus-5-5', tokens: used, factor: '0.8' }], end));
  assert.deepEqual(await prices.reconcile(), { status: 'announced' });
  clock.advance(HOUR);
  await prices.tick();
  assert.equal(quote(prices.current(), 'claude-opus-5-5', CALL).providerUsd, '0.014');
  assert.deepEqual((await prices.status()).held, []);
  // A bill that matches neither price disagrees, drifts, and freezes automatic changes.
  fake.setBill(billFor(raised, [{ model: 'claude-opus-5-5', tokens: used, factor: '0.8', cents: { input_tokens: '1000.000000' } }], end));
  await prices.reconcile();
  assert.equal(named('prices.disagree').length, 1);
  assert.equal(named('prices.drift').length, 1);
  assert.equal((await prices.status()).frozen, true);
  // An incomplete report says nothing.
  fake.setBill(billFor(raised, [{ model: 'claude-opus-5-5', tokens: used }], Date.UTC(2026, 11, 4)));
  assert.deepEqual(await prices.reconcile(), { status: 'incomplete' });
  // Without an Admin key the bill is not read at all.
  const { prices: noKey } = await open(store, { clock, env: { ANTHROPIC_API_KEY: KEYS.ANTHROPIC_API_KEY } });
  assert.deepEqual(await noKey.reconcile(), { status: 'skipped' });
  // The Admin key went only to api.anthropic.com, and the page got no key at all.
  for (const { host, key } of fake.requests) {
    if (key !== undefined) assert.equal(host, 'api.anthropic.com');
  }
  assert.ok(fake.requests.some((r) => r.host === 'platform.claude.com' && r.key === undefined));
});

eachPriceStore('a new model runs on the list price alone, marked not yet confirmed by the bill', async ({ store, another }) => {
  const models = { ...MODELS, data: [...MODELS.data, { type: 'model', id: 'claude-opus-6', display_name: 'Claude Opus 6', created_at: '2026-12-01T00:00:00Z' }] };
  const fake = fakeAnthropic({ models, page: pageWith(OPUS, `${OPUS}\n| Claude Opus 6 | $6 / MTok | $7.50 / MTok | $12 / MTok | $0.60 / MTok | $30 / MTok |`) });
  const { prices, clock } = await open(store, { fake });
  assert.deepEqual(await prices.refresh(), { status: 'announced' });
  clock.advance(HOUR);
  await prices.tick();
  assert.deepEqual(prices.current().prices.unconfirmed, ['claude-opus-6']);
  assert.equal(quote(prices.current(), 'claude-opus-6', CALL).providerUsd, '0.021');
  const { prices: strict } = await open(await another(), { fake, clock, settings: { unconfirmed: 'refuse' } });
  assert.throws(() => quote(strict.current(), 'claude-opus-6', CALL), /not yet confirmed by your bill/);
  assert.equal(quote(strict.current(), 'claude-opus-5-5', CALL).providerUsd, '0.014');
});

eachPriceStore('a failed read or a changed page keeps the last snapshot, and keys stay out of events', async ({ store }) => {
  const fake = fakeAnthropic();
  const { prices, named } = await open(store, { fake });
  const { prices: keyless, named: keylessEvents } = await open(store, { fake, env: {} });
  assert.deepEqual(await keyless.refresh(), { status: 'failed' });
  assert.match(keylessEvents('prices.fetch_failed')[0].message, /ANTHROPIC_API_KEY is not set/);
  assert.equal(fake.requests.length, 0);
  fake.routes['/docs/en/about-claude/pricing.md'] = { status: 500, body: '' };
  await prices.refresh();
  assert.match(named('prices.fetch_failed')[0].message, /answered 500/);
  fake.setPage(PAGE.replace('| Model | Base input tokens | 5m cache writes |', '| Model | Input tokens | 5m cache writes |'));
  await prices.refresh();
  assert.match(named('prices.source_changed')[0].message, /no table/);
  // A message that would quote a key has it redacted.
  fake.setPage(PAGE.replace('### Batch processing', `### Batch processing\n\n### ${KEYS.ANTHROPIC_API_KEY}`));
  await prices.refresh();
  const message = named('prices.source_changed')[1].message;
  assert.ok(message.includes('[redacted]') && !message.includes(KEYS.ANTHROPIC_API_KEY), message);
  assert.equal(prices.current().prices.sha256, SEED.sha256);
  assert.deepEqual((await verify(store)).problems, []);
});

eachPriceStore('two workers fetching at once append one snapshot and announce it once', async ({ store, another }) => {
  const fake = fakeAnthropic();
  fake.setPage(pageWith(OPUS, opus(0.75)));
  const clock = testClock(Date.UTC(2026, 11, 3, 12));
  const [a, b] = [await open(store, { fake, clock }), await open(await another(), { fake, clock })];
  const results = await Promise.all([a.prices.refresh(), b.prices.refresh()]);
  assert.deepEqual(results.map((r) => /** @type {{ status: string }} */ (r).status).sort(), ['announced', 'unchanged']);
  assert.equal(a.named('prices.changed').length + b.named('prices.changed').length, 1);
  const { tables } = await store.dump();
  assert.deepEqual(tables.map((t) => t.kind), ['prices', 'rates', 'prices']);
  assert.deepEqual((await verify(store)).problems, []);
});

eachPriceStore('breaking either hash chain is found', async ({ store, sql }) => {
  const { prices, fake, clock } = await open(store);
  fake.setPage(pageWith(OPUS, opus(0.75)));
  await prices.refresh();
  clock.advance(HOUR);
  await prices.tick();
  const refs = [{ prices: prices.current().prices.sha256, rates: atCost.sha256 }];
  assert.deepEqual(await verify(store, refs), { tables: 3, log: 4, receipts: 1, problems: [] });
  if (sql) {
    // The tables refuse changes; tampering needs the trigger off first.
    await assert.rejects(() => sql("update app_credits_price_log set body = '{}' where seq = 2"), /append-only/);
    await sql('alter table app_credits_price_tables disable trigger app_credits_price_tables_append_only');
    await sql("update app_credits_price_tables set body = replace(body, '20000', '10000') where seq = 3");
  } else {
    const { tables } = await store.dump();
    tables[2].body = tables[2].body.replace('20000', '10000');
  }
  const { problems } = await verify(store, [...refs, { prices: 'f'.repeat(64), rates: atCost.sha256 }]);
  assert.deepEqual(problems, ['table 3 does not match its hash.', `Receipt 2 names ${'f'.repeat(64)}, which is not a stored prices table.`]);
});

eachPriceStore('freeze, rollback and a manual price, each with an actor and a reason', async ({ store }) => {
  const { prices, fake, clock, named } = await open(store);
  fake.setPage(pageWith(OPUS, opus(0.75)));
  await prices.refresh();
  await prices.freeze(OPERATOR);
  clock.advance(HOUR);
  await prices.tick();
  // Frozen, the announced change does not apply.
  assert.equal(prices.current().prices.sha256, SEED.sha256);
  await prices.unfreeze(OPERATOR);
  await prices.tick();
  const applied = prices.current().prices.sha256;
  assert.notEqual(applied, SEED.sha256);
  await prices.rollback(SEED.sha256, OPERATOR);
  assert.equal(prices.current().prices.sha256, SEED.sha256);
  await assert.rejects(() => prices.rollback('0'.repeat(64), OPERATOR), /No stored snapshot/);
  const manual = { version: 'manual-1', currency: 'USD', per_tokens: 1_000_000, models: { 'claude-opus-5-5': { input_tokens: 300, output_tokens: 1500 } } };
  await assert.rejects(() => prices.set(manual, { actor: 'ops', reason: ' ' }), /reason must be a non-empty string/);
  await assert.rejects(() => prices.set({ ...manual, models: { m: { input_tokens: 0 } } }, OPERATOR), /outside the bounds/);
  await prices.set(manual, OPERATOR);
  assert.equal(quote(prices.current(), 'claude-opus-5-5', CALL).providerUsd, '0.0105');
  assert.deepEqual(named('prices.applied').map((d) => d.reason), [undefined, 'rollback', 'manual']);
  const { log } = await store.dump();
  const activations = log.filter((r) => r.kind === 'activated').map((r) => JSON.parse(r.body));
  assert.deepEqual(activations.map((a) => [a.reason, a.actor, a.note]), [
    ['seed', 'app-credits', undefined],
    ['automatic', 'app-credits', undefined],
    ['rollback', OPERATOR.actor, OPERATOR.reason],
    ['manual', OPERATOR.actor, OPERATOR.reason],
  ]);
});

test('prices last confirmed over 7 days ago fire an event; past 30 days a setting refuses calls', async () => {
  const clock = testClock(Date.UTC(2026, 11, 3));
  const { prices, named } = await open(memoryPriceStore(), { clock, settings: { expired: 'refuse' } });
  clock.advance(6 * DAY);
  await prices.tick();
  assert.equal(named('prices.stale').length, 0);
  clock.advance(2 * DAY);
  await prices.tick();
  assert.deepEqual(named('prices.stale'), [{ checkedAt: '2026-12-02T00:00:00.000Z', days: 9 }]);
  assert.equal(quote(prices.current(), 'claude-opus-5-5', CALL).providerUsd, '0.014');
  clock.advance(22 * DAY);
  assert.throws(() => quote(prices.current(), 'claude-opus-5-5', CALL), (e) => e instanceof PriceError && e.code === 'STALE_PRICES');
  // A good read confirms them again.
  await prices.refresh();
  assert.equal(quote(prices.current(), 'claude-opus-5-5', CALL).providerUsd, '0.014');
});

test('a call naming a model with no price is refused and asks the worker to read the page', async () => {
  const fake = fakeAnthropic();
  const { prices } = await open(memoryPriceStore(), { fake });
  prices.start();
  try {
    await prices.settle();
    const pages = () => fake.requests.filter((r) => r.host === 'platform.claude.com').length;
    assert.equal(pages(), 1);
    assert.throws(() => quote(prices.current(), 'claude-opus-9', CALL), /No USD price/);
    prices.missing();
    prices.missing();
    await prices.settle();
    assert.equal(pages(), 2);
  } finally {
    prices.stop();
  }
});

eachCredits('a price change in the middle of a call charges it at the prices it was held at', presets.ai, async (credits) => {
  /** @type {string[]} */
  const seen = [];
  const off = credits.on('prices.applied', (detail) => seen.push(String(detail.reason)));
  const held = credits.prices.current();
  await credits.prices.set({ version: 'manual-2', currency: 'USD', per_tokens: 1_000_000, models: { 'claude-opus-5-5': { input_tokens: 800, output_tokens: 4000 } } }, OPERATOR);
  off();
  await credits.prices.rollback(held.prices.sha256, OPERATOR);
  assert.deepEqual(seen, ['manual']);
  await credits.prices.set({ version: 'manual-2', currency: 'USD', per_tokens: 1_000_000, models: { 'claude-opus-5-5': { input_tokens: 800, output_tokens: 4000 } } }, OPERATOR);
  assert.equal(credits.quote('claude-opus-5-5', CALL).providerUsd, '0.028');
  assert.equal(credits.quote('claude-opus-5-5', CALL, { pricing: held }).providerUsd, '0.014');
  await credits.add('u1', 10, { key: 'evt_1' });
  const receipt = await credits.charge('u1', 'claude-opus-5-5', CALL, { key: 'call_1', pricing: held });
  assert.equal(receipt.credits, -1.4);
  assert.equal(receipt.call?.prices.sha256, SEED.sha256);
  // Another worker reads the held prices and rates back from the store by name.
  const again = await credits.prices.at({ prices: SEED.sha256, rates: credits.rates.sha256 });
  assert.equal(credits.quote('claude-opus-5-5', CALL, { pricing: again }).providerUsd, '0.014');
  await assert.rejects(() => credits.prices.at({ prices: SEED.sha256, rates: 'e'.repeat(64) }), /No stored rates/);
});

test('pinned prices fetch nothing and refuse the live commands', async () => {
  // A table, or a mistyped setting, is refused rather than silently running live.
  await assert.rejects(() => appCredits({ prices: /** @type {any} */ ('./prices.json') }), /A price table goes in \{ pin \}/);
  await assert.rejects(() => appCredits({ prices: /** @type {any} */ ({ vetoMS: 1 }) }), /A price table goes in \{ pin \}/);
  const credits = await appCredits({ prices: { pin: ANTHROPIC_PRICES } });
  try {
    assert.equal(credits.prices.live, false);
    assert.equal(credits.prices.current().prices.sha256, SEED.sha256);
    await assert.rejects(() => credits.prices.freeze(OPERATOR), /pinned/);
    await assert.rejects(() => credits.prices.at({ prices: 'a'.repeat(64) }), /pinned/);
    assert.deepEqual(await credits.prices.refresh(), { status: 'pinned' });
  } finally {
    await credits.close();
  }
});
