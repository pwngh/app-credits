// @ts-check
// A creator marketplace, where buyers top up credits and buy items. The creator's share waits 7 days.

import { app, balances, DAY_MS, horizons, moved, submitAll } from '../helpers.js';
/** @import { Preset } from '../helpers.js' */
import { credits, spend, spendable, topUp } from '@pwngh/economy-lab';

export default /** @satisfies {Preset} */ ({
  name: 'marketplace',
  label: 'Marketplace: sell items and split each sale',
  config: {
    platformFeeBps: 1_000,
    maturityHorizonMs: horizons(7 * DAY_MS),
    payoutMinimumEarnedMinor: 100n,
  },
  /** Delivers a verified purchase twice, then buys one item and replays the order. */
  async example(economy) {
    const purchase = topUp({
      idempotencyKey: 'purchase:evt_1',
      actor: app,
      userId: 'buyer',
      amount: credits(1_000),
      source: 'instant',
    });
    const order = spend({
      idempotencyKey: 'order:ord_1',
      actor: app,
      orderId: 'ord_1',
      buyerId: 'buyer',
      sku: 'neon-fox-avatar',
      price: credits(300),
      recipients: [{ sellerId: 'creator', shareBps: 10_000 }],
    });
    const { outcomes, statuses } = await submitAll(economy, [purchase, purchase, order, order]);
    const b = await balances(economy, ['buyer', 'creator']);
    const bought = await moved(economy, outcomes[0], spendable('buyer'));
    const paid = -(await moved(economy, outcomes[2], spendable('buyer')));
    return {
      statuses,
      balances: b,
      owned: await economy.read.entitled('buyer', 'neon-fox-avatar'),
      rows: [
        ['Buyer bought', `${bought.toLocaleString('en-US')} credits`],
        ['Neon Fox avatar', `${paid} credits`],
        ['Buyer has left', `${b.buyer} credits`],
        ['Creator earnings', `${b['creator earned']} credits, pending 7 days`],
        ['Platform fee (10%)', `${b.platform} credits`],
      ],
    };
  },
});
