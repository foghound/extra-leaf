# Extra Leaf: how it's built

**Recipes, meal plans and the grocery list, shared with everyone at your table.** Live (and free, no ads, no tracking) at
[extraleaf.org](https://extraleaf.org).

The app's source is private, because it's a live product with real people's kitchens in it. This repo is the tour: how it's
put together, the decisions behind it, and a handful of real files in [`excerpts/`](excerpts/) so you can see the work and
not just my description of it.

## What it does

A household shares a **kitchen**: recipes, a pantry, a weekly plan, and a grocery list that builds itself from the plan.
Pick five dinners and the list scales every recipe to the servings you need, converts units so "1 cup + 250 ml" becomes one
amount, subtracts what's already in the pantry, and sorts by aisle. Recipes come in from a link, a pasted page or by hand.
Kitchens are shared with roles (head chef, sous chef, commis chef), and one login can belong to several kitchens: home, a
roommate's place, the church potluck crew.

It started life as a desktop app (Python, SQLite, a Qt window) for our own kitchen. Then a friend on a Mac wanted it too,
and packaging a desktop app for every OS turned out to be more hassle than building a website. So, a website.

## Architecture

```mermaid
flowchart LR
    B["Browser<br/>React 19 + TypeScript<br/>(untrusted)"] -->|"REST / RPC with the user's JWT"| PG[("Postgres<br/>row-level security<br/>on every table")]
    B -->|sign in| AUTH["Supabase Auth<br/>+ Turnstile bot check"]
    B -->|"import from a link"| EF["Edge Functions<br/>import-recipe · send-push<br/>digest-email · delete-account"]
    EF -->|"SSRF-guarded fetch"| WEB(("recipe sites"))
    EF --> PG
    PG -->|"pg_cron schedules"| EF
    EF -->|email| RS["Resend"]
    EF -->|"encrypted Web Push"| PUSH(("browser push services"))
    N["Netlify<br/>static build + strict CSP"] -.->|serves| B
```

There's no app server. The browser talks straight to Postgres through Supabase's API, which means anyone can skip my React
forms and send whatever JSON they like. So **every rule lives in the database**: row-level security decides *who* can touch a
row, and constraints decide *what* a row can contain. The frontend is just a nice-looking suggestion.

| Part | What |
|---|---|
| Frontend | React 19, TypeScript, Vite, React Router, TanStack Query |
| Database | Postgres on Supabase: row-level security, 41 migrations (about 4,200 lines of SQL), pg_cron |
| Server code | Supabase Edge Functions (Deno) for the few things a database shouldn't do: fetching web pages, email, push, account deletion |
| Hosting | Netlify, with security headers generated at build time |
| Email / push | Resend; Web Push written from scratch on WebCrypto (RFC 8291 + 8292), no third-party push service |
| PDFs, cards, zips | Drawn on a canvas and written by hand in the browser. No PDF library, nothing uploaded |

## Decisions, and what I said no to

| Decision | Why |
|---|---|
| **Supabase** (Postgres, auth, REST) | The data is relational, and sharing is a permissions problem. Postgres row-level security solves that in SQL, where I can test it |
| **No custom server** | Nothing to host, patch or keep awake. The site is static; the database is the backend |
| **Everything belongs to a kitchen, not a person** | Sharing a whole kitchen is then just adding a member row. Each person gets a personal kitchen at signup |
| **Shared recipes are snapshots** | Sending someone a recipe gives them a copy to import, never read access to your tables |
| **Turned down:** MongoDB, Firebase, Neon, Appwrite, PocketBase | Mongo: no auth, weak joins. Firebase: NoSQL and lock-in. Neon: a database only. The last two: running my own server |

## The database

### One access model, applied everywhere

Three tiny helper functions (`is_member`, `can_write`, `is_owner`) and the same four policies stamped onto every kitchen
table in a loop. Later, the helpers moved into a `private` schema the API doesn't expose, and every migration now ends by
revoking everything and re-granting an explicit allow-list of functions.
[`excerpts/sql/01_access_model.sql`](excerpts/sql/01_access_model.sql)

### Making it fast without making it different

The first read policy called `is_member(kitchen_id)` **once per row**. Fine for a small kitchen, slow for a big one, since
the grocery list reads thousands of recipe lines. Migration 0039 swaps it for "kitchen_id is one of my kitchens", looked up
**once per query**. Same rule, same attack suite passing, and on a test kitchen with 500 recipes and 3,000 ingredients:

| Query | Before | After |
|---|---|---|
| Grocery substitutes | 145 ms | 14 ms |
| "What can I make?" | 157 ms | 18 ms |
| Grocery list | 227 ms | 128 ms |

The migration rewrites the policies by querying `pg_policies` and refuses to finish if it finds fewer than expected, so a
typo can't quietly skip a table. [`excerpts/sql/02_faster_read_policies.sql`](excerpts/sql/02_faster_read_policies.sql)

### The grocery list is a SQL pipeline

`grocery_needs` is one query, built as a chain of CTEs: planned meals, scaled by servings, through optional lines and "or"
choices, converted to base units (ml or g), summed, minus the pantry, then shown in whichever unit the recipes used most.
Counts ("2 cans") and text amounts ("to taste") travel on separate tracks so nothing gets added that shouldn't be. It's
basically a small ETL job that runs every time someone opens the list.
[`excerpts/sql/03_grocery_needs.sql`](excerpts/sql/03_grocery_needs.sql)

## Security, tested like I mean it

There's a written threat model ([`docs/threat-model.md`](docs/threat-model.md)), and every claim in it has a test that tries to
break it. The database suite rebuilds a throwaway Postgres, applies all 41 migrations, and then plays a cast of characters:
an owner, an editor trying to promote herself, a read-only viewer, an unverified account, and Mallory, a stranger who
really wants your recipes.

- **655 attack checks** (every one is an attack; PASS means it was stopped) plus **120 functional checks**
- A **privilege audit** written as tests: anonymous users can run nothing; signed-in users can run *exactly* the listed
  functions; every table has RLS and a policy; every definer function pins its `search_path`; no one can `TRUNCATE`
  (which skips RLS entirely)
- A live audit query that runs the same privilege checks against the real project

My favorite catch: the local test database was more locked down than real Supabase, which grants new functions to
signed-in users by default. Once I made the test stub mimic Supabase, two internal functions turned out to be callable
from the API, one of which could read any recipe. Fixed, and now the stub behaves like production so that can't silently
come back. [`excerpts/sql/04_attack_tests_sample.sql`](excerpts/sql/04_attack_tests_sample.sql)

## Fun problems

**Reading an ingredient line.** "1 1/2 cups flour, sifted", "2 15oz. cans black beans", "1 can + 2/3 cup evaporated milk",
"2 large eggs and 2 yolks, room temperature". The parser pulls out quantity, range, unit, package size, name and note, and
splits two ingredients on one line. It's conservative on purpose: anything it doesn't understand stays in the name for a
human to fix, because guessing wrong on a recipe is worse than not guessing. "Half and half" and "salt and pepper" stay in
one piece. The same name-matching logic also exists in SQL, and both are tested against the same list so they can't drift.
[`excerpts/ts/parse.ts`](excerpts/ts/parse.ts) · [tests](excerpts/ts/parse.test.ts)

**Importing from a link without becoming a proxy.** Fetching a URL a user typed is a classic way to get your server
pointed at things it shouldn't touch (server-side request forgery). The import checks the URL, then checks every address
it resolves to on every redirect hop (IPv4 and IPv6, including the sneaky mapped and tunnelled forms), caps size, time
and redirects, gives one generic error for every failure so it can't be used to scan ports, and reads pages without an
HTML parser. If a site blocks us, you can paste the page instead, and it's read in your browser and never sent anywhere.
[`excerpts/ts/urlGuard.ts`](excerpts/ts/urlGuard.ts)

**Turning rows back into words.** The database hands back numbers; [`excerpts/ts/grocery.ts`](excerpts/ts/grocery.ts) turns
them into "2 cups + 1 can" and rolls "or" substitutes up across recipes.

## Testing, in numbers

| Suite | Count |
|---|---|
| Database attack checks | 655 |
| Database functional checks | 120 |
| Frontend unit tests (`node --test`) | 203, across 23 files |

## What's in this repo

```
docs/threat-model.md          what I protect, from whom, and how
excerpts/sql/                 access model, the RLS speed-up, the grocery pipeline, a slice of the attack suite
excerpts/ts/                  ingredient parser (+ tests), SSRF guard, grocery formatting
```

The excerpts are copied as-is from the private repo, so they'll reference files that aren't here. They're meant to be
read, not run.

## Contact

Built by Samuel Percy-Smith. Found a security issue on the live site? The policy is at
[extraleaf.org/security](https://extraleaf.org/security).
