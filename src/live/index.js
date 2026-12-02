// @ts-check
// Live provider prices. A worker reads Anthropic's pricing page and the account's own bill, and
// every change passes a gate before it prices a call. Requests only read the snapshot in memory.

import { createHash } from 'node:crypto';

import { PRICING_PAGE, PageError, pricesFromPage } from '../anthropic-page.js';
import { parseJson } from '../json.js';
import { PriceError, canonical, decimal, priceTable, rateTable, rawTable, toDecimal } from '../prices.js';
import { drift, judge, listModels, readBill } from './anthropic.js';
import { HOSTS, checkUrl, get as httpsGet } from './fetch.js';

/** @import { PriceTable, Pricing, Rates, Ratio } from '../prices.js' */
/** @import { Get } from './anthropic.js' */
/** @import { PriceState, PriceStore, Tx } from './store.js' */

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/**
 * Live price settings. Every one has a default.
 * @typedef {object} LiveSettings
 * @property {number} vetoMs How long an announced change waits before it applies. Default 1 hour.
 * @property {number} noticeMs How long an increase in derived rates waits, unless approved. Default 7 days.
 * @property {number} staleMs Prices not confirmed for this long fire `prices.stale`. Default 7 days.
 * @property {number} expireMs Past this, `expired` decides. Default 30 days.
 * @property {'charge' | 'refuse'} expired Keep charging or refuse calls once prices expire. Default `charge`.
 * @property {'allow' | 'refuse'} unconfirmed Price new models the bill has not confirmed, or refuse
 *   them. Default `allow`.
 * @property {string | null} discount The account's confirmed discount factor, such as `0.8`. Default none.
 * @property {string} drift Billed and computed cost may differ by this fraction. Default `0.01`.
 * @property {boolean} freezeOnDrift Freeze automatic changes when they drift further. Default false.
 * @property {number} minTokens Tokens a row needs in a day before the bill can confirm its price.
 *   Default 1,000,000.
 * @property {string} tolerance How close, as a fraction, the bill must be to agree. Default `0.0001`.
 * @property {Readonly<Record<string, readonly [string, string]>>} bounds Plausible USD per million
 *   tokens for each category, lowest and highest.
 * @property {string} page The pricing page's URL. Another HTTPS URL may be set; it must not resolve
 *   to a private address.
 */

/** @type {Readonly<LiveSettings>} */
export const DEFAULTS = Object.freeze({
  vetoMs: HOUR,
  noticeMs: 7 * DAY,
  staleMs: 7 * DAY,
  expireMs: 30 * DAY,
  expired: 'charge',
  unconfirmed: 'allow',
  discount: null,
  drift: '0.01',
  freezeOnDrift: false,
  minTokens: 1_000_000,
  tolerance: '0.0001',
  bounds: Object.freeze({
    input_tokens: /** @type {const} */ (['0.01', '1000']),
    output_tokens: /** @type {const} */ (['0.01', '5000']),
    cache_creation_input_tokens: /** @type {const} */ (['0.01', '2000']),
    cache_creation_1h_input_tokens: /** @type {const} */ (['0.01', '2000']),
    cache_read_input_tokens: /** @type {const} */ (['0.001', '1000']),
  }),
  page: PRICING_PAGE,
});

/**
 * One change to a snapshot. Prices are USD per million tokens, as exact decimals.
 * @typedef {object} Change
 * @property {string} key `models.<row>`, `confirmed.<row>`, `inference_geo.<geo>` or `long_prompt.<model>`.
 * @property {unknown} from What the snapshot had, or null.
 * @property {unknown} to What it changes to, or null to remove it.
 */

/**
 * What operators see: the snapshots in use and what waits.
 * @typedef {object} PriceStatus
 * @property {string} active
 * @property {string} basis
 * @property {{ hash: string, effectiveAt: string } | null} pending
 * @property {{ effectiveAt: string } | null} notice
 * @property {boolean} frozen
 * @property {string} checkedAt
 * @property {Array<{ id: number, key: string, reasons: string[], from: unknown, to: unknown }>} held
 */

/**
 * Who ran an operator command, and why.
 * @typedef {{ actor: string, reason: string }} Command
 */

/**
 * @param {Ratio} a
 * @param {Ratio} b
 * @returns {number} Negative, zero or positive as a is less than, equal to or more than b.
 */
const compare = (a, b) => Number(a.num * b.den - b.num * a.den);

/** @param {Uint8Array | string} bytes */
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

/**
 * A row's prices as USD per million tokens.
 * @param {Record<string, number>} row Cents per `per` tokens.
 * @param {number} per
 * @returns {Record<string, string>}
 */
const dollars = (row, per) =>
  Object.fromEntries(Object.entries(row).map(([category, cents]) => [category, toDecimal({ num: BigInt(cents) * 1_000_000n, den: BigInt(per) * 100n })]));

/**
 * The smallest power of ten, from one million, that prices every USD-per-million value in whole cents.
 * @param {Iterable<string>} values
 * @returns {bigint}
 */
function perTokensFor(values) {
  const places = Math.max(0, ...[...values].map((d) => (d.split('.')[1] ?? '').length));
  return 1_000_000n * 10n ** BigInt(Math.max(0, places - 2));
}

/**
 * Why a row's prices are implausible: `zero`, or `bounds` for a price outside its category's
 * bounds or a cache read above the input price.
 * @param {Record<string, string>} row USD per million tokens.
 * @param {LiveSettings} settings
 * @returns {Set<string>}
 */
function implausible(row, settings) {
  /** @type {Set<string>} */
  const out = new Set();
  for (const [category, price] of Object.entries(row)) {
    const value = decimal(price, category);
    const bounds = Object.hasOwn(settings.bounds, category) ? settings.bounds[category] : null;
    if (value.num === 0n) out.add('zero');
    else if (!bounds || compare(value, decimal(bounds[0], 'bound')) < 0 || compare(value, decimal(bounds[1], 'bound')) > 0) out.add('bounds');
  }
  const { cache_read_input_tokens: read, input_tokens: input } = row;
  if (read !== undefined && input !== undefined && compare(decimal(read, 'read'), decimal(input, 'input')) > 0) out.add('bounds');
  return out;
}

/**
 * A row's changes against the bounds and against what it was: why it can't apply on its own.
 * @param {Change} change
 * @param {PriceTable} base
 * @param {PriceState} state
 * @param {LiveSettings} settings
 * @param {number} now
 * @returns {string[]}
 */
function reasons(change, base, state, settings, now) {
  /** @type {Set<string>} */
  const out = new Set();
  if (state.frozen) out.add('frozen');
  if (!change.key.startsWith('models.')) {
    if (change.from !== null) out.add('rule');
    return [...out];
  }
  const row = change.key.slice('models.'.length);
  if (change.to === null) return [...out.add('removed')];
  const to = /** @type {Record<string, string>} */ (change.to);
  for (const reason of implausible(to, settings)) out.add(reason);
  if (change.from !== null) {
    const from = /** @type {Record<string, string>} */ (change.from);
    for (const [category, was] of Object.entries(from)) {
      if (to[category] === undefined) out.add('removed');
      else if (decimal(was, category).num !== 0n) {
        const old = decimal(was, category);
        const now_ = decimal(to[category], category);
        if (now_.num * old.den * 2n < old.num * now_.den) out.add('cut');
        if (now_.num * old.den > 3n * old.num * now_.den) out.add('rise');
      }
    }
    if ((state.changed[change.key] ?? -Infinity) > now - DAY) out.add('frequency');
    if (Object.hasOwn(base.confirmed, row)) out.add('bill');
  }
  return [...out];
}

/**
 * Every difference between a snapshot and a freshly read table. Rows for models the Models API no
 * longer lists stay as they are: the account can't call them.
 * @param {Record<string, any>} base Raw snapshot.
 * @param {Record<string, any>} fresh Raw table from the page.
 * @param {ReadonlySet<string>} ids Model IDs the Models API lists.
 * @returns {Change[]}
 */
function diff(base, fresh, ids) {
  /** @type {Change[]} */
  const out = [];
  const rows = new Set([...Object.keys(base.models), ...Object.keys(fresh.models)]);
  for (const row of [...rows].sort()) {
    const from = Object.hasOwn(base.models, row) ? dollars(base.models[row], base.per_tokens) : null;
    const to = Object.hasOwn(fresh.models, row) ? dollars(fresh.models[row], fresh.per_tokens) : null;
    if (to === null && !ids.has(row.split(' ')[0])) continue;
    if (canonical(from) !== canonical(to)) out.push({ key: `models.${row}`, from, to });
  }
  for (const field of ['inference_geo', 'long_prompt']) {
    const [a, b] = [base[field] ?? {}, fresh[field] ?? {}];
    for (const name of new Set([...Object.keys(a), ...Object.keys(b)])) {
      const [from, to] = [a[name] ?? null, b[name] ?? null];
      if (to === null && field === 'long_prompt' && !ids.has(name)) continue;
      if (from !== to) out.push({ key: `${field}.${name}`, from, to });
    }
  }
  return out;
}

/**
 * A new raw snapshot: `base` with `changes` applied, every row at one `per_tokens`.
 * @param {Record<string, any>} base
 * @param {readonly Change[]} changes
 * @param {{ version: string, source: object }} label
 * @returns {Record<string, any>}
 */
function apply(base, changes, { version, source }) {
  /** @type {Record<string, Record<string, string>>} */
  const rows = {};
  for (const [row, prices] of Object.entries(base.models)) rows[row] = dollars(/** @type {Record<string, number>} */ (prices), base.per_tokens);
  const geo = { ...base.inference_geo };
  const long = { ...base.long_prompt };
  const confirmed = { ...base.confirmed };
  const unconfirmed = new Set(/** @type {string[]} */ (base.unconfirmed ?? []));
  for (const { key, from, to } of changes) {
    const [field, ...rest] = key.split('.');
    const name = rest.join('.');
    if (field === 'models') {
      delete confirmed[name];
      unconfirmed.delete(name);
      if (to === null) delete rows[name];
      else rows[name] = /** @type {Record<string, string>} */ (to);
      if (from === null && to !== null) unconfirmed.add(name);
    } else if (field === 'confirmed') {
      confirmed[name] = to;
      unconfirmed.delete(name);
    } else {
      const target = field === 'inference_geo' ? geo : long;
      if (to === null) delete target[name];
      else target[name] = to;
    }
  }
  const per = perTokensFor(Object.values(rows).flatMap((row) => Object.values(row)));
  const models = Object.fromEntries(
    Object.entries(rows).map(([row, prices]) => [
      row,
      Object.fromEntries(Object.entries(prices).map(([c, usd]) => {
        const { num, den } = decimal(usd, c);
        return [c, Number((num * per) / (den * 10_000n))];
      })),
    ]),
  );
  const aliases = Object.fromEntries(Object.entries(base.aliases ?? {}).filter(([, row]) => Object.hasOwn(models, row)));
  for (const name of Object.keys(long)) if (!Object.hasOwn(models, `${name} long`)) delete long[name];
  for (const name of Object.keys(confirmed)) if (!Object.hasOwn(models, name)) delete confirmed[name];
  return {
    version,
    currency: 'USD',
    per_tokens: Number(per),
    source,
    models,
    aliases,
    long_prompt: long,
    inference_geo: geo,
    ...(Object.keys(confirmed).length > 0 && { confirmed }),
    ...(unconfirmed.size > 0 && { unconfirmed: [...unconfirmed].filter((row) => Object.hasOwn(models, row)).sort() }),
  };
}

/**
 * The snapshot derived rates follow while an increase waits out its notice: `active`, except that
 * every row whose price or confirmed factor went up keeps its row from `basis`. Null when nothing
 * went up.
 * @param {Record<string, any>} basis
 * @param {Record<string, any>} active
 * @returns {Record<string, any> | null}
 */
function lag(basis, active) {
  const [was, now] = [priceTable(basis), priceTable(active)];
  /** @type {Change[]} */
  const keep = [];
  for (const [row, prices] of Object.entries(now.models)) {
    if (!Object.hasOwn(was.models, row)) continue;
    const old = was.models[row];
    const factor = (/** @type {PriceTable} */ t) => (Object.hasOwn(t.confirmed, row) ? t.confirmed[row] : { num: 1n, den: 1n });
    const raised =
      compare(factor(now), factor(was)) > 0 ||
      Object.entries(prices).some(([c, p]) => old[c] === undefined || p * was.perTokens > old[c] * now.perTokens);
    if (!raised) continue;
    keep.push({ key: `models.${row}`, from: null, to: dollars(basis.models[row], basis.per_tokens) });
    if (Object.hasOwn(was.confirmed, row)) keep.push({ key: `confirmed.${row}`, from: null, to: basis.confirmed[row] });
  }
  if (keep.length === 0) return null;
  const lagged = apply(active, keep, { version: `${active.version} (rates on notice)`, source: { notice: sha256(canonical(active)) } });
  // Rows kept from basis are not new; only `active`'s own unconfirmed rows stay unconfirmed.
  lagged.unconfirmed = (active.unconfirmed ?? []).filter((/** @type {string} */ row) => Object.hasOwn(lagged.models, row));
  if (lagged.unconfirmed.length === 0) delete lagged.unconfirmed;
  return lagged;
}

/**
 * A required operator field.
 * @param {unknown} value
 * @param {string} name
 * @returns {string}
 */
function required(value, name) {
  if (typeof value === 'string' && value.trim() !== '') return value;
  throw new PriceError('REFUSED', `${name} must be a non-empty string.`);
}

/**
 * Opens live prices on a store. The first open stores `seed` as the first snapshot.
 * @param {object} options
 * @param {PriceStore} options.store
 * @param {PriceTable} options.seed
 * @param {Rates} options.rates
 * @param {{ now: () => number }} options.clock
 * @param {Partial<LiveSettings>} [options.settings]
 * @param {(event: string, detail: Record<string, unknown>) => void} options.emit
 * @param {Get} [options.get] Reads a URL. Default: `get` from fetch.js.
 * @param {Readonly<Record<string, string | undefined>>} [options.env] Where the API keys are read.
 *   Default: `process.env`.
 */
export async function livePrices({ store, seed, rates, clock, settings: given = {}, emit, get = httpsGet, env = process.env }) {
  const settings = { ...DEFAULTS, ...given, bounds: { ...DEFAULTS.bounds, ...given.bounds } };
  const pageHosts = settings.page === PRICING_PAGE ? HOSTS : [new URL(settings.page).hostname];
  checkUrl(settings.page, pageHosts);
  decimal(settings.drift, 'drift');
  decimal(settings.tolerance, 'tolerance');
  for (const [category, [low, high]] of Object.entries(settings.bounds)) {
    if (compare(decimal(low, `bounds.${category}`), decimal(high, `bounds.${category}`)) > 0) throw new PriceError('INVALID_TABLE', `bounds.${category} is backwards.`);
  }
  if (settings.discount !== null) {
    const factor = decimal(settings.discount, 'discount');
    if (factor.num === 0n || factor.num > factor.den) throw new PriceError('INVALID_TABLE', 'discount must be above 0 and at most 1.');
  }
  const secrets = () => [env.ANTHROPIC_API_KEY, env.ANTHROPIC_ADMIN_KEY].filter((s) => typeof s === 'string' && s.length >= 8);

  /**
   * Fires an event with every key redacted. A listener that throws doesn't stop the job.
   * @param {string} name
   * @param {Record<string, unknown>} detail
   */
  const fire = (name, detail) => {
    let text = JSON.stringify(detail);
    for (const secret of secrets()) text = text.split(/** @type {string} */ (secret)).join('[redacted]');
    try {
      emit(name, JSON.parse(text));
    } catch {
      // A listener's own error is the listener's to handle.
    }
  };

  /** @type {Map<string, { raw: Record<string, any>, table: PriceTable }>} */
  const cache = new Map();
  /**
   * A stored snapshot, read once.
   * @param {string} hash
   * @param {Tx} [tx]
   */
  async function load(hash, tx) {
    const hit = cache.get(hash);
    if (hit) return hit;
    const row = await (tx ? tx.table(hash) : store.table(hash));
    if (row === null || row.kind !== 'prices') throw new PriceError('REFUSED', `No stored snapshot ${hash}.`);
    const raw = /** @type {Record<string, any>} */ (parseJson(row.body));
    const entry = { raw, table: priceTable(raw) };
    if (entry.table.sha256 !== hash) throw new PriceError('REFUSED', `Snapshot ${hash} does not match its hash.`);
    cache.set(hash, entry);
    return entry;
  }

  await store.transaction(clock.now(), async (tx) => {
    if (tx.state === null) {
      const hash = await tx.put('prices', rawTable(seed));
      const read = Date.parse(String(/** @type {Record<string, any>} */ (rawTable(seed)).source?.read));
      tx.state = { active: hash, basis: hash, pending: null, notice: null, frozen: false, checked: Number.isNaN(read) ? clock.now() : read, held: {}, changed: {} };
      await tx.log('activated', { active: hash, basis: hash, reason: 'seed', actor: 'app-credits' });
    }
    await tx.put('rates', rawTable(rates));
  });

  /** @type {PriceState} */
  let state = /** @type {PriceState} */ (await store.state());
  /** @type {Pricing} */
  let pricing;
  /** Reads the state again and the snapshots it names. */
  async function sync() {
    state = /** @type {PriceState} */ (await store.state());
    const [active, basis] = [await load(state.active), await load(state.basis)];
    pricing = Object.freeze({ prices: active.table, basis: basis.table, rates, refuseUnconfirmed: settings.unconfirmed === 'refuse' });
  }
  await sync();

  /**
   * Runs `fn` in a store transaction, then reads the state again and fires the events it collected.
   * @template T
   * @param {(tx: Tx, state: PriceState, events: Array<[string, Record<string, unknown>]>) => Promise<T>} fn
   * @returns {Promise<T>}
   */
  async function change(fn) {
    /** @type {Array<[string, Record<string, unknown>]>} */
    const events = [];
    const result = await store.transaction(clock.now(), async (tx) => {
      const locked = /** @type {PriceState} */ (tx.state);
      const out = await fn(tx, locked, events);
      tx.state = locked;
      return out;
    });
    await sync();
    for (const [name, detail] of events) fire(name, detail);
    return result;
  }

  /**
   * Announces a new snapshot: it applies after the veto window.
   * @param {Tx} tx
   * @param {PriceState} locked
   * @param {Array<[string, Record<string, unknown>]>} events
   * @param {Record<string, any>} raw
   * @param {readonly Change[]} changes
   * @param {{ reason: string, actor: string, approved: boolean, note?: string }} why
   */
  async function announce(tx, locked, events, raw, changes, why) {
    const hash = await tx.put('prices', raw);
    const at = clock.now() + settings.vetoMs;
    locked.pending = { hash, at, approved: why.approved };
    await tx.log('announced', { pending: hash, reason: why.reason, actor: why.actor, ...(why.note && { note: why.note }), keys: changes.map((c) => c.key) });
    events.push(['prices.changed', { hash, effectiveAt: new Date(at).toISOString(), reason: why.reason, changes }]);
  }

  /**
   * Layer 1: reads the pricing page and the Models API, and passes what changed through the gate.
   * @returns {Promise<{ status: string }>}
   */
  async function refresh() {
    const key = env.ANTHROPIC_API_KEY;
    if (!key) {
      fire('prices.fetch_failed', { message: 'ANTHROPIC_API_KEY is not set, so the pricing page cannot be joined to model IDs.' });
      return { status: 'failed' };
    }
    /** @type {Record<string, any>} */
    let fresh;
    /** @type {Set<string>} */
    let ids;
    try {
      const page = await get(settings.page, { hosts: pageHosts, accept: 'text/markdown' });
      const models = await listModels(get, key);
      ids = models.ids;
      const header = (/** @type {unknown} */ value) => (typeof value === 'string' ? value : undefined);
      fresh = pricesFromPage(new TextDecoder('utf-8', { fatal: true }).decode(page.body), {
        url: settings.page,
        read: new Date(clock.now()).toISOString(),
        sha256: sha256(page.body),
        names: models.names,
        models: models.sha256,
        etag: header(page.headers.etag),
        lastModified: header(page.headers['last-modified']),
      });
      priceTable(fresh);
    } catch (error) {
      const changed = error instanceof PageError || (error instanceof PriceError && error.code === 'INVALID_TABLE');
      fire(changed ? 'prices.source_changed' : 'prices.fetch_failed', { message: /** @type {Error} */ (error).message });
      return { status: 'failed' };
    }
    return change(async (tx, locked, events) => {
      const now = clock.now();
      const base = await load(locked.pending?.hash ?? locked.active, tx);
      locked.checked = now;
      await tx.log('checked', { page: fresh.source.sha256, models: fresh.source.models.sha256 });
      const changes = diff(base.raw, fresh, ids);
      /** @type {Change[]} */
      const accepted = [];
      for (const c of changes) {
        const why = reasons(c, base.table, locked, settings, now);
        if (why.length === 0) {
          accepted.push(c);
          delete locked.held[c.key];
          continue;
        }
        const open = locked.held[c.key];
        const record = open === undefined ? null : await tx.record(open);
        if (record && canonical(/** @type {Record<string, unknown>} */ (parseJson(record.body)).to) === canonical(c.to)) continue;
        const id = await tx.log('held', { key: c.key, from: c.from, to: c.to, reasons: why, page: fresh.source.sha256 });
        locked.held[c.key] = id;
        events.push(['prices.held', { id, key: c.key, reasons: why, from: c.from, to: c.to }]);
      }
      for (const key of Object.keys(locked.held)) if (!changes.some((c) => c.key === key)) delete locked.held[key];
      if (accepted.length === 0) return { status: changes.length > 0 ? 'held' : 'unchanged' };
      for (const c of accepted) locked.changed[c.key] = now;
      await announce(tx, locked, events, apply(base.raw, accepted, { version: fresh.version, source: fresh.source }), accepted, { reason: 'automatic', actor: 'app-credits', approved: false });
      return { status: 'announced' };
    });
  }

  /**
   * Layer 2: reads the account's bill for the day that ended 24 hours ago, confirms rows that agree,
   * releases held changes the bill confirms, and checks the drift between computed and billed cost.
   * @returns {Promise<{ status: string }>}
   */
  async function reconcile() {
    const key = env.ANTHROPIC_ADMIN_KEY;
    if (!key) return { status: 'skipped' };
    const to = Math.floor((clock.now() - DAY) / HOUR) * HOUR;
    const window = { from: to - DAY, to };
    /** @type {Awaited<ReturnType<typeof readBill>>} */
    let bill;
    try {
      bill = await readBill(get, key, window);
    } catch (error) {
      fire('prices.fetch_failed', { message: /** @type {Error} */ (error).message });
      return { status: 'failed' };
    }
    if (!bill.complete) return { status: 'incomplete' };
    const options = { discount: settings.discount, tolerance: settings.tolerance, minTokens: settings.minTokens };
    return change(async (tx, locked, events) => {
      const base = await load(locked.pending?.hash ?? locked.active, tx);
      const verdicts = judge(base.table, bill.rows, options);
      /** @type {Change[]} */
      const changes = [];
      // Frozen, nothing changes on its own: held changes stay held and nothing is confirmed.
      for (const [key, id] of locked.frozen ? [] : Object.entries(locked.held)) {
        const record = await tx.record(id);
        const held = /** @type {Record<string, any>} */ (parseJson(record?.body ?? 'null'));
        if (!key.startsWith('models.') || held?.to === null || !held.reasons.every((/** @type {string} */ r) => r === 'bill')) continue;
        const row = key.slice('models.'.length);
        const trial = priceTable(apply(base.raw, [{ key, from: held.from, to: held.to }], { version: 'trial', source: {} }));
        const verdict = judge(trial, bill.rows, options).get(row);
        if (verdict?.factor) {
          changes.push({ key, from: held.from, to: held.to }, { key: `confirmed.${row}`, from: null, to: verdict.factor });
          delete locked.held[key];
        } else if (verdict?.disagree && verdicts.get(row)?.disagree) {
          events.push(['prices.disagree', { key, held: id, message: `The bill matches neither the page's new price nor the old one for ${row}.` }]);
        }
      }
      for (const [row, verdict] of verdicts) {
        if (changes.some((c) => c.key === `models.${row}`)) continue;
        if (locked.frozen && !verdict.disagree) continue;
        if (verdict.disagree) {
          if (locked.held[`models.${row}`] === undefined) {
            events.push(['prices.disagree', { key: `models.${row}`, message: `The bill does not match the list price for ${row}.` }]);
          }
        } else if (verdict.factor !== null && (base.raw.confirmed ?? {})[row] !== verdict.factor) {
          changes.push({ key: `confirmed.${row}`, from: (base.raw.confirmed ?? {})[row] ?? null, to: verdict.factor });
        }
      }
      // Drift is measured at the prices as now known, this bill's confirmations included.
      const known = priceTable(apply(base.raw, changes, { version: base.raw.version, source: {} }));
      const { computed, billed } = drift(known, bill.rows);
      const gap = { num: computed.num * billed.den - billed.num * computed.den, den: computed.den * billed.den };
      const limit = decimal(settings.drift, 'drift');
      const over = billed.num > 0n && (gap.num < 0n ? -gap.num : gap.num) * billed.den * limit.den > limit.num * billed.num * gap.den;
      await tx.log('bill', { from: window.from, to: window.to, computed: toDecimal(computed), billed: toDecimal(billed), changes: changes.map((c) => c.key) });
      if (over) {
        events.push(['prices.drift', { computedCents: toDecimal(computed), billedCents: toDecimal(billed), from: new Date(window.from).toISOString(), to: new Date(window.to).toISOString() }]);
        if (settings.freezeOnDrift && !locked.frozen) {
          locked.frozen = true;
          await tx.log('frozen', { actor: 'app-credits', note: 'drift' });
        }
      }
      if (changes.length === 0 || locked.frozen) return { status: over ? 'drift' : 'checked' };
      const label = { version: base.raw.version, source: { ...base.raw.source, bill: { from: window.from, to: window.to } } };
      await announce(tx, locked, events, apply(base.raw, changes, label), changes, { reason: 'bill', actor: 'app-credits', approved: false });
      return { status: 'announced' };
    });
  }

  let lastStale = -Infinity;
  /**
   * Applies an announced change once its veto window has passed and ends a notice once it has run,
   * unless frozen; fires `prices.stale`; and reads the state again.
   */
  async function tick() {
    const now = clock.now();
    const seen = /** @type {PriceState} */ (await store.state());
    const due = !seen.frozen && ((seen.pending !== null && seen.pending.at <= now) || (seen.notice !== null && seen.notice.at <= now));
    if (due) {
      await change(async (tx, locked, events) => {
        if (locked.frozen) return;
        if (locked.pending !== null && locked.pending.at <= now) {
          const { hash, approved } = locked.pending;
          locked.active = hash;
          locked.pending = null;
          const lagged = approved ? null : lag((await load(locked.basis, tx)).raw, (await load(hash, tx)).raw);
          if (lagged === null) {
            locked.basis = hash;
            locked.notice = null;
          } else {
            locked.basis = await tx.put('prices', lagged);
            locked.notice = { at: now + settings.noticeMs };
            events.push(['prices.changed', { hash, basis: locked.basis, rates: true, effectiveAt: new Date(locked.notice.at).toISOString() }]);
          }
          await tx.log('activated', { active: hash, basis: locked.basis, reason: approved ? 'approved' : 'automatic', actor: 'app-credits' });
          events.push(['prices.applied', { hash, basis: locked.basis }]);
        }
        if (locked.notice !== null && locked.notice.at <= now) {
          locked.basis = locked.active;
          locked.notice = null;
          await tx.log('activated', { active: locked.active, basis: locked.basis, reason: 'notice', actor: 'app-credits' });
          events.push(['prices.applied', { hash: locked.active, basis: locked.basis, rates: true }]);
        }
      });
    } else {
      await sync();
    }
    if (now - state.checked > settings.staleMs && now - lastStale >= DAY) {
      lastStale = now;
      fire('prices.stale', { checkedAt: new Date(state.checked).toISOString(), days: Math.floor((now - state.checked) / DAY) });
    }
  }

  /** @type {Array<() => void> | null} */
  let timers = null;
  let lastAsked = -Infinity;
  /** @type {Map<string, Promise<unknown>>} */
  const running = new Map();
  /**
   * Runs a job unless it is running already. A failure fires `prices.fetch_failed`.
   * @param {string} name
   * @param {() => Promise<unknown>} job
   */
  const once = (name, job) => {
    if (!running.has(name)) {
      running.set(
        name,
        job()
          .catch((error) => fire('prices.fetch_failed', { message: /** @type {Error} */ (error).message }))
          .finally(() => running.delete(name)),
      );
    }
    return /** @type {Promise<unknown>} */ (running.get(name));
  };

  return {
    live: /** @type {boolean} */ (true),

    /** What a call is priced at now. A call held at it is charged at it. */
    current() {
      const expired = settings.expired === 'refuse' && clock.now() - state.checked > settings.expireMs;
      return expired ? Object.freeze({ ...pricing, expired }) : pricing;
    },

    /**
     * What a call held earlier is priced at: the snapshots and rates it named, read from the store.
     * @param {{ prices: string, basis?: string, rates?: string }} names Hashes. Default `basis`: `prices`;
     *   default `rates`: this process's rates.
     * @returns {Promise<Pricing>}
     */
    async at({ prices, basis = prices, rates: held = rates.sha256 }) {
      let heldRates = rates;
      if (held !== rates.sha256) {
        const row = await store.table(held);
        if (row === null || row.kind !== 'rates') throw new PriceError('REFUSED', `No stored rates ${held}.`);
        heldRates = rateTable(/** @type {object} */ (parseJson(row.body)));
      }
      return Object.freeze({ prices: (await load(prices)).table, basis: (await load(basis)).table, rates: heldRates, refuseUnconfirmed: settings.unconfirmed === 'refuse' });
    },

    /** Asks the worker to read the pricing page soon, when a call named a model with no price. */
    missing() {
      if (timers === null || clock.now() - lastAsked < 10 * MINUTE) return;
      lastAsked = clock.now();
      void once('refresh', refresh);
    },

    refresh: () => once('refresh', refresh),
    reconcile: () => once('reconcile', reconcile),
    tick: () => once('tick', tick),

    /**
     * The snapshots in use and what waits.
     * @returns {Promise<PriceStatus>}
     */
    async status() {
      await sync();
      const held = [];
      for (const [key, id] of Object.entries(state.held)) {
        const body = /** @type {Record<string, any>} */ (parseJson((await store.record(id))?.body ?? 'null'));
        held.push({ id, key, reasons: body.reasons, from: body.from, to: body.to });
      }
      return {
        active: state.active,
        basis: state.basis,
        pending: state.pending && { hash: state.pending.hash, effectiveAt: new Date(state.pending.at).toISOString() },
        notice: state.notice && { effectiveAt: new Date(state.notice.at).toISOString() },
        frozen: state.frozen,
        checkedAt: new Date(state.checked).toISOString(),
        held: held.sort((a, b) => a.id - b.id),
      };
    },

    /**
     * Approves a held change, which then applies after the veto window, or ends a rate notice now.
     * @param {number | 'notice'} id A held change's `id`, or `notice`.
     * @param {Command} command
     */
    approve: (id, { actor, reason } = /** @type {Command} */ ({})) =>
      change(async (tx, locked, events) => {
        required(actor, 'actor');
        required(reason, 'reason');
        if (id === 'notice') {
          if (locked.notice === null) throw new PriceError('REFUSED', 'No rate increase is on notice.');
          locked.basis = locked.active;
          locked.notice = null;
          await tx.log('activated', { active: locked.active, basis: locked.basis, reason: 'approved', actor, note: reason });
          events.push(['prices.applied', { hash: locked.active, basis: locked.basis, rates: true }]);
          return;
        }
        const key = Object.keys(locked.held).find((k) => locked.held[k] === id);
        const record = key === undefined ? null : await tx.record(id);
        if (key === undefined || record === null) throw new PriceError('REFUSED', `No held change has the id ${String(id)}.`);
        const held = /** @type {Record<string, any>} */ (parseJson(record.body));
        const base = await load(locked.pending?.hash ?? locked.active, tx);
        const changes = [{ key, from: held.from, to: held.to }];
        delete locked.held[key];
        const label = { version: base.raw.version, source: { ...base.raw.source, approved: id } };
        await announce(tx, locked, events, apply(base.raw, changes, label), changes, { reason: 'approved', actor, note: reason, approved: true });
      }),

    /** @param {Command} command Stops every automatic change until `unfreeze`. */
    freeze: ({ actor, reason } = /** @type {Command} */ ({})) =>
      change(async (tx, locked) => {
        locked.frozen = true;
        await tx.log('frozen', { actor: required(actor, 'actor'), note: required(reason, 'reason') });
      }),

    /** @param {Command} command */
    unfreeze: ({ actor, reason } = /** @type {Command} */ ({})) =>
      change(async (tx, locked) => {
        locked.frozen = false;
        await tx.log('unfrozen', { actor: required(actor, 'actor'), note: required(reason, 'reason') });
      }),

    /**
     * Makes a stored snapshot active now, for prices and derived rates, and drops what waits.
     * @param {string} hash
     * @param {Command} command
     */
    rollback: (hash, { actor, reason } = /** @type {Command} */ ({})) =>
      change(async (tx, locked, events) => {
        required(actor, 'actor');
        required(reason, 'reason');
        await load(hash, tx);
        Object.assign(locked, { active: hash, basis: hash, pending: null, notice: null });
        await tx.log('activated', { active: hash, basis: hash, reason: 'rollback', actor, note: reason });
        events.push(['prices.applied', { hash, basis: hash, reason: 'rollback' }]);
      }),

    /**
     * Sets prices by hand, now, for prices and derived rates. The table must pass the bounds.
     * @param {string | URL | object} source A price table, or a path to one.
     * @param {Command} command
     */
    set: (source, { actor, reason } = /** @type {Command} */ ({})) =>
      change(async (tx, locked, events) => {
        required(actor, 'actor');
        required(reason, 'reason');
        const raw = /** @type {Record<string, any>} */ (rawTable(priceTable(source)));
        const problems = Object.entries(raw.models).filter(([, row]) => implausible(dollars(row, raw.per_tokens), settings).size > 0);
        if (problems.length > 0) throw new PriceError('INVALID_TABLE', `Prices outside the bounds: ${problems.map(([row]) => row).join(', ')}.`);
        const hash = await tx.put('prices', raw);
        Object.assign(locked, { active: hash, basis: hash, pending: null, notice: null });
        await tx.log('activated', { active: hash, basis: hash, reason: 'manual', actor, note: reason });
        events.push(['prices.applied', { hash, basis: hash, reason: 'manual' }]);
      }),

    /**
     * Runs the jobs in this process: the pricing page and the bill now and once a day, and the
     * veto window and notices every minute. Returns `stop`.
     */
    start() {
      if (timers !== null) return this.stop;
      /**
       * @param {number} ms
       * @param {string} name
       * @param {() => Promise<unknown>} job
       */
      const every = (ms, name, job) => {
        /** @type {NodeJS.Timeout | undefined} */
        let timer;
        const run = () => {
          void once(name, job).then(() => {
            if (timers !== null) (timer = setTimeout(run, ms)).unref();
          });
        };
        run();
        return () => clearTimeout(timer);
      };
      timers = [every(DAY, 'refresh', refresh), every(DAY, 'reconcile', reconcile), every(MINUTE, 'tick', tick)];
      return this.stop;
    },

    /** Stops the jobs `start` began. */
    stop() {
      for (const stop of timers ?? []) stop();
      timers = null;
    },

    /** Waits for running jobs. */
    async settle() {
      while (running.size > 0) await Promise.all(running.values());
    },
  };
}

/** @typedef {Awaited<ReturnType<typeof livePrices>>} LivePrices */
