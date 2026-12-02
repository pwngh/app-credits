<div align="center">

<img src="doc/assets/app-credits.png" width="520" alt="app credits">

**Prepaid credits for AI apps that never go negative.**

Add credits, charge for each call and read balances<br>
from a ledger that refuses to overdraw.

[![ci](https://github.com/pwngh/app-credits/actions/workflows/ci.yml/badge.svg)](https://github.com/pwngh/app-credits/actions/workflows/ci.yml)
[![license: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
![node 22.18 or newer](https://img.shields.io/badge/node-22.18%2B-3c873a)

[Quick start](#quick-start) · [Presets](#presets) · [Use in your app](#use-in-your-app) · [Prices and rates](#prices-and-rates) · [What it will not do](#what-it-will-not-do) · [License](#license)

</div>

<p align="center">
  <img src="doc/assets/demo.svg" width="665" alt="A terminal where a clean clone runs npm start, installs 18 packages, asks which preset, picks 1, prints an AI app receipt read from the journal and App running at http://127.0.0.1:3000">
</p>
<p align="center"><sub>Real output from a clean clone with an empty npm cache on December 2, 2026. The answer typed was 1. Only npm's progress spinner is removed.</sub></p>

## What this is

App Credits is a small library and app on top of [`@pwngh/economy-lab`](https://github.com/pwngh/economy-lab), pinned to exactly 0.7.0. economy-lab is the ledger: double-entry, append-only, with safe retries. App Credits gives an app five verbs on it (`add`, `spend`, `refund`, `balance` and `history`) and runs a preset's HTTP API and worker. A spend the balance can't cover is refused, so no balance goes below zero. economy-lab's history is in its own repository.

Charging a model call by its exact usage (`meter`) needs economy-lab 0.8.0's partial refunds, and comes with it.

## Does it actually work?

It is new and small on purpose. These are the measurements so far:

- `npm test` runs 69 tests, and 69 pass with 0 skipped. They are each preset's test and six tests of the verbs, each on memory and on PostgreSQL 16, two more tests of the verbs, ten tests of prices and rates (one on both stores), 23 tests of live prices (ten on both stores), nine tests of the hardened price reader, three startup tests and two tests of the packed TypeScript types.
- CI starts each preset from its own clean clone with an empty npm cache and checks its receipt line. On GitHub's ubuntu-26.04 runner with Node 22.18.0, each reached "App running" in 0.63 to 0.85 seconds, install included. A second run, which asks nothing, took 0.22 seconds.
- CI also stops `npm start` with Ctrl-C while `npm ci` is running and checks that the next run installs and starts.
- On a MacBook Pro (Apple M1 Max, macOS 27.2.1, Node 22.23.0), three cold starts from a clean clone with an empty npm cache took 0.96, 1.01 and 0.99 seconds. Warm starts took 0.17 to 0.18 seconds.
- `npm run size` counts 5,662 lines of code in 31 files, tests included. economy-lab at `aa24e76`, the revision this work started from, has 182,216 lines in 751 code files. That is 0.8%.
- A clean install is 18 packages, TypeScript and Node's types included. economy-lab's own lockfile has 490.

## Quick start

You need [Node.js](https://nodejs.org) 22.18 or newer.

```sh
git clone https://github.com/pwngh/app-credits.git
cd app-credits
npm start
```

The first run installs, asks which preset you want, saves `app-credits.config.json`, starts the app and prints a receipt. Later runs ask nothing.

- `npm start -- --preset game` skips the question. Without a terminal and without a config, `npm start` stops and names this flag.
- `npm start -- --port 4000` picks the first port to try. If that port is in use, `npm start` takes the next free one and says so.
- The journal is in memory. To keep it, set `DATABASE_URL` to a PostgreSQL database loaded with economy-lab's schema. The schema is in `node_modules/@pwngh/economy-lab/db/postgresql-schema.sql`.

The app serves economy-lab's API. For example, a top-up:

```sh
curl -X POST http://127.0.0.1:3000/submit -H 'content-type: application/json' \
  -d '{"kind":"topUp","idempotencyKey":"k1","actor":{"kind":"system","service":"shop"},"userId":"u1","amount":"CREDIT:5.00","source":"instant"}'
```

## Presets

Each preset is one file of economy-lab settings and one test. Each test runs on the memory store and on PostgreSQL.

| Preset | What its test proves |
| --- | --- |
| `ai` | 100 prepaid credits, three 4-credit jobs with the third replayed. 88 left. An 89-credit job is refused and the balance stays at 88. This is the default. |
| `marketplace` | A 1,000-credit purchase delivered twice and a 300-credit order replayed. It ends with one top-up, one charge and one item. Buyer 700, creator 270 pending for 7 days, platform 30. |
| `tipping` | Buy 200 credits, tip 50, replay the tip. Fan 150, creator 45 pending, platform 5. One tip, one fee. |
| `game` | Fund 500 coins, buy a 120-coin sword and retry. 380 left, one sword. A 400-coin upgrade is refused. |

The online store and loyalty presets are dropped for now. economy-lab 0.7.0 has no partial refund and no redemption that pays no seller. [doc/gaps.md](doc/gaps.md) has the details.

## Use in your app

`@pwngh/app-credits` is not published. Inside this repository, import it from `./src/index.js`:

```js
import { appCredits } from './src/index.js';

const credits = await appCredits({ database: process.env.DATABASE_URL });

await credits.add('u1', 100, { key: 'stripe:evt_42', reason: 'purchase' });
await credits.spend('u1', 4.5, { key: 'job_7', item: 'summary' });
console.log(await credits.balance('u1'));
// { available: 95.5, held: 0, pending: 0 }

try {
  await credits.spend('u1', 500, { key: 'job_8', item: 'video' });
} catch (error) {
  console.log(error.code, error.detail);
  // INSUFFICIENT_CREDITS { balance: 95.5, needed: 500 }
}
```

Without `database`, the journal is in memory. The preset defaults to `ai`; pass `preset` to pick another.

| Verb | Does |
| --- | --- |
| `add(user, amount, { key, reason })` | Adds credits, such as a paid top-up or a grant. `reason` is recorded with them. |
| `spend(user, amount, { key, item })` | Charges a fixed price for an item the wallet then owns. |
| `refund(orderKey, amount?, { key, reason })` | Refunds a spend, named by its key. Only in full until economy-lab 0.8.0. |
| `balance(user)` | `{ available, held, pending }` in credits. |
| `history(user, { limit })` | Receipts, newest first. All of them unless `limit` is set. |

- **Keys.** Every write needs a `key`, and keys are per verb. A retry with the same key returns the first receipt with `replayed: true` and writes nothing. A key reused for a different call is refused with `KEY_REUSED`. An order is refunded once; a second refund of it returns the first and writes nothing.
- **Amounts** are numbers of credits. The precision is economy-lab's minor unit, 0.01 credit. An amount with more decimals is refused with `INVALID_AMOUNT`, never rounded.
- **Refusals** throw an `AppCreditsError` with a `code`, and nothing is written. `INSUFFICIENT_CREDITS` carries the balance and the amount needed.
- **Receipts** are read back from the committed journal: `id`, `kind`, `user`, `credits` (the change to the balance), `order`, `item`, `reason`, `member`, `at` and `replayed`. `member` is for team wallets and stays `null` until they land.
- **Balances.** `pending` is credits added under a reason the preset makes wait, such as a card payment that can still be disputed. Under `ai` nothing waits. `held` is for metered calls in flight, and stays 0 until `meter` lands.
- **economy-lab** is reached through `credits.engine`, which holds the economy, its worker and its ports.

## Prices and rates

Two tables price a model call. **Prices** are what the provider charges the app, in US cents per `per_tokens` tokens. **Rates** are what the app charges its users, in credits.

```js
const credits = await appCredits({
  rates: { version: 'r1', credit_usd: '0.01', multiplier: '1.5' },
});
const usage = { input_tokens: 1000, output_tokens: 500 };
console.log(credits.quote('claude-opus-5-5', usage).credits); // 2.1
await credits.add('u1', 10, { key: 'evt_1' });
const { call } = await credits.charge('u1', 'claude-opus-5-5', usage, { key: 'call_1' });
console.log(call.providerUsd, call.prices.version); // 0.014 anthropic-2026-12-02
```

- **Rates** mark up the provider's cost (`multiplier`, with `credit_usd` the value of one credit), or set credits per `per_tokens` tokens for a model's categories. `cost: 'actual'` marks up what the account's bill says it pays instead of the list price. `floor` keeps every call at or above a multiple of its provider cost. Without `rates`, one credit is one US cent at cost.
- **The math** is exact integers with `@pwngh/money`. Every category of a call is summed first, then rounded once, up by default (`rounding` in the rates).
- **A missing price** for a model, a category the call used or a modifier refuses the call with `MISSING_PRICE`. Nothing is priced at zero.
- **Covered:** cache writes by TTL, cache reads, fast mode, Claude Haiku 5.5's prompts over 100,000 tokens and US-only inference. Batch, Priority Tier and server tools such as web search are refused.
- **`charge`** spends the quoted credits. Its receipt's `call` keeps the provider's cost in USD and the SHA-256 of the prices and rates that priced it. **`margin({ from, to })`** totals what users paid against what the provider cost.

### Live prices

Prices are live by default. Nobody keeps a table by hand: App Credits reads Anthropic's own sources, and every change passes a gate before it prices a call.

- **The list price.** A worker in the app's process reads [Anthropic's pricing page](https://platform.claude.com/docs/en/about-claude/pricing.md) as Markdown when the app starts and once a day, and joins its model names to IDs through the Models API. It needs `ANTHROPIC_API_KEY`. A call that names a model with no price is refused and asks the worker to read the page again.
- **The bill.** With `ANTHROPIC_ADMIN_KEY` set, a second daily job reads the account's usage and cost reports. A row the bill agrees with is confirmed, at list price or at the `discount` you set. Use a dedicated Admin key and rotate it.
- **The gate.** A change applies after a one-hour veto window. It is held for an operator instead when a model or price is removed, a price goes to zero or outside plausible bounds, a price falls over 50% or rises over 3x, a row changes twice in 24 hours, or the bill has confirmed the row and doesn't agree yet. An increase in derived rates waits seven days unless approved.
- **The first prices** are `prices/anthropic.json`, built from the page as read on December 2, 2026. `npm run prices:check` reads the page again and prints what changed (it needs `ANTHROPIC_API_KEY`); it never writes the file.
- **Pin** prices to one table and turn all of this off with `prices: { pin: './prices.json' }`.
- **A call keeps its prices.** `credits.prices.current()` is what a call is held at, and `quote` and `charge` take it as `pricing`, so a change in the middle of a call doesn't touch it.

```js
credits.on('prices.held', (held) => console.log(held.id, held.key, held.reasons));
const { held } = await credits.prices.status();
await credits.prices.approve(held[0].id, { actor: 'ops@example.com', reason: 'matches the page' });
```

- **Operators** also have `freeze`, `unfreeze`, `rollback(hash)` and `set(table)`, each with an `actor` and a `reason`.
- **Events:** `prices.changed` when a change is announced, `prices.applied` when it takes effect, `prices.held`, `prices.disagree`, `prices.source_changed` when the page changed shape, `prices.fetch_failed`, `prices.drift` when the computed and billed cost differ by over 1%, and `prices.stale` after seven days without a good read. Past 30 days, `expired: 'refuse'` refuses calls.
- **Storage.** Snapshots are append-only, named by the SHA-256 of their canonical JSON and hash-chained. With `database` set to a PostgreSQL URL they sit in App Credits' own tables beside the journal; otherwise in memory. `npm run prices:verify` recomputes the chains and checks every charged call against them.
- **Another process** can run the jobs: pass `prices: { worker: false }` and call `credits.prices.start()` there.

[doc/security/prices.md](doc/security/prices.md) has the threat model, each control and the risks that remain.

## What it will not do

These were in the first plan and are cut. None of them is built:

- Setup screens beyond the one question, or customizing a preset.
- Customer and staff components, or embeds.
- Connectors for Stripe, Square, Shopify, Toast or Clover.
- Retail awards, reservations and reversals.
- Store purchase verification.
- Compliance notes, a liability report or member data export.
- Production gates. The server trusts the actor named in each request and has no sign-in. `NODE_ENV=production` refuses to start without a config or without installed dependencies.

## Docs

- [doc/gaps.md](doc/gaps.md) says what economy-lab 0.7.0 would need for the two dropped presets.
- [doc/security/prices.md](doc/security/prices.md) is the threat model for live prices.
- [CONTRIBUTING.md](CONTRIBUTING.md), [SECURITY.md](SECURITY.md) and [CHANGELOG.md](CHANGELOG.md).
- [economy-lab](https://github.com/pwngh/economy-lab) has the ledger, its API and its history.

## License

[MIT](LICENSE).
