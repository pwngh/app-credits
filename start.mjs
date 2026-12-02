// @ts-check
// npm start installs, asks one question, writes the config, starts the app and prints a receipt.
// It uses only Node's standard library until the install has finished.

import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { stdin, stdout } from 'node:process';
import { createInterface } from 'node:readline/promises';
import { fileURLToPath } from 'node:url';

/** @import { Preset } from './src/helpers.js' */
/** @import { RunningApp } from './src/server.js' */

/**
 * `app-credits.config.json`.
 * @typedef {object} AppCreditsConfig
 * @property {string} preset The preset `npm start` runs.
 */

/**
 * The command-line flags.
 * @typedef {object} Flags
 * @property {string} [preset] Skips the question.
 * @property {string} [port] The first port to try.
 */

process.chdir(fileURLToPath(new URL('.', import.meta.url)));

const CONFIG = 'app-credits.config.json';
const production = process.env.NODE_ENV === 'production';

/**
 * Prints one line to stderr and exits with code 1.
 * @param {string} line
 * @returns {never}
 */
function fail(line) {
  console.error(line);
  process.exit(1);
}

/**
 * Reads `--preset` and `--port`, as `--name value` or `--name=value`. Exits on anything else.
 * @param {readonly string[]} argv
 * @returns {Flags}
 */
function flags(argv) {
  /** @type {Flags} */
  const out = {};
  for (let i = 0; i < argv.length; i += 1) {
    const [name, inline] = /** @type {[string, string | undefined]} */ (argv[i].split('=', 2));
    if (name !== '--preset' && name !== '--port') fail(`Unknown option ${argv[i]}. Use --preset <name> or --port <n>.`);
    out[name === '--preset' ? 'preset' : 'port'] = inline ?? argv[++i];
  }
  return out;
}

/**
 * Whether the locked dependencies are installed. npm writes node_modules/.package-lock.json only
 * when an install finishes.
 * @returns {boolean}
 */
function installed() {
  const hidden = 'node_modules/.package-lock.json';
  return existsSync(hidden) && statSync(hidden).mtimeMs >= statSync('package-lock.json').mtimeMs;
}

/** @returns {AppCreditsConfig | null} The saved config, or null when there is none. */
const readConfig = () => (existsSync(CONFIG) ? JSON.parse(readFileSync(CONFIG, 'utf8')) : null);

/**
 * Asks which preset to run, until the answer names one.
 * @param {Readonly<Record<string, { label: string }>>} presets
 * @returns {Promise<string>} The chosen preset's name.
 */
async function ask(presets) {
  const names = Object.keys(presets);
  console.log('Which preset?\n');
  names.forEach((name, i) => console.log(`  ${i + 1}. ${presets[name].label}`));
  const rl = createInterface({ input: stdin, output: stdout });
  try {
    for (;;) {
      const answer = (await rl.question(`\nChoose 1-${names.length} [1]: `)).trim() || '1';
      const name = names[Number(answer) - 1] ?? (Object.hasOwn(presets, answer) ? answer : undefined);
      if (name) return name;
    }
  } finally {
    rl.close();
  }
}

const options = flags(process.argv.slice(2));
let config = readConfig();
const noAnswer = `No ${CONFIG}. Run npm start in a terminal, or pass --preset <name>.`;

if (production) {
  if (config === null) fail(`Refusing to start because NODE_ENV is production and there is no ${CONFIG}.`);
  if (!installed()) fail('Refusing to start because the dependencies are not installed. Production does not install them.');
} else if (!options.preset && config === null && !stdin.isTTY) {
  fail(noAnswer);
} else if (!installed()) {
  console.log('Installing dependencies with npm ci');
  const npm = spawnSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['ci', '--no-audit', '--no-fund'], {
    stdio: 'inherit',
  });
  if (npm.status !== 0) fail('Install stopped. Run npm start again to finish it.');
}

const { presets: offered } = await import('./src/index.js');
/** @type {Readonly<Record<string, Preset>>} */
const presets = offered;
const { formatReceipt, receipt, serve } = await import('./src/server.js');

const name = options.preset ?? config?.preset ?? (stdin.isTTY && !production ? await ask(presets) : null);
if (name === null) fail(noAnswer);
const preset = Object.hasOwn(presets, name) ? presets[name] : null;
if (!preset) fail(`Unknown preset ${name}. Choose one of: ${Object.keys(presets).join(', ')}.`);
if (config?.preset !== name) {
  config = { preset: name };
  writeFileSync(CONFIG, `${JSON.stringify(config, null, 2)}\n`);
  console.log(`Saved ${CONFIG}`);
}

const wanted = Number(options.port ?? process.env.PORT ?? 3000);
/** @type {RunningApp | undefined} */
let app;
for (let port = wanted; !app; port += 1) {
  try {
    app = await serve(preset, { port });
    if (port !== wanted) console.log(`Port ${wanted} is in use, so the app took ${port}.`);
  } catch (error) {
    if (/** @type {NodeJS.ErrnoException} */ (error).code !== 'EADDRINUSE' || port >= wanted + 20) throw error;
  }
}
// The loop above ends only once `serve` returned an app.
const running = /** @type {RunningApp} */ (app);

if (!production) console.log(`\n${formatReceipt(`${preset.label.split(':')[0]} receipt`, await receipt(preset))}\n`);
console.log(`App running at ${running.url}`);

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, async () => {
    await running.close();
    process.exit(0);
  });
}
