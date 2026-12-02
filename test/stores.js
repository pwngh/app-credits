// @ts-check
// Runs a preset test on the memory store and, when DATABASE_URL is set, on PostgreSQL.

import { test } from 'node:test';

import { postgresStore } from '@pwngh/economy-lab/engines/postgres';

import { appCredits, openEconomy } from '@pwngh/app-credits';

/** @import { Economy, Store } from '@pwngh/economy-lab' */
/** @import { AppCredits, Preset } from '@pwngh/app-credits' */

/**
 * A clock the test moves by hand.
 * @typedef {object} TestClock
 * @property {() => number} now Milliseconds since the epoch.
 * @property {(ms: number) => number} advance Moves the clock forward and returns the new time.
 */

/**
 * A clock that starts at `start` and moves only when told to.
 * @param {number} [start] Milliseconds since the epoch. Default: 2026-01-01.
 * @returns {TestClock}
 */
export const testClock = (start = Date.UTC(2026, 0, 1)) => {
  let now = start;
  return { now: () => now, advance: (ms) => (now += ms) };
};

/** @type {Array<[name: string, open: (clock: TestClock) => Promise<Store | undefined>]>} */
const stores = [['memory', async () => undefined]];
if (process.env.DATABASE_URL) {
  stores.push([
    'postgres',
    (clock) =>
      postgresStore({
        url: /** @type {string} */ (process.env.DATABASE_URL),
        schemaName: `app_credits_${process.pid}_${Math.random().toString(36).slice(2, 8)}`,
        clock,
      }),
  ]);
} else if (process.env.CI) {
  throw new Error('CI must set DATABASE_URL so the preset tests also run on PostgreSQL.');
}

/**
 * One test per store. `run` gets a fresh economy for the preset and the clock it runs on.
 * @param {string} title
 * @param {Preset} preset
 * @param {(economy: Economy, clock: TestClock) => Promise<void>} run
 * @returns {void}
 */
export function eachStore(title, preset, run) {
  for (const [name, open] of stores) {
    test(`${title} (${name})`, async () => {
      const clock = testClock();
      const store = await open(clock);
      const { economy } = await openEconomy(preset, { store, clock });
      try {
        await run(economy, clock);
      } finally {
        await economy.close();
      }
    });
  }
}

/**
 * One test per store. `run` gets a fresh `appCredits` for the preset and the clock it runs on.
 * @param {string} title
 * @param {Preset} preset
 * @param {(credits: AppCredits, clock: TestClock) => Promise<void>} run
 * @returns {void}
 */
export function eachCredits(title, preset, run) {
  for (const [name, open] of stores) {
    test(`${title} (${name})`, async () => {
      const clock = testClock();
      const credits = await appCredits({ preset, database: await open(clock), clock, prices: { worker: false } });
      try {
        await run(credits, clock);
      } finally {
        await credits.close();
      }
    });
  }
}
