import assert from 'node:assert/strict';

import { presets } from '@pwngh/app-credits';
import { eachStore } from './stores.js';

eachStore('store: refund 10 of a mixed payment as 6 credits and 4 points, once', presets.store, async (economy, clock, worker) => {
  const result = await presets.store.example(economy, { clock, worker });
  assert.deepEqual(result.statuses, [
    'committed',
    'committed',
    'committed',
    'committed',
    'duplicate',
    'REFUND_EXCEEDS_ORDER',
  ]);
  assert.deepEqual(result.rows.slice(0, 2), [
    ['Paid 50', '30 credits, 20 points'],
    ['Refunded 10', '6 credits, 4 points'],
  ]);
  assert.deepEqual(result.left, { credits: 5_600n, points: 400n });
});
