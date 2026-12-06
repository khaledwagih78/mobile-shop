-- Lightweight sync check for the multi-tenant SaaS project (run once in the SQL
-- Editor; safe to re-run). One call returns, for the signed-in shop only, each
-- table's row count and how many rows changed since `since`:
--   { "items": [2003, 0], "invoices": [10, 1], ..., "settings": [17, 0] }
-- The app then downloads only the changed tables, and fetches a table's ids for
-- deletion checks only when its count differs from the device's. Without this
-- function the app falls back to checking every table (slower, more traffic).
--
-- SECURITY INVOKER + RLS: it runs as the calling user, and also filters on
-- owner_id = auth.uid(), so a shop only ever sees its own counts. anon cannot call it.
create or replace function public.sync_status(since timestamptz default null)
returns jsonb
language plpgsql
stable
security invoker
set search_path = public
as $$
declare
  t text;
  total bigint;
  changed bigint;
  result jsonb := '{}'::jsonb;
  tables text[] := array[
    'items','customers','suppliers','invoices','payments','stockMoves','expenses',
    'recurringExpenses','employees','empRecords','users','branches','lines',
    'transactions','profiles','auditLog','deliveries','requests','productions',
    'accounts','journalEntries','installmentPlans','leads','priceLists','coupons',
    'assets','payslips','projects','workOrders','repVisits','cashCloses','settings'
  ];
begin
  if auth.uid() is null then
    raise exception 'not signed in';
  end if;
  foreach t in array tables loop
    execute format(
      'select count(*), count(*) filter (where $1 is not null and _at >= $1) from public.%I where owner_id = auth.uid()',
      t
    ) into total, changed using since;
    result := result || jsonb_build_object(t, jsonb_build_array(total, coalesce(changed, 0)));
  end loop;
  return result;
end;
$$;

revoke all on function public.sync_status(timestamptz) from public, anon;
grant execute on function public.sync_status(timestamptz) to authenticated;
