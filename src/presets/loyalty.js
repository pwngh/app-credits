// A loyalty program: members earn points, redeem them for rewards, and unused points expire.

import { app, DAY_MS, submitAll } from '../helpers.js';
import { credits, earned, grantPromo, promo, spend } from '@pwngh/economy-lab';

const points = async (economy) => (await economy.read.balance(promo('member'))).minor / 100n;

export default {
  name: 'loyalty',
  label: 'Loyalty: earn points and redeem rewards',
  config: {},
  /** Grant 100 points, redeem 30 for a reward, then expire the rest twice. */
  async example(economy, { worker, clock }) {
    const { statuses } = await submitAll(economy, [
      grantPromo({ idempotencyKey: 'points:visit_1', actor: app, userId: 'member', amount: credits(100), expiresAt: clock.now() + 30 * DAY_MS }),
      spend({
        idempotencyKey: 'redeem:free_coffee',
        actor: app,
        orderId: 'redeem_1',
        buyerId: 'member',
        sku: 'free-coffee',
        price: credits(30),
        recipients: [{ sellerId: 'cafe', shareBps: 10_000 }],
        // The merchant funds the reward: redeeming points pays no seller.
        merchantFunded: true,
      }),
    ]);
    const before = await points(economy);
    clock.advance(30 * DAY_MS);
    await worker.sweep();
    await worker.sweep();
    const left = await points(economy);
    const seller = (await economy.read.balance(earned('cafe'))).minor / 100n;
    const owned = await economy.read.entitled('member', 'free-coffee');
    return {
      statuses,
      left,
      seller,
      owned,
      rows: [
        ['Granted', '100 points'],
        ['Free coffee', `30 points${owned ? ', owned' : ''}`],
        ['Expired', `${before - left} points`],
        ['Points left', `${left} points`],
        ['Seller earnings', `${seller} credits`],
      ],
    };
  },
};
