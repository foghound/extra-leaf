<p align="center">
  <img src="docs/img/screens/home.png" alt="Extra Leaf's home screen" width="720">
</p>

# Extra Leaf

## why I made it

My recipes were scattered across websites, notes and photos, dinner requests got lost in texts, and my grocery lists were
all named "untitled document (final) (final v2)". So I built a database I could query for the week's recipes and get a
shopping list back. Then a (very clunky) frontend so my husband could use it. Then friends wanted it. A lot of rewrites
later, it's Extra Leaf: recipes, meal plans and a grocery list, shared with the people you cook with. It's free, with no
ads or tracking, at [extraleaf.org](https://extraleaf.org).

## what it's good for

- **Households:** everyone sees the same recipes, plan and grocery list, and anyone can ask for a meal or pick who's
  cooking.
- **Teens and picky eaters:** give them a view-only role. They can see everything and request meals, but can't delete
  your recipes.
- **Roommates:** one grocery list that updates on everyone's phone while you shop.
- **Groups:** a separate kitchen for the church potluck or the friend group. One login, as many kitchens as you need.
- **Weeknights:** "what can I make?" checks what's in your kitchen, and any recipe scales to the servings you need.

| | |
|---|---|
| ![The weekly plan](docs/img/screens/plan.png) | ![The grocery list](docs/img/screens/grocery.png) |
| ![A recipe](docs/img/screens/recipe.png) | ![The people in a kitchen](docs/img/screens/people.png) |

## how it's built

![How Extra Leaf fits together](docs/img/architecture.png)

React and TypeScript on the front, Postgres on Supabase on the back, hosted on Netlify. There's no app server: the browser
talks to the database directly. That means anyone could skip the UI and send whatever they want, so every rule lives in
the database (row-level security for who can see what, constraints for what's allowed in).

I went with Supabase because the data is relational and sharing is really a permissions problem, which Postgres handles
well. I passed on Firebase (NoSQL, lock-in), MongoDB (no auth, weak joins) and anything that meant running my own server.

## the database

![Everything belongs to a kitchen](docs/img/kitchens.png)

Every row belongs to a kitchen, not a person, so sharing a kitchen is just adding a member with a role. The same access
policies get applied to every table in a loop.
[`01_access_model.sql`](excerpts/sql/01_access_model.sql)

![The grocery list pipeline](docs/img/grocery-pipeline.png)

The grocery list is one query: a chain of CTEs that scales, converts, totals and subtracts the pantry.
[`03_grocery_needs.sql`](excerpts/sql/03_grocery_needs.sql)

![RLS speed-up](docs/img/rls-speedup.png)

My first access policy checked membership on every row, which got slow in big kitchens. Switching to one check per query
kept the same rule and made two of the heaviest queries about 10x faster.
[`02_faster_read_policies.sql`](excerpts/sql/02_faster_read_policies.sql)

## testing

I wrote a [threat model](docs/threat-model.md) and then tests that try to break it. The database tests build a fresh
Postgres, run all 41 migrations, and then try to get at data they shouldn't as a stranger, a view-only member, an editor
trying to promote themselves, and so on.

- 655 attack checks and 120 functional checks on the database
- 203 unit tests on the frontend
- a privilege audit that fails if any table is missing row-level security or any function is callable that shouldn't be

Best bug these caught: Supabase lets signed-in users call new functions by default, and my local test database didn't
work that way. Once I made it match, two internal functions turned out to be callable from the API, and one could read
any recipe. Fixed, and the tests now run against a setup that matches production.
[`04_attack_tests_sample.sql`](excerpts/sql/04_attack_tests_sample.sql)

## a few other things I liked building

- **[An ingredient parser](excerpts/ts/parse.ts)** that turns "2 15oz. cans black beans, drained" into an amount, unit,
  package size, name and note, and leaves anything it's unsure about for a person to fix.
  [Tests](excerpts/ts/parse.test.ts).
- **[A URL guard](excerpts/ts/urlGuard.ts)** for importing recipes from a link, so the import can't be pointed at private
  or internal addresses (server-side request forgery).
- **Web push, PDFs and recipe cards** built without third-party services or libraries, so kitchen data isn't handed off
  to anyone else.

The app's full source is private since it's live and people use it. The files in [`excerpts/`](excerpts/) are copied
as-is from it, so they reference files that aren't here.

Built by Samuel Percy-Smith. Security issues: [extraleaf.org/security](https://extraleaf.org/security).
