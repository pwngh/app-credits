// @ts-check
// The one way App Credits reads the network: an HTTPS GET to a fixed list of hosts, with no
// redirects, no proxy, no compression, short timeouts and a byte cap enforced while streaming.

import { lookup as dnsLookup } from 'node:dns';
import { request } from 'node:https';
import { BlockList, isIP } from 'node:net';

/** The only hosts App Credits reads prices from. */
export const HOSTS = Object.freeze(['platform.claude.com', 'api.anthropic.com']);

/** Limits on every read: 5 seconds to connect, 15 seconds in total and 5 MB of body. */
export const LIMITS = Object.freeze({ connectMs: 5_000, totalMs: 15_000, maxBytes: 5 * 1024 * 1024 });

/**
 * What `get` takes. Only `hosts`, `headers` and `accept` are set outside tests.
 * @typedef {object} GetOptions
 * @property {readonly string[]} [hosts] Hosts the URL may name. Default: `HOSTS`.
 * @property {Record<string, string>} [headers]
 * @property {string} [accept] The one media type the response may have, such as `application/json`.
 * @property {number} [connectMs]
 * @property {number} [totalMs]
 * @property {number} [maxBytes]
 * @property {Lookup} [lookup] Resolves the host. Default: DNS, refusing private addresses.
 * @property {string} [ca] Extra trusted certificate, for tests.
 * @property {number} [port] Port to connect to instead of the URL's, for tests.
 */

/**
 * Resolves a host name, as `dns.lookup` does.
 * @typedef {(hostname: string, options: { all?: boolean }, callback: (error: Error | null, address: string | Array<{ address: string, family: number }>, family?: number) => void) => void} Lookup
 */

/**
 * A response body and its headers.
 * @typedef {object} Got
 * @property {Uint8Array} body
 * @property {Record<string, string | string[] | undefined>} headers Names in lower case.
 */

/** A refused or failed read. Its message never holds request headers. */
export class FetchError extends Error {
  /** @param {string} message */
  constructor(message) {
    super(message);
    this.name = 'FetchError';
  }
}

/** Addresses no first-party host resolves to: private, loopback, link-local and reserved. */
const PRIVATE = new BlockList();
for (const [net, prefix] of /** @type {const} */ ([
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['224.0.0.0', 3],
])) {
  PRIVATE.addSubnet(net, prefix, 'ipv4');
}
for (const [net, prefix] of /** @type {const} */ ([
  ['::', 127],
  ['::ffff:0:0', 96],
  ['64:ff9b::', 96],
  ['fc00::', 7],
  ['fe80::', 10],
  ['ff00::', 8],
])) {
  PRIVATE.addSubnet(net, prefix, 'ipv6');
}

/**
 * Whether an address is private, loopback, link-local or reserved.
 * @param {string} address
 * @returns {boolean}
 */
export const isPrivate = (address) => PRIVATE.check(address, isIP(address) === 6 ? 'ipv6' : 'ipv4');

/**
 * DNS lookup that refuses a name when any of its addresses is private, so the connection can only
 * go to an address that was checked.
 * @type {Lookup}
 */
export const publicLookup = (hostname, options, callback) => {
  dnsLookup(hostname, { all: true, verbatim: true }, (error, addresses) => {
    if (error) return callback(error, '', 4);
    const refused = addresses.length === 0 || addresses.some(({ address }) => isPrivate(address));
    if (refused) return callback(new FetchError(`${hostname} resolves to a private address.`), '', 4);
    if (options.all) return callback(null, addresses);
    return callback(null, addresses[0].address, addresses[0].family);
  });
};

/**
 * Checks that a URL is HTTPS to one of `hosts`, with no credentials and no private address.
 * @param {string} url
 * @param {readonly string[]} hosts
 * @returns {URL}
 */
export function checkUrl(url, hosts) {
  /** @type {URL} */
  let target;
  try {
    target = new URL(url);
  } catch {
    throw new FetchError(`${url} is not a URL.`);
  }
  if (target.protocol !== 'https:') throw new FetchError(`${target.host} is not HTTPS.`);
  if (target.username || target.password) throw new FetchError(`${target.host} has credentials in the URL.`);
  if (!hosts.includes(target.hostname)) throw new FetchError(`${target.hostname} is not an allowed host.`);
  if (isIP(target.hostname.replace(/^\[|\]$/g, '')) && isPrivate(target.hostname.replace(/^\[|\]$/g, ''))) {
    throw new FetchError(`${target.hostname} is a private address.`);
  }
  return target;
}

/**
 * Reads one URL. Refuses another scheme or host, any status but 200 (a redirect included), a
 * compressed body, another media type and a body over the cap, and gives up after the timeouts.
 * TLS certificates are always verified.
 * @param {string} url
 * @param {GetOptions} [options]
 * @returns {Promise<Got>}
 */
export function get(url, options = {}) {
  const { hosts = HOSTS, headers = {}, accept, lookup = publicLookup, ca, port } = options;
  const { connectMs = LIMITS.connectMs, totalMs = LIMITS.totalMs, maxBytes = LIMITS.maxBytes } = options;
  return new Promise((resolve, reject) => {
    // A refused URL rejects, like any other refused read.
    const target = checkUrl(url, hosts);
    const host = target.hostname;
    /** @param {string} message */
    const fail = (message) => {
      done();
      req.destroy();
      reject(new FetchError(`${host}: ${message}`));
    };
    const req = request({
      hostname: host,
      port: port ?? (target.port || 443),
      path: `${target.pathname}${target.search}`,
      method: 'GET',
      headers: { ...headers, ...(accept && { accept }), 'accept-encoding': 'identity', 'user-agent': 'app-credits' },
      agent: false,
      lookup: /** @type {import('node:net').LookupFunction} */ (/** @type {unknown} */ (lookup)),
      servername: host,
      rejectUnauthorized: true,
      minVersion: 'TLSv1.2',
      ...(ca && { ca }),
    });
    /** @type {NodeJS.Timeout[]} */
    const timers = [];
    const done = () => timers.forEach(clearTimeout);
    const connect = setTimeout(() => fail(`no connection within ${connectMs} ms.`), connectMs);
    timers.push(connect, setTimeout(() => fail(`no complete answer within ${totalMs} ms.`), totalMs));
    req.on('socket', (socket) => socket.once('secureConnect', () => clearTimeout(connect)));
    req.on('error', (error) => {
      done();
      reject(error instanceof FetchError ? error : new FetchError(`${host}: ${/** @type {NodeJS.ErrnoException} */ (error).code ?? error.message}`));
    });
    req.on('response', (res) => {
      const status = res.statusCode ?? 0;
      if (status !== 200) return fail(status >= 300 && status < 400 ? `redirects are refused (${status}).` : `answered ${status}.`);
      const encoding = res.headers['content-encoding'];
      if (encoding !== undefined && encoding !== 'identity') return fail(`the body is compressed (${encoding}).`);
      const type = (res.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase();
      if (accept && type !== accept) return fail(`the body is ${type || 'untyped'}, not ${accept}.`);
      if (Number(res.headers['content-length'] ?? 0) > maxBytes) return fail(`the body is over ${maxBytes} bytes.`);
      /** @type {Buffer[]} */
      const chunks = [];
      let size = 0;
      res.on('data', (/** @type {Buffer} */ chunk) => {
        size += chunk.length;
        if (size > maxBytes) return fail(`the body is over ${maxBytes} bytes.`);
        chunks.push(chunk);
      });
      res.on('end', () => {
        done();
        if (size <= maxBytes) resolve({ body: Buffer.concat(chunks), headers: res.headers });
      });
      res.on('error', (error) => {
        done();
        reject(new FetchError(`${host}: ${error.message}`));
      });
    });
    req.end();
  });
}
