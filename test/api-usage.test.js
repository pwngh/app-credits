// @ts-check
import assert from 'node:assert/strict';

import { presets } from '@pwngh/app-credits';
import { eachStore } from './stores.js';

eachStore('api usage: three charges, 88 left, an 89-unit job refused', presets['api-usage'], async (economy) => {
  const result = await presets['api-usage'].example(economy);
  assert.deepEqual(result.statuses, [
    'committed',
    'committed',
    'committed',
    'committed',
    'duplicate',
    'INSUFFICIENT_FUNDS',
  ]);
  // The refused job left the balance where three jobs put it.
  assert.deepEqual(result.balances, { platform: 12n, customer: 88n, 'customer earned': 0n });
});
