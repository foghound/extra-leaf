# Extra Leaf: threat model

The short version of the security notes I keep in the private repo. Everything listed as covered has tests that try to
break it.

## what I'm protecting

Recipes, ingredient lists, meal plans, pantry contents, and the email addresses of the people in a shared kitchen. It's
not exactly bank data, but kitchens are shared with real people, so the things I actually worry about are:

- someone reading or wrecking a kitchen they don't belong to
- one member of a kitchen harming the others
- the sharing features being used for spam or abuse
- wrong diet information (this one touches allergies)

## who might try something, and how

| Attacker | Can reach | Likely moves |
|---|---|---|
| A stranger with an account | The database, through the public API | Guessing ids, calling functions directly, abusing invites and sharing |
| A member of a shared kitchen | Everything in that kitchen | Deleting or corrupting data, planting content aimed at other members, filling storage |
| Hostile content | Anything imported or shared | Script injection, oversized or malformed data, wrong diet labels |
| A web page in the user's browser | The user's session | Cross-site requests |

**The only trust boundary that really matters:** the browser is untrusted, and Postgres is the only server-side code that sees
ordinary requests. So it's the only place a check can live.

## rules I stick to

1. **No server of our own means no hiding behind the UI.** Anyone can send any JSON to the API. Row-level security decides
   who; constraints decide what. Every limit the forms enforce is also a database constraint.
2. **Never trust a client clock or version.** Versions, timestamps and "edited by" are assigned by the database. A forged
   value is overwritten, not honored.
3. **Treat everyone else's data as hostile**, including a trusted kitchen-mate's. They may have pasted it from a page they
   didn't write.
4. **New functions are private by default.** Every migration ends by revoking everything and re-granting an explicit list,
   and a test fails if that list changes unexpectedly.

## what's covered (all tested)

- **Cross-kitchen access:** reads, writes, moves and deletes by id; editors promoting themselves; viewers writing anything;
  direct calls to internal functions.
- **Content rules as constraints:** lengths, control characters, link schemes, number ranges, tag and colour formats.
- **Size limits** per kitchen, recipe, line and tag, so one member can't fill the database.
- **A 30-day trash** for deleted rows, so a careless (or malicious) editor can't destroy anything for good.
- **Invites and shares** use the account's confirmed email, never a claim inside a token. Invites expire after 14 days.
- **Shares are snapshots** built by the database (a client can't send a made-up one), with expiry and daily limits. Diet
  labels from someone else's kitchen arrive as suggestions, never applied automatically.
- **Column-level grants:** members can change a member's role but not the user it points to; invites can't set their own
  expiry; kitchens can't backdate themselves to dodge limits.
- **Notifications** are written only by database triggers, go to one recipient, and can't be used to message strangers.
- **Staff access** lives in a schema the API can't see and requires a second factor in the session, so a stolen password
  doesn't open the support inbox.
- **Account recovery** gives the same answer whether or not an account exists, and signs out every other session after a
  reset.
- **Account deletion** needs a typed confirmation and a recent password, and refuses to orphan a shared kitchen.
- **Hosting:** strict Content-Security-Policy (own origin plus the one database host, no inline script, no eval, no
  framing), HSTS, nosniff, COOP, Referrer-Policy, Permissions-Policy.

## importing from a link (server-side request forgery)

The scariest feature, since it makes my server go fetch whatever URL someone typed in.

- Signed-in users with a confirmed email only, rate limited per person and overall (enforced in the database)
- http/https only, ports 80/443, no IP literals, no credentials in the URL, no local or internal names
- Every resolved address on every redirect hop must be public (IPv4 and IPv6, including mapped and tunnelled forms)
- At most 3 redirects, a 10-second deadline, 2 MB counted after decompression, HTML and JSON-LD only
- Pages read with a linear scan, no HTML parser; known fields only; text cleaned of control and direction-override
  characters; nothing saved until the person reviews it
- One generic error for every fetch failure, so it can't be used to scan ports
- The function holds no secrets

**Known residual risk:** DNS rebinding between the check and the fetch can't be fully closed without pinning the IP. It's
narrowed by the per-hop checks and by the function having nothing worth stealing.

## push notifications

Devices register only through one function, which caps devices per person and never hands stored keys back. Push endpoints
must belong to a real browser push service (checked in the database and again in the sender), so the sender can't be aimed
anywhere else. Messages are encrypted per device and signed with our VAPID key using WebCrypto only. No third-party push
or analytics service ever sees the content.

## found something?

The public policy is at [extraleaf.org/security](https://extraleaf.org/security), with a `security.txt` pointing to it.
