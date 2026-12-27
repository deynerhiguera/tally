-- Tally cloud sync: the cloud table, row level security and the push function.
-- Applied with `npx supabase db push` (see supabase/README.md). Every statement is idempotent,
-- so it can also be pasted into the SQL editor. Never edit it once pushed: add a new migration.
--
-- Local-first: the Mac and phone apps keep their own SQLite and work offline. This table is
-- only the sync hub. Every row of every synced local table (habits, logs, weekly reviews,
-- focus periods and decisions, goals, goal rules) is one row here, as JSON, with its version.
-- Last write wins per row: the newest `changed_at` (device clock, ms), ties broken by
-- `device_id`. `synced_at` is the server's clock and is what devices pull from, so a device
-- whose clock is off never skips rows. Deletions are tombstones (`deleted_at`), never deletes.

create table if not exists public.tally_rows (
  user_id    uuid        not null default auth.uid() references auth.users (id) on delete cascade,
  kind       text        not null check (kind ~ '^[a-z_]{1,40}$'),
  key        text        not null check (length(key) <= 400),
  data       jsonb       not null check (jsonb_typeof(data) = 'object'),
  changed_at bigint      not null,
  device_id  text        not null check (length(device_id) between 1 and 100),
  deleted_at bigint,
  synced_at  timestamptz not null default clock_timestamp(),
  primary key (user_id, kind, key)
);

comment on table public.tally_rows is
  'Tally sync rows: one per local row (kind + key), last write wins. Written through tally_push_rows.';

-- Pulls read "my rows changed after my cursor".
create index if not exists tally_rows_pull on public.tally_rows (user_id, synced_at);

-- The server stamps every write, whatever the client sends.
create or replace function public.tally_stamp_synced_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.synced_at := clock_timestamp();
  return new;
end;
$$;

drop trigger if exists tally_rows_synced_at on public.tally_rows;
create trigger tally_rows_synced_at
  before insert or update on public.tally_rows
  for each row execute function public.tally_stamp_synced_at();

-- Row level security: each signed-in user sees and writes only their own rows.
-- No delete policy: clients never delete, they write tombstones.
alter table public.tally_rows enable row level security;

drop policy if exists "tally_rows: read own" on public.tally_rows;
create policy "tally_rows: read own" on public.tally_rows
  for select to authenticated
  using (user_id = (select auth.uid()));

drop policy if exists "tally_rows: insert own" on public.tally_rows;
create policy "tally_rows: insert own" on public.tally_rows
  for insert to authenticated
  with check (user_id = (select auth.uid()));

drop policy if exists "tally_rows: update own" on public.tally_rows;
create policy "tally_rows: update own" on public.tally_rows
  for update to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));

-- Push: upserts a batch of rows for the signed-in user. A row only replaces the stored one when
-- it is newer (later changed_at, or the same changed_at and a larger device_id, compared
-- byte by byte like the apps do), so pushing an old edit can never undo a newer one.
-- security invoker: row level security still applies.
create or replace function public.tally_push_rows(rows jsonb)
returns integer
language plpgsql
security invoker
set search_path = ''
as $$
declare
  written integer;
begin
  if auth.uid() is null then
    raise exception 'Sign in to sync.' using errcode = '42501';
  end if;
  if jsonb_typeof(rows) <> 'array' or jsonb_array_length(rows) > 1000 then
    raise exception 'rows must be an array of at most 1000 rows.' using errcode = '22023';
  end if;

  insert into public.tally_rows as t (user_id, kind, key, data, changed_at, device_id, deleted_at)
  select auth.uid(), r.kind, r.key, r.data, r.changed_at, r.device_id, r.deleted_at
  from jsonb_to_recordset(rows) as r(
    kind text, key text, data jsonb, changed_at bigint, device_id text, deleted_at bigint
  )
  on conflict (user_id, kind, key) do update
    set data = excluded.data,
        changed_at = excluded.changed_at,
        device_id = excluded.device_id,
        deleted_at = excluded.deleted_at
    where excluded.changed_at > t.changed_at
       or (excluded.changed_at = t.changed_at
           and excluded.device_id collate "C" > t.device_id collate "C");

  get diagnostics written = row_count;
  return written;
end;
$$;

-- The server clock, so the apps can warn when a device clock is off.
create or replace function public.tally_server_time()
returns timestamptz
language sql
stable
set search_path = ''
as $$
  select now();
$$;

revoke all on function public.tally_push_rows(jsonb) from public, anon;
grant execute on function public.tally_push_rows(jsonb) to authenticated;
revoke all on function public.tally_server_time() from public, anon;
grant execute on function public.tally_server_time() to authenticated;
grant select, insert, update on public.tally_rows to authenticated;
revoke all on public.tally_rows from anon;
