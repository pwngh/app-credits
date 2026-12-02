// @ts-check
// An AI app, where customers prepay credits and each model call or job spends some.

import { app, balances, moved, submitAll } from '../helpers.js';
/** @import { Preset } from '../helpers.js' */
import { credits, spend, spendable, topUp } from '@pwngh/economy-lab';

/**
 * A job that spends `amount` credits from the customer's prepaid balance.
 * @param {string} id
 * @param {number} amount
 */
const job = (id, amount) =>
  spend({
    idempotencyKey: `job:${id}`,
    actor: app,
    orderId: id,
    buyerId: 'customer',
    sku: `job:${id}`,
    price: credits(amount),
    recipients: [{ sellerId: 'service', shareBps: 10_000 }],
  });

export default /** @satisfies {Preset} */ ({
  name: 'ai',
  label: 'AI app: prepaid credits for model calls',
  config: { platformFeeBps: 10_000 },
  /** Prepays 100 credits, runs three 4-credit jobs with the third replayed, then tries an 89-credit job. */
  async example(economy) {
    const { outcomes, statuses } = await submitAll(economy, [
      topUp({
        idempotencyKey: 'purchase:evt_1',
        actor: app,
        userId: 'customer',
        amount: credits(100),
        source: 'instant',
      }),
      job('job_1', 4),
      job('job_2', 4),
      job('job_3', 4),
      job('job_3', 4),
      job('job_4', 89),
    ]);
    const b = await balances(economy, ['customer']);
    const committedJobs = outcomes.slice(1, 5).filter((o) => o.status === 'committed');
    const charged = await Promise.all(committedJobs.map((o) => moved(economy, o, spendable('customer'))));
    return {
      statuses,
      balances: b,
      rows: [
        ['Prepaid', `${await moved(economy, outcomes[0], spendable('customer'))} credits`],
        ['Jobs charged', `${charged.length} jobs, ${-charged.reduce((sum, used) => sum + used, 0n)} credits`],
        ['89-credit job', statuses[5].toLowerCase().replaceAll('_', ' ')],
        ['Credits left', `${b.customer} credits`],
      ],
    };
  },
});
