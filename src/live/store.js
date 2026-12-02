// @ts-check
// Where live prices are kept: content-addressed tables, an append-only log of what happened to
// them, and one state row naming the active snapshot. Both lists are hash-chained, and the state
// changes only in a transaction that holds a lock on it, so two workers can't race.

import { createHash } from 'node:crypto';

import { parseJson } from '../json.js';
import { canonical } from '../prices.js';

/**
 * Which snapshots are in use, and what waits.
 * @typedef {object} PriceState
 * @property {string} active The snapshot that prices provider cost.
 * @property {string} basis The snapshot derived rates follow. It lags `active` during a notice.
 * @property {{ hash: string, at: number, approved: boolean } | null} pending A change announced
 *   to take effect at `at`, after the veto window.
 * @property {{ at: number } | null} notice A derived-rate increase that takes effect at `at`.
 * @property {boolean} frozen No automatic change applies while true.
 * @property {number} checked When the list price was last read and joined.
 * @property {Record<string, number>} held Each held row, and the log record that holds it.
 * @property {Record<string, number>} changed Each row, and when it last changed on its own.
 */

/**
 * One row of either list.
 * @typedef {object} Row
 * @property {number} seq 1, 2, 3 and on.
 * @property {string} kind For tables, `prices` or `rates`. For the log, what happened.
 * @property {string} hash SHA-256 of `body`. A table is named by it.
 * @property {string} body Canonical JSON.
 * @property {number} at When it was written, in milliseconds.
 * @property {string | null} prev The row before's `chain`.
 * @property {string} chain SHA-256 of this row's `at`, `hash`, `kind`, `prev` and `seq`.
 */

/**
 * The work one transaction can do. Set `state` to change the state row.
 * @typedef {object} Tx
 * @property {PriceState | null} state The state, as locked.
 * @property {(kind: 'prices' | 'rates', body: object) => Promise<string>} put Stores a table
 *   unless it is stored already, and returns its hash.
 * @property {(kind: string, body: object) => Promise<number>} log Appends a record, and returns its seq.
 * @property {(hash: string) => Promise<Row | null>} table
 * @property {(seq: number) => Promise<Row | null>} record
 */

/**
 * @typedef {object} PriceStore
 * @property {<T>(at: number, fn: (tx: Tx) => Promise<T>) => Promise<T>} transaction Runs `fn`
 *   holding the lock, and commits only when it returns.
 * @property {() => Promise<PriceState | null>} state
 * @property {(hash: string) => Promise<Row | null>} table
 * @property {(seq: number) => Promise<Row | null>} record
 * @property {() => Promise<{ tables: Row[], log: Row[], state: PriceState | null }>} dump
 * @property {() => Promise<void>} close
 */

/** @param {string} text */
const sha256 = (text) => createHash('sha256').update(text).digest('hex');

/**
 * The next row after `last`.
 * @param {Row | null} last
 * @param {string} kind
 * @param {object} value
 * @param {number} at
 * @returns {Row}
 */
function next(last, kind, value, at) {
  const body = canonical(value);
  const row = { seq: (last?.seq ?? 0) + 1, kind, hash: sha256(body), body, at, prev: last?.chain ?? null };
  return { ...row, chain: chainOf(row) };
}

/** @param {Omit<Row, 'chain' | 'body'>} row */
const chainOf = ({ at, hash, kind, prev, seq }) => sha256(canonical({ at, hash, kind, prev, seq }));

/**
 * Prices kept in memory, lost when the process stops.
 * @returns {PriceStore}
 */
export function memoryPriceStore() {
  /** @type {Row[]} */
  const tables = [];
  /** @type {Row[]} */
  const log = [];
  /** @type {string} */
  let state = 'null';
  let queue = Promise.resolve();
  /** @param {string} hash */
  const table = async (hash) => tables.find((row) => row.hash === hash) ?? null;
  return {
    transaction(at, fn) {
      const run = queue.then(async () => {
        /** @type {Row[]} */
        const newTables = [];
        /** @type {Row[]} */
        const newLog = [];
        /** @type {Tx} */
        const tx = {
          state: /** @type {PriceState | null} */ (parseJson(state)),
          async put(kind, body) {
            const row = next(newTables.at(-1) ?? tables.at(-1) ?? null, kind, body, at);
            if (!(await table(row.hash)) && !newTables.some((r) => r.hash === row.hash)) newTables.push(row);
            return row.hash;
          },
          async log(kind, body) {
            const row = next(newLog.at(-1) ?? log.at(-1) ?? null, kind, body, at);
            newLog.push(row);
            return row.seq;
          },
          table: async (hash) => newTables.find((r) => r.hash === hash) ?? table(hash),
          record: async (seq) => log[seq - 1] ?? newLog.find((r) => r.seq === seq) ?? null,
        };
        const result = await fn(tx);
        tables.push(...newTables);
        log.push(...newLog);
        state = canonical(tx.state);
        return result;
      });
      queue = run.then(
        () => undefined,
        () => undefined,
      );
      return run;
    },
    state: async () => /** @type {PriceState | null} */ (parseJson(state)),
    table,
    record: async (seq) => log[seq - 1] ?? null,
    dump: async () => ({ tables: [...tables], log: [...log], state: /** @type {PriceState | null} */ (parseJson(state)) }),
    close: async () => undefined,
  };
}

/**
 * The slice of a `pg` pool this store uses.
 * @typedef {{ query: (text: string, values?: unknown[]) => Promise<{ rows: Array<Record<string, unknown>> }> }} Queryable
 * @typedef {Queryable & { release: () => void }} PgClient
 * @typedef {Queryable & { connect: () => Promise<PgClient>, end: () => Promise<void> }} PgPool
 */

const SCHEMA = `
create table if not exists app_credits_price_tables (
  seq bigint primary key, kind text not null, hash text not null unique, body text not null,
  at bigint not null, prev text, chain text not null unique
);
create table if not exists app_credits_price_log (
  seq bigint primary key, kind text not null, hash text not null, body text not null,
  at bigint not null, prev text, chain text not null unique
);
create table if not exists app_credits_price_state (id int primary key check (id = 1), body text not null);
insert into app_credits_price_state (id, body) values (1, 'null') on conflict (id) do nothing;
create or replace function app_credits_price_append_only() returns trigger language plpgsql as
  $$ begin raise exception '% is append-only', tg_table_name; end $$;
create or replace trigger app_credits_price_tables_append_only before update or delete on app_credits_price_tables
  for each row execute function app_credits_price_append_only();
create or replace trigger app_credits_price_log_append_only before update or delete on app_credits_price_log
  for each row execute function app_credits_price_append_only();
`;

/**
 * A row as PostgreSQL returns it, with bigint columns as strings.
 * @param {Record<string, unknown>} r
 * @returns {Row}
 */
const toRow = (r) => ({
  seq: Number(r.seq),
  kind: String(r.kind),
  hash: String(r.hash),
  body: String(r.body),
  at: Number(r.at),
  prev: r.prev === null ? null : String(r.prev),
  chain: String(r.chain),
});

/**
 * Prices kept in PostgreSQL, in App Credits' own tables. The tables are created when missing.
 * `pg` is loaded only here.
 * @param {{ url: string, schema?: string }} options `schema` puts the tables in their own schema.
 * @returns {Promise<PriceStore>}
 */
export async function postgresPriceStore({ url, schema }) {
  if (schema !== undefined && !/^[a-z_][a-z0-9_]{0,62}$/.test(schema)) throw new TypeError(`${schema} is not a schema name.`);
  const driver = 'pg';
  const pg = /** @type {{ default: { Pool: new (config: object) => PgPool } }} */ (await import(driver));
  const pool = new pg.default.Pool({ connectionString: url, max: 4, ...(schema && { options: `-c search_path=${schema}` }) });
  /**
   * Runs `fn` in a transaction on one connection.
   * @template T
   * @param {(client: PgClient) => Promise<T>} fn
   * @returns {Promise<T>}
   */
  async function inTransaction(fn) {
    const client = await pool.connect();
    try {
      await client.query('begin');
      const result = await fn(client);
      await client.query('commit');
      return result;
    } catch (error) {
      await client.query('rollback').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }
  await inTransaction(async (client) => {
    await client.query("select pg_advisory_xact_lock(hashtext('app_credits_price_schema'))");
    if (schema) await client.query(`create schema if not exists ${schema}; set local search_path to ${schema}`);
    await client.query(SCHEMA);
  });
  /**
   * @param {Queryable} db
   * @param {string} hash
   */
  const table = async (db, hash) => {
    const { rows } = await db.query('select * from app_credits_price_tables where hash = $1', [hash]);
    return rows.length === 0 ? null : toRow(rows[0]);
  };
  /**
   * @param {Queryable} db
   * @param {'app_credits_price_tables' | 'app_credits_price_log'} name
   */
  const last = async (db, name) => {
    const { rows } = await db.query(`select * from ${name} order by seq desc limit 1`);
    return rows.length === 0 ? null : toRow(rows[0]);
  };
  /**
   * @param {Queryable} db
   * @param {'app_credits_price_tables' | 'app_credits_price_log'} name
   * @param {Row} row
   */
  const insert = (db, name, row) =>
    db.query(`insert into ${name} (seq, kind, hash, body, at, prev, chain) values ($1, $2, $3, $4, $5, $6, $7)`, [
      row.seq,
      row.kind,
      row.hash,
      row.body,
      row.at,
      row.prev,
      row.chain,
    ]);
  /**
   * @param {Queryable} db
   * @param {number} seq
   */
  const record = async (db, seq) => {
    const { rows } = await db.query('select * from app_credits_price_log where seq = $1', [seq]);
    return rows.length === 0 ? null : toRow(rows[0]);
  };
  /** @param {Queryable} db */
  const readState = async (db) => {
    const { rows } = await db.query('select body from app_credits_price_state where id = 1');
    return /** @type {PriceState | null} */ (parseJson(String(rows[0].body)));
  };
  return {
    transaction: (at, fn) =>
      inTransaction(async (client) => {
        // The lock: every transaction takes the one state row first.
        await client.query('select 1 from app_credits_price_state where id = 1 for update');
        const before = await readState(client);
        const was = canonical(before);
        /** @type {Tx} */
        const tx = {
          state: before,
          async put(kind, body) {
            const row = next(await last(client, 'app_credits_price_tables'), kind, body, at);
            if (!(await table(client, row.hash))) await insert(client, 'app_credits_price_tables', row);
            return row.hash;
          },
          async log(kind, body) {
            const row = next(await last(client, 'app_credits_price_log'), kind, body, at);
            await insert(client, 'app_credits_price_log', row);
            return row.seq;
          },
          table: (hash) => table(client, hash),
          record: (seq) => record(client, seq),
        };
        const result = await fn(tx);
        if (canonical(tx.state) !== was) {
          await client.query('update app_credits_price_state set body = $1 where id = 1', [canonical(tx.state)]);
        }
        return result;
      }),
    state: () => readState(pool),
    table: (hash) => table(pool, hash),
    record: (seq) => record(pool, seq),
    async dump() {
      const tables = (await pool.query('select * from app_credits_price_tables order by seq')).rows.map(toRow);
      const log = (await pool.query('select * from app_credits_price_log order by seq')).rows.map(toRow);
      return { tables, log, state: await readState(pool) };
    },
    close: () => pool.end(),
  };
}

/**
 * The tables a charged call names.
 * @typedef {{ prices: string, basis?: string, rates: string }} Reference
 */

/**
 * Recomputes both hash chains and checks that the state, the log and every receipt name stored
 * tables of the right kind.
 * @param {PriceStore} store
 * @param {readonly Reference[]} [receipts]
 * @returns {Promise<{ tables: number, log: number, receipts: number, problems: string[] }>}
 */
export async function verify(store, receipts = []) {
  const { tables, log, state } = await store.dump();
  /** @type {string[]} */
  const problems = [];
  for (const [name, rows] of /** @type {const} */ ([
    ['table', tables],
    ['log record', log],
  ])) {
    /** @type {string | null} */
    let prev = null;
    rows.forEach((row, i) => {
      if (row.seq !== i + 1) problems.push(`${name} ${row.seq} is out of sequence.`);
      if (sha256(row.body) !== row.hash) problems.push(`${name} ${row.seq} does not match its hash.`);
      if (row.prev !== prev || chainOf(row) !== row.chain) problems.push(`${name} ${row.seq} breaks the chain.`);
      prev = row.chain;
    });
  }
  const kinds = new Map(tables.map((row) => [row.hash, row.kind]));
  /**
   * @param {unknown} hash
   * @param {string} kind
   * @param {string} where
   */
  const named = (hash, kind, where) => {
    if (kinds.get(String(hash)) !== kind) problems.push(`${where} names ${String(hash)}, which is not a stored ${kind} table.`);
  };
  if (state !== null) {
    named(state.active, 'prices', 'The state');
    named(state.basis, 'prices', 'The state');
    if (state.pending) named(state.pending.hash, 'prices', 'The pending change');
  }
  for (const row of log) {
    const body = /** @type {Record<string, unknown>} */ (parseJson(row.body));
    for (const field of ['active', 'basis', 'pending']) {
      if (typeof body[field] === 'string') named(body[field], 'prices', `Log record ${row.seq}`);
    }
  }
  receipts.forEach((ref, i) => {
    named(ref.prices, 'prices', `Receipt ${i + 1}`);
    if (ref.basis !== undefined) named(ref.basis, 'prices', `Receipt ${i + 1}`);
    named(ref.rates, 'rates', `Receipt ${i + 1}`);
  });
  return { tables: tables.length, log: log.length, receipts: receipts.length, problems };
}
