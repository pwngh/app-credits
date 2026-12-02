// An online store: customers pay with store credit and points, and returns refund part of an order.

import { app, DAY_MS, moved, submitAll } from '../helpers.js';
import { credits, grantPromo, promo, refund, spend, spendable, topUp } from '@pwngh/economy-lab';

const partial = (key, amount) =>
  refund({ idempotencyKey: key, actor: app, orderId: 'ord_1', amount: credits(amount) });

export default {
  name: 'store',
  label: 'Online store: pay with store credit and points',
  // The store sells its own goods and funds its own points, so no seller earns.
  config: { platformFeeBps: 10_000 },
  /** 80 credits and 20 points; pay 50; refund 10 twice by one key; then ask for 41 more. */
  async example(economy, { clock }) {
    const { outcomes, statuses } = await submitAll(economy, [
      topUp({ idempotencyKey: 'purchase:evt_1', actor: app, userId: 'shopper', amount: credits(80), source: 'instant' }),
      grantPromo({ idempotencyKey: 'points:welcome', actor: app, userId: 'shopper', amount: credits(20), expiresAt: clock.now() + 30 * DAY_MS }),
      spend({
        idempotencyKey: 'order:ord_1',
        actor: app,
        orderId: 'ord_1',
        buyerId: 'shopper',
        sku: 'trail-shoes',
        price: credits(50),
        recipients: [{ sellerId: 'store', shareBps: 10_000 }],
        merchantFunded: true,
      }),
      partial('refund:ret_1', 10),
      partial('refund:ret_1', 10),
      partial('refund:ret_2', 41),
    ]);
    const tender = async (outcome, sign) => [
      sign * Number(await moved(economy, outcome, spendable('shopper'))),
      sign * Number(await moved(economy, outcome, promo('shopper'))),
    ];
    const [paidCredits, paidPoints] = await tender(outcomes[2], -1);
    const [backCredits, backPoints] = await tender(outcomes[3], 1);
    const left = {
      credits: (await economy.read.balance(spendable('shopper'))).minor / 100n,
      points: (await economy.read.balance(promo('shopper'))).minor / 100n,
    };
    return {
      statuses,
      left,
      rows: [
        ['Paid 50', `${paidCredits} credits, ${paidPoints} points`],
        ['Refunded 10', `${backCredits} credits, ${backPoints} points`],
        ['Same refund again', statuses[4]],
        ['A 41 refund', statuses[5].toLowerCase().replaceAll('_', ' ')],
        ['Shopper has left', `${left.credits} credits, ${left.points} points`],
      ],
    };
  },
};
