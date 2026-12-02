# Changelog

## Unreleased (0.1.0)

### Added

- `npm start` installs, asks which preset to run, writes `app-credits.config.json`, starts the app on a free port and prints a receipt.
- `npm start -- --preset <name>` skips the question; without a terminal or a config it fails and names the flag.
- `NODE_ENV=production` refuses to start without `app-credits.config.json`.
- The `ai`, `marketplace`, `tipping` and `game` presets each run on `@pwngh/economy-lab` 0.7.0 with one test on memory and PostgreSQL; `ai` is the default.
- `appCredits({ preset, database })` returns `add`, `spend`, `refund`, `balance` and `history`; `credits.engine` holds economy-lab's economy, worker and ports.
- Every write takes a `key`, scoped to its verb; a retry returns the first receipt with `replayed: true`, and a key reused for a different call is refused with `KEY_REUSED`.
- Amounts are credits with at most two decimals; more decimals are refused with `INVALID_AMOUNT`, never rounded.
- A refused call throws `AppCreditsError` with a `code` and writes nothing; `INSUFFICIENT_CREDITS` carries `balance` and `needed`.
- `refund` with an `amount` below the price is refused with `PARTIAL_REFUND_UNAVAILABLE` until economy-lab 0.8.0.
- Receipts are read from the committed journal and name the spend's `member` and `seller` when given; the item stays the paying wallet's.
- `src/index.js` exports `appCredits`, `AppCreditsError`, the presets and the preset helpers; it no longer re-exports `@pwngh/economy-lab`.
- `npm run size` prints the code size.
- Every source, script and test file is type-checked from its JSDoc; `npm run typecheck` runs `tsc` under `strict`.
- The package ships `types/index.d.ts`, built from the JSDoc when it is packed, through `types` and an `exports` `types` condition.

### Documentation

- `doc/gaps.md` lists the online store and loyalty presets, dropped until economy-lab offers partial refunds and a redemption that pays no seller.
