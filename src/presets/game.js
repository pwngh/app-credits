// @ts-check
// A game, where players buy coins and spend them on items. Every coin spent goes to the game.

import { app, balances, moved, submitAll } from '../helpers.js';
/** @import { Preset } from '../helpers.js' */
import { credits, spend, spendable, topUp } from '@pwngh/economy-lab';

/**
 * The player buys an item; the id doubles as the order id.
 * @param {string} sku
 * @param {number} price In coins.
 */
const buy = (sku, price) =>
  spend({
    idempotencyKey: `order:${sku}`,
    actor: app,
    orderId: sku,
    buyerId: 'player',
    sku,
    price: credits(price),
    recipients: [{ sellerId: 'studio', shareBps: 10_000 }],
  });

export default /** @satisfies {Preset} */ ({
  name: 'game',
  label: 'Game: buy coins for items and upgrades',
  // The whole price goes to the platform, because the studio is the platform here and not a seller.
  config: { platformFeeBps: 10_000 },
  /** Fund a player with 500 coins, buy a sword twice, then try a 400-coin upgrade. */
  async example(economy) {
    const { outcomes, statuses } = await submitAll(economy, [
      topUp({
        idempotencyKey: 'purchase:evt_1',
        actor: app,
        userId: 'player',
        amount: credits(500),
        source: 'instant',
      }),
      buy('sword', 120),
      buy('sword', 120),
      buy('upgrade', 400),
    ]);
    const b = await balances(economy, ['player']);
    const sword = await economy.read.entitled('player', 'sword');
    return {
      statuses,
      balances: b,
      owned: { sword, upgrade: await economy.read.entitled('player', 'upgrade') },
      rows: [
        ['Player bought', `${await moved(economy, outcomes[0], spendable('player'))} coins`],
        ['Sword', `${-(await moved(economy, outcomes[1], spendable('player')))} coins${sword ? ', owned' : ''}`],
        ['Upgrade (400 coins)', statuses[3].toLowerCase().replaceAll('_', ' ')],
        ['Player has left', `${b.player} coins`],
      ],
    };
  },
});
