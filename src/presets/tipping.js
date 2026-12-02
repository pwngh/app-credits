// @ts-check
// A tipping app, where fans buy credits and tip creators. The platform keeps 10% of each tip.

import { app, balances, DAY_MS, horizons, moved, submitAll } from '../helpers.js';
/** @import { Preset } from '../helpers.js' */
import { credits, spend, spendable, topUp } from '@pwngh/economy-lab';

export default /** @satisfies {Preset} */ ({
  name: 'tipping',
  label: 'Tipping: let fans tip creators',
  config: {
    platformFeeBps: 1_000,
    maturityHorizonMs: horizons(7 * DAY_MS),
  },
  /** Buys 200 credits, tips 50 and replays the tip. */
  async example(economy) {
    const tip = spend({
      idempotencyKey: 'tip:tip_1',
      actor: app,
      orderId: 'tip_1',
      buyerId: 'fan',
      sku: 'tip',
      price: credits(50),
      recipients: [{ sellerId: 'creator', shareBps: 10_000 }],
    });
    const { outcomes, statuses } = await submitAll(economy, [
      topUp({
        idempotencyKey: 'purchase:evt_1',
        actor: app,
        userId: 'fan',
        amount: credits(200),
        source: 'instant',
      }),
      tip,
      tip,
    ]);
    const b = await balances(economy, ['fan', 'creator']);
    return {
      statuses,
      balances: b,
      rows: [
        ['Fan bought', `${await moved(economy, outcomes[0], spendable('fan'))} credits`],
        ['Tip', `${-(await moved(economy, outcomes[1], spendable('fan')))} credits`],
        ['Fan keeps', `${b.fan} credits`],
        ['Creator earnings', `${b['creator earned']} credits, pending 7 days`],
        ['Platform fee (10%)', `${b.platform} credits`],
      ],
    };
  },
});
