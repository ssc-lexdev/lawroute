// Applies db/migrations/*.sql to MIGRATION_DATABASE_URL or DATABASE_URL.
// Use a session-mode connection (Supabase session pooler or direct, port 5432).
// The connecting role should own schema "lawroute" (see db/bootstrap_supabase.sql).
import fs from "node:fs";
import path from "node:path";
import pg from "pg";

const url = process.env.MIGRATION_DATABASE_URL || process.env.DATABASE_URL;
if (!url) { console.error("Set MIGRATION_DATABASE_URL or DATABASE_URL"); process.exit(1); }
const local = /@(localhost|127\.0\.0\.1)[:/]/.test(url);
const client = new pg.Client({ connectionString: url.replace(/[?&]sslmode=[^&]*/g, ""), ssl: local ? false : { rejectUnauthorized: false } });
await client.connect();
await client.query("do $$ begin if not exists (select 1 from pg_namespace where nspname = 'lawroute') then execute 'create schema lawroute'; end if; end $$");
await client.query("create table if not exists lawroute.schema_migrations (name text primary key, applied_at timestamptz not null default now())");
const done = new Set((await client.query("select name from lawroute.schema_migrations")).rows.map((r) => r.name));
const dir = path.join(process.cwd(), "db", "migrations");
for (const f of fs.readdirSync(dir).filter((x) => x.endsWith(".sql")).sort()) {
  if (done.has(f)) continue;
  const sql = fs.readFileSync(path.join(dir, f), "utf8");
  await client.query("begin");
  try {
    await client.query(sql);
    await client.query("insert into lawroute.schema_migrations (name) values ($1)", [f]);
    await client.query("commit");
    console.log("applied", f);
  } catch (e) {
    await client.query("rollback");
    console.error("failed", f, e.message);
    process.exit(1);
  }
}
await client.query("alter table lawroute.schema_migrations enable row level security");
await client.end();
console.log("migrations up to date");
