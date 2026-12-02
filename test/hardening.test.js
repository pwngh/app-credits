// @ts-check
// The live price reader under attack: HTTPS limits against a local server with a certificate made
// for this run, strict JSON, pricing pages that changed, a seeded fuzzer, and the decimal
// conversion checked against @pwngh/money's vectors.

import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:https';
import { createServer as createTcpServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';

import { parse as parseMoney, vectors } from '@pwngh/money';

import { PageError, pricesFromPage } from '../src/anthropic-page.js';
import { JsonError, parseJson } from '../src/json.js';
import { listModels, readBill } from '../src/live/anthropic.js';
import { FetchError, get } from '../src/live/fetch.js';
import { livePrices } from '../src/live/index.js';
import { memoryPriceStore } from '../src/live/store.js';
import { ANTHROPIC_PRICES, PriceError, decimal, priceTable, rateTable, toDecimal, units } from '../src/prices.js';
import { KEYS, MODELS, NAMES, PAGE, fakeAnthropic, testCertificate } from './fakes.js';
import { testClock } from './stores.js';

/** @import { AddressInfo } from 'node:net' */
/** @import { GetOptions } from '../src/live/fetch.js' */

const { key, cert } = testCertificate();
const SIX_MB = 6 * 1024 * 1024;
/** @type {Array<{ path: string, headers: Record<string, unknown> }>} */
const seen = [];

/** A fake first-party server. Each path answers one way. */
const server = createServer({ key, cert }, (req, res) => {
  seen.push({ path: String(req.url), headers: req.headers });
  const path = new URL(String(req.url), 'https://x').pathname;
  if (path === '/docs/en/about-claude/pricing.md') return res.writeHead(200, { 'content-type': 'text/markdown; charset=utf-8', etag: '"v1"' }).end(PAGE);
  if (path === '/v1/models') return res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(MODELS));
  if (path === '/ok') return res.writeHead(200, { 'content-type': 'text/markdown' }).end('hello');
  if (path === '/big') {
    // Six megabytes, sent as fast as the reader takes them, with no length up front.
    res.writeHead(200, { 'content-type': 'text/markdown' });
    res.on('error', () => undefined);
    const chunk = Buffer.alloc(64 * 1024, 'a');
    let sent = 0;
    const pump = () => {
      while (sent < SIX_MB) {
        sent += chunk.length;
        if (!res.write(chunk)) return;
      }
      res.end();
    };
    res.on('drain', pump);
    pump();
    return undefined;
  }
  if (path === '/declared') return res.writeHead(200, { 'content-type': 'text/markdown', 'content-length': String(SIX_MB) }).end();
  if (path === '/slow') return res.writeHead(200, { 'content-type': 'text/markdown' }).write('a');
  if (path === '/redirect') return res.writeHead(301, { location: 'https://evil.example/' }).end();
  if (path === '/gzip') return res.writeHead(200, { 'content-type': 'text/markdown', 'content-encoding': 'gzip' }).end('x');
  if (path === '/html') return res.writeHead(200, { 'content-type': 'text/html' }).end('<p>');
  return res.writeHead(404).end();
});
/** A server that accepts connections and never answers, not even the TLS handshake. */
const silent = createTcpServer(() => undefined);
let port = 0;
let silentPort = 0;

before(async () => {
  await new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(undefined)));
  await new Promise((resolve) => silent.listen(0, '127.0.0.1', () => resolve(undefined)));
  port = /** @type {AddressInfo} */ (server.address()).port;
  silentPort = /** @type {AddressInfo} */ (silent.address()).port;
});
after(() => {
  server.closeAllConnections();
  server.close();
  silent.close();
});

/** @type {import('node:net').LookupFunction} */
const loopback = (_host, options, callback) =>
  options.all ? /** @type {Function} */ (callback)(null, [{ address: '127.0.0.1', family: 4 }]) : callback(null, '127.0.0.1', 4);

/**
 * `get` aimed at the local server: the first-party host names resolve to it, and its certificate
 * is trusted. Everything else is the real reader.
 * @param {string} url
 * @param {GetOptions} [options]
 */
const local = (url, options = {}) => get(url, { lookup: loopback, port, ca: cert, ...options });

/**
 * Asserts the read is refused with a message matching `pattern`.
 * @param {Promise<unknown>} read
 * @param {RegExp} pattern
 */
const refused = (read, pattern) => assert.rejects(read, (e) => e instanceof FetchError && pattern.test(e.message));

test('HTTPS reads refuse redirects, big, slow, compressed and mistyped bodies, and bad TLS', async () => {
  const ok = await local('https://platform.claude.com/ok', { accept: 'text/markdown' });
  assert.equal(ok.body.toString(), 'hello');
  assert.equal(seen.at(-1)?.headers['accept-encoding'], 'identity');
  await refused(local('https://platform.claude.com/big', { accept: 'text/markdown' }), /over 5242880 bytes/);
  await refused(local('https://platform.claude.com/declared', { accept: 'text/markdown' }), /over 5242880 bytes/);
  await refused(local('https://platform.claude.com/slow', { accept: 'text/markdown', totalMs: 300 }), /no complete answer within 300 ms/);
  await refused(local('https://platform.claude.com/ok', { port: silentPort, connectMs: 300 }), /no connection within 300 ms/);
  await refused(local('https://platform.claude.com/redirect'), /redirects are refused \(301\)/);
  await refused(local('https://platform.claude.com/gzip', { accept: 'text/markdown' }), /compressed \(gzip\)/);
  await refused(local('https://platform.claude.com/html', { accept: 'text/markdown' }), /text\/html, not text\/markdown/);
  // The certificate is not trusted without the test's own copy of it: TLS is always verified.
  await refused(get('https://platform.claude.com/ok', { lookup: loopback, port }), /SELF_SIGNED/);
});

test('only HTTPS to the two first-party hosts, never to a private address', async () => {
  await refused(local('http://platform.claude.com/ok'), /not HTTPS/);
  await refused(local('https://evil.example/ok'), /not an allowed host/);
  await refused(local('https://user:pw@platform.claude.com/ok'), /credentials/);
  await refused(get('https://127.0.0.1/ok', { hosts: ['127.0.0.1'] }), /is a private address/);
  await refused(get('https://[::1]/ok', { hosts: ['[::1]'] }), /is a private address/);
  // A name that resolves to a private address is refused before any connection.
  await refused(get(`https://localhost:${port}/ok`, { hosts: ['localhost'], ca: cert }), /resolves to a private address/);
  // A custom page URL must be HTTPS.
  await assert.rejects(
    () => livePrices({ store: memoryPriceStore(), seed: priceTable(ANTHROPIC_PRICES), rates: rateTable({ version: 'r', credit_usd: '0.01' }), clock: { now: Date.now }, emit: () => undefined, settings: { page: 'http://mirror.example/pricing.md' } }),
    /not HTTPS/,
  );
});

test('a refresh over real TLS reads the page and the Models API, and sends the key only to the API', async () => {
  seen.length = 0;
  /** @type {Array<[string, unknown]>} */
  const events = [];
  const prices = await livePrices({
    store: memoryPriceStore(),
    seed: priceTable(ANTHROPIC_PRICES),
    rates: rateTable({ version: 'r', credit_usd: '0.01', multiplier: '1' }),
    clock: testClock(Date.UTC(2026, 11, 3)),
    emit: (name, detail) => events.push([name, detail]),
    get: local,
    env: KEYS,
  });
  assert.deepEqual(await prices.refresh(), { status: 'unchanged' });
  assert.deepEqual(events, []);
  assert.deepEqual(
    seen.map((r) => [new URL(r.path, 'https://x').pathname, r.headers['x-api-key'] ?? null]),
    [
      ['/docs/en/about-claude/pricing.md', null],
      ['/v1/models', KEYS.ANTHROPIC_API_KEY],
    ],
  );
  assert.equal((await prices.status()).checkedAt, '2026-12-03T00:00:00.000Z');
});

test('JSON from outside is read strictly: no floats, no prototype keys, no deep nesting', () => {
  const value = /** @type {Record<string, unknown>} */ (parseJson('{"a": 1.10, "b": 1e2, "c": 12345678901234567890, "d": 3, "e": [-0.5]}'));
  assert.equal(Object.getPrototypeOf(value), null);
  assert.deepEqual({ ...value }, { a: '1.10', b: '1e2', c: '12345678901234567890', d: 3, e: ['-0.5'] });
  for (const name of ['__proto__', 'constructor', 'prototype']) {
    assert.throws(() => parseJson(`{"x": {"${name}": {"polluted": true}}}`), new RegExp(`the key ${name}`));
  }
  assert.equal(/** @type {Record<string, unknown>} */ ({}).polluted, undefined);
  assert.throws(() => parseJson(`${'['.repeat(33)}${']'.repeat(33)}`), /deeper than 32/);
  assert.doesNotThrow(() => parseJson(`${'['.repeat(32)}${']'.repeat(32)}`));
  assert.doesNotThrow(() => parseJson('"[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[["'));
  assert.throws(() => parseJson('[1,2,3,4]', { maxValues: 4 }), /more than 4 values/);
  // A parse error does not quote the text, which could hold a key a server echoed.
  assert.throws(() => parseJson(`{"x": ${KEYS.ANTHROPIC_API_KEY}}`), (e) => e instanceof JsonError && e.message === 'Not JSON.');
});

test('unit mistakes and exponent notation are refused in price files and in the bill', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'app-credits-pin-'));
  try {
    const file = join(dir, 'prices.json');
    for (const price of ['3e2', '300.0', '3.5']) {
      writeFileSync(file, `{"version":"v","currency":"USD","per_tokens":1000000,"models":{"m":{"input_tokens":${price}}}}`);
      assert.throws(() => priceTable(file), (e) => e instanceof PriceError && e.code === 'INVALID_TABLE', price);
    }
    writeFileSync(file, '{"version":"v","currency":"USD","per_tokens":1000000,"models":{"m":{"input_tokens":300}}}');
    assert.equal(priceTable(file).models.m.input_tokens, 300n);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  const fake = fakeAnthropic();
  const report = (/** @type {object} */ cost) => ({ data: [{ group: { model: 'claude-opus-5-5', service_tier: 'standard', context_window: '0-200k', inference_geo: 'global', speed: 'standard', cost_type: 'tokens', token_type: 'output_tokens' }, ...cost }], has_more: false, data_refreshed_at: '2026-12-10T00:00:00Z' });
  for (const amount of ['6.4e2', '-1', 640]) {
    fake.setBill({ usage: { data: [], has_more: false, data_refreshed_at: '2026-12-10T00:00:00Z' }, cost: report({ cost: { currency: 'USD', amount } }) });
    await assert.rejects(() => readBill(fake.get, KEYS.ANTHROPIC_ADMIN_KEY, { from: 0, to: 1 }), /cost.amount must be a decimal string/, String(amount));
  }
  fake.setBill({ usage: { data: [{ group: report({}).data[0].group, usage: { uncached_input_tokens: 1.5 } }], has_more: false, data_refreshed_at: '2026-12-10T00:00:00Z' }, cost: report({ cost: { currency: 'USD', amount: '1' } }) });
  await assert.rejects(() => readBill(fake.get, KEYS.ANTHROPIC_ADMIN_KEY, { from: 0, to: 1 }), /token count/);
});

test('the Models API join is exact: one ID per name, dated IDs priced as their model', async () => {
  const fake = fakeAnthropic({ models: { data: [...MODELS.data, { id: 'claude-haiku-4-5-20251001', display_name: 'Claude Haiku 4.5' }], has_more: false } });
  const { names, ids } = await listModels(fake.get, KEYS.ANTHROPIC_API_KEY);
  assert.equal(names.get('Claude Haiku 4.5'), 'claude-haiku-4-5');
  assert.ok(ids.has('claude-opus-5-5'));
  const twins = fakeAnthropic({ models: { data: [...MODELS.data, { id: 'claude-opus-5-6', display_name: 'Claude Opus 5.5' }], has_more: false } });
  await assert.rejects(() => listModels(twins.get, KEYS.ANTHROPIC_API_KEY), /two models are named Claude Opus 5.5/);
  const polluted = fakeAnthropic();
  polluted.routes['/v1/models'] = { type: 'application/json', body: '{"data":[{"id":"claude-x","display_name":"X","__proto__":{"y":1}}],"has_more":false}' };
  await assert.rejects(() => listModels(polluted.get, KEYS.ANTHROPIC_API_KEY), /the key __proto__/);
  // A page model the Models API doesn't list is left out, not guessed at.
  const table = /** @type {{ models: Record<string, unknown> }} */ (pricesFromPage(PAGE, { read: 'x', sha256: 'x', names: new Map([...NAMES].filter(([name]) => name !== 'Claude Opus 4.8')) }));
  assert.ok(!('claude-opus-4-8' in table.models) && 'claude-opus-5-5' in table.models);
});

/**
 * A seeded generator: the same seed gives the same run every time.
 * @param {number} seed
 * @returns {() => number} Uniform in [0, 1).
 */
function random(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

test('the page parser, fuzzed: it returns a valid table or refuses the page, never anything else', () => {
  const next = random(20261202);
  const lines = PAGE.split('\n');
  const tables = lines.flatMap((line, i) => (line.startsWith('|') || line.startsWith('#') ? [i] : []));
  const noise = ['|', '$', '.', 'e', '-', ' ', '0', '9', '1', '/', 'x', ' ', ''];
  let accepted = 0;
  for (let run = 0; run < 600; run += 1) {
    const page = [...lines];
    for (let n = 1 + Math.floor(next() * 3); n > 0; n -= 1) {
      const at = tables[Math.floor(next() * tables.length)];
      const line = page[at];
      const kind = Math.floor(next() * 4);
      if (kind === 0) page.splice(at, 1);
      else if (kind === 1) page.splice(at, 0, line);
      else {
        const i = Math.floor(next() * line.length);
        const ch = kind === 2 ? String(Math.floor(next() * 10)) : noise[Math.floor(next() * noise.length)];
        page[at] = line.slice(0, i) + ch + line.slice(i + 1);
      }
    }
    try {
      const table = priceTable(pricesFromPage(page.join('\n'), { read: 'fuzz', sha256: 'x', names: NAMES }));
      for (const row of Object.values(table.models)) for (const price of Object.values(row)) assert.ok(price >= 0n);
      accepted += 1;
    } catch (error) {
      const refusedPage = error instanceof PageError || (error instanceof PriceError && error.code === 'INVALID_TABLE');
      assert.ok(refusedPage, `run ${run}: ${/** @type {Error} */ (error).stack}`);
    }
  }
  // Many mutations leave the tables intact, so some pages still parse.
  assert.ok(accepted > 0 && accepted < 600, String(accepted));
});

test('the JSON reader, fuzzed: it returns a value or refuses the text, never anything else', () => {
  const next = random(42);
  const text = JSON.stringify(MODELS);
  const noise = ['{', '}', '[', ']', '"', ',', ':', '1', 'e', '.', '-', '\\', '_', 'p'];
  for (let run = 0; run < 2000; run += 1) {
    let mutated = text;
    for (let n = 1 + Math.floor(next() * 4); n > 0; n -= 1) {
      const i = Math.floor(next() * mutated.length);
      mutated = mutated.slice(0, i) + noise[Math.floor(next() * noise.length)] + mutated.slice(i + (next() < 0.5 ? 1 : 0));
    }
    try {
      parseJson(mutated);
    } catch (error) {
      assert.ok(error instanceof JsonError, `run ${run}: ${/** @type {Error} */ (error).stack}`);
    }
  }
});

test('the decimal conversion agrees with @pwngh/money on its vectors and on seeded decimals', () => {
  /**
   * Ours: the decimal times 10^exp, or null when that is not a whole number.
   * @param {string} text
   * @param {number} exp
   */
  const ours = (text, exp) => {
    try {
      return units(text, 10n ** BigInt(exp), 'x');
    } catch {
      return null;
    }
  };
  // money refuses more fraction digits than the exponent even when they are zeros; ours reads the value.
  const theirs = (/** @type {string} */ text, /** @type {number} */ exp) => parseMoney(text.includes('.') ? text.replace(/\.?0+$/, '') : text, exp);
  let checked = 0;
  for (const vector of vectors) {
    if (vector[0] !== 'parse' || !/^\d{1,15}(\.\d{1,15})?$/.test(vector[1])) continue;
    const [, text, exp, out] = vector;
    assert.equal(ours(text, exp), theirs(text, exp), `${text} at ${exp}`);
    if (out !== null) assert.equal(ours(text, exp), BigInt(out));
    checked += 1;
  }
  assert.ok(checked >= 8, String(checked));
  const next = random(7);
  const digits = (/** @type {number} */ n) => Array.from({ length: n }, () => Math.floor(next() * 10)).join('');
  for (let run = 0; run < 3000; run += 1) {
    const text = `${digits(1 + Math.floor(next() * 12))}${next() < 0.7 ? `.${digits(1 + Math.floor(next() * 8))}` : ''}`;
    const exp = Math.floor(next() * 7);
    assert.equal(ours(text, exp), theirs(text, exp), `${text} at ${exp}`);
    // And back: a ratio that ends prints as the same exact decimal.
    const value = decimal(text, 'x');
    assert.deepEqual(decimal(toDecimal(value), 'y').num * value.den, value.num * decimal(toDecimal(value), 'y').den);
  }
  // Exponents, signs and grouping never pass.
  for (const text of ['1e2', '-1', '+1', '1,000', '.5', '5.', '0x10', 'Infinity', 'NaN', '']) assert.equal(ours(text, 2), null, text);
});
