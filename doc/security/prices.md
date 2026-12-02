# Live prices: threat model

Provider prices decide what every model call costs the app and, through derived rates, what users pay. A wrong price overcharges users or loses the app money on every call until someone notices. Nothing is absolutely safe, so this page says what App Credits defends against, how, and what it does not.

## What is protected

- **The prices that charge calls:** the active snapshot (provider cost) and the basis snapshot (what derived rates follow).
- **The record:** which snapshot and which rates priced each charged call, and every change to the prices.
- **Two keys from the environment:** `ANTHROPIC_API_KEY`, used only for the Models API, and `ANTHROPIC_ADMIN_KEY`, used only for the usage and cost reports.

## Sources

There are three, all first-party. No third-party price feed is read, and no table is kept by hand.

1. **The list price:** Anthropic's pricing page as Markdown, joined to model IDs through the Models API.
2. **The account's own bill:** the usage and cost reports, read with an Admin key. Without one, layer 1 runs alone.
3. **Each call's usage:** the response's `usage`, priced at the snapshot the call was held at.

## Threats and controls

| Threat | Controls | Tested in |
| --- | --- | --- |
| A request to the wrong place: a configured URL that points inside the network, a redirect, DNS that answers with a private address | HTTPS only. Hosts are fixed in code: `platform.claude.com` and `api.anthropic.com`. A custom page URL needs explicit config and HTTPS. Every address a name resolves to is checked, and the connection goes to the checked address; private, loopback, link-local and reserved ranges are refused. IP literals are checked the same way. Redirects are refused. Credentials in a URL are refused. No proxy is used. | `test/hardening.test.js` |
| A man in the middle | TLS certificates are always verified, TLS 1.2 or newer. There is no setting to turn verification off. | `test/hardening.test.js` (bad TLS) |
| Answers that exhaust memory or time | 5 seconds to connect, 15 seconds in total. A 5 MB body cap, enforced while streaming and on `Content-Length`. Compressed bodies are refused (`Accept-Encoding: identity`). The media type must be the one expected. | `test/hardening.test.js` |
| A parser attack | JSON is parsed into objects without a prototype; `__proto__`, `constructor` and `prototype` keys are refused; nesting is limited to 32 levels and values to 200,000. Parse errors do not quote the text. | `test/hardening.test.js` (strict JSON, fuzzing) |
| Float rounding and unit mistakes | Numbers are never floats. JSON numbers that are not plain safe integers keep their source text and fail every check that wants a count. Prices are exact decimals converted to integers with exact arithmetic; anything not exactly representable is refused. Exponents, signs, grouping, prices per thousand tokens and more than six decimal places are refused. | `test/hardening.test.js` (money vectors, unit mistakes) |
| The pricing page changes shape | The parser checks exact table headers, cell counts, the price format, the data residency sentence and the exact set of modifier sections. A new modifier section, a missing one or any row it can't read refuses the whole page. The last good snapshot stays and `prices.source_changed` fires. | `test/prices.test.js`, `test/hardening.test.js` (fuzzer) |
| Wrong model IDs | Names on the page join to IDs only by exact display name from the Models API. Two IDs under one name are refused. Dated IDs map through an explicit alias table. A page model the Models API doesn't list is left out, and an unknown model is refused at call time, never priced at zero. | `test/hardening.test.js` |
| A poisoned or mistaken price | Each changed row passes the gate. Held for an operator: a removed model or category, a zero price, a price outside its category's bounds, a cache read above input, a cut over 50%, a rise over 3x, a second automatic change to the row within 24 hours, a changed modifier rule, and any change to a row the bill has confirmed until the bill agrees. Held changes fire `prices.held`. | `test/live.test.js` |
| The two layers disagree | A row the bill has confirmed changes only when the bill matches the new price, at list price or at the discount the operator confirmed (`discount`). A bill that matches neither fires `prices.disagree`. | `test/live.test.js` |
| A change that slips through | Every applied change waits out a veto window (1 hour by default). `prices.changed` fires when it is announced and `prices.applied` when it takes effect. `freeze()` stops it from applying. | `test/live.test.js` |
| Users charged more without warning | An increase in a derived rate waits a notice period (7 days by default) unless an operator approves it. Decreases follow at once, within the 50% bound. A rates `floor` keeps every call at or above a multiple of its provider cost. | `test/live.test.js` |
| The bill and the prices drift apart | A daily job compares the cost App Credits computes for the billed usage with the billed amount. Past 1%, `prices.drift` fires, and `freezeOnDrift` freezes automatic changes. | `test/live.test.js` |
| Two workers change prices at once | Every change runs in one transaction that first locks the single state row (`select ... for update` on PostgreSQL, a queue in memory). The second worker sees the first one's snapshot and changes nothing. | `test/live.test.js` (on PostgreSQL too) |
| Stored prices are altered | Snapshots and rates are content-addressed (SHA-256 of RFC 8785 canonical JSON) and append-only; PostgreSQL triggers refuse updates and deletes. Both the tables and the log are hash-chained. A snapshot is checked against its hash when loaded. `npm run prices:verify` recomputes both chains and checks that the state, the log and every charged call name stored tables. | `test/live.test.js` |
| Prices change during a call | `credits.prices.current()` returns the snapshots and rates a call is held at; `quote` and `charge` take them as `pricing`, and `prices.at(names)` reads them back by hash in another process. | `test/live.test.js` |
| A key leaks | Keys come from the environment only. The API key and the Admin key are sent only to `api.anthropic.com`; the pricing page gets no key. Every event is redacted of both keys before a listener sees it. Fetch errors never include request headers. Use a dedicated Admin key with an expiration, and rotate it. | `test/live.test.js`, `test/hardening.test.js` |
| The worker stops | A request never waits on the network; it reads the snapshot in memory. Prices not confirmed for 7 days fire `prices.stale`. Past 30 days, `expired: 'refuse'` refuses calls with `STALE_PRICES`; the default keeps charging. | `test/live.test.js` |
| An operator mistake | `approve`, `freeze`, `unfreeze`, `rollback(hash)` and `set(table)` need an `actor` and a `reason`, and each is an append-only log record. A manual table must pass the bounds. `rollback` goes back to any stored snapshot. | `test/live.test.js` |
| No surprises wanted | `prices: { pin: './prices.json' }` turns all of this off and prices every call from one table. | `test/live.test.js` |

## Risks that remain

- **A wrong price that passes every check.** Both layers are Anthropic's. A price on the page that is wrong but within the bounds, on a row the bill has not confirmed, applies after the veto window. A series of changes within the bounds, one per day per row, can move a price a long way. Every change fires an event; someone has to read them.
- **No Admin key, no second layer.** Without `ANTHROPIC_ADMIN_KEY`, layer 1 runs alone, and `unconfirmed: 'refuse'` refuses every new model for good.
- **The bill is slow.** Reports land 4 to 24 hours late, so the job reads the day that ended 24 hours ago. A page change on a confirmed row waits one to two days for the bill.
- **What the bill can't confirm.** Claude Haiku 5.5's long-prompt prices start at 100,000 tokens, but the reports split context at 200,000, so those rows are never confirmed. Batch, Priority Tier and server tools are refused at call time, not priced.
- **Database owners.** Anyone who can disable the triggers can rewrite history. The hash chains make that detectable by `prices:verify`, not impossible. Nothing anchors the latest chain hash outside the database.
- **Memory.** Without PostgreSQL, snapshots are lost on restart, and receipts name snapshots no one can verify.
- **The CA system.** TLS trusts the system's certificate authorities. There is no certificate pinning.
- **No proxy.** A host that can reach the internet only through a proxy can't read live prices; pin a table instead.
- **Partial key echoes.** Redaction matches whole keys. A server that echoes part of a key into a message could leak that part.
- **The clock.** The veto window, the notice period and staleness trust the server clock.
- **Listeners.** Events are the only log App Credits writes. An app that doesn't listen sees nothing.
