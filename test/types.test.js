// @ts-check
// The packed tarball as a TypeScript project meets it: installed from the tarball, compiled
// under `strict`, with wrong calls refused.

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

const CONSUMER = `import { credits, openEconomy, presets, spendable, systemActor, topUp, whole } from '@pwngh/app-credits';
import type { Preset, ReceiptRow } from '@pwngh/app-credits';

const { economy } = await openEconomy(presets.marketplace);
const outcome = await economy.submit(
  topUp({ idempotencyKey: 'k1', actor: systemActor('shop'), userId: 'u1', amount: credits(5), source: 'instant' }),
);
const status: 'committed' | 'duplicate' | 'rejected' = outcome.status;
const left: bigint = whole(await economy.read.balance(spendable('u1')));
const rows: ReceiptRow[] = (await presets.game.example(economy)).rows;
const owned: boolean = (await presets.marketplace.example(economy)).owned;
const preset: Preset = presets.tipping;
const custom = await openEconomy({ config: { platformFeeBps: 500 } });
console.log(status, left, rows, owned, preset.name, custom.worker);

// @ts-expect-error there is no loyalty preset in this version
presets.loyalty;
// @ts-expect-error an amount is an Amount, not a number
topUp({ idempotencyKey: 'k2', actor: systemActor('shop'), userId: 'u1', amount: 5, source: 'instant' });
// @ts-expect-error openEconomy needs a preset
await openEconomy();
// @ts-expect-error whole takes an Amount
whole(5n);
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
  assert.equal(run(process.execPath, [tsc, '-p', dir], dir), '');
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
  assert.ok(runtime.length > 50, `src/index.js exports ${runtime.length} values`);
});
