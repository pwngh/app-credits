# Changelog

## Unreleased (0.1.0)

### Added

- `npm start` installs, asks which preset to run, writes `app-credits.config.json`, starts the app on a free port and prints a receipt.
- `npm start -- --preset <name>` skips the question; without a terminal or a config it fails and names the flag.
- `NODE_ENV=production` refuses to start without `app-credits.config.json`.
- The `marketplace`, `tipping`, `game` and `api-usage` presets each run on `@pwngh/economy-lab` 0.7.0 with one test on memory and PostgreSQL.
- `src/index.js` re-exports `@pwngh/economy-lab` with the presets and `openEconomy`.
- `npm run size` prints the code size.
- Every source, script and test file is type-checked from its JSDoc; `npm run typecheck` runs `tsc` under `strict`.
- The package ships `types/index.d.ts`, built from the JSDoc when it is packed, through `types` and an `exports` `types` condition.

### Documentation

- `doc/gaps.md` lists the online store and loyalty presets, dropped until economy-lab offers partial refunds and a redemption that pays no seller.
