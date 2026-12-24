-- Sandbox migration. No tenant is activated by installing this file.
-- Existing accounts must not be activated until a coordinated cutover and
-- reconciliation is verified. This migration does not recalculate history.
begin;

create table if not exists public.stock_sync_v1_tenants (
  owner_id uuid primary key,
  epoch uuid not null default gen_random_uuid()
);
alter table public.stock_sync_v1_tenants enable row level security;
revoke all on public.stock_sync_v1_tenants from public, anon, authenticated;

create or replace function public.stock_sync_epoch_v1()
returns text language sql stable security definer set search_path = ''
as $$
  select epoch::text from public.stock_sync_v1_tenants where owner_id = auth.uid()
$$;
revoke all on function public.stock_sync_epoch_v1() from public, anon;
grant execute on function public.stock_sync_epoch_v1() to authenticated;

-- Private archive; authenticated clients can request metadata for their own
-- tombstones, but not read original document content from the archive.
create table if not exists public.sync_deletion_v1 (
  seq bigint generated always as identity primary key,
  owner_id uuid not null,
  table_name text not null check (table_name in ('coupons','leads','priceLists','recurringExpenses')),
  row_id bigint not null,
  archived_data jsonb,
  deleted_at timestamptz not null default clock_timestamp(),
  unique (owner_id, table_name, row_id)
);
alter table public.sync_deletion_v1 enable row level security;
revoke all on public.sync_deletion_v1 from public, anon, authenticated;

create or replace function public.sync_v1_tombstone_page(p_after bigint)
returns table(seq bigint, table_name text, row_id bigint, deleted_at timestamptz)
language sql stable security definer set search_path = ''
as $$
  select d.seq, d.table_name, d.row_id, d.deleted_at
  from public.sync_deletion_v1 d
  where d.owner_id = auth.uid() and d.seq > coalesce(p_after, 0)
    and exists (select 1 from public.stock_sync_v1_tenants t where t.owner_id = auth.uid())
  order by d.seq limit 250
$$;
revoke all on function public.sync_v1_tombstone_page(bigint) from public, anon;
grant execute on function public.sync_v1_tombstone_page(bigint) to authenticated;

create or replace function public.sync_v1_archive(p_table text, p_id bigint, p_expected text, p_epoch text)
returns text language plpgsql security definer set search_path = ''
as $$
declare
  v_owner uuid := auth.uid();
  original_data jsonb;
begin
  if v_owner is null or not exists (
    select 1 from public.stock_sync_v1_tenants where owner_id = v_owner and epoch::text = p_epoch
  ) then raise exception 'sync archive: tenant not enabled'; end if;
  if p_table is null or p_table not in ('coupons','leads','priceLists','recurringExpenses')
     or p_id is null or p_id < 1 or p_expected is null then
    raise exception 'sync archive: record type requires separate reconciliation';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(v_owner::text || ':' || p_table || ':' || p_id::text, 0));
  if exists (select 1 from public.sync_deletion_v1 d where d.owner_id = v_owner and d.table_name = p_table and d.row_id = p_id) then
    return 'already_archived';
  end if;
  execute format('select data from public.%I where owner_id = $1 and id = $2 for update', p_table)
    into original_data using v_owner, p_id;
  if original_data is not null and coalesce(original_data->>'updatedAt', original_data->>'createdAt', '') is distinct from p_expected then
    return 'conflict';
  end if;
  insert into public.sync_deletion_v1 (owner_id, table_name, row_id, archived_data)
    values (v_owner, p_table, p_id, original_data);
  execute format('delete from public.%I where owner_id = $1 and id = $2', p_table)
    using v_owner, p_id;
  return 'archived';
end;
$$;
revoke all on function public.sync_v1_archive(text,bigint,text,text) from public, anon;
grant execute on function public.sync_v1_archive(text,bigint,text,text) to authenticated;

create or replace function public.stock_v1_guard_write()
returns trigger language plpgsql security definer set search_path = ''
as $$
declare
  v_epoch text;
  incoming jsonb;
  prior jsonb;
  opening jsonb;
  origins jsonb;
  stocks jsonb;
  actor record;
  branch record;
  origin jsonb;
  previous jsonb;
  stock_field jsonb;
begin
  if tg_op = 'DELETE' then
    -- An ordinary REST delete cannot carry an operation ID or check for
    -- conflicting writes. Never silently discard a synced document.
    select epoch::text into v_epoch from public.stock_sync_v1_tenants where owner_id = old.owner_id;
    if v_epoch is not null and tg_table_name not in ('coupons','leads','priceLists','recurringExpenses') then
      raise exception 'stock sync v1: delete requires reconciliation';
    end if;
    if v_epoch is not null then
      if not exists (
        select 1 from public.sync_deletion_v1 d where d.owner_id = old.owner_id
          and d.table_name = tg_table_name and d.row_id = old.id
      ) then raise exception 'stock sync v1: delete requires reconciliation'; end if;
    end if;
    return old;
  end if;

  select epoch::text into v_epoch from public.stock_sync_v1_tenants where owner_id = new.owner_id;
  if v_epoch is null then return new; end if;
  if tg_op = 'UPDATE' and new.owner_id is distinct from old.owner_id then
    raise exception 'stock sync v1: owner change forbidden';
  end if;
  if new.data->>'_syncEpoch' is distinct from v_epoch then
    raise exception 'stock sync v1: update all devices first';
  end if;
  if tg_table_name in ('coupons','leads','priceLists','recurringExpenses') then
    perform pg_advisory_xact_lock(hashtextextended(new.owner_id::text || ':' || tg_table_name || ':' || new.id::text, 0));
    if exists (select 1 from public.sync_deletion_v1 d where d.owner_id = new.owner_id
      and d.table_name = tg_table_name and d.row_id = new.id) then
      -- A delayed upsert may come from an out-of-date device. The tombstone
      -- page tells it that the change was not accepted without breaking a batch.
      return null;
    end if;
  end if;
  if tg_table_name = 'invoices' and tg_op = 'UPDATE' then
    if (new.data #>> '{lifecycleV1,id}') is distinct from (old.data #>> '{lifecycleV1,id}') then
      if new.data #>> '{lifecycleV1,id}' is null
        or (new.data #>> '{lifecycleV1,predecessor}') is distinct from (old.data #>> '{lifecycleV1,id}')
        or (new.data #>> '{lifecycleV1,fromStatus}') is distinct from (old.data->>'status')
      then raise exception 'invoice lifecycle: conflicting saved revision'; end if;
      if new.data #>> '{lifecycleV1,kind}' = 'cancel' and old.data->>'status' = 'active' and new.data->>'status' = 'cancelled' then
        null;
      elsif new.data #>> '{lifecycleV1,kind}' = 'restore' and old.data->>'status' = 'cancelled' and new.data->>'status' = 'active' then
        null;
      elsif new.data #>> '{lifecycleV1,kind}' = 'edit' and old.data->>'status' = 'active' and new.data->>'status' = 'active'
          and (new.data->>'editRevision')::bigint = coalesce((old.data->>'editRevision')::bigint,0) + 1 then
        null;
      else raise exception 'invoice lifecycle: invalid transition'; end if;
    elsif (new.data->>'status') is distinct from (old.data->>'status')
        and ('cancelled' in (new.data->>'status', old.data->>'status')) then
      raise exception 'invoice lifecycle: cancellation or restoration requires a recorded operation';
    elsif coalesce(old.data->>'updatedAt', old.data->>'createdAt', '') >
          coalesce(new.data->>'updatedAt', new.data->>'createdAt', '') then
      -- A retry from a stale device cannot roll a newer row back.
      return old;
    end if;
  end if;
  new._at := clock_timestamp();

  -- For the upsert's conflict UPDATE to see the marker, keep it through the
  -- BEFORE INSERT phase. It is an epoch identifier, not a secret.
  if tg_table_name = 'auditLog' and tg_op = 'UPDATE' and old.data->>'reviewKind' in ('operation-review-v1', 'operation-review-receipt-v1')
     and old.data is distinct from new.data then
    raise exception 'stock sync v1: existing review receipt is immutable';
  end if;
  if tg_table_name <> 'items' then return new; end if;

  incoming := new.data->'stockSyncV1';
  if incoming is not null and incoming->>'epoch' is distinct from v_epoch then
    raise exception 'stock sync v1: stale inventory epoch';
  end if;
  if tg_op = 'UPDATE' then
    prior := old.data->'stockSyncV1';
    if prior is not null and prior->>'epoch' = v_epoch then
      opening := prior->'opening';
      origins := prior->'origins';
    else
      opening := coalesce(old.data->'stocks', '{}'::jsonb);
      origins := '{}'::jsonb;
    end if;
    if coalesce(old.data->>'updatedAt', old.data->>'createdAt', '') >
       coalesce(new.data->>'updatedAt', new.data->>'createdAt', '') then
      new.data := old.data || jsonb_build_object('_syncEpoch', v_epoch);
    end if;
  else
    opening := coalesce(incoming->'opening', new.data->'stocks', '{}'::jsonb);
    origins := '{}'::jsonb;
  end if;

  for actor in select key, value from jsonb_each(coalesce(incoming->'origins', '{}'::jsonb)) loop
    origin := actor.value;
    previous := origins->actor.key;
    if coalesce((origin->>'seq')::bigint, 0) <= 0 or jsonb_typeof(origin->'byBranch') is distinct from 'object' then
      raise exception 'stock sync v1: invalid stock operation';
    end if;
    if previous is null or (origin->>'seq')::bigint > (previous->>'seq')::bigint then
      origins := jsonb_set(origins, array[actor.key], origin, true);
    end if;
  end loop;

  stocks := opening;
  for stock_field in select value from jsonb_each(origins) loop
    for branch in select key, value from jsonb_each_text(stock_field->'byBranch') loop
      stocks := jsonb_set(stocks, array[branch.key],
        to_jsonb(round(coalesce((stocks->>branch.key)::numeric, 0) + branch.value::numeric, 9)), true);
    end loop;
  end loop;
  new.data := new.data || jsonb_build_object('stocks', stocks, 'stockSyncV1',
    jsonb_build_object('epoch', v_epoch, 'opening', opening, 'origins', origins));
  new._at := clock_timestamp();
  return new;
end;
$$;
revoke all on function public.stock_v1_guard_write() from public, anon, authenticated;

do $$
declare t text;
begin
  foreach t in array array[
    'items','customers','suppliers','invoices','payments','stockMoves',
    'expenses','recurringExpenses','employees','empRecords','users','branches',
    'lines','transactions','profiles','auditLog','deliveries','requests',
    'productions','accounts','journalEntries','installmentPlans','leads',
    'priceLists','coupons','assets','payslips','projects','workOrders',
    'repVisits','cashCloses','settings'
  ] loop
    execute format('drop trigger if exists stock_v1_guard on public.%I', t);
    execute format('create trigger stock_v1_guard before insert or update or delete on public.%I for each row execute function public.stock_v1_guard_write()', t);
  end loop;
end;
$$;

commit;
