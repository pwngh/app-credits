// @ts-check
// Fake first-party sources for the live price tests: the pricing page, the Models API and the
// usage and cost reports, all synthetic and all local. Nothing here reaches the network.

import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { FetchError, HOSTS, checkUrl } from '../src/live/fetch.js';
import { memoryPriceStore, postgresPriceStore } from '../src/live/store.js';

/** @import { Got, GetOptions } from '../src/live/fetch.js' */
/** @import { PriceStore } from '../src/live/store.js' */
/** @import { PriceTable } from '../src/prices.js' */

/** The pricing page as read on December 2, 2026. */
export const PAGE = readFileSync(new URL('./fixtures/anthropic-pricing-2026-12-02.md', import.meta.url), 'utf8');

/** A synthetic Models API response that lists every model on the page. */
export const MODELS = JSON.parse(readFileSync(new URL('./fixtures/anthropic-models-synthetic.json', import.meta.url), 'utf8'));

/** Display names to IDs, as the Models API gives them. */
export const NAMES = new Map(MODELS.data.map((/** @type {{ id: string, display_name: string }} */ m) => [m.display_name, m.id]));

/** Synthetic keys. They are not real and reach no server. */
export const KEYS = Object.freeze({ ANTHROPIC_API_KEY: 'sk-ant-test-api-0000000000', ANTHROPIC_ADMIN_KEY: 'sk-ant-admin-test-0000000000' });

/**
 * One fake answer.
 * @typedef {{ status?: number, type?: string, body: string, headers?: Record<string, string> }} Answer
 */

/**
 * A fake Anthropic: answers by path, and records each request's host, path and key header.
 * `get` stands in for the HTTPS reader and keeps its host and scheme checks.
 * @param {{ page?: string, models?: object }} [start]
 */
export function fakeAnthropic({ page = PAGE, models = MODELS } = {}) {
  /** @type {Record<string, Answer | ((url: URL) => Answer)>} */
  const routes = {
    '/docs/en/about-claude/pricing.md': { type: 'text/markdown', body: page, headers: { etag: '"page-1"' } },
    '/v1/models': { type: 'application/json', body: JSON.stringify(models) },
  };
  /** @type {Array<{ host: string, path: string, key: string | undefined }>} */
  const requests = [];
  /**
   * @param {string} url
   * @param {GetOptions} [options]
   * @returns {Promise<Got>}
   */
  const get = async (url, options = {}) => {
    const target = checkUrl(url, options.hosts ?? HOSTS);
    requests.push({ host: target.hostname, path: target.pathname, key: options.headers?.['x-api-key'] });
    const route = routes[target.pathname];
    const answer = typeof route === 'function' ? route(target) : route;
    if (!answer) throw new FetchError(`${target.hostname}: answered 404.`);
    if ((answer.status ?? 200) !== 200) throw new FetchError(`${target.hostname}: answered ${answer.status}.`);
    if (options.accept && answer.type !== options.accept) throw new FetchError(`${target.hostname}: the body is ${answer.type}.`);
    return { body: Buffer.from(answer.body), headers: { 'content-type': answer.type, ...answer.headers } };
  };
  return {
    routes,
    requests,
    get,
    /** @param {string} markdown */
    setPage(markdown) {
      routes['/docs/en/about-claude/pricing.md'] = { type: 'text/markdown', body: markdown };
    },
    /** @param {{ usage: object, cost: object }} reports */
    setBill({ usage, cost }) {
      routes['/v1/organizations/analytics/usage'] = { type: 'application/json', body: JSON.stringify(usage) };
      routes['/v1/organizations/analytics/cost'] = { type: 'application/json', body: JSON.stringify(cost) };
    },
  };
}

/** The page with one model's prices replaced, by its exact row text. */
export const pageWith = (/** @type {string} */ from, /** @type {string} */ to) => {
  if (!PAGE.includes(from)) throw new Error(`The page has no "${from}".`);
  return PAGE.replace(from, to);
};

/**
 * Synthetic usage and cost reports for one window: `tokens` of each category per model, billed at
 * `table`'s list price times `factor`. Amounts are cents with six decimals, as the API gives them.
 * @param {PriceTable} table
 * @param {Array<{ model: string, tokens: Record<string, number>, factor?: string, speed?: string, cents?: Record<string, string> }>} rows
 * @param {number} refreshed When the data is complete to, in milliseconds.
 */
export function billFor(table, rows, refreshed) {
  const TYPES = /** @type {const} */ ({
    input_tokens: 'uncached_input_tokens',
    output_tokens: 'output_tokens',
    cache_read_input_tokens: 'cache_read_input_tokens',
    cache_creation_input_tokens: 'cache_creation.ephemeral_5m_input_tokens',
    cache_creation_1h_input_tokens: 'cache_creation.ephemeral_1h_input_tokens',
  });
  const group = (/** @type {string} */ model, /** @type {string} */ speed) => ({
    model,
    service_tier: 'standard',
    context_window: '0-200k',
    inference_geo: 'global',
    speed,
  });
  const at = new Date(refreshed).toISOString();
  const usage = rows.map(({ model, tokens, speed = 'standard' }) => ({
    group: group(model, speed),
    usage: {
      uncached_input_tokens: tokens.input_tokens ?? 0,
      output_tokens: tokens.output_tokens ?? 0,
      cache_read_input_tokens: tokens.cache_read_input_tokens ?? 0,
      cache_creation: { ephemeral_5m_input_tokens: tokens.cache_creation_input_tokens ?? 0, ephemeral_1h_input_tokens: tokens.cache_creation_1h_input_tokens ?? 0 },
    },
  }));
  const cost = rows.flatMap(({ model, tokens, factor = '1', speed = 'standard', cents = {} }) =>
    Object.entries(tokens).map(([category, n]) => {
      const row = table.models[speed === 'fast' ? `${model} fast` : model];
      const [whole, fraction = ''] = factor.split('.');
      const f = { num: BigInt(whole + fraction), den: 10n ** BigInt(fraction.length) };
      // cents = n x price / per_tokens x factor, to six decimals.
      const micro = (BigInt(n) * row[category] * f.num * 1_000_000n) / (table.perTokens * f.den);
      const text = cents[category] ?? `${micro / 1_000_000n}.${(micro % 1_000_000n).toString().padStart(6, '0')}`;
      return {
        group: { ...group(model, speed), cost_type: 'tokens', token_type: TYPES[/** @type {keyof typeof TYPES} */ (category)] },
        cost: { currency: 'USD', amount: text, list_amount: text, requests: null },
      };
    }),
  );
  return {
    usage: { data: usage, has_more: false, next_page: null, data_refreshed_at: at },
    cost: { data: cost, has_more: false, next_page: null, data_refreshed_at: at },
  };
}

/**
 * A self-signed certificate for the two first-party hosts, made with openssl for this run only.
 * @returns {{ key: string, cert: string }}
 */
export function testCertificate() {
  const dir = mkdtempSync(join(tmpdir(), 'app-credits-tls-'));
  try {
    execFileSync('openssl', [
      'req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes', '-days', '1',
      '-subj', '/CN=app-credits test', '-addext', `subjectAltName=${HOSTS.map((h) => `DNS:${h}`).join(',')}`,
      '-keyout', join(dir, 'key.pem'), '-out', join(dir, 'cert.pem'),
    ], { stdio: 'ignore' });
    return { key: readFileSync(join(dir, 'key.pem'), 'utf8'), cert: readFileSync(join(dir, 'cert.pem'), 'utf8') };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * @typedef {object} OpenStore
 * @property {PriceStore} store
 * @property {() => Promise<PriceStore>} another A second store on the same data.
 * @property {() => Promise<void>} drop
 * @property {((text: string) => Promise<void>) | null} sql Raw SQL on PostgreSQL; null on memory.
 */

/** @type {Array<[name: string, open: () => Promise<OpenStore>]>} */
const stores = [
  [
    'memory',
    async () => {
      const store = memoryPriceStore();
      return { store, another: async () => store, drop: async () => undefined, sql: null };
    },
  ],
];
if (process.env.DATABASE_URL) {
  const url = process.env.DATABASE_URL;
  stores.push([
    'postgres',
    async () => {
      const schema = `app_credits_prices_${process.pid}_${Math.random().toString(36).slice(2, 8)}`;
      /** @type {PriceStore[]} */
      const opened = [];
      const another = async () => {
        const store = await postgresPriceStore({ url, schema });
        opened.push(store);
        return store;
      };
      const store = await another();
      /** @param {string} text Runs SQL in this test's schema, as an attacker with database access could. */
      const sql = async (text) => {
        const pg = /** @type {{ default: { Pool: new (c: object) => { query: (q: string) => Promise<unknown>, end: () => Promise<void> } } }} */ (
          await import(/** @type {string} */ ('pg'))
        );
        const pool = new pg.default.Pool({ connectionString: url, options: `-c search_path=${schema}` });
        try {
          await pool.query(text);
        } finally {
          await pool.end();
        }
      };
      const drop = async () => {
        for (const s of opened) await s.close();
        await sql(`drop schema if exists ${schema} cascade`);
      };
      return { store, another, drop, sql };
    },
  ]);
}

/**
 * One test per price store: memory, and PostgreSQL when DATABASE_URL is set.
 * @param {string} title
 * @param {(opened: Omit<OpenStore, 'drop'>) => Promise<void>} run
 */
export function eachPriceStore(title, run) {
  for (const [name, open] of stores) {
    test(`${title} (${name})`, async () => {
      const { drop, ...opened } = await open();
      try {
        await run(opened);
      } finally {
        await drop();
      }
    });
  }
}
