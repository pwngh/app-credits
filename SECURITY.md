# Security

## Reporting

Report a vulnerability privately at https://github.com/pwngh/app-credits/security/advisories/new. Please do not put the details in a public issue.

Report a problem in the ledger itself to [`@pwngh/economy-lab`](https://github.com/pwngh/economy-lab).

## What to know before you deploy

- The server trusts the actor named in each request. There is no sign-in. Don't expose it to a network you don't control.
- `npm start` keeps the journal in memory, which is lost when the process stops. To keep it, set `DATABASE_URL` to a PostgreSQL database loaded with economy-lab's schema. The schema is in `node_modules/@pwngh/economy-lab/db/postgresql-schema.sql`.
- `NODE_ENV=production` refuses to start without a config or without installed dependencies. It is not a production setup.
