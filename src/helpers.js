// Small helpers the presets and tests share.

import { SYSTEM, boot, earned, spendable, systemActor } from '@pwngh/economy-lab';

export const DAY_MS = 86_400_000;

/** A clock that moves only when told to, for examples and tests that cross a deadline. */
export const manualClock = (start = Date.UTC(2026, 0, 1)) => {
  let now = start;
  return { now: () => now, advance: (ms) => (now += ms) };
};

/** Every funding source waits `ms` before its credits pay out; `instant` top-ups clear at once. */
export const horizons = (ms) => ({
  card: ms,
  crypto: ms,
  steam: ms,
  meta: ms,
  default: ms,
  instant: 0,
});

/** An Amount as whole credits. */
export const whole = (amount) => amount.minor / 100n;

/** The actor a preset's server-side calls run as. */
export const app = systemActor('app-credits');

/** Warnings and errors to stderr; the worker's routine sweep lines stay quiet. */
const logger = {
  log(level, event, fields) {
    if (level !== 'warn' && level !== 'error') return;
    console.error(JSON.stringify({ level, event, ...fields }, (_, v) => (typeof v === 'bigint' ? `${v}` : v)));
  },
};

/** An economy and its worker for a preset. `store` and `clock` default to memory and the wall. */
export async function openEconomy(preset, { env = {}, store, clock } = {}) {
  return boot(env, {
    config: preset.config,
    logger,
    ...(store && { store }),
    ...(clock && { clock }),
  });
}

/** What a set of balances reads right now, in whole credits. */
export async function balances(economy, users) {
  const out = { platform: whole(await economy.read.balance(SYSTEM.REVENUE)) };
  for (const user of users) {
    out[user] = whole(await economy.read.balance(spendable(user)));
    out[`${user} earned`] = whole(await economy.read.balance(earned(user)));
  }
  return out;
}

/** Submits operations in order. Each result is the status, or the rejection reason. */
export async function submitAll(economy, operations) {
  const outcomes = [];
  for (const operation of operations) outcomes.push(await economy.submit(operation));
  return {
    outcomes,
    statuses: outcomes.map((o) => o.detail?.reason ?? o.status),
  };
}

/** Whole credits a committed operation moved into an account (negative: out of it). */
export async function moved(economy, outcome, account) {
  const posting = await economy.read.posting(outcome.transaction.id);
  const minor = posting.legs
    .filter((leg) => leg.account === account)
    .reduce((sum, leg) => sum + leg.amount.minor, 0n);
  // Legs are debit-positive, so credits arriving in a wallet show as a negative leg.
  return -minor / 100n;
}
