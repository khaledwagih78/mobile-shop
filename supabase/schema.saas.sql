-- ============================================================================
-- Multi-tenant SaaS schema (self-signup)
-- Apply to a FRESH Supabase project. See:
--   docs/superpowers/specs/2026-12-02-multi-tenant-saas-design.md
--
-- Every synced table is (owner_id, id, data jsonb, _at) with a COMPOSITE
-- primary key (owner_id, id). owner_id defaults to the signed-in user, and
-- Row Level Security restricts every row to its owner:
--     USING (owner_id = auth.uid()) WITH CHECK (owner_id = auth.uid())
-- There is NO anon access to any table (storefront + repair-status deferred),
-- NO shared `backups` storage bucket, and NO public_catalog / repair_status.
--
-- Tenant table list MUST stay in sync with SYNC_TABLES in src/sync.js.
-- ============================================================================

-- Tenant data tables: {owner_id, id bigint, data jsonb, _at}
do $$
declare
  t text;
  tenant_tables text[] := array[
    'items','customers','suppliers','invoices','payments','stockMoves',
    'expenses','recurringExpenses','employees','empRecords','users','branches',
    'lines','transactions','profiles','auditLog','deliveries','requests',
    'productions','accounts','journalEntries','installmentPlans','leads',
    'priceLists','coupons','assets','payslips','projects','workOrders',
    'repVisits','cashCloses'
  ];
begin
  foreach t in array tenant_tables loop
    execute format($f$
      create table if not exists public.%I (
        owner_id uuid not null default auth.uid(),
        id       int8  not null,
        data     jsonb,
        _at      timestamptz not null default now(),
        primary key (owner_id, id)
      );
    $f$, t);

    execute format('alter table public.%I enable row level security;', t);

    -- single policy covering select/insert/update/delete for the owner only
    execute format('drop policy if exists tenant_all on public.%I;', t);
    execute format($p$
      create policy tenant_all on public.%I
        for all to authenticated
        using (owner_id = auth.uid())
        with check (owner_id = auth.uid());
    $p$, t);

    -- no anon access
    execute format('revoke all on public.%I from anon;', t);
  end loop;
end $$;

-- Settings: keyed by (owner_id, key)
create table if not exists public.settings (
  owner_id uuid not null default auth.uid(),
  key      text not null,
  data     jsonb,
  _at      timestamptz not null default now(),
  primary key (owner_id, key)
);
alter table public.settings enable row level security;
drop policy if exists tenant_all on public.settings;
create policy tenant_all on public.settings
  for all to authenticated
  using (owner_id = auth.uid())
  with check (owner_id = auth.uid());
revoke all on public.settings from anon;

-- NOTE (manual, Supabase dashboard, not SQL):
--   Authentication → Providers → Email: enable signups, keep "Confirm email" ON
--   (owner decision). signUp returns no session until the email is confirmed;
--   the app shows a "check your email" screen and writes nothing to the cloud
--   until a session exists, so owner_id default = auth.uid() is always set.
--   Authentication → URL Configuration: set Site URL to the web app and add it
--   to the redirect allow-list so the confirmation link opens the app.
