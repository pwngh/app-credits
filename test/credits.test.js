// @ts-check
// The front door: appCredits() and its verbs.

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { AppCreditsError, DAY_MS, appCredits, horizons, presets } from '@pwngh/app-credits';
import { eachCredits } from './stores.js';

/**
 * Asserts that `call` is refused with `code` and returns the error.
 * @param {() => Promise<unknown>} call
 * @param {string} code
 * @returns {Promise<AppCreditsError>}
 */
async function refused(call, code) {
  try {
    await call();
  } catch (error) {
    assert.ok(error instanceof AppCreditsError, String(error));
    assert.equal(error.code, code, error.message);
    return error;
  }
  assert.fail(`expected ${code}`);
}

eachCredits('add, spend, refund, balance and history, with retries', presets.ai, async (credits) => {
  const added = await credits.add('u1', 100, { key: 'evt_1', reason: 'purchase' });
  assert.equal(added.kind, 'add');
  assert.equal(added.credits, 100);
  assert.equal(added.reason, 'purchase');
  assert.equal(added.replayed, false);
  assert.deepEqual(await credits.add('u1', 100, { key: 'evt_1', reason: 'purchase' }), { ...added, replayed: true });

  const spent = await credits.spend('u1', 4.25, { key: 'job_1', item: 'summary' });
  assert.equal(spent.credits, -4.25);
  assert.equal(spent.item, 'summary');
  assert.equal(spent.order, 'job_1');
  assert.equal(spent.member, null);
  assert.deepEqual(await credits.spend('u1', 4.25, { key: 'job_1', item: 'summary' }), { ...spent, replayed: true });
  assert.deepEqual(await credits.balance('u1'), { available: 95.75, held: 0, pending: 0 });

  const refunded = await credits.refund('job_1', { key: 'r_1', reason: 'bad answer' });
  assert.equal(refunded.kind, 'refund');
  assert.equal(refunded.credits, 4.25);
  assert.equal(refunded.order, 'job_1');
  assert.deepEqual(await credits.refund('job_1', { key: 'r_1', reason: 'bad answer' }), { ...refunded, replayed: true });
  // A second refund of the same order, under a new key, returns the first one.
  assert.equal((await credits.refund('job_1', 4.25, { key: 'r_2' })).id, refunded.id);
  assert.deepEqual(await credits.balance('u1'), { available: 100, held: 0, pending: 0 });

  const history = await credits.history('u1');
  assert.deepEqual(
    history.map((r) => [r.kind, r.credits, r.id]),
    [
      ['refund', 4.25, refunded.id],
      ['spend', -4.25, spent.id],
      ['add', 100, added.id],
    ],
  );
  assert.deepEqual(history[2], added);
  assert.deepEqual(history[1], spent);
  assert.deepEqual((await credits.history('u1', { limit: 1 })).map((r) => r.id), [refunded.id]);
});

eachCredits('a spend past the balance is refused with the balance and the amount needed', presets.ai, async (credits) => {
  await credits.add('u1', 10, { key: 'evt_1' });
  const error = await refused(() => credits.spend('u1', 10.01, { key: 'job_1', item: 'image' }), 'INSUFFICIENT_CREDITS');
  assert.deepEqual(error.detail, { balance: 10, needed: 10.01 });
  assert.deepEqual(await credits.balance('u1'), { available: 10, held: 0, pending: 0 });
  // The refused key is still free, so the corrected retry goes through.
  assert.equal((await credits.spend('u1', 10, { key: 'job_1', item: 'image' })).credits, -10);
  assert.deepEqual(await credits.balance('u1'), { available: 0, held: 0, pending: 0 });
});

eachCredits('a key reused for a different call is refused, not answered with the first receipt', presets.ai, async (credits) => {
  await credits.add('u1', 50, { key: 'evt_1' });
  await refused(() => credits.add('u2', 50, { key: 'evt_1' }), 'KEY_REUSED');
  await refused(() => credits.add('u1', 60, { key: 'evt_1' }), 'KEY_REUSED');
  await credits.spend('u1', 5, { key: 'job_1', item: 'chat' });
  await refused(() => credits.spend('u1', 6, { key: 'job_1', item: 'chat' }), 'KEY_REUSED');
  await refused(() => credits.spend('u1', 5, { key: 'job_1', item: 'image' }), 'KEY_REUSED');
  await refused(() => credits.add('u1', 50, { key: 'evt_1', reason: 'promo' }), 'KEY_REUSED');
  await credits.spend('u1', 2, { key: 'job_2', item: 'chat' });
  await credits.refund('job_2', { key: 'r_1' });
  await refused(() => credits.refund('job_1', { key: 'r_1' }), 'KEY_REUSED');
  assert.deepEqual(await credits.balance('u1'), { available: 45, held: 0, pending: 0 });
  assert.deepEqual(await credits.balance('u2'), { available: 0, held: 0, pending: 0 });
});

eachCredits('refunds: unknown orders, and partial refunds before economy-lab 0.8.0', presets.ai, async (credits) => {
  await refused(() => credits.refund('nope', undefined, { key: 'r_1' }), 'UNKNOWN_ORDER');
  await credits.add('u1', 20, { key: 'evt_1' });
  await credits.spend('u1', 8, { key: 'job_1', item: 'chat' });
  const error = await refused(() => credits.refund('job_1', 3, { key: 'r_1' }), 'PARTIAL_REFUND_UNAVAILABLE');
  assert.deepEqual(error.detail, { price: 8 });
  assert.deepEqual(await credits.balance('u1'), { available: 12, held: 0, pending: 0 });
});

eachCredits('an order is refunded once, and a refund key stays bound to its order', presets.ai, async (credits) => {
  await credits.add('u1', 30, { key: 'evt_1' });
  await credits.spend('u1', 3, { key: 'job_1', item: 'chat' });
  await credits.spend('u1', 4, { key: 'job_2', item: 'chat' });
  const first = await credits.refund('job_1', { key: 'r_1', reason: 'slow' });
  // A new key for the same order returns the first refund; a repeated key keeps the first reason.
  assert.equal((await credits.refund('job_1', { key: 'r_2', reason: 'other' })).id, first.id);
  assert.equal((await credits.refund('job_1', { key: 'r_1', reason: 'other' })).reason, 'slow');
  // The key that refunded job_1 can't refund another order. r_2 wrote nothing, so it is still free.
  await refused(() => credits.refund('job_2', { key: 'r_1' }), 'KEY_REUSED');
  assert.equal((await credits.refund('job_2', { key: 'r_2' })).order, 'job_2');
  assert.deepEqual(await credits.balance('u1'), { available: 30, held: 0, pending: 0 });
  // The wallet that paid owns what it bought until the refund.
  await credits.spend('u1', 1, { key: 'job_3', item: 'image' });
  assert.equal(await credits.engine.economy.read.entitled('u1', 'image'), true);
});

const clearing = {
  ...presets.ai,
  config: { ...presets.ai.config, maturityHorizonMs: { ...horizons(7 * DAY_MS), add: 0 } },
};

eachCredits('credits that have not cleared are pending, not available', clearing, async (credits, clock) => {
  await credits.add('u1', 30, { key: 'evt_1' });
  await credits.add('u1', 70, { key: 'evt_2', reason: 'card' });
  assert.deepEqual(await credits.balance('u1'), { available: 30, held: 0, pending: 70 });
  await refused(() => credits.spend('u1', 40, { key: 'job_1', item: 'chat' }), 'CREDITS_PENDING');
  clock.advance(7 * DAY_MS);
  assert.deepEqual(await credits.balance('u1'), { available: 100, held: 0, pending: 0 });
  await credits.spend('u1', 40, { key: 'job_1', item: 'chat' });
  assert.deepEqual(await credits.balance('u1'), { available: 60, held: 0, pending: 0 });
});

test('bad input is refused before anything is written', async () => {
  const credits = await appCredits({ prices: { worker: false } });
  try {
    for (const amount of [0, -1, 1.234, Number.NaN, Infinity, 1e21, '5', 5n]) {
      await refused(() => credits.add('u1', /** @type {number} */ (amount), { key: `k${String(amount)}` }), 'INVALID_AMOUNT');
    }
    await refused(() => credits.add('u1', 5, /** @type {{ key: string }} */ ({})), 'MISSING_KEY');
    const none = /** @type {{ key: string, item: string }} */ (/** @type {unknown} */ (undefined));
    await refused(() => credits.add('u1', 5, none), 'MISSING_KEY');
    await refused(() => credits.spend('u1', 5, none), 'MISSING_KEY');
    await refused(() => credits.refund('job_1', none), 'MISSING_KEY');
    await refused(() => credits.add('', 5, { key: 'k' }), 'INVALID_INPUT');
    await refused(() => credits.spend('u1', 5, { key: 'k', item: '' }), 'INVALID_INPUT');
    assert.deepEqual(await credits.history('u1'), []);
  } finally {
    await credits.close();
  }
});

test('an unknown preset is refused by name', async () => {
  await assert.rejects(() => appCredits({ preset: 'nope' }), /Unknown preset nope/);
});
