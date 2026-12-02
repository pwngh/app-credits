# Changelog

## Unreleased (0.1.0)

### Added

- `npm start` installs, asks which preset to run, writes `app-credits.config.json`, starts the app on a free port and prints a receipt.
- `npm start -- --preset <name>` skips the question; without a terminal or a config it fails and names the flag.
- `NODE_ENV=production` refuses to start without `app-credits.config.json`.
- The `marketplace`, `tipping`, `game` and `api-usage` presets each run on `@pwngh/economy-lab` 0.7.0 with one test on memory and PostgreSQL.
- `src/index.js` re-exports `@pwngh/economy-lab` with the presets and `openEconomy`.
- `npm run size` prints the code size and fails above 2,000 lines.

### Documentation

- `doc/gaps.md` lists the online store and loyalty presets, dropped until economy-lab offers partial refunds and a redemption that pays no seller.
