// @ts-check
// The running app: economy-lab's HTTP API for one preset, its worker, and the preset's receipt.

import { createServer } from 'node:http';
import { Readable } from 'node:stream';

import { createServer as createApi } from '@pwngh/economy-lab/server';

import { openEconomy } from './helpers.js';

/** @import { AddressInfo } from 'node:net' */
/** @import { EnvMap } from '@pwngh/economy-lab' */
/** @import { Preset, ReceiptRow } from './helpers.js' */

/**
 * A running app.
 * @typedef {object} RunningApp
 * @property {string} url Where it listens, such as `http://127.0.0.1:3000`.
 * @property {() => Promise<void>} close Stops the worker, the server and the economy.
 */

/**
 * Runs the preset's example on a fresh memory journal and reads it back as receipt rows.
 * @param {Preset} preset
 * @returns {Promise<ReceiptRow[]>}
 */
export async function receipt(preset) {
  const { economy } = await openEconomy(preset);
  try {
    return (await preset.example(economy)).rows;
  } finally {
    await economy.close();
  }
}

/**
 * Receipt rows as aligned terminal lines under a title.
 * @param {string} title
 * @param {readonly ReceiptRow[]} rows
 * @returns {string}
 */
export const formatReceipt = (title, rows) => {
  const width = Math.max(...rows.map(([label]) => label.length));
  return [title, '', ...rows.map(([label, value]) => `  ${label.padEnd(width)}  ${value}`)].join('\n');
};

/**
 * Serves a preset's API on 127.0.0.1 and runs its worker. Resolves once it is listening.
 * It listens on loopback only, because the API trusts the actor each request names.
 * @param {Preset} preset
 * @param {{ port: number, env?: EnvMap }} options `port` 0 takes any free port. `env` defaults to
 *   `process.env`.
 * @returns {Promise<RunningApp>}
 * @throws {NodeJS.ErrnoException} When the port can't be bound, such as `EADDRINUSE`.
 */
export async function serve(preset, { port, env = process.env }) {
  const host = '127.0.0.1';
  const { economy, worker, ports } = await openEconomy(preset, { env });
  // Development trusts the actor named in each request. There is no production sign-in here.
  const api = createApi({ economy, ports, authenticate: false });
  const server = createServer(async (req, res) => {
    try {
      const body = req.method === 'GET' || req.method === 'HEAD' ? undefined : Readable.toWeb(req);
      const response = await api(
        new Request(`http://${req.headers.host}${req.url}`, {
          method: req.method,
          // Node's header record. Each value is read as a string.
          headers: /** @type {Record<string, string>} */ (req.headers),
          body,
          duplex: 'half',
        }),
      );
      const bytes = Buffer.from(await response.arrayBuffer());
      res.writeHead(response.status, Object.fromEntries(response.headers));
      res.end(bytes);
    } catch (error) {
      console.error(error);
      if (!res.headersSent) res.writeHead(500);
      res.end();
    }
  });
  try {
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, host, () => resolve(undefined));
    });
  } catch (error) {
    await economy.close();
    throw error;
  }
  const stopWorker = worker?.start(5_000);
  return {
    url: `http://${host}:${/** @type {AddressInfo} */ (server.address()).port}`,
    async close() {
      stopWorker?.();
      await new Promise((resolve) => server.close(resolve));
      await economy.close();
    },
  };
}
