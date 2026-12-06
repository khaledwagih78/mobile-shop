-- ============================================================================
-- Two-tenant isolation acceptance test for the multi-tenant SaaS schema.
-- Run in the Supabase SQL editor of the SaaS project.
--
-- It impersonates two tenants (the same `authenticated` role + JWT `sub` claim
-- mechanism PostgREST uses for real API calls), plus `anon`, and then ends with
-- RAISE EXCEPTION — which prints the results AND rolls back every change, so it
-- leaves no test data behind. Expected values are printed beside each result.
-- ============================================================================
do $$
declare
  ta uuid := '11111111-1111-1111-1111-111111111111';
  tb uuid := '22222222-2222-2222-2222-222222222222';
  r_a_own        int;
  r_b_sees_a     int;
  r_b_write_as_a text := 'blocked';
  r_same_id      text := 'no';
  r_b_update_a   int;
  r_b_delete_a   int;
  r_settings     text := 'blocked';
  r_anon         text := 'denied';
  n              int;
begin
  -- Tenant A writes a row (owner_id defaults to auth.uid() = A)
  set local role authenticated;
  perform set_config('request.jwt.claims',
    json_build_object('sub', ta, 'role', 'authenticated')::text, true);
  insert into public.items (id, data) values (900001, '{"name":"A item"}');
  select count(*) into r_a_own from public.items where id = 900001;

  -- Tenant B tries to see / forge / change / delete A's data
  perform set_config('request.jwt.claims',
    json_build_object('sub', tb, 'role', 'authenticated')::text, true);
  select count(*) into r_b_sees_a from public.items where id = 900001;

  begin
    insert into public.items (owner_id, id, data) values (ta, 900002, '{"name":"forged"}');
    r_b_write_as_a := 'ALLOWED';
  exception when others then r_b_write_as_a := 'blocked';
  end;

  begin
    insert into public.items (id, data) values (900001, '{"name":"B item, same id"}');
    r_same_id := 'yes';
  exception when others then r_same_id := 'no: ' || sqlerrm;
  end;

  update public.items set data = '{"name":"hacked"}' where id = 900001 and owner_id = ta;
  get diagnostics r_b_update_a = row_count;

  delete from public.items where id = 900001 and owner_id = ta;
  get diagnostics r_b_delete_a = row_count;

  begin
    insert into public.settings (owner_id, key, data) values (ta, 'bizName', '{"value":"forged"}');
    r_settings := 'ALLOWED';
  exception when others then r_settings := 'blocked';
  end;

  -- Anonymous (publishable key, no login)
  reset role;
  set local role anon;
  begin
    select count(*) into n from public.items;
    r_anon := 'READ ' || n;
  exception when others then r_anon := 'denied';
  end;
  reset role;

  raise exception 'ISOLATION RESULTS | A sees own=% (want 1) | B sees A=% (want 0) | B write as A=% (want blocked) | same id in both tenants=% (want yes) | B update A rows=% (want 0) | B delete A rows=% (want 0) | B forge A settings=% (want blocked) | anon read=% (want denied)',
    r_a_own, r_b_sees_a, r_b_write_as_a, r_same_id, r_b_update_a, r_b_delete_a, r_settings, r_anon;
end $$;
