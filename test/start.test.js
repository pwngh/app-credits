// @ts-check
// npm start as a developer meets it, in a scratch copy of the checkout that shares node_modules.

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { cpSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const dir = mkdtempSync(join(tmpdir(), 'app-credits-start-'));
for (const path of ['start.mjs', 'src', 'package.json', 'package-lock.json']) {
  cpSync(join(ROOT, path), join(dir, path), { recursive: true, preserveTimestamps: true });
}
symlinkSync(join(ROOT, 'node_modules'), join(dir, 'node_modules'));
after(() => rmSync(dir, { recursive: true, force: true }));

/**
 * What one `npm start` run printed and how it ended.
 * @typedef {object} Run
 * @property {number | null} code The exit code; null when a signal stopped it.
 * @property {string} output stdout and stderr together.
 */

/**
 * Runs npm start until it prints `until`, then sends Ctrl-C. It also stops when npm start exits,
 * and it never runs in a terminal.
 * @param {readonly string[]} args
 * @param {{ env?: Record<string, string>, until?: string }} [options]
 * @returns {Promise<Run>}
 */
function start(args, { env = {}, until } = {}) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ['start.mjs', ...args], {
      cwd: dir,
      // These tests use the memory journal, because they test startup, not storage.
      env: { ...process.env, DATABASE_URL: '', NODE_ENV: '', ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let output = '';
    const timer = setTimeout(() => child.kill('SIGKILL'), 30_000);
    /** @param {Buffer} chunk */
    const read = (chunk) => {
      output += chunk;
      if (until && output.includes(until)) child.kill('SIGINT');
    };
    child.stdout.on('data', read);
    child.stderr.on('data', read);
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, output });
    });
  });
}

test('with no config and no terminal, it fails in one line naming the flag', async () => {
  const { code, output } = await start([]);
  assert.equal(code, 1);
  assert.equal(output.trim().split('\n').length, 1);
  assert.match(output, /--preset <name>/);
});

test('production with no config refuses to start', async () => {
  const { code, output } = await start(['--preset', 'game'], { env: { NODE_ENV: 'production' } });
  assert.equal(code, 1);
  assert.match(output, /Refusing to start/);
});

test('an occupied port moves to a free one, and a second run asks nothing', async () => {
  const blocker = createServer().listen(0, '127.0.0.1');
  await new Promise((resolve) => blocker.once('listening', resolve));
  const busy = /** @type {import('node:net').AddressInfo} */ (blocker.address()).port;
  try {
    const first = await start(['--preset', 'marketplace', '--port', String(busy)], { until: 'App running' });
    const moved = first.output.match(new RegExp(`Port ${busy} is in use, so the app took (\\d+)`));
    assert.ok(moved && Number(moved[1]) !== busy, first.output);
    assert.match(first.output, /Buyer has left\s+700 credits/);
    assert.match(first.output, /App running at http:\/\/127\.0\.0\.1:\d+/);
  } finally {
    blocker.close();
  }
  writeFileSync(join(dir, 'app-credits.config.json'), '{ "preset": "tipping" }\n');
  const second = await start(['--port', '0'], { until: 'App running' });
  assert.doesNotMatch(second.output, /Which preset/);
  assert.match(second.output, /Tipping receipt[\s\S]*App running at/);
});
