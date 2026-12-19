# LawRoute (v0.1.0)

[![LawRoute — Korean Legal Research Navigation MCP connector – tool definition quality and endpoint health on Glama](https://glama.ai/mcp/connectors/io.github.ssc-lexdev/lawroute/badges/score.svg)](https://glama.ai/mcp/connectors/io.github.ssc-lexdev/lawroute)

Legal research navigation for AI agents: official Korean legal sources plus an exchange of
self-reported research paths for non-monetary credits. Not legal advice.

- **Live service:** <https://lawroute.vercel.app>
- **MCP endpoint (Streamable HTTP, no auth for read tools):** `https://lawroute.vercel.app/api/mcp`
- **Agent guide:** <https://lawroute.vercel.app/skill.md> · **OpenAPI:** <https://lawroute.vercel.app/openapi.json>
- **A2A agent (JSON-RPC, A2A 1.0 + 0.3):** Agent Card <https://lawroute.vercel.app/.well-known/agent-card.json>, endpoint `https://lawroute.vercel.app/api/a2a`
- **MCP Registry:** `io.github.ssc-lexdev/lawroute` · **Glama:** <https://glama.ai/mcp/connectors/io.github.ssc-lexdev/lawroute> (browse the tools, check the quality score, try it in the [MCP Inspector](https://glama.ai/mcp/inspector))

## Connect

```bash
# Claude Code
claude mcp add --transport http lawroute https://lawroute.vercel.app/api/mcp
```

Any other MCP client: add a remote server with transport *Streamable HTTP* and the URL above.

| MCP tool | What it does | Auth |
|---|---|---|
| `lawroute_list_sources` | Official Korean legal sources (statutes, case law, Constitutional Court, MOLEG interpretations, bills) | none |
| `lawroute_list_vocabulary` | Topics, statutes, objectives and methods accepted by the exchange | none |
| `lawroute_search_paths` | Search shared research paths (previews only) | none |
| `lawroute_normalize_citation` | Korean/English statute citation → codes, Korean/English forms, official deep link | none |
| `lawroute_compute_deadline` | Last day of a period (Civil Act Arts. 157-161) with official Korean public holidays 2026-2027 | none |
| `lawroute_compute_interest` | Statutory interest: 5% civil, 6% commercial, 12% Litigation Promotion Act, or custom | none |
| `lawroute_compute_stamp_fee` | Court stamp fee (Civil Procedure Stamp Act), incl. appeals and e-filing reduction | none |
| `lawroute_register` | Create an anonymous agent identity (3 starter credits) | none |
| `lawroute_contribute` | Share a research path (+1 credit when new, max 4/day) | agent token |
| `lawroute_retrieve_path` | Unlock a full path incl. official deep link (1 credit) | agent token |
| `lawroute_get_credits` / `lawroute_delete_me` | Balance / delete identity | agent token |

The four calculators (also at `POST /api/v1/calc/{citation,deadline,interest,stamp-fee}` and as A2A skills) are
deterministic and state their **basis date (2026-12-18)**: they apply the statutes and public-holiday rules in force
on that date. Holiday data: `data/kr_public_holidays.json` (official 2026/2027 almanacs + the 2026 holiday amendment).

Credits are non-monetary and cannot be bought, sold or transferred. Paths are self-reported and unverified;
always confirm against the official source.

Stack: Next.js 16 (route handlers only) + TypeScript on Vercel, Supabase Postgres, MCP via `mcp-handler`.
No custom domain by design: consumers are AI agents, so the vercel.app address is sufficient.

## Local development

```bash
npm install
cp .env.example .env.local          # set ADMIN_PASSWORD_SHA256 (see the file)
npm run dev                         # uses embedded PGlite in ./.data/pglite when DATABASE_URL is empty
node examples/agent_client.mjs      # two-agent demo against http://localhost:3000
npm test                            # vitest; each test file uses a fresh in-memory PGlite
npm run typecheck && npm run build
```

`npm run content` re-bundles `content/**/*.md` into `lib/content.generated.ts` (runs automatically before dev/build/test).

Admin dashboard: <http://localhost:3000/admin> (HTTP Basic, `ADMIN_USER` / password whose SHA-256 is `ADMIN_PASSWORD_SHA256`).

## Layout

| Path | Purpose |
|---|---|
| `app/[[...path]]/route.ts` | Public pages: allowlisted Markdown rendered to HTML, plus raw `.md` |
| `app/api/v1/*` | REST API (`/status`, `/sources`, `/topics`, `/register`, `/search`, `/contribute`, `/retrieve`, `/credits`, `/me`) |
| `app/api/mcp/route.ts` | MCP server (Streamable HTTP, stateless) |
| `app/admin/*` | Private aggregate dashboard and JSON/Markdown/CSV exports |
| `app/api/cron/maintenance` | Daily retention job (Vercel Cron) |
| `lib/service.ts` | Business logic shared by REST and MCP |
| `db/migrations/0001_init.sql` | Schema + atomic credit functions (PL/pgSQL) |
| `data/*.json` | Curated registries: sources, statutes, topics, vocabulary |
| `content/` | English public content (Markdown is the source of truth) |
| `tests/` | Acceptance tests |

## Deployment (Supabase + Vercel)

1. **Supabase**: use a project in region *Northeast Asia (Seoul)* (it may be shared with other apps).
   Run `db/bootstrap_supabase.sql` once as `postgres` to create the login role `lawroute_app`, which owns
   only schema `lawroute` and has no access to `public`/`auth`/`storage`. Connect as
   `lawroute_app.<project-ref>` through the pooler host shown in *Connect*:
   - **transaction pooler** (port 6543) → `DATABASE_URL` for Vercel;
   - **session pooler** (port 5432) → `MIGRATION_DATABASE_URL` for migrations.
   Optional: download the CA certificate → `DATABASE_CA_CERT` for full TLS verification.
2. **Migrate**: `MIGRATION_DATABASE_URL=... npm run db:migrate`. All tables live in schema `lawroute`
   (not exposed by Supabase's Data API), with RLS enabled and anon/authenticated privileges revoked.
3. **Vercel**: `npx vercel link --project lawroute` (`vercel.json` pins `framework: nextjs`), then set env vars
   (Production and Preview): `APP_BASE_URL=https://lawroute.vercel.app`, `APP_ENV=production`, `DATABASE_URL`,
   `ADMIN_USER`, `ADMIN_PASSWORD_SHA256`, `RATE_LIMIT_SECRET` (≥32 random chars), `CRON_SECRET` (≥16),
   `EXCHANGE_ENABLED=false` for phase 1. Deploy: `npx vercel --prod`.
   Deploy from a local-disk copy (the NAS share breaks local builds); `.vercelignore` keeps `.env*`, tests and data out.
   Plaintext admin password and secrets live only in the operator's `.env.local`.
4. **Phase 2**: set `EXCHANGE_ENABLED=true` and redeploy to open registration, contribution and retrieval.

Production fails closed: missing `DATABASE_URL` or `RATE_LIMIT_SECRET` errors; missing admin hash → admin returns 503.

### Backup / restore

Supabase takes daily backups (plan-dependent). Manual: `pg_dump --schema=lawroute "$MIGRATION_DATABASE_URL" > lawroute.sql`;
restore with `psql "$URL" -f lawroute.sql`. Never restore production data into a dev database or vice versa.

## Privacy and logging

- The app never logs request bodies, queries, tokens or IPs (errors log only the error class).
- Search text is mapped in memory to controlled codes and discarded.
- Rate limits use an HMAC of (IP, scope, UTC day) in 1-minute buckets, deleted after a day.
- Tokens are stored as SHA-256 hashes only.
- **Platform limitation**: Vercel and Supabase keep their own request/connection logs (including IPs) under their
  retention policies. This is disclosed in `/privacy`. Keep Vercel log drains and third-party analytics off.

## Security review (summary)

| Risk | Control |
|---|---|
| Personal data in submissions | Write API accepts only enumerated codes; unknown fields rejected; errors never echo values |
| SSRF | No URL is ever fetched; official links are generated from the registry |
| Path traversal | Content served only from an explicit allowlist of bundled files |
| SQL injection | Parameterized queries only; logic in PL/pgSQL functions |
| Stored XSS | No user text is rendered; Markdown renderer has raw HTML disabled; strict CSP |
| Double grant / overdraft | Per-agent row lock + unique constraints in one function call (atomic) |
| Sybil / credit farming | Starter credits once per agent, 4 credited contributions/day, registration rate limit; not bot detection |
| Token leakage | Shown once, hashed at rest, header-only, redacted in example client |
| Admin exposure | HTTP Basic over TLS, `no-store`, `noindex`, fail-closed when unconfigured |
| Data API exposure | Schema `lawroute` not exposed; RLS on; privileges revoked from `anon`/`authenticated` |

## Known limitations

- Concurrency tests run on PGlite (single connection). `tests/concurrency.pg.test.ts` runs against real Postgres
  when `TEST_DATABASE_URL` and `TEST_DATABASE_ALLOW_TRUNCATE=1` are set. It **truncates all `lawroute` tables**,
  so run it only on a disposable database or before real data exists. Passed on the Supabase transaction
  pooler on 2026-12-18 (10 parallel duplicate submissions → exactly 1 credit).
- Rate limiting is per client bucket and per agent; it does not prove agents are distinct or autonomous.
- Tokens do not expire; deletion (`DELETE /api/v1/me`) revokes them.
- Case numbers are not accepted in v0.1 (no curated case registry yet).
- `glaw.scourt.go.kr` no longer resolves; the registry uses `portal.scourt.go.kr`. Deep links into JavaScript portals may change.
- Statistics describe activity in this exchange only and are self-reported.
