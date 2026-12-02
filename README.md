<div align="center">

<img src="doc/assets/app-credits.png" width="520" alt="app credits">

**Add credits to the system you already run.**

Pick a kind of business and get a running credits server<br>
that prints a receipt from its own ledger.

[![ci](https://github.com/pwngh/app-credits/actions/workflows/ci.yml/badge.svg)](https://github.com/pwngh/app-credits/actions/workflows/ci.yml)
[![license: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
![node 22.18 or newer](https://img.shields.io/badge/node-22.18%2B-3c873a)

[Quick start](#quick-start) · [Presets](#presets) · [Use in your app](#use-in-your-app) · [What it will not do](#what-it-will-not-do) · [License](#license)

</div>

<p align="center">
  <img src="doc/assets/demo.svg" width="665" alt="A terminal where a clean clone runs npm start, installs 18 packages, asks which preset, picks 1, prints a marketplace receipt read from the journal and App running at http://127.0.0.1:3000">
</p>
<p align="center"><sub>Real output from a clean clone with an empty npm cache on December 2, 2026. The answer typed was 1. Only npm's progress spinner is removed.</sub></p>

## What this is

App Credits is a small app on top of [`@pwngh/economy-lab`](https://github.com/pwngh/economy-lab), pinned to exactly 0.7.0. economy-lab is the ledger: double-entry, append-only, with safe retries. App Credits picks its settings for one kind of business, runs its HTTP API and worker, and shows what a sale looks like in the journal. economy-lab's history is in its own repository.

## Does it actually work?

It is new and small on purpose. These are the measurements so far:

- `npm test` runs 13 tests in CI, and 13 pass with 0 skipped. They are each kept preset's test on memory and on PostgreSQL 16, three startup tests and two tests of the packed TypeScript types.
- CI starts each preset from its own clean clone with an empty npm cache and checks its receipt line. On GitHub's ubuntu-26.04 runner with Node 22.18.0, each reached "App running" in 1.17 to 1.29 seconds, install included. A second run, which asks nothing, took 0.33 seconds.
- CI also stops `npm start` with Ctrl-C while `npm ci` is running and checks that the next run installs and starts.
- On a MacBook Pro (Apple M1 Max, macOS 27.2.1, Node 22.23.0), three cold starts from a clean clone with an empty npm cache took 1.01, 0.99 and 1.03 seconds. Warm starts took 0.25 seconds.
- `npm run size` counts 976 lines of code in 16 files, tests included. economy-lab at `aa24e76`, the revision this work started from, has 182,216 lines in 751 code files. That is 0.5%.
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
| `marketplace` | A 1,000-credit purchase delivered twice and a 300-credit order replayed. It ends with one top-up, one charge and one item. Buyer 700, creator 270 pending for 7 days, platform 30. |
| `tipping` | Buy 200 credits, tip 50, replay the tip. Fan 150, creator 45 pending, platform 5. One tip, one fee. |
| `game` | Fund 500 coins, buy a 120-coin sword and retry. 380 left, one sword. A 400-coin upgrade is refused. |
| `api-usage` | 100 prepaid units, three 4-unit jobs with the third replayed. 88 left. An 89-unit job is refused and the balance stays at 88. |

The online store and loyalty presets are dropped for now. economy-lab 0.7.0 has no partial refund and no redemption that pays no seller. [doc/gaps.md](doc/gaps.md) has the details.

## Use in your app

`@pwngh/app-credits` is not published. Inside this repository, `src/index.js` re-exports everything from `@pwngh/economy-lab` and adds the presets:

```js
import { credits, openEconomy, presets, spendable, systemActor, topUp, whole } from './src/index.js';

const { economy } = await openEconomy(presets.marketplace);
await economy.submit(
  topUp({
    idempotencyKey: 'purchase:evt_42',
    actor: systemActor('shop'),
    userId: 'buyer',
    amount: credits(1_000),
    source: 'instant',
  }),
);
console.log(whole(await economy.read.balance(spendable('buyer')))); // 1000n
```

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
- [CONTRIBUTING.md](CONTRIBUTING.md), [SECURITY.md](SECURITY.md) and [CHANGELOG.md](CHANGELOG.md).
- [economy-lab](https://github.com/pwngh/economy-lab) has the ledger, its API and its history.

## License

[MIT](LICENSE).
