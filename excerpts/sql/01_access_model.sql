-- Excerpt from Extra Leaf (https://extraleaf.org). The app's full source is private; this file is shown as a sample.
-- Source: supabase/migrations/0001_init.sql and 0005_advisor_fixes.sql (trimmed to the access model)

-- ========== 0001: access helpers, and the same four policies on every kitchen table ==========

-- ---------- access helpers (SECURITY DEFINER: they bypass RLS on purpose, keep them tiny) ----------
create function is_member(k uuid) returns boolean language sql stable security definer set search_path = public as
$$ select exists (select 1 from kitchen_members where kitchen_id = k and user_id = auth.uid()) $$;
create function can_write(k uuid) returns boolean language sql stable security definer set search_path = public as
$$ select exists (select 1 from kitchen_members where kitchen_id = k and user_id = auth.uid() and role in ('owner','editor')) $$;
create function is_owner(k uuid) returns boolean language sql stable security definer set search_path = public as
$$ select exists (select 1 from kitchen_members where kitchen_id = k and user_id = auth.uid() and role = 'owner') $$;

do $$ declare t text;
begin
  foreach t in array array['categories','units','ingredients','ingredient_aliases','pantry','extras','recipes','recipe_lines',
    'recipe_line_options','tags','recipe_tags','recipe_flags','custom_diets','recipe_custom_diets','meal_plan','grocery_checks']
  loop
    execute format('alter table %I enable row level security', t);
    execute format('create policy %I on %I for select using (is_member(kitchen_id))', t || '_r', t);
    execute format('create policy %I on %I for insert with check (can_write(kitchen_id))', t || '_i', t);
    execute format('create policy %I on %I for update using (can_write(kitchen_id)) with check (can_write(kitchen_id))', t || '_u', t);
    execute format('create policy %I on %I for delete using (can_write(kitchen_id))', t || '_d', t);
  end loop;
end $$;

-- ========== 0005: move the helpers out of the API's reach, then re-grant only an allow-list ==========

-- ---------- 3. access helpers into a schema the API does not expose ----------
-- PostgREST only exposes the schemas listed in the project's API settings (public by default), so private.* cannot be called
-- through /rest/v1/rpc. Row-level security still calls the helpers as the signed-in user, which needs EXECUTE and USAGE.
create schema if not exists private;
revoke all on schema private from public, anon;
grant usage on schema private to authenticated;
alter default privileges in schema private revoke execute on functions from public, anon, authenticated;
alter function is_member(uuid)  set schema private;  -- policies and constraints refer to functions by id, so they follow the move
alter function can_write(uuid)  set schema private;
alter function is_owner(uuid)   set schema private;
alter function caller_email()   set schema private;

-- functions that call the helpers by bare name need the new schema on their search path
do $$ declare f regprocedure;
begin
  for f in select p.oid::regprocedure from pg_proc p join pg_namespace n on n.oid = p.pronamespace
           where n.nspname = 'public' and 'search_path=public' = any (p.proconfig)
  loop
    execute format('alter function %s set search_path = public, private', f);
  end loop;
end $$;

-- ---------- 4. privileges: the complete list again ----------
revoke all on all functions in schema public  from public, anon, authenticated;
revoke all on all functions in schema private from public, anon, authenticated;
grant execute on function private.is_member(uuid), private.can_write(uuid), private.is_owner(uuid), private.caller_email() to authenticated;
-- ...then grant execute on exactly the listed public functions (the attack suite checks that list, see 04_attack_tests_sample.sql)
