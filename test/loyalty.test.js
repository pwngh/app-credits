import assert from 'node:assert/strict';

import { presets } from '@pwngh/app-credits';
import { eachStore } from './stores.js';

eachStore('loyalty: one reward, the rest expired, no seller earnings', presets.loyalty, async (economy, clock, worker) => {
  const result = await presets.loyalty.example(economy, { clock, worker });
  assert.deepEqual(result.statuses, ['committed', 'committed']);
  assert.equal(result.owned, true);
  // The first sweep expires all 70.00; the rerun expires nothing more.
  assert.deepEqual(result.expired, [7_000n, 0n]);
  assert.equal(result.left, 0n);
  assert.equal(result.seller, 0n);
  assert.deepEqual(result.rows[2], ['Expired', '70 points']);
});
