-- Excerpt from Extra Leaf (https://extraleaf.org). The app's full source is private; this file is shown as a sample.
-- Source: supabase/tests/02_adversarial.sql (the harness, sections 1-2 and 10-11 of 40+)

-- Adversarial tests for the Postgres layer. Run on a fresh database after 00_auth_stub.sql, 0001_init.sql, 0002_hardening.sql
-- (supabase/tests/run.ps1 does all of it). Every test is an attack; PASS means the attack was stopped.
-- Characters: O owner, E editor, V viewer, M a signed-in stranger, U unverified email, anon = not signed in.
reset role;
create schema if not exists t;
grant usage on schema t to anon, authenticated;
create or replace function t.ok(label text, cond boolean) returns void language plpgsql as
$$ begin raise notice '% : %', case when coalesce(cond, false) then 'PASS' else 'FAIL' end, label; end $$;
create or replace function t.fails(label text, stmt text) returns void language plpgsql as
$$ begin
  begin execute stmt; raise notice 'FAIL : % (statement succeeded)', label;
  exception when others then raise notice 'PASS : % [%]', label, left(sqlerrm, 70); end;
end $$;
-- row-level security hides rows instead of raising errors, so count what the statement returned or changed
create or replace function t.rows(label text, stmt text, expected bigint) returns void language plpgsql as
$$ declare n bigint;
begin
  begin execute stmt; get diagnostics n = row_count;
    raise notice '% : % [rows=%]', case when n = expected then 'PASS' else 'FAIL' end, label, n;
  exception when others then raise notice 'FAIL : % (error: %)', label, left(sqlerrm, 70); end;
end $$;
create or replace function t.login(uid uuid, mail text, r text default 'authenticated') returns void language plpgsql as
$$ begin
  perform set_config('request.jwt.claims', json_build_object('sub', uid, 'email', mail)::text, false);
  execute format('set role %I', r);
end $$;
grant execute on all functions in schema t to anon, authenticated;

-- ---------- cast ----------
insert into auth.users (email) values ('owner@x.com'), ('editor@x.com'), ('viewer@x.com'), ('mallory@x.com'), ('target@x.com');
insert into auth.users (email, email_confirmed_at) values ('unverified@x.com', null);
select id as o from auth.users where email = 'owner@x.com' \gset
select id as e from auth.users where email = 'editor@x.com' \gset
select id as v from auth.users where email = 'viewer@x.com' \gset
select id as m from auth.users where email = 'mallory@x.com' \gset
select id as tg from auth.users where email = 'target@x.com' \gset
select id as u from auth.users where email = 'unverified@x.com' \gset
select kitchen_id as ko from kitchen_members where user_id = :'o' \gset
select kitchen_id as km from kitchen_members where user_id = :'m' \gset
select set_config('app.ko', :'ko', false);

select t.login(:'o', 'owner@x.com');
insert into kitchen_invites (kitchen_id, email, role, invited_by) values (:'ko', 'editor@x.com', 'editor', :'o'), (:'ko', 'viewer@x.com', 'viewer', :'o');
select t.login(:'e', 'editor@x.com'); select accept_invite(id) from kitchen_invites where email = 'editor@x.com';
select t.login(:'v', 'viewer@x.com'); select accept_invite(id) from kitchen_invites where email = 'viewer@x.com';
select t.login(:'o', 'owner@x.com');
insert into ingredients (kitchen_id, name) values (:'ko', 'victim onion'), (:'ko', 'victim chicken');
insert into recipes (kitchen_id, name) values (:'ko', 'Victim secret recipe') returning id as rv \gset
insert into recipe_lines (kitchen_id, recipe_id, position) values (:'ko', :'rv', 1) returning id as lv \gset
insert into recipe_line_options (kitchen_id, line_id, ingredient_id, qty) select :'ko', :'lv', id, 2 from ingredients where name = 'victim onion';
insert into recipe_line_options (kitchen_id, line_id, position, ingredient_id) select :'ko', :'lv', 2, id from ingredients where name = 'victim chicken';
select id as iv from ingredients where kitchen_id = :'ko' and name = 'victim onion' \gset
update ingredients set diet_class = 'plant' where id = :'iv';
insert into kitchen_invites (kitchen_id, email, role, invited_by) values (:'ko', 'target@x.com', 'editor', :'o') returning id as inv_target \gset
insert into kitchen_invites (kitchen_id, email, role, invited_by) values (:'ko', 'unverified@x.com', 'editor', :'o') returning id as inv_unv \gset

-- ==================== 1. a stranger (M) ====================
select t.login(:'m', 'mallory@x.com');
do $$ declare tb text; n bigint; bad text := '';
begin
  foreach tb in array array['categories','units','ingredients','ingredient_aliases','pantry','extras','recipes','recipe_lines','recipe_line_options',
    'tags','recipe_tags','recipe_flags','custom_diets','recipe_custom_diets','meal_plan','grocery_checks','trash']
  loop
    execute format('select count(*) from %I where kitchen_id = $1::uuid', tb) using current_setting('app.ko') into n;
    if n > 0 then bad := bad || tb || ' '; end if;
  end loop;
  perform t.ok('M can read nothing of the victim kitchen in any of 17 tables' || case when bad = '' then '' else ' (leaks: ' || bad || ')' end, bad = '');
end $$;
select t.rows('M sees only her own kitchen', 'select 1 from kitchens', 1);
select t.rows('M sees only her own membership', 'select 1 from kitchen_members', 1);
select t.rows('M cannot find the victim recipe by its id', format('select 1 from recipes where id = %L', :'rv'), 0);
select t.rows('M cannot update the victim recipe by id', format($$with x as (update recipes set name = 'pwned' where id = %L returning 1) select * from x$$, :'rv'), 0);
select t.rows('M cannot delete the victim recipe by id', format($$with x as (delete from recipes where id = %L returning 1) select * from x$$, :'rv'), 0);
select t.rows('M cannot delete victim ingredients by id', format($$with x as (delete from ingredients where id = %L returning 1) select * from x$$, :'iv'), 0);
select t.fails('M cannot insert an ingredient into the victim kitchen', format($$insert into ingredients (kitchen_id, name) values (%L, 'planted')$$, :'ko'));
select t.fails('M cannot insert a recipe into the victim kitchen', format($$insert into recipes (kitchen_id, name) values (%L, 'planted')$$, :'ko'));
select t.fails('M cannot add herself as a member', format($$insert into kitchen_members values (%L, %L, 'owner')$$, :'ko', :'m'));
select t.fails('M cannot invite herself', format($$insert into kitchen_invites (kitchen_id, email, role, invited_by) values (%L, 'mallory@x.com', 'viewer', %L)$$, :'ko', :'m'));
select t.fails('M cannot call load_example_data on the victim kitchen', format($$select load_example_data(%L, array['egg'])$$, :'ko'));
select t.fails('M cannot share the victim recipe', format($$select share_recipe(%L, 'mallory@x.com')$$, :'rv'));
select t.fails('M cannot purge the victim trash', format($$select purge_trash(%L, 0)$$, :'ko'));
select t.fails('M cannot accept an invite meant for someone else', format($$select accept_invite(%L)$$, :'inv_target'));
select t.rows('M cannot run grocery_needs on the victim kitchen', format($$select * from grocery_needs(%L, false)$$, :'ko'), 0);
select t.rows('M cannot run what_can_i_make on the victim kitchen', format($$select * from what_can_i_make(%L, 99)$$, :'ko'), 0);
select t.rows('M cannot read the diet views across kitchens', 'select 1 from recipe_diet_effective union all select 1 from recipe_diet_conflicts', 0);
select t.rows('M cannot read other people''s invites', 'select 1 from kitchen_invites', 0);
insert into ingredients (kitchen_id, name) values (:'km', 'mallory thing');
select t.fails('M cannot move her own row into the victim kitchen', format($$update ingredients set kitchen_id = %L where name = 'mallory thing'$$, :'ko'));
select t.fails('M cannot create a kitchen directly', $$insert into kitchens (name) values ('mine')$$);
select t.fails('M cannot delete a kitchen, not even her own', format($$delete from kitchens where id = %L$$, :'km'));
select t.fails('M cannot create tables', $$create table evil (x int)$$);
select t.fails('M cannot create schemas', $$create schema evil$$);
select t.fails('M cannot truncate (TRUNCATE would bypass row-level security)', $$truncate recipes$$);
select t.fails('M cannot write seed data', $$insert into seed_ingredients values ('evil', 'x', 'plant', 'x')$$);
select t.fails('M cannot read the auth tables', $$select * from auth.users$$);

-- ==================== 2. an editor (E) trying to escalate or tamper ====================
select t.login(:'e', 'editor@x.com');
select t.rows('E cannot promote herself in the victim kitchen', format($$with x as (update kitchen_members set role = 'owner' where user_id = %L and kitchen_id = %L returning 1) select * from x$$, :'e', :'ko'), 0);
select t.fails('E cannot add members', format($$insert into kitchen_members values (%L, %L, 'editor')$$, :'ko', :'m'));
select t.rows('E cannot remove the owner', format($$with x as (delete from kitchen_members where user_id = %L returning 1) select * from x$$, :'o'), 0);
select t.rows('E cannot rename the kitchen', format($$with x as (update kitchens set name = 'hijacked' where id = %L returning 1) select * from x$$, :'ko'), 0);
select t.fails('E cannot delete the kitchen', format($$delete from kitchens where id = %L$$, :'ko'));
select t.fails('E cannot invite people', format($$insert into kitchen_invites (kitchen_id, email, role, invited_by) values (%L, 'a@b.co', 'viewer', %L)$$, :'ko', :'e'));
select t.rows('E cannot read the invites sent to other people (only her own, already accepted)', 'select 1 from kitchen_invites where email <> ''editor@x.com''', 0);
select t.fails('E cannot write the derived auto_rank column (claiming "vegan")', format($$update recipes set auto_rank = 0 where id = %L$$, :'rv'));
select t.fails('E cannot insert a recipe with a forged auto_rank', format($$insert into recipes (kitchen_id, name, auto_rank) values (%L, 'forged', 0)$$, :'ko'));
select t.fails('E cannot write trash', format($$insert into trash (kitchen_id, table_name, row_data) values (%L, 'recipes', '{}')$$, :'ko'));
select t.rows('E cannot purge trash by deleting it', 'with x as (delete from trash returning 1) select * from x', 0);

select version as v0 from recipes where id = :'rv' \gset
update recipes set equipment = 'x' where id = :'rv';
select t.ok('version is bumped by the server on a real edit', (select version from recipes where id = :'rv') = :v0 + 1);
select t.ok('updated_by is the editor, set by the server', (select updated_by from recipes where id = :'rv') = :'e');
select t.fails('E cannot set the version column on recipes', format($$update recipes set version = 9999 where id = %L$$, :'rv'));
update ingredients set updated_by = :'m', version = 5000, updated_at = '2000-01-01' where id = :'iv';
select t.ok('forged version / updated_by / updated_at on an ordinary table are overwritten, not honoured',
  (select version < 100 and updated_by is distinct from :'m' and updated_at > '2020-01-01' from ingredients where id = :'iv'));
update ingredients set location = 'Fridge', updated_by = :'m', version = 5000 where id = :'iv';
select t.ok('...and when a real edit comes with forged values the server still assigns them',
  (select version < 100 and updated_by = :'e' from ingredients where id = :'iv'));
insert into ingredients (kitchen_id, name, version, updated_at) values (:'ko', 'fresh', 77, '2000-01-01');
select t.ok('inserted rows start at version 1 with a server timestamp', (select version = 1 and updated_at > now() - interval '1 minute' from ingredients where name = 'fresh'));
select version as v1 from recipes where id = :'rv' \gset
update ingredients set diet_class = 'meat' where name = 'victim chicken';
select t.ok('reclassifying an ingredient changes the recipe''s auto_rank but does NOT bump its version (no false conflicts)',
  (select version from recipes where id = :'rv') = :v1 and (select auto_rank from recipes where id = :'rv') = 3);
select version as seen from recipes where id = :'rv' \gset
update recipes set instructions = 'B was first' where id = :'rv';
select t.rows('a stale writer (compare-and-set on version) changes zero rows: that is the conflict signal',
  format($$with x as (update recipes set instructions = 'A is stale' where id = %L and version = %s returning 1) select * from x$$, :'rv', :seen), 0);
select t.rows('a writer holding the current version succeeds',
  format($$with x as (update recipes set instructions = 'A merged' where id = %L and version = (select version from recipes where id = %L) returning 1) select * from x$$, :'rv', :'rv'), 1);


-- ... sections 3-9 ...

-- ==================== 10. privilege audit (catches an accidental grant in a future migration) ====================
reset role;
select t.ok('anon can execute NO function in the public schema',
  not exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and has_function_privilege('anon', p.oid, 'execute')
              and not exists (select 1 from pg_depend d where d.objid = p.oid and d.deptype = 'e')));
select t.ok('anon holds no privilege on any public table or view',
  not exists (select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relkind in ('r', 'v')
              and (has_table_privilege('anon', c.oid, 'select') or has_table_privilege('anon', c.oid, 'insert') or has_table_privilege('anon', c.oid, 'update') or has_table_privilege('anon', c.oid, 'delete'))));
select t.ok('signed-in users can execute exactly the intended functions: ' || (select string_agg(p.proname::text, ',' order by p.proname) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and has_function_privilege('authenticated', p.oid, 'execute') and not exists (select 1 from pg_depend d where d.objid = p.oid and d.deptype = 'e')),
  (select array_agg(p.proname::text order by p.proname) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and has_function_privilege('authenticated', p.oid, 'execute') and not exists (select 1 from pg_depend d where d.objid = p.oid and d.deptype = 'e'))
  = array['accept_invite','am_i_admin','claim_import','clear_plan','copy_recipe_to_kitchen','copy_shared_recipe','create_kitchen','decline_invite','delete_kitchen','diet_rank','finish_shopping','get_shared_recipe',
          'grocery_needs','grocery_substitutes','kitchen_people','load_example_data','mark_cooked','merge_categories','merge_ingredients','merge_tags','merge_units','my_invites','ok_email','ok_num',
          'ok_text','ok_url','prepare_account_deletion','purge_trash','recipe_history','restore_trash','roll_plan','save_push_subscription','save_recipe','set_plan_week','share_recipe','use_substitute',
          'what_can_i_make']);
select t.ok('signed-in users cannot TRUNCATE, REFERENCE or TRIGGER any table (TRUNCATE ignores row-level security)',
  not exists (select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relkind = 'r'
              and (has_table_privilege('authenticated', c.oid, 'truncate') or has_table_privilege('authenticated', c.oid, 'references') or has_table_privilege('authenticated', c.oid, 'trigger'))));
select t.ok('signed-in users cannot create objects in the public schema', not has_schema_privilege('authenticated', 'public', 'create'));
select t.ok('every SECURITY DEFINER function pins its search_path (no hijacking)',
  not exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.prosecdef
              and not exists (select 1 from unnest(coalesce(p.proconfig, '{}')) c where c like 'search_path=%')));
select t.ok('every public table has row-level security on',
  not exists (select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relkind = 'r' and not c.relrowsecurity));
select t.ok('every public table has at least one policy (RLS with none silently denies everything, or hides a mistake)',
  not exists (select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relkind = 'r'
              and not exists (select 1 from pg_policies p where p.schemaname = 'public' and p.tablename = c.relname)));
select t.ok('no policy trusts a token claim for identity',
  not exists (select 1 from pg_policies where schemaname = 'public' and (coalesce(qual, '') || coalesce(with_check, '')) ilike '%jwt()%'));
select t.ok('every view runs with the caller''s privileges (security_invoker)',
  not exists (select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relkind = 'v'
              and not coalesce('security_invoker=true' = any (c.reloptions), false)));
select t.ok('no policy is open to everyone except the read-only seed list',
  not exists (select 1 from pg_policies where schemaname = 'public' and qual = 'true' and tablename <> 'seed_ingredients'));

select t.ok('the diet views are read-only for signed-in users',
  not exists (select 1 from information_schema.role_table_grants where grantee = 'authenticated' and table_schema = 'public'
              and table_name in ('recipe_diet_effective', 'recipe_diet_conflicts') and privilege_type <> 'SELECT'));

-- ==================== 11. internal machinery cannot be called from the API ====================
select t.login(:'e', 'editor@x.com');
select t.fails('diet_sync is not callable', format($$select diet_sync(%L, true)$$, :'rv'));
select t.fails('to_trash is not callable', $$select to_trash()$$);
select t.fails('bump_version is not callable', $$select bump_version()$$);
select t.fails('handle_new_user is not callable', $$select handle_new_user()$$);
select t.fails('recipe_snapshot is not callable (it bypasses row-level security)', format($$select recipe_snapshot(%L)$$, :'rv'));
select t.fails('seed_kitchen_defaults is not callable', $$select seed_kitchen_defaults()$$);
select t.fails('limit_per_kitchen is not callable', $$select limit_per_kitchen()$$);
select t.fails('copy_from_snapshot is not callable (it skips permission checks)', format($$select copy_from_snapshot('{}'::jsonb, %L)$$, :'ko'));

