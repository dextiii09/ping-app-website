create extension if not exists pg_cron;
create extension if not exists pg_net;

create table if not exists public.ping_ai_jobs (
  id uuid primary key,
  owner uuid not null references auth.users(id) on delete cascade,
  prompt text check (char_length(prompt) between 1 and 2000),
  status text not null default 'queued' check (status in ('queued', 'running', 'succeeded', 'failed')),
  result text,
  provider text,
  created_at timestamptz not null default now(),
  available_at timestamptz not null default now(),
  finished_at timestamptz,
  lease uuid,
  lease_until timestamptz,
  attempts integer not null default 0
);
create index if not exists ping_ai_jobs_pending on public.ping_ai_jobs (created_at)
  where status in ('queued', 'running');
create index if not exists ping_ai_jobs_owner on public.ping_ai_jobs (owner);
create table if not exists public.ping_ai_attempts (
  lease uuid primary key,
  reserved_at timestamptz not null default clock_timestamp()
);
create index if not exists ping_ai_attempts_time on public.ping_ai_attempts (reserved_at);
create table if not exists public.ping_ai_dispatches (
  token uuid primary key,
  expires_at timestamptz not null default now() + interval '30 seconds'
);

alter table public.ping_ai_jobs enable row level security;
alter table public.ping_ai_attempts enable row level security;
alter table public.ping_ai_dispatches enable row level security;
revoke all on public.ping_ai_jobs, public.ping_ai_attempts, public.ping_ai_dispatches from anon, authenticated;

create or replace function public.ping_ai_status(p_owner uuid, p_id uuid)
returns jsonb language sql set search_path = '' as $$
  select jsonb_build_object('id', id, 'status', status, 'text', result, 'provider', provider)
  from public.ping_ai_jobs where owner = p_owner and id = p_id;
$$;

create or replace function public.ping_ai_my_job(p_id uuid)
returns jsonb language sql security definer set search_path = '' as $$
  select public.ping_ai_status(auth.uid(), p_id);
$$;

create or replace function public.ping_ai_enqueue(p_owner uuid, p_id uuid, p_prompt text)
returns jsonb language plpgsql set search_path = '' as $$
declare existing jsonb;
begin
  perform pg_advisory_xact_lock(179338711);
  existing := public.ping_ai_status(p_owner, p_id);
  if existing is not null then return existing; end if;
  if (select count(*) from public.ping_ai_jobs where owner = p_owner and status in ('queued', 'running')) >= 3
    or (select count(*) from public.ping_ai_jobs where status in ('queued', 'running')) >= 200 then
    return '{"status":"full"}'::jsonb;
  end if;
  insert into public.ping_ai_jobs (id, owner, prompt) values (p_id, p_owner, p_prompt)
    on conflict do nothing;
  return public.ping_ai_status(p_owner, p_id);
end;
$$;

create or replace function public.ping_ai_claim(p_token uuid)
returns table (id uuid, prompt text, lease uuid, attempts integer)
language plpgsql set search_path = '' as $$
declare slots integer;
declare claimed public.ping_ai_jobs%rowtype;
begin
  delete from public.ping_ai_dispatches where token = p_token and expires_at > now();
  if not found then return; end if;
  perform pg_advisory_xact_lock(179338712);
  select least(2, 12 - count(*) filter (where reserved_at > clock_timestamp() - interval '65 seconds'),
    450 - count(*)) into slots
    from public.ping_ai_attempts where reserved_at > clock_timestamp() - interval '24 hours';
  if slots <= 0 then return; end if;

  for claimed in
    select j.* from public.ping_ai_jobs j
    where (j.status = 'queued' and j.available_at <= now())
      or (j.status = 'running' and j.lease_until <= now())
    order by j.created_at, j.id limit slots for update skip locked
  loop
    if claimed.attempts >= 3 or claimed.created_at < now() - interval '20 minutes' then
      update public.ping_ai_jobs j set status = 'failed', prompt = null, finished_at = now()
      where j.id = claimed.id;
      continue;
    end if;
    update public.ping_ai_jobs j set status = 'running', lease = gen_random_uuid(),
      lease_until = now() + interval '75 seconds', attempts = j.attempts + 1
    where j.id = claimed.id returning j.id, j.prompt, j.lease, j.attempts into id, prompt, lease, attempts;
    insert into public.ping_ai_attempts values (lease, clock_timestamp());
    return next;
  end loop;
end;
$$;

create or replace function public.ping_ai_finish(
  p_id uuid, p_lease uuid, p_text text, p_provider text, p_retry_seconds integer
) returns void language sql set search_path = '' as $$
  update public.ping_ai_jobs set
    status = case when p_text is not null then 'succeeded'
      when p_retry_seconds > 0 and attempts < 3 then 'queued' else 'failed' end,
    result = p_text,
    provider = p_provider,
    available_at = now() + make_interval(secs => p_retry_seconds),
    finished_at = case when p_text is not null or p_retry_seconds = 0 or attempts >= 3 then now() end,
    prompt = case when p_text is null and p_retry_seconds > 0 and attempts < 3 then prompt end,
    lease = null,
    lease_until = null
  where id = p_id and lease = p_lease and status = 'running';
$$;

create or replace function public.kick_ping_ai_worker()
returns void language plpgsql set search_path = '' as $$
declare dispatch_token uuid;
begin
  delete from public.ping_ai_dispatches where expires_at <= now();
  if exists (select 1 from public.ping_ai_jobs where (status = 'queued' and available_at <= now())
      or (status = 'running' and lease_until <= now())) then
    update public.ping_ai_jobs set status = 'failed', prompt = null, finished_at = now(), lease = null
      where status in ('queued', 'running') and created_at < now() - interval '20 minutes';
    if (select count(*) from public.ping_ai_attempts where reserved_at > now() - interval '24 hours') >= 450 then
      return;
    end if;
    insert into public.ping_ai_dispatches (token) values (gen_random_uuid()) returning token into dispatch_token;
    perform net.http_post(
      url := 'https://iemhqbzlticeypaeecjd.supabase.co/functions/v1/generate-ai-text',
      body := jsonb_build_object('action', 'work', 'token', dispatch_token),
      timeout_milliseconds := 45000
    );
  end if;
end;
$$;

revoke all on function public.ping_ai_enqueue(uuid, uuid, text), public.ping_ai_status(uuid, uuid),
  public.ping_ai_claim(uuid), public.ping_ai_finish(uuid, uuid, text, text, integer), public.kick_ping_ai_worker()
  from public, anon, authenticated;
grant execute on function public.ping_ai_enqueue(uuid, uuid, text), public.ping_ai_status(uuid, uuid),
  public.ping_ai_claim(uuid), public.ping_ai_finish(uuid, uuid, text, text, integer) to service_role;
revoke all on function public.ping_ai_my_job(uuid) from public, anon;
grant execute on function public.ping_ai_my_job(uuid) to authenticated;
select cron.schedule('ping-ai-worker', '10 seconds', 'select public.kick_ping_ai_worker()');
select cron.schedule('ping-ai-cleanup', '15 * * * *',
  $$delete from public.ping_ai_jobs where finished_at < now() - interval '1 day';
    delete from public.ping_ai_attempts where reserved_at < now() - interval '2 days';$$);
notify pgrst, 'reload schema';
