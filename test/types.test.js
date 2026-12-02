// @ts-check
// This test installs the packed tarball in a TypeScript project and checks that the compiler
// rejects wrong calls under `strict`.

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';

import ts from 'typescript';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const dir = mkdtempSync(join(tmpdir(), 'app-credits-types-'));
after(() => rmSync(dir, { recursive: true, force: true }));

const CONSUMER = `import { AppCreditsError, PriceError, appCredits, openEconomy, presets, priceTable, rateTable } from '@pwngh/app-credits';
import type { AppCredits, Balance, ErrorCode, PriceEvent, PriceTable, Preset, Pricing, PricesOptions, Quote, Rates, Receipt, ReceiptRow } from '@pwngh/app-credits';

declare const databaseUrl: string | undefined;
const credits: AppCredits = await appCredits({ preset: 'ai' });
const added: Receipt = await credits.add('u1', 100, { key: 'evt_1', reason: 'purchase' });
const spent: Receipt = await credits.spend('u1', 4.25, { key: 'job_1', item: 'summary' });
const refunded: Receipt = await credits.refund('job_1', { key: 'r_1' });
const again: Receipt = await credits.refund('job_1', 4.25, { key: 'r_1', reason: 'bad answer' });
const balance: Balance = await credits.balance('u1');
const available: number = balance.available + balance.held + balance.pending;
const history: Receipt[] = await credits.history('u1', { limit: 10 });
const member: string | null = spent.member;
try {
  await credits.spend('u1', 1_000, { key: 'job_2', item: 'summary' });
} catch (error) {
  if (error instanceof AppCreditsError) {
    const code: ErrorCode = error.code;
    console.log(code, error.detail.balance, error.detail.needed);
  }
}
const quote: Quote = credits.quote('claude-opus-5-5', { input_tokens: 1000, output_tokens: 500 });
const usd: string = quote.providerUsd;
const call: Receipt = await credits.charge('u1', 'claude-opus-5-5', { input_tokens: 1000 }, { key: 'call_1' });
const pricedBy: string | undefined = call.call?.prices.sha256;
const margin = await credits.margin({ from: 0, to: new Date() });
const marginUsd: string = margin.marginUsd;
const table: PriceTable = priceTable({ version: 'v', currency: 'USD', per_tokens: 1000000, models: {} });
const rates: Rates = rateTable({ version: 'r', credit_usd: '0.01', multiplier: '1.5' });
const priced = await appCredits({ prices: { pin: table }, rates: { version: 'r', credit_usd: '0.01' } });
const live: PricesOptions = { discount: '0.8', unconfirmed: 'refuse', expired: 'refuse', vetoMs: 60_000, worker: false };
const held: Pricing = credits.prices.current();
const atHold: Quote = credits.quote('claude-opus-5-5', { input_tokens: 1 }, { pricing: held });
const later: Pricing = await credits.prices.at({ prices: atHold.prices.sha256 });
await credits.charge('u1', 'claude-opus-5-5', { input_tokens: 1 }, { key: 'call_2', pricing: later });
const event: PriceEvent = 'prices.held';
const stop: () => void = credits.on(event, (detail) => console.log(detail.key));
const status = await credits.prices.status();
await credits.prices.approve(status.held[0].id, { actor: 'ops', reason: 'checked the page' });
await credits.prices.freeze({ actor: 'ops', reason: 'incident' });
await credits.prices.rollback(status.active, { actor: 'ops', reason: 'bad change' });
console.log(live, stop, atHold.basis.sha256, status.pending?.effectiveAt);
console.log(usd, pricedBy, marginUsd, rates.rounding, priced, PriceError);
const engine = credits.engine.economy;
const rows: ReceiptRow[] = (await presets.game.example(engine)).rows;
const preset: Preset = presets.tipping;
const custom = await appCredits({ preset: { ...presets.ai, config: { platformFeeBps: 500 } }, database: databaseUrl });
const opened = await openEconomy(presets.marketplace);
console.log(added, refunded, again, available, history, member, rows, preset.name, custom, opened.worker);
await credits.close();

// @ts-expect-error every write needs a key
await credits.add('u1', 5, {});
// @ts-expect-error amounts are numbers of credits
await credits.add('u1', 5n, { key: 'k' });
// @ts-expect-error a refund with an amount still needs its key
await credits.refund('job_1', 4.25);
// @ts-expect-error a spend names its item
await credits.spend('u1', 5, { key: 'k' });
// @ts-expect-error the balance is plain numbers
const minor: bigint = balance.available;
// @ts-expect-error a charge names the model before the usage
await credits.charge('u1', { input_tokens: 1 }, 'claude-opus-5-5', { key: 'k' });
// @ts-expect-error the provider cost is an exact decimal string, not a float
const float: number = quote.providerUsd;
// @ts-expect-error a price table is pinned with { pin }
await appCredits({ prices: table });
// @ts-expect-error an operator command names its reason
await credits.prices.approve(1, { actor: 'ops' });
// @ts-expect-error events are named
credits.on('prices.nope', () => undefined);
// @ts-expect-error expired prices are charged or refused
await appCredits({ prices: { expired: 'maybe' } });
// @ts-expect-error there is no loyalty preset in this version
presets.loyalty;
// @ts-expect-error economy-lab is reached through credits.engine, not re-exported
import { topUp } from '@pwngh/app-credits';
`;

/**
 * Runs a command and returns its stdout.
 * @param {string} command
 * @param {readonly string[]} args
 * @param {string} cwd
 * @returns {string}
 */
const run = (command, args, cwd) => execFileSync(command, args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

test('a strict TypeScript project types the packed tarball and refuses wrong calls', () => {
  const [{ filename }] = /** @type {Array<{ filename: string }>} */ (
    JSON.parse(run('npm', ['pack', '--json', '--pack-destination', dir], ROOT))
  );
  writeFileSync(join(dir, 'package.json'), '{ "type": "module", "private": true }\n');
  run('npm', ['install', '--no-audit', '--no-fund', '--no-package-lock', join(dir, filename)], dir);
  writeFileSync(join(dir, 'consumer.ts'), CONSUMER);
  writeFileSync(
    join(dir, 'tsconfig.json'),
    JSON.stringify({
      compilerOptions: {
        strict: true,
        noEmit: true,
        target: 'es2022',
        module: 'nodenext',
        moduleResolution: 'nodenext',
        lib: ['es2023', 'dom'],
        types: [],
        skipLibCheck: false,
      },
      files: ['consumer.ts'],
    }),
  );
  // tsc prints nothing and exits 0 only when every @ts-expect-error line was an error.
  const tsc = join(ROOT, 'node_modules', 'typescript', 'bin', 'tsc');
  try {
    assert.equal(run(process.execPath, [tsc, '-p', dir], dir), '');
  } catch (error) {
    // Show the compiler's errors, not only that it exited nonzero.
    assert.fail(/** @type {{ stdout?: string }} */ (error).stdout || String(error));
  }
});

test('the declarations export exactly the values the package exports', async () => {
  // Imported by name from the temp project, so the exports map's `default` condition is what runs.
  writeFileSync(join(dir, 'names.mjs'), "console.log(JSON.stringify(Object.keys(await import('@pwngh/app-credits'))));\n");
  const runtime = /** @type {string[]} */ (JSON.parse(run(process.execPath, ['names.mjs'], dir))).sort();

  const program = ts.createProgram([join(dir, 'consumer.ts')], {
    module: ts.ModuleKind.NodeNext,
    moduleResolution: ts.ModuleResolutionKind.NodeNext,
    target: ts.ScriptTarget.ES2022,
    noEmit: true,
  });
  const checker = program.getTypeChecker();
  const declarations = program
    .getSourceFiles()
    .find((file) => file.fileName.endsWith('/@pwngh/app-credits/types/index.d.ts'));
  assert.ok(declarations, 'the tarball has no types/index.d.ts');
  const module = checker.getSymbolAtLocation(declarations);
  assert.ok(module, 'types/index.d.ts is not a module');
  const declared = checker
    .getExportsOfModule(module)
    .filter((symbol) => {
      const target = symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
      return (target.flags & ts.SymbolFlags.Value) !== 0;
    })
    .map((symbol) => symbol.name)
    .sort();
  assert.deepEqual(declared, runtime);
  assert.ok(runtime.includes('appCredits') && runtime.includes('AppCreditsError'), runtime.join(', '));
  assert.ok(!runtime.includes('topUp'), 'economy-lab is no longer re-exported');
});
