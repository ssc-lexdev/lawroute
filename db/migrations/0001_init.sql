-- LawRoute v0.1 schema. All objects live in schema "lawroute", which is NOT exposed
-- through Supabase's PostgREST API. RLS is enabled with no policies (deny-all for
-- anon/authenticated); the application connects with a server-side role.

-- Supabase: the schema is pre-created and owned by the app role (db/bootstrap_supabase.sql).
do $$ begin if not exists (select 1 from pg_namespace where nspname = 'lawroute') then execute 'create schema lawroute'; end if; end $$;

create table lawroute.agents (
  id               uuid primary key,
  token_hash       text not null unique,
  created_at       timestamptz not null default now(),
  last_activity_at timestamptz not null default now(),
  balance          integer not null default 0 check (balance >= 0),
  active           boolean not null default true,
  channel          text not null default 'UNKNOWN'
);

create table lawroute.registration_keys (
  key_hash   text primary key,
  agent_id   uuid references lawroute.agents(id) on delete set null,
  expires_at timestamptz not null
);

create table lawroute.research_paths (
  id              uuid primary key,
  canonical_hash  text not null unique,
  owner_id        uuid references lawroute.agents(id) on delete set null,
  jurisdiction    text not null,
  category        text not null,
  topic_code      text not null,
  objective       text not null,
  source_id       text not null,
  method_code     text not null,
  statute_code    text,
  article_ref     text,
  initial_outcome text not null,
  obs_found       integer not null default 0,
  obs_not_found   integer not null default 0,
  obs_uncertain   integer not null default 0,
  created_at      timestamptz not null default now()
);
create index research_paths_topic_idx on lawroute.research_paths (topic_code);
create index research_paths_category_idx on lawroute.research_paths (category);
create index research_paths_statute_idx on lawroute.research_paths (statute_code);

create table lawroute.observations (
  agent_id         uuid not null references lawroute.agents(id) on delete cascade,
  path_id          uuid not null references lawroute.research_paths(id) on delete cascade,
  day              date not null,
  reported_outcome text not null,
  primary key (agent_id, path_id, day)
);
create index observations_day_idx on lawroute.observations (day);

create table lawroute.unlocks (
  agent_id   uuid not null references lawroute.agents(id) on delete cascade,
  path_id    uuid not null references lawroute.research_paths(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (agent_id, path_id)
);
create index unlocks_agent_time_idx on lawroute.unlocks (agent_id, created_at);

create table lawroute.credit_ledger (
  id         bigint generated always as identity primary key,
  agent_id   uuid not null references lawroute.agents(id) on delete cascade,
  delta      integer not null check (delta <> 0),
  reason     text not null check (reason in ('STARTER', 'CONTRIBUTION', 'REDEMPTION')),
  ref_id     text not null,
  created_at timestamptz not null default now(),
  unique (agent_id, reason, ref_id)
);
create index credit_ledger_agent_time_idx on lawroute.credit_ledger (agent_id, reason, created_at);

create table lawroute.agent_activity_days (
  agent_id uuid not null references lawroute.agents(id) on delete cascade,
  day      date not null,
  primary key (agent_id, day)
);
create index agent_activity_day_idx on lawroute.agent_activity_days (day);

-- Aggregate counters. dimension is always a controlled code, never raw input.
create table lawroute.daily_stats (
  day       date not null,
  metric    text not null,
  dimension text not null default '',
  count     bigint not null default 0,
  primary key (day, metric, dimension)
);

-- Short-lived rate-limit buckets. bucket_key is an HMAC, never a raw IP.
create table lawroute.rate_buckets (
  bucket_key   text not null,
  window_start timestamptz not null,
  count        integer not null default 0,
  primary key (bucket_key, window_start)
);

-- ---------------------------------------------------------------- functions

create or replace function lawroute.utc_today() returns date
language sql stable as $$ select (now() at time zone 'utc')::date $$;

create or replace function lawroute.bump(p_metric text, p_dim text, p_n bigint)
returns void language sql as $$
  insert into lawroute.daily_stats (day, metric, dimension, count)
  values (lawroute.utc_today(), p_metric, coalesce(p_dim, ''), p_n)
  on conflict (day, metric, dimension) do update set count = lawroute.daily_stats.count + excluded.count;
$$;

create or replace function lawroute.touch(p_agent uuid) returns void
language sql as $$
  insert into lawroute.agent_activity_days (agent_id, day) values (p_agent, lawroute.utc_today())
  on conflict do nothing;
  update lawroute.agents set last_activity_at = now() where id = p_agent;
$$;

create or replace function lawroute.rate_hit(p_key text, p_window_seconds integer, p_limit integer)
returns boolean language plpgsql as $$
declare
  v_ws timestamptz := to_timestamp(floor(extract(epoch from now()) / p_window_seconds) * p_window_seconds);
  v_count integer;
begin
  insert into lawroute.rate_buckets (bucket_key, window_start, count) values (p_key, v_ws, 1)
  on conflict (bucket_key, window_start) do update set count = lawroute.rate_buckets.count + 1
  returning count into v_count;
  return v_count <= p_limit;
end $$;

create or replace function lawroute.register_agent(
  p_key_hash text, p_token_hash text, p_agent_id uuid, p_channel text, p_starter integer, p_key_ttl_seconds integer
) returns jsonb language plpgsql as $$
begin
  delete from lawroute.registration_keys where key_hash = p_key_hash and expires_at < now();
  insert into lawroute.registration_keys (key_hash, agent_id, expires_at)
  values (p_key_hash, null, now() + make_interval(secs => p_key_ttl_seconds))
  on conflict (key_hash) do nothing;
  if not found then
    return jsonb_build_object('status', 'replay');
  end if;

  insert into lawroute.agents (id, token_hash, balance, channel)
  values (p_agent_id, p_token_hash, p_starter, p_channel);
  update lawroute.registration_keys set agent_id = p_agent_id where key_hash = p_key_hash;

  if p_starter > 0 then
    insert into lawroute.credit_ledger (agent_id, delta, reason, ref_id) values (p_agent_id, p_starter, 'STARTER', 'starter');
    perform lawroute.bump('credits_starter', '', p_starter);
  end if;
  perform lawroute.bump('registrations', '', 1);
  perform lawroute.bump('registrations_by_channel', p_channel, 1);
  perform lawroute.touch(p_agent_id);
  return jsonb_build_object('status', 'created', 'agent_id', p_agent_id, 'balance', p_starter);
end $$;

create or replace function lawroute.contribute(
  p_agent uuid, p_new_path_id uuid, p_hash text,
  p_jurisdiction text, p_category text, p_topic text, p_objective text, p_source text, p_method text,
  p_statute text, p_article text, p_outcome text, p_daily_cap integer
) returns jsonb language plpgsql as $$
declare
  v_balance integer;
  v_path uuid;
  v_new boolean := false;
  v_today date := lawroute.utc_today();
  v_day_start timestamptz := (lawroute.utc_today())::timestamp at time zone 'utc';
  v_credited_today integer;
begin
  -- Row lock serializes all credit operations of one agent (daily cap + balance).
  select balance into v_balance from lawroute.agents where id = p_agent and active for update;
  if not found then
    return jsonb_build_object('status', 'unauthorized');
  end if;

  select id into v_path from lawroute.research_paths where canonical_hash = p_hash;
  if v_path is null then
    select count(*) into v_credited_today from lawroute.credit_ledger
     where agent_id = p_agent and reason = 'CONTRIBUTION' and created_at >= v_day_start;
    if v_credited_today >= p_daily_cap then
      return jsonb_build_object('status', 'daily_limit', 'balance', v_balance);
    end if;
    insert into lawroute.research_paths
      (id, canonical_hash, owner_id, jurisdiction, category, topic_code, objective, source_id, method_code,
       statute_code, article_ref, initial_outcome)
    values (p_new_path_id, p_hash, p_agent, p_jurisdiction, p_category, p_topic, p_objective, p_source, p_method,
            p_statute, p_article, p_outcome)
    on conflict (canonical_hash) do nothing
    returning id into v_path;
    if v_path is not null then
      v_new := true;
    else
      select id into v_path from lawroute.research_paths where canonical_hash = p_hash;
    end if;
  end if;

  if v_new then
    insert into lawroute.credit_ledger (agent_id, delta, reason, ref_id) values (p_agent, 1, 'CONTRIBUTION', v_path::text);
    update lawroute.agents set balance = balance + 1 where id = p_agent;
    perform lawroute.bump('paths_accepted', '', 1);
    perform lawroute.bump('paths_accepted_by_category', p_category, 1);
    perform lawroute.bump('credits_contribution', '', 1);
  else
    perform lawroute.bump('contributions_duplicate', '', 1);
  end if;

  -- First admissible observation per agent/path/UTC day.
  insert into lawroute.observations (agent_id, path_id, day, reported_outcome)
  values (p_agent, v_path, v_today, p_outcome) on conflict do nothing;
  if found then
    update lawroute.research_paths set
      obs_found = obs_found + (p_outcome = 'FOUND')::int,
      obs_not_found = obs_not_found + (p_outcome = 'NOT_FOUND')::int,
      obs_uncertain = obs_uncertain + (p_outcome = 'UNCERTAIN')::int
     where id = v_path;
    perform lawroute.bump('observations', '', 1);
    perform lawroute.bump('observation_category', p_category, 1);
    perform lawroute.bump('observation_topic', p_topic, 1);
    perform lawroute.bump('observation_objective', p_objective, 1);
    perform lawroute.bump('observation_source', p_source, 1);
    perform lawroute.bump('observation_outcome', p_outcome, 1);
    if p_statute is not null then
      perform lawroute.bump('observation_statute', p_statute, 1);
      if p_article is not null then
        perform lawroute.bump('observation_article', p_statute || ':' || p_article, 1);
      end if;
    end if;
  end if;

  perform lawroute.touch(p_agent);
  select balance into v_balance from lawroute.agents where id = p_agent;
  return jsonb_build_object(
    'status', case when v_new then 'accepted' else 'duplicate' end,
    'path_id', v_path, 'credits_awarded', case when v_new then 1 else 0 end, 'balance', v_balance);
end $$;

create or replace function lawroute.retrieve(p_agent uuid, p_path uuid, p_daily_cap integer)
returns jsonb language plpgsql as $$
declare
  v_balance integer;
  v_owner uuid;
  v_category text;
  v_day_start timestamptz := (lawroute.utc_today())::timestamp at time zone 'utc';
  v_paid_today integer;
begin
  select balance into v_balance from lawroute.agents where id = p_agent and active for update;
  if not found then
    return jsonb_build_object('status', 'unauthorized');
  end if;
  select owner_id, category into v_owner, v_category from lawroute.research_paths where id = p_path;
  if not found then
    return jsonb_build_object('status', 'not_found', 'balance', v_balance);
  end if;
  perform lawroute.touch(p_agent);
  if v_owner = p_agent then
    return jsonb_build_object('status', 'ok', 'charged', 0, 'access', 'OWN_CONTRIBUTION', 'balance', v_balance);
  end if;
  if exists (select 1 from lawroute.unlocks where agent_id = p_agent and path_id = p_path) then
    return jsonb_build_object('status', 'ok', 'charged', 0, 'access', 'ALREADY_UNLOCKED', 'balance', v_balance);
  end if;
  select count(*) into v_paid_today from lawroute.unlocks where agent_id = p_agent and created_at >= v_day_start;
  if v_paid_today >= p_daily_cap then
    return jsonb_build_object('status', 'daily_limit', 'balance', v_balance);
  end if;
  if v_balance < 1 then
    return jsonb_build_object('status', 'insufficient', 'balance', v_balance);
  end if;
  insert into lawroute.unlocks (agent_id, path_id) values (p_agent, p_path);
  insert into lawroute.credit_ledger (agent_id, delta, reason, ref_id) values (p_agent, -1, 'REDEMPTION', p_path::text);
  update lawroute.agents set balance = balance - 1 where id = p_agent returning balance into v_balance;
  perform lawroute.bump('paid_retrievals', '', 1);
  perform lawroute.bump('paid_retrievals_by_category', v_category, 1);
  perform lawroute.bump('credits_redeemed', '', 1);
  return jsonb_build_object('status', 'ok', 'charged', 1, 'access', 'PAID', 'balance', v_balance);
end $$;

create or replace function lawroute.delete_agent(p_agent uuid) returns boolean
language plpgsql as $$
begin
  update lawroute.research_paths set owner_id = null where owner_id = p_agent;
  delete from lawroute.agents where id = p_agent;
  if found then
    perform lawroute.bump('agents_deleted', '', 1);
    return true;
  end if;
  return false;
end $$;

create or replace function lawroute.maintenance(p_retention_days integer) returns jsonb
language plpgsql as $$
declare
  v_cutoff date := lawroute.utc_today() - p_retention_days;
  v_obs integer; v_act integer; v_keys integer; v_rate integer;
begin
  delete from lawroute.observations where day < v_cutoff; get diagnostics v_obs = row_count;
  delete from lawroute.agent_activity_days where day < v_cutoff; get diagnostics v_act = row_count;
  delete from lawroute.registration_keys where expires_at < now(); get diagnostics v_keys = row_count;
  delete from lawroute.rate_buckets where window_start < now() - interval '1 day'; get diagnostics v_rate = row_count;
  return jsonb_build_object('observations_deleted', v_obs, 'activity_days_deleted', v_act,
                            'registration_keys_deleted', v_keys, 'rate_buckets_deleted', v_rate, 'cutoff', v_cutoff);
end $$;

-- ---------------------------------------------------------------- lockdown

alter table lawroute.agents enable row level security;
alter table lawroute.registration_keys enable row level security;
alter table lawroute.research_paths enable row level security;
alter table lawroute.observations enable row level security;
alter table lawroute.unlocks enable row level security;
alter table lawroute.credit_ledger enable row level security;
alter table lawroute.agent_activity_days enable row level security;
alter table lawroute.daily_stats enable row level security;
alter table lawroute.rate_buckets enable row level security;

revoke execute on all functions in schema lawroute from public;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke all on schema lawroute from anon';
    execute 'revoke all on all tables in schema lawroute from anon';
    execute 'revoke all on all functions in schema lawroute from anon';
  end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    execute 'revoke all on schema lawroute from authenticated';
    execute 'revoke all on all tables in schema lawroute from authenticated';
    execute 'revoke all on all functions in schema lawroute from authenticated';
  end if;
end $$;
