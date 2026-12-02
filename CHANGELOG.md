# Changelog

## Unreleased (0.1.0)

### Added

- `npm start` installs, asks which preset to run, writes `app-credits.config.json`, starts the app on a free port and prints a receipt.
- `npm start -- --preset <name>` skips the question; without a terminal or a config it fails and names the flag.
- `NODE_ENV=production` refuses to start without `app-credits.config.json`.
- The `marketplace`, `tipping`, `game` and `api-usage` presets each run on `@pwngh/economy-lab` 0.7.0 with one test on memory and PostgreSQL.
- `src/index.js` re-exports `@pwngh/economy-lab` with the presets and `openEconomy`.
- `npm run size` prints the code size and fails above 2,000 lines.
- The `store` and `loyalty` presets refund part of a mixed payment and redeem points with no seller earnings; both need an economy-lab release with partial refunds and `merchantFunded`.

### Documentation

- `doc/gaps.md` names the economy-lab changes the `store` and `loyalty` presets wait for.
