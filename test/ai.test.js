// @ts-check
import assert from 'node:assert/strict';

import { presets } from '@pwngh/app-credits';
import { eachStore } from './stores.js';

eachStore('ai: three charges, 88 left, an 89-credit job refused', presets.ai, async (economy) => {
  const result = await presets.ai.example(economy);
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
