// @ts-check
// An API or software-as-a-service app, where customers prepay units and each job spends some.

import { app, balances, moved, submitAll } from '../helpers.js';
/** @import { Preset } from '../helpers.js' */
import { credits, spend, spendable, topUp } from '@pwngh/economy-lab';

/**
 * A job that spends `units` from the customer's prepaid balance.
 * @param {string} id
 * @param {number} units
 */
const job = (id, units) =>
  spend({
    idempotencyKey: `job:${id}`,
    actor: app,
    orderId: id,
    buyerId: 'customer',
    sku: `job:${id}`,
    price: credits(units),
    recipients: [{ sellerId: 'service', shareBps: 10_000 }],
  });

export default /** @satisfies {Preset} */ ({
  name: 'api-usage',
  label: 'API usage: spend prepaid units per job',
  config: { platformFeeBps: 10_000 },
  /** Prepays 100 units, runs three 4-unit jobs with the third replayed, then tries an 89-unit job. */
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
        ['Prepaid', `${await moved(economy, outcomes[0], spendable('customer'))} units`],
        ['Jobs charged', `${charged.length} jobs, ${-charged.reduce((sum, units) => sum + units, 0n)} units`],
        ['89-unit job', statuses[5].toLowerCase().replaceAll('_', ' ')],
        ['Units left', `${b.customer} units`],
      ],
    };
  },
});
