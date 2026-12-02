# Contributing

App Credits stays small on purpose. It is configuration and tests on top of [`@pwngh/economy-lab`](https://github.com/pwngh/economy-lab), not a second engine.

## Setup

```sh
git clone https://github.com/pwngh/app-credits.git
cd app-credits
npm ci
npm test
```

Node 22.18 or newer. To run the preset tests on PostgreSQL too, set `DATABASE_URL` to a database you can create schemas in. Each test makes its own schema and drops it.

## Rules

- Code stays under 2,000 lines, tests included. `npm run size` checks it, and CI fails above the limit. If a change needs more, cut the feature.
- A preset is economy-lab configuration plus one test. If economy-lab's public API can't pass the test, don't build the missing piece here. Add a line to `doc/gaps.md` instead.
- Tests use only public imports from `@pwngh/economy-lab` and `src/index.js`.
- Use synthetic data only.
- Commit messages are one line: a type (`feat:`, `fix:`, `test:`, `docs:`, `chore:`) and a short noun phrase.
- Add a line to `CHANGELOG.md` under `Unreleased` for anything a user would notice.
