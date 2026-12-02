// @ts-check
import assert from 'node:assert/strict';

import { credits, requestPayout } from '@pwngh/economy-lab';

import { DAY_MS, app, presets } from '@pwngh/app-credits';
import { eachStore } from './stores.js';

/**
 * The creator asks to cash out all 270 credits.
 * @param {string} key The idempotency key.
 */
const payout = (key) =>
  requestPayout({ idempotencyKey: key, actor: app, userId: 'creator', amount: credits(270) });

eachStore('marketplace: one top-up, one charge, one item', presets.marketplace, async (economy, clock) => {
  const result = await presets.marketplace.example(economy);
  assert.deepEqual(result.statuses, ['committed', 'duplicate', 'committed', 'duplicate']);
  assert.equal(result.owned, true);
  assert.deepEqual(result.balances, {
    platform: 30n,
    buyer: 700n,
    'buyer earned': 0n,
    creator: 0n,
    'creator earned': 270n,
  });
  // The earnings are pending. The creator cannot cash out before day 7, and can at day 7.
  clock.advance(7 * DAY_MS - 1);
  const early = await economy.submit(payout('payout:early'));
  assert.equal(early.status === 'rejected' && early.detail.reason, 'FUNDS_IMMATURE');
  clock.advance(1);
  assert.equal((await economy.submit(payout('payout:day7'))).status, 'committed');
});
