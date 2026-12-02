// @ts-check
// Small helpers the presets and tests share.

import { SYSTEM, boot, earned, spendable, systemActor } from '@pwngh/economy-lab';

/** @import { AccountRef, Amount, Boot, Clock, Config, Economy, EnvMap, Logger, Operation, Outcome, Store } from '@pwngh/economy-lab' */

/**
 * One line of a receipt: a label and what it reads.
 * @typedef {[label: string, value: string]} ReceiptRow
 */

/**
 * What a preset's example returns. Each preset adds its own fields.
 * @typedef {object} ExampleResult
 * @property {string[]} statuses Each operation's status, or its rejection reason.
 * @property {ReceiptRow[]} rows The receipt, read back from the journal.
 */

/**
 * One kind of business: economy-lab settings and an example run.
 * @typedef {object} Preset
 * @property {string} name The name `--preset` takes.
 * @property {string} label The text the setup question shows.
 * @property {Partial<Config>} config economy-lab settings.
 * @property {(economy: Economy) => Promise<ExampleResult>} example Runs the preset's example.
 */

/**
 * Where an economy keeps its journal and what time it reads.
 * @typedef {object} OpenOptions
 * @property {EnvMap} [env] Environment to read, as `boot` does. Default: none.
 * @property {Store} [store] Store to use. Default: memory.
 * @property {Clock} [clock] Clock to use. Default: wall time.
 */

/** One day in milliseconds. */
export const DAY_MS = 86_400_000;

/**
 * Maturity waits for every funding source. `instant` top-ups clear at once.
 * @param {number} ms How long each other source waits, in milliseconds.
 */
export const horizons = (ms) => ({
  card: ms,
  crypto: ms,
  steam: ms,
  meta: ms,
  default: ms,
  instant: 0,
});

/**
 * An Amount in whole credits, rounded toward zero.
 * @param {Amount} amount
 * @returns {bigint}
 */
export const whole = (amount) => amount.minor / 100n;

/** The actor preset operations run as. */
export const app = systemActor('app-credits');

/**
 * Prints warnings and errors to stderr and drops the worker's routine lines.
 * @type {Logger}
 */
const logger = {
  log(level, event, fields) {
    if (level !== 'warn' && level !== 'error') return;
    console.error(JSON.stringify({ level, event, ...fields }, (_, v) => (typeof v === 'bigint' ? `${v}` : v)));
  },
};

/**
 * Opens an economy and its worker with a preset's settings.
 * @param {Pick<Preset, 'config'>} preset A preset, or any object with its `config`.
 * @param {OpenOptions} [options]
 * @returns {Promise<Boot>}
 */
export async function openEconomy(preset, { env = {}, store, clock } = {}) {
  return boot(env, {
    config: preset.config,
    logger,
    ...(store && { store }),
    ...(clock && { clock }),
  });
}

/**
 * Reads balances in whole credits: `platform`, then each user's spendable balance and
 * `<user> earned`.
 * @param {Economy} economy
 * @param {readonly string[]} users
 * @returns {Promise<Record<string, bigint>>}
 */
export async function balances(economy, users) {
  /** @type {Record<string, bigint>} */
  const out = { platform: whole(await economy.read.balance(SYSTEM.REVENUE)) };
  for (const user of users) {
    out[user] = whole(await economy.read.balance(spendable(user)));
    out[`${user} earned`] = whole(await economy.read.balance(earned(user)));
  }
  return out;
}

/**
 * Submits operations in order.
 * @param {Economy} economy
 * @param {readonly Operation[]} operations
 * @returns {Promise<{ outcomes: Outcome[], statuses: string[] }>} Each outcome, and its status
 *   or rejection reason.
 */
export async function submitAll(economy, operations) {
  /** @type {Outcome[]} */
  const outcomes = [];
  for (const operation of operations) outcomes.push(await economy.submit(operation));
  return {
    outcomes,
    statuses: outcomes.map((o) => (o.status === 'rejected' ? o.detail.reason : o.status)),
  };
}

/**
 * Whole credits an operation moved into an account; negative when it moved them out.
 * @param {Economy} economy
 * @param {Outcome} outcome A committed or duplicate outcome.
 * @param {AccountRef} account
 * @returns {Promise<bigint>}
 * @throws {TypeError} When the outcome was rejected, so nothing posted.
 * @throws {Error} When the journal has no posting for the outcome.
 */
export async function moved(economy, outcome, account) {
  if (outcome.status === 'rejected') throw new TypeError('moved: the outcome was rejected, so nothing posted.');
  const posting = await economy.read.posting(outcome.transaction.id);
  if (posting === null) throw new Error(`moved: no posting for ${outcome.transaction.id}.`);
  const minor = posting.legs
    .filter((leg) => leg.account === account)
    .reduce((sum, leg) => sum + leg.amount.minor, 0n);
  // Legs are debit-positive, so credits arriving in a wallet show as a negative leg.
  return -minor / 100n;
}
