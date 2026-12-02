// @ts-check
import assert from 'node:assert/strict';

import { presets } from '@pwngh/app-credits';
import { eachStore } from './stores.js';

eachStore('game: one sword, and an upgrade the player cannot afford', presets.game, async (economy) => {
  const result = await presets.game.example(economy);
  assert.deepEqual(result.statuses, ['committed', 'committed', 'duplicate', 'INSUFFICIENT_FUNDS']);
  assert.deepEqual(result.owned, { sword: true, upgrade: false });
  assert.deepEqual(result.balances, { platform: 120n, player: 380n, 'player earned': 0n });
});
