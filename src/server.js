// The running app: economy-lab's HTTP API for one preset, its worker, and the preset's receipt.

import { createServer } from 'node:http';
import { Readable } from 'node:stream';

import { createServer as createApi } from '@pwngh/economy-lab/server';

import { manualClock, openEconomy } from './helpers.js';

/** The preset's example run on a fresh memory journal, read back as receipt rows. */
export async function receipt(preset) {
  const clock = manualClock();
  const { economy, worker } = await openEconomy(preset, { clock });
  try {
    return (await preset.example(economy, { worker, clock })).rows;
  } finally {
    await economy.close();
  }
}

/** Receipt rows as aligned terminal lines. */
export const formatReceipt = (title, rows) => {
  const width = Math.max(...rows.map(([label]) => label.length));
  return [title, '', ...rows.map(([label, value]) => `  ${label.padEnd(width)}  ${value}`)].join('\n');
};

/** Serves a preset's API on 127.0.0.1 and runs its worker. Resolves once it is listening. */
// Loopback only: the API trusts the actor each request names.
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
          headers: req.headers,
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
      server.listen(port, host, resolve);
    });
  } catch (error) {
    await economy.close();
    throw error;
  }
  const stopWorker = worker?.start(5_000);
  return {
    url: `http://${host}:${server.address().port}`,
    async close() {
      stopWorker?.();
      await new Promise((resolve) => server.close(resolve));
      await economy.close();
    },
  };
}
