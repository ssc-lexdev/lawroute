-- One-time setup on Supabase, run as "postgres" in the SQL editor.
-- Creates a dedicated least-privilege login role that owns only schema "lawroute".
-- It can share a project with other apps: it gets no access to public, auth or storage.
--
-- Do NOT paste a plaintext password here. Generate a SCRAM-SHA-256 verifier locally
-- (PostgreSQL accepts it in place of a password) and paste only the verifier:
--   node -e "const c=require('crypto'),pw=process.argv[1],s=c.randomBytes(16),k=c.pbkdf2Sync(pw,s,4096,32,'sha256'),h=(x,m)=>c.createHmac('sha256',x).update(m).digest();console.log('SCRAM-SHA-256$4096:'+s.toString('base64')+'$'+c.createHash('sha256').update(h(k,'Client Key')).digest('base64')+':'+h(k,'Server Key').toString('base64'))" "<password>"

create role lawroute_app with login noinherit connection limit 20 password '<SCRAM-SHA-256 verifier>';
grant lawroute_app to postgres;                       -- lets postgres create objects owned by it
create schema if not exists lawroute authorization lawroute_app;
alter role lawroute_app set statement_timeout = '10s';

-- Then, from your machine (session pooler, port 5432):
--   MIGRATION_DATABASE_URL=postgresql://lawroute_app.<project-ref>:<password>@<pooler-host>:5432/postgres npm run db:migrate
-- App runtime (Vercel) uses the transaction pooler, port 6543, same user.
