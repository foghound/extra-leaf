-- Excerpt from Extra Leaf (https://extraleaf.org). The app's full source is private; this file is shown as a sample.
-- Source: supabase/migrations/0039_faster_read_policies.sql (complete)

-- 0039_faster_read_policies.sql: apply after 0038. The same read rule, checked once per query instead of once per row.
--
-- Every kitchen table's read policy was private.is_member(kitchen_id): a function call (and a lookup in kitchen_members) for
-- EVERY row a query touches. In a big kitchen the grocery list and "what can I make?" read thousands of recipe lines, so
-- most of their time went on that check. Now the policy is "kitchen_id is one of my kitchens", where my kitchens are looked
-- up once per query. Who can read what does not change: is_member(k) is true exactly when k is in my_kitchens().
-- Measured on a 500-recipe, 3000-ingredient kitchen (local Postgres, signed in as a member): grocery_substitutes 145 ms
-- -> 14 ms, what_can_i_make 157 ms -> 18 ms, grocery_needs 227 ms -> 128 ms.
-- Write policies keep can_write(kitchen_id): writes touch a row or a handful at a time.

create function private.my_kitchens() returns setof uuid language sql stable security definer set search_path = public as
$$ select kitchen_id from kitchen_members where user_id = auth.uid() $$;
revoke all on function private.my_kitchens() from public, anon, authenticated;
grant execute on function private.my_kitchens() to authenticated;   -- policies run as the caller, like is_member (0005)

do $$ declare p record; n int := 0;
begin
  for p in select tablename, policyname from pg_policies
            where schemaname = 'public' and cmd = 'SELECT' and qual = 'private.is_member(kitchen_id)'
  loop
    execute format('alter policy %I on public.%I using (kitchen_id in (select private.my_kitchens()))', p.policyname, p.tablename);
    n := n + 1;
  end loop;
  if n < 19 then raise exception 'expected at least 19 read policies to change, found %', n; end if;
end $$;
-- kitchens itself (its key is id) and the per-person hidden tags
alter policy kitchens_read on kitchens using (id in (select private.my_kitchens()));
alter policy hidden_tags_own_read on hidden_tags using (user_id = auth.uid() and kitchen_id in (select private.my_kitchens()));
