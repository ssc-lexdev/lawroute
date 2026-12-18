import fs from "node:fs";
import path from "node:path";
import { isProduction } from "./config";

export interface Db {
  query<T = Record<string, unknown>>(text: string, params?: unknown[]): Promise<{ rows: T[] }>;
}

let current: Db | undefined;
let pending: Promise<Db> | undefined;

/** Test hook: inject a database (e.g. PGlite). */
export function setDb(db: Db | undefined) {
  current = db;
  pending = undefined;
}

export function migrationFiles(): { name: string; sql: string }[] {
  const dir = path.join(process.cwd(), "db", "migrations");
  return fs
    .readdirSync(dir)
    .filter((f) => f.endsWith(".sql"))
    .sort()
    .map((name) => ({ name, sql: fs.readFileSync(path.join(dir, name), "utf8") }));
}

/** Applies pending migrations; tracks them in lawroute.schema_migrations. */
export async function migrate(db: Db & { exec?: (sql: string) => Promise<unknown> }) {
  await db.query("do $$ begin if not exists (select 1 from pg_namespace where nspname = 'lawroute') then execute 'create schema lawroute'; end if; end $$");
  await db.query("create table if not exists lawroute.schema_migrations (name text primary key, applied_at timestamptz not null default now())");
  const done = new Set((await db.query<{ name: string }>("select name from lawroute.schema_migrations")).rows.map((r) => r.name));
  for (const m of migrationFiles()) {
    if (done.has(m.name)) continue;
    if (db.exec) await db.exec(m.sql);
    else await db.query(m.sql);
    await db.query("insert into lawroute.schema_migrations (name) values ($1)", [m.name]);
  }
}

export async function createPglite(dataDir?: string) {
  const { PGlite } = await import("@electric-sql/pglite");
  if (dataDir) fs.mkdirSync(dataDir, { recursive: true });
  const pg = dataDir ? new PGlite(dataDir) : new PGlite();
  await pg.waitReady;
  const db: Db & { exec: (sql: string) => Promise<unknown>; close: () => Promise<void> } = {
    query: async (text, params) => {
      const r = await pg.query(text, params as unknown[] | undefined);
      return { rows: r.rows as never[] };
    },
    exec: (sql) => pg.exec(sql),
    close: () => pg.close(),
  };
  await migrate(db);
  return db;
}

async function connect(): Promise<Db> {
  const url = process.env.DATABASE_URL;
  if (url) {
    const pgMod = await import("pg");
    const Pool = (pgMod.default ?? pgMod).Pool;
    const local = /@(localhost|127\.0\.0\.1)[:/]/.test(url);
    const ca = process.env.DATABASE_CA_CERT;
    const pool = new Pool({
      connectionString: url.replace(/[?&]sslmode=[^&]*/g, ""),
      max: 3,
      idleTimeoutMillis: 10_000,
      ssl: local ? false : ca ? { ca, rejectUnauthorized: true } : { rejectUnauthorized: false },
    });
    // Never log query text or parameters.
    pool.on("error", () => {});
    return { query: (text, params) => pool.query(text, params as unknown[]) as never };
  }
  if (isProduction()) throw new Error("DATABASE_URL missing");
  return createPglite(path.join(process.cwd(), ".data", "pglite"));
}

export async function getDb(): Promise<Db> {
  if (current) return current;
  if (!pending) pending = connect().then((d) => (current = d));
  return pending;
}
