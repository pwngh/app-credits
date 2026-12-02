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
- Receipts are read from the committed journal; `member` is `null` until team wallets.
- `src/index.js` exports `appCredits`, `AppCreditsError`, the presets and the preset helpers; it no longer re-exports `@pwngh/economy-lab`.
- `prices/anthropic.json` holds Anthropic's prices from its pricing page as read on 2026-12-02; `npm run prices:check` prints how the live page differs (with `ANTHROPIC_API_KEY`) and never writes the file.
- `priceTable` reads Flow's price table format; `rateTable` reads the app's rates, a markup on provider cost or credits per `per_tokens` tokens.
- `credits.quote(model, usage)` sums every category of a call and rounds once (`ceil` by default); a missing price is refused with `MISSING_PRICE`.
- `credits.charge(user, model, usage, { key })` spends the quoted credits; the receipt's `call` keeps the provider cost and both tables' version and SHA-256.
- `credits.margin({ from, to })` totals what users paid for calls against what the provider cost.
- Provider prices are live by default: a worker reads Anthropic's pricing page and Models API at start and daily (`ANTHROPIC_API_KEY`), and `prices: { pin }` turns that off.
- With `ANTHROPIC_ADMIN_KEY`, a daily job reads the usage and cost reports, confirms the rows the bill agrees with and fires `prices.drift` past 1%.
- A price change applies after a one-hour veto window; a removed, zero, implausible, halved, tripled, repeated or bill-unconfirmed change is held for `credits.prices.approve(id)`.
- A derived-rate increase waits seven days unless approved; rates take `cost: 'list' | 'actual'` and a `floor`.
- `credits.prices.freeze`, `unfreeze`, `rollback(hash)` and `set(table)` each need an `actor` and a `reason`.
- `credits.prices.current()` is what a call is held at; `quote` and `charge` take it as `pricing`, and `credits.prices.at(names)` reads it back by hash.
- `credits.on(event, listener)` listens for the `prices.*` events and returns a function that stops listening.
- Price snapshots are append-only, content-addressed and hash-chained in App Credits' own tables; `npm run prices:verify` checks the chains and every charged call.
- Prices are read over HTTPS from `platform.claude.com` and `api.anthropic.com` only: no redirects, no private addresses, 5 s to connect, 15 s in all, 5 MB at most.
- Prices not confirmed for seven days fire `prices.stale`; past 30 days, `expired: 'refuse'` refuses calls with `STALE_PRICES`.
- `npm run size` prints the code size.
- Every source, script and test file is type-checked from its JSDoc; `npm run typecheck` runs `tsc` under `strict`.
- The package ships `types/index.d.ts`, built from the JSDoc when it is packed, through `types` and an `exports` `types` condition.

### Documentation

- `doc/gaps.md` lists the online store and loyalty presets, dropped until economy-lab offers partial refunds and a redemption that pays no seller.
- `doc/security/prices.md` states the threat model for live prices, each control and the risks that remain.
