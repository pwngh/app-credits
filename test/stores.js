// Runs a preset test on the memory store and, when DATABASE_URL is set, on PostgreSQL.

import { test } from 'node:test';

import { manualClock as testClock, openEconomy } from '@pwngh/app-credits';

// economy-lab 0.7.0 ships the PostgreSQL store; later versions move it to @pwngh/economy-postgres.
const { postgresStore } = await import('@pwngh/economy-postgres').catch(
  () => import('@pwngh/economy-lab/engines/postgres'),
);

const stores = [['memory', async () => undefined]];
if (process.env.DATABASE_URL) {
  stores.push([
    'postgres',
    (clock) =>
      postgresStore({
        url: process.env.DATABASE_URL,
        schemaName: `app_credits_${process.pid}_${Math.random().toString(36).slice(2, 8)}`,
        clock,
      }),
  ]);
} else if (process.env.CI) {
  throw new Error('CI must set DATABASE_URL so the preset tests also run on PostgreSQL.');
}

/** One test per store: `run` gets a fresh economy for the preset, its clock and its worker. */
export function eachStore(title, preset, run) {
  for (const [name, open] of stores) {
    test(`${title} (${name})`, async () => {
      const clock = testClock();
      const store = await open(clock);
      const { economy, worker } = await openEconomy(preset, { store, clock });
      try {
        await run(economy, clock, worker);
      } finally {
        await economy.close();
      }
    });
  }
}
