-- Excerpt from Extra Leaf (https://extraleaf.org). The app's full source is private; this file is shown as a sample.
-- Source: supabase/migrations/0037_plan_items_and_staples.sql (the grocery_needs function only)

-- ==================================================== the grocery list ===================================================
-- Same as 0010, plus: cooked and archived entries are left out, and plan items that point at an ingredient join in (no
-- amount; hidden when the kitchen has it, like any other need, unless "show things I already have").
create or replace function grocery_needs(k uuid, hide boolean default true)
returns table (ingredient_id uuid, kind text, unit_id uuid, qty numeric, qty_max numeric, qty_text text)
language sql stable security invoker set search_path = public as
$$
  with
  entries as (
    select p.id as pid, p.recipe_id, p.choices, p.servings / r.servings as scale
    from meal_plan p join recipes r on r.id = p.recipe_id
    where p.kitchen_id = k and p.cooked_at is null and p.archived_at is null),
  lines as (
    select e.pid, e.scale, e.choices, l.id as line_id
    from entries e join recipe_lines l on l.recipe_id = e.recipe_id
    where not l.optional or coalesce(e.choices -> 'optional' ->> l.id::text, 'true') <> 'false'),
  chosen as (
    select ln.scale, o.ingredient_id, o.qty, o.qty_max, o.unit_id, o.qty_text
    from lines ln
    join recipe_line_options o on o.id = coalesce(
      (select o2.id from recipe_line_options o2 where o2.line_id = ln.line_id and o2.id::text = ln.choices -> 'options' ->> ln.line_id::text),
      (select o3.id from recipe_line_options o3 where o3.line_id = ln.line_id order by o3.position, o3.id limit 1))),
  need as (
    select c.ingredient_id, c.qty * c.scale as qty, c.qty_max * c.scale as qty_max, c.unit_id, c.qty_text,
           u.kind::text as ukind, u.to_base as to_base
    from chosen c left join units u on u.id = c.unit_id),
  items as (
    select distinct p.ingredient_id from meal_plan p
    where p.kitchen_id = k and p.ingredient_id is not null and p.cooked_at is null and p.archived_at is null),
  conv as (
    select n.ingredient_id, n.ukind as kind, sum(n.qty * n.to_base) as base, sum(coalesce(n.qty_max, n.qty) * n.to_base) as base_max
    from need n where n.qty is not null and n.ukind in ('volume', 'weight') and n.to_base is not null
    group by n.ingredient_id, n.ukind),
  disp as (
    select d.ingredient_id, d.kind, d.unit_id, d.to_base from (
      select n.ingredient_id, n.ukind as kind, n.unit_id, n.to_base,
             row_number() over (partition by n.ingredient_id, n.ukind order by count(*) desc, n.to_base desc) as rk
      from need n where n.qty is not null and n.ukind in ('volume', 'weight') and n.to_base is not null
      group by n.ingredient_id, n.ukind, n.unit_id, n.to_base) d where d.rk = 1),
  pan as (
    select p.ingredient_id, p.always_have, (p.always_have or p.qty is null) as have_it,
           case when u.to_base is not null then u.kind::text end as pkind, p.qty * u.to_base as pbase
    from pantry p left join units u on u.id = p.unit_id
    where p.kitchen_id = k),
  conv_after as (
    select c.ingredient_id, c.kind,
           c.base - case when pn.pkind = c.kind then coalesce(pn.pbase, 0) else 0 end as base,
           c.base_max - case when pn.pkind = c.kind then coalesce(pn.pbase, 0) else 0 end as base_max,
           coalesce(pn.pkind = c.kind, false) as subtracted
    from conv c left join pan pn on pn.ingredient_id = c.ingredient_id),
  quant as (
    select ca.ingredient_id, ca.kind as kind, d.unit_id as unit_id,
           round(ca.base / d.to_base, 4) as qty,
           case when ca.base_max <> ca.base then round(ca.base_max / d.to_base, 4) end as qty_max, ''::text as qty_text
    from conv_after ca join disp d on d.ingredient_id = ca.ingredient_id and d.kind = ca.kind
    where not (ca.subtracted and ca.base <= 1e-9)
    union all
    select n.ingredient_id, 'unit', n.unit_id, round(sum(n.qty), 4),
           case when sum(coalesce(n.qty_max, n.qty)) <> sum(n.qty) then round(sum(coalesce(n.qty_max, n.qty)), 4) end, ''
    from need n where n.qty is not null and n.ukind in ('count', 'other') group by n.ingredient_id, n.unit_id
    union all
    select n.ingredient_id, 'each', null::uuid, round(sum(n.qty), 4),
           case when sum(coalesce(n.qty_max, n.qty)) <> sum(n.qty) then round(sum(coalesce(n.qty_max, n.qty)), 4) end, ''
    from need n where n.qty is not null and n.unit_id is null group by n.ingredient_id
    union all
    select distinct n.ingredient_id, 'text', null::uuid, null::numeric, null::numeric, n.qty_text
    from need n where n.qty is null and n.qty_text <> ''),
  had_groups as (select distinct n.ingredient_id from need n where n.qty is not null),
  cand as (
    select n.ingredient_id from need n
    union select it.ingredient_id from items it
    union select i.id from ingredients i where i.kitchen_id = k and i.on_list),
  shown as (
    select c.ingredient_id from cand c
    join ingredients i on i.id = c.ingredient_id
    left join pan pn on pn.ingredient_id = c.ingredient_id
    where not (hide and not i.on_list and coalesce(pn.have_it, false))
      and not (not i.on_list and c.ingredient_id in (select h.ingredient_id from had_groups h)
               and c.ingredient_id not in (select it.ingredient_id from items it)
               and not exists (select 1 from quant q where q.ingredient_id = c.ingredient_id)))
  select q.ingredient_id, q.kind, q.unit_id, q.qty, q.qty_max, q.qty_text
  from quant q where q.ingredient_id in (select s.ingredient_id from shown s)
  union all
  select s.ingredient_id, 'name', null::uuid, null::numeric, null::numeric, ''
  from shown s where not exists (select 1 from quant q where q.ingredient_id = s.ingredient_id)
$$;
