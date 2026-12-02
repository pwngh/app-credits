// @ts-check
// The front door: appCredits() and its verbs, on top of economy-lab.

import { EventEmitter } from 'node:events';

import { promo, refund as refund_, spend, spendable, toAmount, topUp } from '@pwngh/economy-lab';

import { app, openEconomy } from './helpers.js';
import { DEFAULTS, livePrices } from './live/index.js';
import { memoryPriceStore, postgresPriceStore } from './live/store.js';
import { presets } from './presets/index.js';
import { ANTHROPIC_PRICES, AT_COST, PriceError, decimal, plus, priceTable, quote, rateTable, rawTable, toDecimal } from './prices.js';

/** @import { Amount, Boot, Clock, Outcome, Store } from '@pwngh/economy-lab' */
/** @import { Preset } from './helpers.js' */
/** @import { LivePrices, LiveSettings } from './live/index.js' */
/** @import { PriceStore } from './live/store.js' */
/** @import { PriceTable, Pricing, Quote, Rates, Ratio, Usage } from './prices.js' */

/**
 * How a charged model call was priced, kept with the spend in the journal.
 * @typedef {object} CallPricing
 * @property {string} model
 * @property {string} providerUsd What the provider charged the app, as an exact decimal in USD.
 * @property {string} creditUsd What one credit was worth in USD.
 * @property {{ version: string, sha256: string }} prices The provider price snapshot.
 * @property {string} [basis] The SHA-256 of the snapshot derived rates followed, when it was not `prices`.
 * @property {{ version: string, sha256: string }} rates The app's rates.
 */

/**
 * What users were charged for model calls against what the provider cost, in USD.
 * @typedef {object} Margin
 * @property {number} calls Calls charged in the range.
 * @property {number} refunded Of those, calls refunded since.
 * @property {number} credits Credits charged for them, after refunds.
 * @property {string} chargedUsd Those credits in USD, at each call's credit value.
 * @property {string} providerUsd What the provider charged for every call in the range, refunded or not.
 * @property {string} marginUsd `chargedUsd` minus `providerUsd`.
 */

/** Minor units in one credit. Amounts are credits with at most two decimals. */
const MINOR = 100n;

/**
 * What starts the sku of a charged model call. economy-lab 0.7.0 keeps no free-form data on a
 * spend, so a call's pricing rides in its sku, which the sale record stores in the same transaction
 * as the posting. A call is not an item anyone owns, so the sku carries no other meaning.
 */
const CALL = 'app-credits:call:';

/**
 * A charged call's pricing, read back from its sku; null for any other sku.
 * @param {string} sku
 * @returns {CallPricing | null}
 */
export function pricing(sku) {
  if (!sku.startsWith(CALL)) return null;
  try {
    const call = JSON.parse(sku.slice(CALL.length));
    const fields = ['model', 'providerUsd', 'creditUsd'];
    const named = typeof call?.prices?.sha256 === 'string' && typeof call.rates?.sha256 === 'string' && ['string', 'undefined'].includes(typeof call.basis);
    return fields.every((f) => typeof call?.[f] === 'string') && named ? call : null;
  } catch {
    return null;
  }
}

/** The seller every spend pays. Under the `ai` preset the whole price is the app's fee. */
const HOUSE = 'app-credits';

/**
 * What `appCredits` takes.
 * @typedef {object} AppCreditsOptions
 * @property {string | Preset} [preset] A preset name or object. Default: `ai`.
 * @property {string | Store} [database] A PostgreSQL URL loaded with economy-lab's schema, or an
 *   economy-lab store. Default: an in-memory journal, lost when the process stops.
 * @property {Clock} [clock] Clock to use. Default: wall time.
 * @property {PricesOptions} [prices] Provider prices. Default: live, starting from the Anthropic
 *   table App Credits ships.
 * @property {string | URL | object} [rates] What the app charges, in credits: a path or the object.
 *   Default: one credit is one US cent, at the provider's cost.
 */

/**
 * Provider prices: pinned to one table, or live. Live settings are in `LiveSettings`.
 * @typedef {Partial<LiveSettings> & { pin?: string | URL | object, worker?: boolean }} PricesOptions
 *   `pin` is a price table, or a path to one, and turns live prices off. `worker: false` leaves the
 *   price jobs to another process, which calls `credits.prices.start()`. Default true.
 */

/**
 * What `credits.on` can listen to. Each listener gets one object with the details.
 * @typedef {'prices.changed' | 'prices.applied' | 'prices.held' | 'prices.disagree' | 'prices.source_changed'
 *   | 'prices.fetch_failed' | 'prices.drift' | 'prices.stale'} PriceEvent
 */

/**
 * Prices pinned to one table: nothing is fetched and nothing changes them.
 * @param {PriceTable} table
 * @param {Rates} rates
 * @param {PriceStore | null} store Keeps the table so `prices:verify` can find what receipts name.
 * @returns {Promise<LivePrices>}
 */
async function pinned(table, rates, store) {
  await store?.transaction(Date.now(), async (tx) => {
    await tx.put('prices', rawTable(table));
    await tx.put('rates', rawTable(rates));
  });
  /** @type {Pricing} */
  const at = Object.freeze({ prices: table, basis: table, rates });
  const off = async () => {
    throw new PriceError('REFUSED', 'Prices are pinned, so live prices are off.');
  };
  const idle = async () => ({ status: 'pinned' });
  return {
    live: false,
    current: () => at,
    async at({ prices, basis = prices }) {
      if (prices !== table.sha256 || basis !== table.sha256) throw new PriceError('REFUSED', `Prices are pinned to ${table.sha256}.`);
      return at;
    },
    missing: () => undefined,
    refresh: idle,
    reconcile: idle,
    tick: idle,
    status: off,
    approve: off,
    freeze: off,
    unfreeze: off,
    rollback: off,
    set: off,
    start: () => () => undefined,
    stop: () => undefined,
    settle: async () => undefined,
  };
}

/**
 * A user's balance in credits.
 * @typedef {object} Balance
 * @property {number} available What the user can spend now.
 * @property {number} held What metered calls in flight are holding. Always 0 until `meter` lands.
 * @property {number} pending What was added but has not cleared yet. The preset sets how long each
 *   `reason` waits; under `ai` nothing waits.
 */

/**
 * One entry in a user's history, read from the committed journal.
 * @typedef {object} Receipt
 * @property {string} id The journal transaction id.
 * @property {string} kind `add`, `spend`, `refund`, or the journal's own kind for anything else.
 * @property {string} user The user whose balance moved.
 * @property {number} credits How much the user's balance moved: positive in, negative out.
 * @property {string | null} order For a spend or refund, the spend's key.
 * @property {string | null} item What a spend bought. For a charged model call, the model ID.
 * @property {CallPricing | null} call For a charged model call, how it was priced.
 * @property {string | null} reason Why credits were added or refunded.
 * @property {string | null} member Who in a team wallet made the spend. Always null until team
 *   wallets land: economy-lab 0.7.0 has no field to keep it with the spend.
 * @property {string} at When it committed, as an ISO 8601 time.
 * @property {boolean} replayed True when this call's key was seen before and nothing new posted.
 */

/**
 * What `refund` takes.
 * @typedef {object} RefundOptions
 * @property {string} key Names this refund.
 * @property {string} [reason] Recorded with the refund.
 */

/**
 * The machine-readable codes an `AppCreditsError` carries.
 * @typedef {'INSUFFICIENT_CREDITS' | 'CREDITS_PENDING' | 'UNKNOWN_ORDER' | 'PARTIAL_REFUND_UNAVAILABLE'
 *   | 'KEY_REUSED' | 'MISSING_KEY' | 'INVALID_AMOUNT' | 'INVALID_INPUT' | 'REFUSED'} ErrorCode
 */

/** A refused call. Nothing was written. */
export class AppCreditsError extends Error {
  /**
   * @param {ErrorCode} code
   * @param {string} message
   * @param {Record<string, unknown>} [detail] Extra fields, such as `balance` and `needed`.
   */
  constructor(code, message, detail = {}) {
    super(message);
    this.name = 'AppCreditsError';
    /** @type {ErrorCode} */
    this.code = code;
    /** @type {Record<string, unknown>} */
    this.detail = detail;
  }
}

/**
 * Credits as minor units. Refuses anything that is not a positive number with at most two decimals.
 * @param {unknown} amount
 * @returns {Amount}
 */
function toCredits(amount) {
  if (typeof amount === 'number' && /^\d+(\.\d{1,2})?$/.test(String(amount))) {
    const [whole, cents = ''] = String(amount).split('.');
    const minor = BigInt(whole) * MINOR + BigInt(cents.padEnd(2, '0'));
    if (minor > 0n && minor <= BigInt(Number.MAX_SAFE_INTEGER)) return toAmount('CREDIT', minor);
  }
  throw new AppCreditsError('INVALID_AMOUNT', `Amounts are positive credits with at most two decimals, not ${String(amount)}.`);
}

/**
 * Minor units as credits.
 * @param {bigint} minor
 * @returns {number}
 */
const fromMinor = (minor) => Number(minor) / Number(MINOR);

/**
 * The value, when it is a non-empty string.
 * @param {unknown} value
 * @param {string} name
 * @returns {string}
 */
function requireText(value, name) {
  if (typeof value === 'string' && value.trim() !== '') return value;
  throw new AppCreditsError(name === 'key' ? 'MISSING_KEY' : 'INVALID_INPUT', `${name} must be a non-empty string.`);
}

/**
 * Opens App Credits: an economy-lab journal with a preset's settings and the verbs an app calls.
 * @param {AppCreditsOptions} [options]
 */
export async function appCredits({ preset = 'ai', database, clock, prices = {}, rates } = {}) {
  const ownRates = rateTable(rates ?? AT_COST);
  const allowed = new Set([...Object.keys(DEFAULTS), 'pin', 'worker']);
  if (typeof prices !== 'object' || prices === null || Array.isArray(prices) || Object.keys(prices).some((k) => !allowed.has(k))) {
    throw new TypeError(`prices takes ${[...allowed].join(', ')}. A price table goes in { pin }.`);
  }
  const { pin, worker = true, ...settings } = prices;
  const chosen = typeof preset === 'string' ? presets[/** @type {keyof typeof presets} */ (preset)] : preset;
  if (!chosen) throw new TypeError(`Unknown preset ${String(preset)}. Choose one of: ${Object.keys(presets).join(', ')}.`);
  /** @type {Boot} */
  const engine =
    typeof database === 'string'
      ? await openEconomy(chosen, { env: { DATABASE_URL: database }, clock })
      : await openEconomy(chosen, { store: database, clock });
  const { economy, ports } = engine;
  const events = new EventEmitter();
  // Snapshots live beside the journal when it is in PostgreSQL, and in memory otherwise.
  const store = typeof database === 'string' ? await postgresPriceStore({ url: database }) : memoryPriceStore();
  /** @type {LivePrices} */
  let live;
  try {
    live =
      pin === undefined
        ? await livePrices({ store, seed: priceTable(ANTHROPIC_PRICES), rates: ownRates, clock: ports.clock, settings, emit: (name, detail) => events.emit(name, detail) })
        : await pinned(priceTable(pin), ownRates, typeof database === 'string' ? store : null);
  } catch (error) {
    await store.close();
    await economy.close();
    throw error;
  }
  if (worker) live.start();

  /**
   * Prices a call at `pricing`, or at the current prices. A model with no current price asks the
   * worker to read the pricing page again; the call is still refused.
   * @param {string} model
   * @param {Usage} usage
   * @param {Pricing} [pricing]
   * @returns {Quote}
   */
  function priced(model, usage, pricing) {
    try {
      return quote(pricing ?? live.current(), model, usage);
    } catch (error) {
      if (pricing === undefined && error instanceof PriceError && error.code === 'MISSING_PRICE') live.missing();
      throw error;
    }
  }

  /**
   * The receipt for one committed transaction, read back from the journal.
   * @param {string} id
   * @param {number} postedAt
   * @param {string} user
   * @param {boolean} replayed
   * @returns {Promise<Receipt>}
   */
  async function receipt(id, postedAt, user, replayed) {
    const posting = await economy.read.posting(id);
    if (posting === null) throw new Error(`The journal has no posting for ${id}.`);
    const wallets = new Set([spendable(user), promo(user)]);
    // Legs are debit-positive, so credits arriving in a wallet show as a negative leg.
    const minor = posting.legs.filter((leg) => wallets.has(leg.account)).reduce((sum, leg) => sum - leg.amount.minor, 0n);
    const meta = posting.meta;
    const kind = meta.kind === 'topUp' ? 'add' : String(meta.kind);
    const order = typeof meta.orderId === 'string' ? meta.orderId : null;
    const sale = kind === 'spend' && order !== null ? await ports.store.sales.get(order) : null;
    const reason = kind === 'add' ? meta.source : meta.reason;
    const call = sale ? pricing(sale.sku) : null;
    return {
      id,
      kind,
      user,
      credits: fromMinor(minor),
      order,
      item: call?.model ?? sale?.sku ?? null,
      call,
      reason: typeof reason === 'string' ? reason : null,
      member: null,
      at: new Date(postedAt).toISOString(),
      replayed,
    };
  }

  /**
   * Submits one operation and returns its receipt, or throws what refused it.
   * @param {import('@pwngh/economy-lab').Operation} operation
   * @param {string} user
   * @param {(receipt: Receipt) => boolean} same Whether a replayed receipt matches this call.
   * @param {Amount} [price] For a spend, its price.
   * @returns {Promise<Receipt>}
   */
  async function write(operation, user, same, price) {
    /** @type {Outcome} */
    const outcome = await economy.submit(operation);
    if (outcome.status === 'rejected') throw refusal(outcome.detail, user, price);
    const replayed = outcome.status === 'duplicate';
    const out = await receipt(outcome.transaction.id, outcome.transaction.postedAt, user, replayed);
    // A key names one call. Reusing it for a different call must not hand back another call's receipt.
    if (replayed && !same(out)) {
      throw new AppCreditsError('KEY_REUSED', 'This key was already used for a different call.');
    }
    return out;
  }

  /**
   * The error for an economy-lab rejection.
   * @param {import('@pwngh/economy-lab').RejectionDetail} detail
   * @param {string} user
   * @param {Amount} [price] For a spend, its price.
   * @returns {AppCreditsError}
   */
  function refusal(detail, user, price) {
    switch (detail.reason) {
      case 'INSUFFICIENT_FUNDS': {
        // What the rejected spend saw: its wallet held `have` and needed `need` from it, after any
        // granted credits it would have used first.
        const fromGrants = price ? price.minor - detail.need.minor : 0n;
        const seen = fromMinor(detail.have.minor + fromGrants);
        return new AppCreditsError('INSUFFICIENT_CREDITS', `${user} has ${seen} credits.`, {
          balance: seen,
          needed: fromMinor(detail.need.minor + fromGrants),
        });
      }
      case 'FUNDS_IMMATURE':
        return new AppCreditsError('CREDITS_PENDING', `${user} has credits that have not cleared yet.`, {
          availableAt: new Date(detail.availableAt).toISOString(),
        });
      case 'UNKNOWN_ORDER':
        return new AppCreditsError('UNKNOWN_ORDER', `No spend has the key ${detail.orderId}.`, { order: detail.orderId });
      default:
        return new AppCreditsError('REFUSED', `The journal refused the call: ${detail.reason}.`, { reason: detail.reason });
    }
  }

  /**
   * How much of a wallet has not cleared yet. Credits clear oldest first, so the newest lots that
   * cover the balance are the ones still waiting. This is the walk economy-lab's spend check uses.
   * @param {string} user
   * @param {bigint} live The wallet's balance in minor units.
   * @returns {Promise<bigint>}
   */
  async function waiting(user, live) {
    const horizons = ports.config.maturityHorizonMs;
    const now = ports.clock.now();
    let remaining = live;
    let pending = 0n;
    for (let offset = 0; remaining > 0n; offset += 64) {
      let read = 0;
      for await (const lot of ports.store.ledger.timeline(spendable(user), { order: 'desc', limit: 64, offset })) {
        read += 1;
        const take = lot.amount.minor < remaining ? lot.amount.minor : remaining;
        const wait = horizons[lot.source] ?? horizons.default ?? horizons.card ?? 0;
        if (lot.toppedUpAt + wait > now) pending += take;
        remaining -= take;
        if (remaining === 0n) break;
      }
      if (read === 0) break;
    }
    return pending;
  }

  /**
   * A user's balance in credits.
   * @param {string} user
   * @returns {Promise<Balance>}
   */
  async function balance(user) {
    requireText(user, 'user');
    const wallet = (await economy.read.balance(spendable(user))).minor;
    const granted = (await economy.read.balance(promo(user))).minor;
    const pending = await waiting(user, wallet);
    return { available: fromMinor(wallet - pending + granted), held: 0, pending: fromMinor(pending) };
  }

  /**
   * Refunds a spend in full, named by the spend's key. A partial refund needs economy-lab 0.8.0 and
   * is refused until then. An order is refunded once: a refund under a new key returns the first
   * one and writes nothing, so that key stays free; a repeated key keeps the first reason.
   * @overload
   * @param {string} orderKey The key the spend used.
   * @param {RefundOptions} options
   * @returns {Promise<Receipt>}
   */
  /**
   * @overload
   * @param {string} orderKey The key the spend used.
   * @param {number | undefined} amount Credits to refund, which must be the full price for now.
   * @param {RefundOptions} options
   * @returns {Promise<Receipt>}
   */
  /**
   * @param {string} orderKey
   * @param {number | RefundOptions | undefined} amountOrOptions
   * @param {RefundOptions} [moreOptions]
   * @returns {Promise<Receipt>}
   */
  async function refund(orderKey, amountOrOptions, moreOptions) {
    const [amount, options] = typeof amountOrOptions === 'object' && amountOrOptions !== null ? [undefined, amountOrOptions] : [amountOrOptions, moreOptions];
    const given = /** @type {Partial<RefundOptions>} */ (options ?? {});
    const reason = given.reason;
    requireText(orderKey, 'orderKey');
    const key = requireText(given.key, 'key');
    const sale = await ports.store.sales.get(orderKey);
    if (sale === null) throw new AppCreditsError('UNKNOWN_ORDER', `No spend has the key ${orderKey}.`, { order: orderKey });
    if (amount !== undefined && toCredits(amount).minor !== sale.price.minor) {
      throw new AppCreditsError('PARTIAL_REFUND_UNAVAILABLE', 'Partial refunds need economy-lab 0.8.0. Refund the full price or leave the amount out.', {
        price: fromMinor(sale.price.minor),
      });
    }
    return write(
      refund_({ idempotencyKey: `refund:${key}`, actor: app, orderId: orderKey, ...(reason !== undefined && { reason }) }),
      sale.buyerId,
      (r) => r.kind === 'refund' && r.order === orderKey,
    );
  }

  /**
   * Submits a spend and returns its receipt.
   * @param {string} user
   * @param {Amount} price
   * @param {string} key
   * @param {string} sku
   * @param {(receipt: Receipt) => boolean} same
   * @returns {Promise<Receipt>}
   */
  const charged = (user, price, key, sku, same) =>
    write(
      spend({ idempotencyKey: `spend:${key}`, actor: app, orderId: key, buyerId: user, sku, price, recipients: [{ sellerId: HOUSE, shareBps: 10_000 }] }),
      user,
      same,
      price,
    );

  return {
    /** The economy-lab economy, its worker and ports, for anything the verbs don't cover. */
    engine,

    /**
     * Adds credits to a user, such as a paid top-up or a grant.
     * @param {string} user
     * @param {number} amount Credits, with at most two decimals.
     * @param {{ key: string, reason?: string }} options `key` names this call: a retry with it returns
     *   the first receipt. Keys are per verb. `reason` is recorded with the credits; the preset can
     *   make some reasons wait before they clear. Default `add`.
     * @returns {Promise<Receipt>}
     */
    async add(user, amount, options) {
      const given = /** @type {Partial<typeof options>} */ (options ?? {});
      const reason = given.reason ?? 'add';
      requireText(user, 'user');
      const key = requireText(given.key, 'key');
      const credits = toCredits(amount);
      return write(
        topUp({ idempotencyKey: `add:${key}`, actor: app, userId: user, amount: credits, source: requireText(reason, 'reason') }),
        user,
        (r) => r.kind === 'add' && r.credits === amount && r.reason === reason,
      );
    },

    /**
     * Charges a user a fixed price. Refused with `INSUFFICIENT_CREDITS` when the user can't cover it.
     * @param {string} user The wallet that pays, and owns the item.
     * @param {number} amount Credits, with at most two decimals.
     * @param {{ key: string, item: string }} options `key` names this spend; a refund names it too.
     *   `item` is what was bought.
     * @returns {Promise<Receipt>}
     */
    async spend(user, amount, options) {
      const given = /** @type {Partial<typeof options>} */ (options ?? {});
      requireText(user, 'user');
      const key = requireText(given.key, 'key');
      const item = requireText(given.item, 'item');
      if (item.startsWith(CALL)) throw new AppCreditsError('INVALID_INPUT', `An item may not start with ${CALL}.`);
      const price = toCredits(amount);
      return charged(user, price, key, item, (r) => r.kind === 'spend' && r.order === key && r.credits === -amount && r.item === item && r.call === null);
    },

    /**
     * Charges a user for one model call from its usage, at the app's rates. The receipt keeps the
     * provider's cost and the versions and SHA-256 of both tables. Refused with `MISSING_PRICE`
     * before anything is written when the model or a used category has no price.
     * @param {string} user The wallet that pays.
     * @param {string} model The model ID the call used.
     * @param {Usage} usage The response's `usage`.
     * @param {{ key: string, pricing?: Pricing }} options `key` names this charge; a refund names it
     *   too. `pricing`, from `credits.prices.current()` when the call began, charges it at the
     *   prices it was held at. Default: the current prices.
     * @returns {Promise<Receipt>}
     */
    async charge(user, model, usage, options) {
      const given = /** @type {Partial<typeof options>} */ (options ?? {});
      requireText(user, 'user');
      const key = requireText(given.key, 'key');
      requireText(model, 'model');
      const q = priced(model, usage, given.pricing);
      // Only a rounding mode other than the default ceil can price a call at zero credits.
      if (q.minor === 0n) throw new AppCreditsError('INVALID_AMOUNT', 'The call rounds to 0 credits at these rates; nothing is charged or recorded.');
      /** @type {CallPricing} */
      const call = {
        model,
        providerUsd: q.providerUsd,
        creditUsd: ownRates.creditUsdText,
        prices: q.prices,
        ...(q.basis.sha256 !== q.prices.sha256 && { basis: q.basis.sha256 }),
        rates: q.rates,
      };
      // A replay must be this same call: the same wallet, credits and provider cost.
      const same = (/** @type {Receipt} */ r) =>
        r.kind === 'spend' && r.order === key && r.item === model && r.credits === -q.credits && r.call?.providerUsd === q.providerUsd;
      return charged(user, toAmount('CREDIT', q.minor), key, `${CALL}${JSON.stringify(call)}`, same);
    },

    refund,

    balance,

    /**
     * Provider prices: `current()` and `at()` for pricing calls, the operator commands (`approve`,
     * `freeze`, `unfreeze`, `rollback`, `set`), `status()`, and the jobs (`refresh`, `reconcile`,
     * `tick`, `start`, `stop`).
     */
    /** @type {LivePrices} */
    prices: live,

    /** The app's rates. */
    rates: ownRates,

    /**
     * Prices one model call from its usage: the credits to charge and the provider's cost. Throws a
     * `PriceError` with `MISSING_PRICE` when the model, a used category or a modifier has no price.
     * @param {string} model The model ID.
     * @param {Usage} usage The response's `usage`, or a worst case in the same shape.
     * @param {{ pricing?: Pricing }} [options] `pricing` prices the call at what it was held at.
     * @returns {Quote}
     */
    quote: (model, usage, { pricing } = {}) => priced(model, usage, pricing),

    /**
     * Listens for an event, such as `prices.held`. Returns a function that stops listening.
     * @param {PriceEvent} event
     * @param {(detail: Record<string, unknown>) => void} listener
     * @returns {() => void}
     */
    on(event, listener) {
      events.on(event, listener);
      return () => events.off(event, listener);
    },

    /**
     * Totals model calls charged in a time range: what users paid against what the provider cost.
     * Calls refunded since count at zero credits but keep their provider cost.
     * @param {{ from: number | Date, to: number | Date }} range From, included, to, not included.
     * @returns {Promise<Margin>}
     */
    async margin({ from, to }) {
      const [start, end] = [Number(from), Number(to)];
      const zero = { num: 0n, den: 1n };
      let [calls, refunded, minor] = [0, 0, 0n];
      let [paid, cost] = [/** @type {Ratio} */ (zero), /** @type {Ratio} */ (zero)];
      /** @type {Set<string>} */
      const reversed = new Set();
      // Postings come newest first, so a refund is seen before the call it refunds.
      for await (const posting of economy.read.postings()) {
        const order = posting.meta.orderId;
        if (typeof order !== 'string') continue;
        if (posting.meta.kind === 'refund') reversed.add(order);
        if (posting.meta.kind !== 'spend') continue;
        const sale = await ports.store.sales.get(order);
        if (sale === null || sale.postedAt >= end) continue;
        if (sale.postedAt < start) break;
        const call = pricing(sale.sku);
        if (call === null) continue;
        calls += 1;
        cost = plus(cost, decimal(call.providerUsd, 'providerUsd'));
        if (reversed.has(order)) {
          refunded += 1;
          continue;
        }
        minor += sale.price.minor;
        const usd = decimal(call.creditUsd, 'creditUsd');
        paid = plus(paid, { num: sale.price.minor * usd.num, den: 100n * usd.den });
      }
      const margin = plus(paid, { num: -cost.num, den: cost.den });
      const sign = margin.num < 0n ? '-' : '';
      return {
        calls,
        refunded,
        credits: fromMinor(minor),
        chargedUsd: toDecimal(paid),
        providerUsd: toDecimal(cost),
        marginUsd: sign + toDecimal({ num: margin.num < 0n ? -margin.num : margin.num, den: margin.den }),
      };
    },

    /**
     * A user's receipts, newest first, read from the committed journal.
     * @param {string} user
     * @param {{ limit?: number }} [options] At most this many. Default: all of them.
     * @returns {Promise<Receipt[]>}
     */
    async history(user, { limit = Infinity } = {}) {
      requireText(user, 'user');
      const range = { from: 0, to: ports.clock.now() + 1 };
      /** @type {Map<string, number>} */
      const seen = new Map();
      for (const account of [spendable(user), promo(user)]) {
        for (const entry of (await economy.read.statement(account, range)).entries) seen.set(entry.txnId, entry.postedAt);
      }
      // Statements are in commit order, oldest first. Map keeps that order, so reverse it.
      const newest = [...seen].reverse().sort((a, b) => b[1] - a[1]).slice(0, limit);
      return Promise.all(newest.map(([id, postedAt]) => receipt(id, postedAt, user, false)));
    },

    /** Stops the price jobs and closes the journal. */
    async close() {
      live.stop();
      await live.settle();
      await store.close();
      await economy.close();
    },
  };
}

/** @typedef {Awaited<ReturnType<typeof appCredits>>} AppCredits */
