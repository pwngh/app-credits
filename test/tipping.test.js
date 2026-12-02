// @ts-check
import assert from 'node:assert/strict';

import { presets } from '@pwngh/app-credits';
import { eachStore } from './stores.js';

eachStore('tipping: one tip, one fee', presets.tipping, async (economy) => {
  const result = await presets.tipping.example(economy);
  assert.deepEqual(result.statuses, ['committed', 'committed', 'duplicate']);
  assert.deepEqual(result.balances, {
    platform: 5n,
    fan: 150n,
    'fan earned': 0n,
    creator: 0n,
    'creator earned': 45n,
  });
});
