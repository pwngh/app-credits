# Security

## Reporting

Private vulnerability reporting is not turned on for this repository yet. Until it is, open an issue that says you have a security report, with no details, and the maintainer will set up a private channel.

A problem in the ledger itself belongs to [`@pwngh/economy-lab`](https://github.com/pwngh/economy-lab).

## What to know before you deploy

- The server trusts the actor named in each request. There is no sign-in. Don't expose it to a network you don't control.
- `npm start` keeps the journal in memory, which is lost when the process stops. To keep it, set `DATABASE_URL` to a PostgreSQL database loaded with economy-lab's schema (`node_modules/@pwngh/economy-lab/db/postgresql-schema.sql`).
- `NODE_ENV=production` only refuses to start without a config. It is not a production setup.
