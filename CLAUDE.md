# Q-worship — working notes

Conventions and open work. See `FOLDER_STRUCTURE_GUIDE.md` for the feature-slice
rules; this file covers the subscription and billing system specifically.

---

## Client architecture (enforced, do not regress)

Three rules, verified by grep at the end of each change:

1. **No API calls in components.** Components call hooks; hooks call
   `lib/*Api.ts`; those call `lib/apiResult.ts`. A component should never hold
   a `Response` or decide what "failed" means.
2. **No cross-feature imports.** `features/a` may not import from
   `features/b`. Shared UI lives in `components/`, shared data in `lib/` and
   `hooks/`.
3. **Keep files small.** Everything added in the account/billing rework is
   under ~210 lines. The 943-line profile page this replaced is the warning.

```
lib/apiResult.ts → lib/{user,organization,billing,account}Api.ts
                 → hooks/use{CurrentUser,Organization,Subscription,Billing,Branches}.ts
                 → components
```

### Surface colours

Account and billing surfaces use tokens in `tailwind.config.ts`, sampled from
the design exports — `account.bg` `#1a102d`, `account.card` `#141414`,
`account.well` `#0a0a0a`, `account.field` `#1e1e21`. **Cards carry no border**;
the fill contrast against the purple page separates them. Do not reintroduce
`border-white/10` on a card.

---

## Commercial model (the decisions, and why)

Prices and allowances live in **`packages/shared/src/plans.ts` only**. Never
state a price in a component.

- **$15.99 per church slot, per month.** Yearly is 12 months less 25%
  ($143.91). USD is the base and settlement currency. Note the same discount
  sets the twelve-month gift price.
- **30 hours per church, per month — NOT pooled.** Each church owns its hours;
  no branch can spend another's. This was deliberately changed from a pooled
  model: pooling let one busy branch black out a sibling mid-service, and it
  converted breakage into provider cost. Any UI showing one hours figure for a
  whole network is wrong.
- **Extra hours $1.99/hr**, bought for a *named church*, valid **30 days from
  payment** (`TOP_UP_VALID_DAYS`). It used to expire with the calendar month,
  which gave a church buying on the 28th three days for what the card promised
  as thirty. Rows written before `expiresAt` existed still follow the old
  month rule — see `liveTopUpFilter` — so nobody loses hours they paid for.
  Hours are not transferable, so a purchase with no destination is not a thing
  the system can carry out.
- **Top-ups sell hours, never features.** `capabilitiesForAccount` is handed
  planId, status and trialEndsAt and has no hours field to be influenced by,
  so buying time can never buy the feature set. Tested, because a later
  "helpful" change could otherwise make $5.97 a way to rent Standard. The
  economics agree: matching Standard's 30 hours via top-ups costs $55.72
  against $15.99, and leaves you on KJV throughout.
- **Free holds 25 songs** (`FREE_SONG_LIMIT`), checked on CREATE only. Songs
  over the cap are never hidden or deleted — a church that built forty on
  trial keeps forty and simply cannot add another. Bulk import is Standard
  outright, since one upload would walk past a per-song cap.
- **Free: 1 church, 2 hours, 1 GB. Standard: 30 hours and 10 GB per church.**
  Free is a real, usable plan — not a synonym for locked out — and what it
  withholds is decided per feature in `packages/shared/src/features.ts`, never
  by refusing the product wholesale.
- **Trial: the whole of Standard, free, for 30 days, with 2 hours.** The hours
  are a budget for the WHOLE run, not per month, and are counted from
  `trialStartedAt` rather than per calendar month — counting per month would
  hand a trial straddling a month boundary a second full allowance. Expiry is
  exact to the minute (`trialStartedAt + 30 x 24h`), a deliberate choice over
  rounding to end of day. Running the hours out silences hands-free Bible
  only; every other premium feature stays until the days are up. One trial per
  account, forever, which is why `trialStartedAt` is never cleared.
- **Gifts** are paid up front and produce a *code*; the sponsor usually does not
  know which account will redeem it. `expiresAt` is stamped at redemption, not
  purchase, so a code in an inbox does not burn down.

### Where the designs disagree with the catalog, the catalog wins

The exports contain stale figures — "Cloud Pro", ₦15,000/node, three Bible
versions, and top-up packs implying $0.71–0.80/hr. All corrected. (Free at 2
hours was once listed here as stale; it is now the decision, so the catalog and
the design agree. The design's "14 Bible versions" is still wrong — we ship 13,
so the plan card says "every Bible version" rather than a number that drifts.)
The design also shows a branch lifecycle (Onboarding / Suspended / Archived)
that does not exist; status is derived from real data instead — over allowance,
active, or idle, read off the church's own numbers.

The **Usage** export (`payments-&-billing-usage.svg`, also circulated as
"Frame 11.svg") adds three more that are not built, and should not be without
the metering first:

- **Peak Sunday Streams / "30 Concurrent"** — nothing meters concurrency. The
  tile is extra hours bought this month instead, which is real.
- **Stream Uptime (99.8%)** — nothing measures uptime. The column is absent
  rather than filled with a plausible-looking number.
- **Emergency Sunday Buffer at ₦12,500** — auto-refill is deliberately deferred
  (see Deferred features), and prices are USD from the catalog.

It also draws one hours figure over one allowance for a whole network. For a
multi-church account that is the pooled model this product deliberately does
not have, so the tiles show a per-church figure when there is one church and a
captioned total with no denominator when there are several.

---

## Billing invariants (breaking these causes real harm)

- **Entitlements move only in `stripe.webhook.ts`**, never on redirect. A
  browser can be closed, replayed or lied to.
- **The Stripe webhook is mounted with `express.raw` BEFORE `express.json`** in
  `index.ts`. Parsing and re-serialising the body breaks signature
  verification. This is the classic "works locally, 400s in production" bug.
- **Every webhook handler must be idempotent.** They return 500 to ask Stripe
  to retry, which is only safe because each write is conditional on the state
  it expects.
- **Prices never come from the client.** Quantities do, bounded; amounts are
  always computed server-side from the catalog.
- **`past_due` does not revoke access.** A card failing on a Saturday must not
  take a church off the air on Sunday. Only `cancelled` revokes.
- **Never cut a running service without warning.** Enforcement is strict at
  session *start* (nobody is mid-sentence) and gives a 30-minute grace window
  plus two explicit notices mid-session.
- **A refund takes back what it bought.** `charge.refunded` moves the
  `HourTopUp` to `refunded` and voids an *unclaimed* gift code. Only FULL
  refunds act: a row is one purchase of N hours at one price and cannot be
  partly unwound, so a partial refund is logged for a human. An *already
  redeemed* gift is left alone and logged — clawing a live plan back from a
  church that did nothing wrong is a conversation, not a webhook.
- **A dispute does not revoke access.** `charge.dispute.created` notifies the
  owner and changes nothing else, for the same reason as `past_due`: disputes
  are often opened in error and take weeks to close. If one is lost, Stripe
  cancels for non-payment and `customer.subscription.deleted` revokes properly.
- **Storage is refused before anything is stored.** `usage/storage.guard.ts`
  judges the whole batch at the START of an upload, after compression (the
  bytes that will actually occupy the allowance) and before a byte reaches S3,
  so a multi-file upload cannot half-land and leave a church over its limit.
  Refusal is `402 STORAGE_LIMIT_REACHED`. Crossing 80% warns *once* — on the
  crossing, not on every upload thereafter. An unresolvable church means do
  not enforce, the same trade hours make: an attribution gap is a reporting
  problem, not a reason to refuse somebody's media. Admin `isCloud` media is
  exempt throughout; it belongs to no church's allowance.
- **Enforcement reads `usedSeconds`, never `usedHours`.** The latter is rounded
  to 2dp for display; comparing against it cut a church off ~3.6 seconds early.

### Two entitlement systems, one answer

`requireProductAccess` (33 routes) historically read `user.subscriptionStatus` /
`user.trialStatus`, while billing lives on the **Account**. They were
disconnected — a paying church could be refused with `402 TRIAL_EXPIRED`.

It now asks the Account first and falls back to the legacy user flags, and the
webhook mirrors the plan onto those flags via
`modules/billing/entitlement.service.ts`. **The fallback order must only ever
widen access**, or a release becomes an outage. The mirror is temporary; delete
it once the legacy readers are gone.

**The client no longer reads those flags at all.** `AuthGuard` decided who was
locked out of the product from `user.trialStatus === 'expired'` and produced
three lock-outs in a row doing it — the mirror never wrote the flag, then the
guard allowed the wrong routes, then the mirror could not see church owners.
Each fix moved the failure, because the guard was deciding from a copy. It now
reads `capabilities.trialExpired`, computed from the Account in
`capability.service.ts`. Two rules follow from that and should not be
regressed:

- **A church settled onto free is NOT expired**, so it is not redirected.
  Free is a real plan; arriving on it is not a lock-out. Gating on "has ever
  trialed" would hold every post-trial free church forever. Because
  `expireLapsedTrials` sweeps hourly, the trial-ended screen is a short-lived
  state — the window between lapsing and settling — not a place to be
  stranded.
- **No answer is not a lock-out.** `trialExpired` is false while the query is
  in flight and false for an unresolvable church, so the failure mode is
  somebody keeping the page they asked for. Same trade hours and storage make.

**`requireProductAccess` no longer refuses anybody**, and that is deliberate.
Its legacy fallback was still narrowing access in one case: a church with no
`accountId` could not be granted on the account and was then refused by the
old user flags, which contradicted `capability.service.ts` — that answers
UNRESOLVED for a church it cannot place and refuses nothing on that basis.
Two entitlement paths, opposite answers, same input. What is left in the
middleware is passes only; a plan withholds things through `requireFeature`,
which refuses only on a confident verdict, and genuine suspension is handled
upstream in `protect`.

What remains on the legacy flags is reporting: admin listings and the usage
screens. `backfill:settled-trials` reconciles a stale one (it widens to
churches a user OWNS, not just ones they are a member of — four owners in
production had no Membership row at all), and `diagnose:redirect <email>` or
`--stuck` prints both answers side by side for one person. The latter calls
`capabilitiesForAccount` rather than reimplementing the rule, deliberately: a
diagnostic carrying its own copy is how you end up reporting a lock-out that
no longer exists.

### Local development

- Stripe webhooks need `stripe listen --api-key $STRIPE_SECRET_KEY --forward-to
  localhost:5000/webhooks/stripe`. Without a live listener the endpoint answers
  503 by design, so Stripe retries once configured.
- **`packages/shared` is consumed as COMPILED JS, not source.** Its `main` is
  `dist/index.js`, because production runs the server as plain `node
  apps/server/dist/index.js` and node cannot load a `.ts` file — pointing
  `main` at `src/index.ts` is what caused `ERR_UNKNOWN_FILE_EXTENSION` on boot.
  So `dist` must exist before either app builds: both Dockerfiles and the root
  `build` script build shared first, and `pnpm dev` runs `tsc --watch` for it.
  A fresh clone needs `pnpm --filter @qworship/shared build` once.
- **Editing `packages/shared` does not hot-reload the server** — nodemon watches
  only `apps/server/src`. The watcher recompiles shared, but touch a server
  file after a catalog change.
- **Editing `tailwind.config.ts` does not hot-reload Vite.** Restart it, or new
  colour tokens render as transparent.

---

## What landed on 2026-11-21, and what to watch

Recorded because of how it grew, not because it is large. The work began as
"why does the route keep redirecting" and ended up changing entitlement
resolution, church creation and trial granting. Every step followed from the
one before it and each is defensible on its own, but `main` now carries
changes to three load-bearing systems that arrived under a bug-fix heading,
and the next deploy deserves a closer eye than a redirect fix would normally
earn.

**The chain, so the shape is visible.** The guard read a legacy user flag →
nothing owned that flag, so fix the mirror that wrote it → the mirror could
not see owners without memberships → the guard should not read a copy at all,
it should ask the Account → asking the Account exposed that `UNRESOLVED`
passes every gate → which a client-supplied header could manufacture → which
raised how a church comes to have no account → which was: every church was
created without one. Four review rounds then found real defects in those
fixes, including a `CastError` that silently skipped the whole mirror and a
dry run that would have started ~1,600 trials.

**Watch these after deploy**, roughly in order of how quietly they would fail:

- **`requireProductAccess` refuses nobody.** It is passes-only now, so
  anything that depended on `402 TRIAL_EXPIRED` stops happening rather than
  erroring. Features are withheld by `requireFeature`, suspension by
  `protect`. If access looks too generous somewhere, that is where to look
  first.
- **Church creation now writes an Account.** `placeOnAccount` runs on both
  creation paths, so a burst of signups is also a burst of account creation.
  The claim is race-safe (`ensureAccountFor`'s conditional write), but watch
  for duplicate accounts per owner — `pnpm audit:trials` reports them.
- **The route guard depends on `/billing/capabilities`.** It is now read on
  every authenticated page. The failure mode is deliberately open — no
  answer means no redirect — so a slow or failing endpoint shows up as people
  NOT being gated, never as a lock-out.
- **Sign-out clears the whole React Query cache and the offline song
  library.** Signing out and back in re-syncs songs. That is intended; a
  report of "my songs took a moment to come back" is this, not a bug.
- **The mirror writes for owners who hold no Membership row.** Four such
  owners existed. If admin listings start disagreeing with accounts, this
  widened who the mirror touches.

**Verified in a browser on the day**, not only by tests: the guard ignoring a
cached `expired` flag, the settle-and-continue loop, sign-out clearing songs
while leaving Bible text, and `/account` no longer greeting a settled church
with a paywall. The trial-ended screen with a genuinely lapsed trial was NOT
exercised — nothing was in that state, and putting something there means a
production write.

## Sermon transcripts: stored, attributed, and kept 90 days

Recorded here because it moved a plan boundary and added a deletion.

**Capture was never the gap.** `SermonRecorder` has persisted the hands-free
Bible transcript to `SermonTranscript` since 2026-10-17, for every
authenticated socket, with `SERMON_CAPTURE=off` the only switch — set nowhere.
A design note recorded the opposite ("no transcript text is persisted
anywhere") after checking four places and missing this one; see
`docs/CONTEXTUAL_SCRIPTURE_SUGGESTIONS.md`.

- **`sermons` now means MANUSCRIPTS, not the module.** It gated everything,
  which meant a free church's sermons were stored where that church could not
  read, export or delete them. A plan may withhold a feature; it may not hold
  somebody's words out of their reach. So list/read/retitle/delete of a
  church's OWN transcripts is open to every plan, and the gate covers
  generation, drafts, the template and pasting in outside transcripts — the
  parts that cost money per sermon. The client gates control by control; the
  Sermons menu entry no longer refuses anybody.
- **Retention is 90 days from the sermon's end, and it REDACTS rather than
  deletes an approved manuscript.** The manuscript and the verbatim speech are
  one document — `manuscript` sits beside `segments` — so exempting an approved
  sermon from deletion would hold that speech forever and reinstate the archive
  retention exists to prevent, while deleting it would destroy work a pastor
  wrote and signed off. So the sweep empties `segments` and keeps the
  manuscript, references and metadata. `retentionVerdictFor` is the pure rule;
  `pnpm test:retention` covers it, including the case that must never regress —
  **a missing `retainUntil` is never due**, since reading it as "due now" would
  delete the whole corpus on the first tick.
- **It is a scheduled sweep, NOT a TTL index.** A TTL can only delete a whole
  document, so it cannot redact. The trade is that `DISABLE_SCHEDULER` switches
  retention off where an index could not, so `audit:sermons` reports anything
  OVERDUE — a retention rule nobody is enforcing should not be silent.
  `retainUntil` is stamped on end and at creation, so a recording nobody closes
  still expires; a row without one is never touched, which is what leaves
  pre-backfill rows alone.
- **A TTL index may exist in production from the first version of this.**
  `autoIndex` is on, so merely connecting with that model built it — any
  machine that ran `audit:sermons` or the backfill in that window created it,
  and Mongoose never drops an index it has stopped declaring. Left in place it
  deletes exactly the approved sermons the sweep means to redact. `pnpm
  fix:sermon-retention-index` drops it and rebuilds the plain one;
  `audit:sermons` shouts if it is there.
- **`organizationId` is resolved from the same call the meter uses**, so a
  sermon and the hours it consumed are attributed to the same church or to
  neither. The recorder exists before the church is known, so
  `setOrganization` also claims an already-created or resumed session.
- **`pnpm backfill:sermon-retention` is written and NOT applied.** Stamping an
  existing row is a deletion — the TTL monitor acts within a minute — so it
  holds anything already past due for `--grace-days` (30) and reports how many
  approved manuscripts are in that set. `pnpm audit:sermons` is the read-only
  view; it prints counts and dates only, never a line of anybody's sermon.

## Contextual scripture suggestions: built, measured, UNCOMMITTED

A second engine beside quote mode. Quote mode asks "is he READING this verse"
from word overlap; this asks "what is relevant to what he is DISCUSSING" from
meaning. Same Live Console panel, deliberately different pill. **Nothing here
auto-projects and nothing here can** — the operator confirms, and confirmation
goes down the same `projectVerse` path a confirmed quote takes.

**Read `docs/CONTEXTUAL_SCRIPTURE_SUGGESTIONS.md` before touching any of it.**
That file carries the measurements, including several ideas that were built,
measured and REMOVED — re-running them is the main way to waste a day here.

**It is not committed.** As of 2026-12-24 this is 13 modified and 3 new files in
the working tree on `hours-notices-and-blocked-modal`, typechecking clean with
61 passing tests. Nobody decided to ship it; the work paused mid-evaluation.

### The one idea to understand: AGREEMENT, not duration

The gate is `minEvidence = 3` in `thematicTracker.ts`, and evidence is NOT a
window count. Each window supplies 1–3 of it depending on how many of its top
candidates vote for the **same chapter**, counting only verses that say
textually different things.

- Three verses of Matthew 6 in one window is three votes at once, so a
  confident subject surfaces on the FIRST window — about 24 words, eleven
  seconds. The speed comes from confidence, not from a lowered bar.
- A lone verse with nothing corroborating it still has to hold three windows.
- **A verse this sermon already SHOWED starts one short of the gate**, so a
  preacher circling back to a point he made four minutes ago gets it again on
  one window instead of three. Only verses that actually reached the screen are
  remembered (crediting one that never qualified would just make the engine
  more talkative), it is a head start and not a free pass — the verse must be
  in the top candidates again — and `reset()` clears it, because a new sermon
  is a new question. Bounded at 500, oldest out.
- Measured: forgiveness teaching averages a largest agreeing group of 2.17;
  prayer and unanswerable anxiety teaching average 1.30–1.33. Neither the
  similarity score (right and wrong both 0.46–0.54) nor the profile shape
  (z 6.4–7.0 for every script alike) can tell them apart. Agreement can.

Supporting constants, each with its measurement in the doc: window 45 words,
stride 20 (a LONGER window retrieves WORSE — it averages to generic devotional
meaning), and `THEMATIC_MAX_WINDOW_SCORE = 0.66`, a CEILING: very high
similarity means the speaker is effectively saying the verse, which is quote
mode's question.

### It runs beside quote mode, as a switch inside it

Since 2026-12-29 there are two sub-modes, Ref and Quote, and Quote carries a
`+ Context` switch (`hfbContextEnabled`, off by default because it sends speech
to an AI vendor). Both engines hear the same speech; either or both may answer.
The quote pill sits on top, a verse it shows is not repeated below it
(`hfbContextualDedup.ts`, applied when drawing), and each is projected or
dismissed without touching the other. The quote pill's page-wide Enter shortcut
stands down inside `[data-context-suggestions]`: without that, Enter on a context
row projects the QUOTE.

### The AI judge: the tracker decides WHEN, the model decides WHICH

Added 2026-12-29 (`thematicJudge.ts`). It names the theme and scores up to three
verses against it, and the panel shows both. It picks by reference from retrieved
candidates, so it cannot invent a reference; when it does not answer, the
engine's own verses show with no confidence rather than a made-up one. It is
opt-in on `ThematicEngine` and only the live socket passes it — keep it that
way, or the corpus replays start sending churches' sermons to a vendor.
Measured on four invented scripts only (`pnpm tune:thematic-judge`), never on a
real sermon. Groq's free tier carries one church at a time.

**The judge may also speak BEFORE the tracker is satisfied**, since 2026-12-30
(`THEMATIC_EARLY_CONFIDENCE`, 85). The tracker needs several verses of one
chapter, so a subject told all over the Bible, such as the crucifixion, got
nothing however long it was preached. It costs more AI calls: past one church at
a time, and in stretches with no clear theme even for one, Groq's free tier
refuses some of them.

### Do not re-run these — they were tried and measured

- **Hubness / IDF suppression of over-connected verses.** Built, and removed the
  same day: raw similarity already put the wanted verse at rank 1 on all five
  known-answer cases, and every increase in the penalty made retrieval worse.
  It also left the actual failure untouched.
- **Similarity-profile shape as a specificity signal.** Explicitly falsified.
- **Raising `minScore`.** 0.25, 0.35 and 0.40 give byte-identical output. This
  is also why no operator is ever shown a similarity number.

### Known defects, in the order they bite

- **Contentless chapters fake agreement.** Numbers 2 is a census whose
  repetitive lines vote for each other. The duplicate rule cannot reach it and
  the arithmetic says why: Numbers 2:11 against 2:13 scores 0.50 word-overlap
  while Matthew 6:14 against 6:15 scores **0.56** — the genuinely useful
  parallel teaching verses are MORE textually similar than the junk, so any
  threshold catching one destroys the other. Needs a taxonomy or a per-verse
  prior, not tuning.
- **Nobody has watched it through a real sermon.** 7.73 suggestions per 1,000
  words is a panel refreshing about every 60 seconds. Whether that is useful or
  wallpaper cannot be measured, only watched, and that judgement is what this
  is actually waiting on.
- **The panel holds still while the operator chooses.** New verses wait 15s to
  replace what is shown and a clear waits 30s; a pointer on the panel holds
  either, up to 60s. The rules are pure, in `lib/hfbContextualDwell.ts`, and
  `pnpm test:contextual-dwell` covers them from the server package. It is a floor, not an expiry — quote mode's `PILL_TTL_MS` expires because a
  quotation is a moment, while a theme is a stretch and the engine already
  knows when the preacher leaves it. **A clear waits too, since
  2026-12-30**: it was exempt, and took verses away mid-choice. The cost,
  accepted on purpose, is verses outstaying their subject by up to 30s.
- **The panel shows nothing until it has verses**, by request on 2026-12-30.
  The "following the subject", "this sounds like prayer" and "listening" lines,
  the evidence meter and the `thematic_progress` message are gone. Do not bring
  them back. `ThematicEngine.progress` remains for diagnostics.
- **A sustained theme ROTATES, it does not accumulate.** `maxSuggestions` is 3
  and evidence is capped at `minEvidence`, so every qualifying verse sits at
  the same evidence and ordering falls to score: a fourth verse must OUTSCORE
  one of the three to be seen. Ten minutes on forgiveness gives three verses at
  a time, changing, not a growing list. Deliberate — the design argues hard for
  three, "five is a lot to read mid-service" — but it is a product decision
  that was left open, not a limitation nobody noticed.

### Two hazards found while testing this, neither about this engine

(A third, a slow Deepgram connection crashing the whole server, was fixed on
2026-12-30. Two rules came out of it, covered by `pnpm test:deepgram`: only
`retryOrGiveUp` reconnects a lost connection, never arriving audio; and the
service emits `error` only when it has given up, because the client answers one
by stopping the microphone.)

- **`speech_final` is an unguarded single point of failure.** `emit("final")`
  in `deepgram.service.ts` fires only on Deepgram's `speech_final`, and
  `utterance_end_ms` is NOT accepted on this account tier, so the `UtteranceEnd`
  safety net can never fire. When `speech_final` stops arriving, transcript
  committing, quote mode's final pass and sermon capture all stop silently,
  with no error anywhere. Watched happening. A timer promoting accumulated
  `is_final` segments after ~800ms of quiet would close it.
- **`[BibleService] Authoritative memory overlay ready in 376342.26ms.`** Six
  minutes of applying 197,785 translation texts, during which audio forwarding
  backed up from 648 to 79,056 buffered bytes and Deepgram stopped endpointing.
  Harmless before a service, not during one.

### Tooling

- `pnpm test:thematic` / `test:thematic-engine` — 61 pure cases, no database or
  model. They pin the decisions that look harmless to undo: the ordering
  regression that surfaced Luke 16:5, the Revelation 3 fake-corroboration case
  (one sentence repeated three times is not three votes), and that a window
  above the ceiling neither surfaces anything nor decays evidence already built.
- `pnpm measure:thematic` — replays stored sermons. Numbers only by default, so
  it can run against production. `--window N --stride N --held N --ceiling N`
  cost a candidate setting WITHOUT shipping it; every tuning change here has
  traded accuracy against volume, and that trade is only visible on the corpus.
- `pnpm tune:thematic` — replays the SHIPPED engine over scripts with known
  answers, and reports retrieval ranks, agreement and what would have surfaced
  when. Its ground truth is "verses a pastor would accept", not "verses a
  developer predicted" — the first version scored real hits as failures and
  sent this work chasing a retrieval problem that was partly bookkeeping.

## Open work

Roughly in the order worth doing. None is release-blocking; the two that were
(entitlement reconciliation, and having any scheduler at all) are done.

### 1. Trial grace is capped, but nothing enforces the cap

`migrate:account-trials` has been RUN against production: six accounts kept
the legacy trial days they were owed. Re-running it is a no-op.

One account then carried 33 days because the old extend button had been
pressed repeatedly, and was capped by hand to 30. Nothing stops that
recurring if a long `trialEndDate` is ever written again — the cap was a
one-off script, not a rule. `pnpm audit:trials` is how you would notice.

### 2. One account per owner

An Account owns the subscription and Organizations consume its slots, so a
second account for the same person is a second free plan, slot and trial.

**The cause was a RACE, not a missing check.** Two requests landing together
on a church with no account — the billing overview and the capability lookup
fired by one page load — both read `accountId` as empty and both created one.
The two duplicates found in production were **six and nine milliseconds
apart**, and each owner held a single church. Onboarding had nothing to do
with it; gating onboarding would not have prevented either.

`ensureAccountFor` now decides the winner with one conditional write that
only matches a church still without an account, so exactly one caller can
match it. The loser retires the account it had just made and returns the
winner's. Reading the owner's existing accounts first still happens, but it
narrows the window rather than closing it — two concurrent calls can both
find nothing there too — so the claim is what actually holds.

**The two found in production are cleared.** Both duplicates were empty, so
`merge:duplicate-accounts` retired them by marking them `cancelled`, never
deleting. `audit:trials` reports "No owner holds more than one live account."

A hard unique index on `ownerId` would be the belt-and-braces version, and is
deliberately NOT added: removing a branch from a network (`DELETE /branches/:id`)
creates a fresh free account for that branch's owner, who may already hold a
live one of their own. A unique index would refuse that removal.

### 3. Signup never asks for a card, deliberately

`PlanSelectionOverlay` shows the same `PlanOptionCards` as the in-app modal, but
only Standard's button is live and it starts the trial; Free's is a caption.
Everybody lands on a trial, so a second button would be cosmetic. The interval
toggle changes the price shown and is not saved.

That is the right behaviour and should stay: the trial is thirty days with no
card, so a checkout at signup would ask for one before anybody has seen the
product. The honest conversion moment is the trial-ended screen.

Onboarding now DOES check slots: a second church costs one, the first never
does, and an owner with no account yet always passes.

### 4. The Live Console reads Bible text from IndexedDB, not the API

`fetchHFBChapter` tries a local IndexedDB cache first and only falls back to
the gated `/api/bible/*` route on a MISS — the log line says "skip cloud
fallback" in as many words. The workspace also preloads several translations
at startup regardless of plan — **watched happening on 2026-11-21**, signed in
as a church on the free plan: the loading screen reads "Loading KJV data for
optimal latency", then "Loading ASV data". Not inferred from the code; seen.

So for any translation already downloaded, **there is no server request to
refuse** and `bible.allVersions` is enforced by the UI alone on that path.
Every version picker is now locked (four of them: the HFB widget, the
dashboard Scripture row, the on-screen editor, and the Live Console's
`HFBTranslationControls`), which stops the ordinary case — but it is a UI
lock, not a gate.

The honest fix is to **stop preloading translations the plan does not
include**: a free church would simply not hold NIV locally, the cache miss
would reach the gated route, and the rule would be enforced where it is
claimed. That is also a startup-time win. Until then, this sits in the same
category as the canvas and PowerPoint import — and by the rule above, that
category belongs either enforced or free.

### 5. Churches used to be born with no `accountId`

Found while auditing the trial redirect: five owners hold a church whose
`accountId` was never set, and four of them have no Membership row to their
own church either. They were the worst-affected by the redirect defects and
are the reason `backfill:settled-trials` and the entitlement mirror both
resolve churches a user OWNS rather than only ones they are a member of.

**This was first written up here as harmless. It was not.** The client half
was fine — `capabilitiesFor` answers UNRESOLVED without an `accountId`, which
means the free feature set and no redirect. The server half refused them:
`accountGrantsAccess` cannot grant on a church it cannot place, and the legacy
fallback in `requireProductAccess` then answered `402 TRIAL_EXPIRED` on all 33
routes. Once the route guard stopped reading the legacy flag, that became the
worst of both — an app that opens and then fails on use. The middleware no
longer refuses an unplaceable caller (see *Two systems, one answer*), so the
lock-out is gone.

**There are 1,661 such churches across 1,615 owners** — not the handful first
written up here. That figure was a misread of a dry run; the real one is what
you would expect from a cause that was in church CREATION, since nearly every
church in the database went through it. 1,611 need a brand-new account, 42
join one the run creates for the same owner, 7 join one their owner already
holds, 1 has no `ownerId` at all and is skipped (an account is owned by
somebody, and guessing is how that church would have joined a stranger's), and
49 land over their slot allowance — placed anyway and flagged, since an
unplaceable church is worse than an unpaid slot, but whether to charge for the
slot is a billing decision.

**At that size the placement must not hand out trials.** `ensureAccountFor`
defaults to `trialGrantFor`, which gives a fresh thirty days to anybody with
no legacy trial flags — so applying this the obvious way would start roughly
1,600 trials in one command: a commercial event wearing a migration's clothes.
The script passes `startNewTrial: false`, and a trial already running is still
inherited. Covered by `test:capabilities`.

**Be clear about the cost, which an earlier note here got wrong.** It said
those owners keep their eligibility and can have their run "the ordinary way
later". The account does stay eligible — `trialStartedAt` is unset, so
`hasEverTrialed` is false — but **nothing acts on eligibility**: `trialGrantFor`
is called only when an account is CREATED (and by `migrate:account-trials`),
and there is no start-trial route anywhere. So those owners do not get the
thirty days later; they lose the ones they would have been given on their
first billing-page load. Whether that is the right trade is a decision for
whoever runs the script, which is the other reason the dry run is the gate.

**`migrate:account-trials` now inherits only, never starts** (`startNew:
false`). Its note below still says re-running it is a no-op — that was true of
the six accounts it was written for, and would have stopped being true the
moment this backfill created ~1,600 accounts with no `trialStartedAt`, which
is exactly what that script selects on. It would have trialed all of them.

**The cause was church creation itself.** Neither path — onboarding, nor
`POST /organizations` — called `ensureAccountFor`, so every church was created
with an `ownerId` and a membership and no account, and stayed that way until
some billing call happened to run. A migration alone would have been a bucket
under a leak. Both paths now call `placeOnAccount`, which wraps
`ensureAccountFor` and swallows failure: the next billing call still creates
the account, and capabilities read an account-less church as free.

That last part matters, because the gap was also a way through the gates. A
church with no account could not be placed, `capabilitiesFor` answered
UNRESOLVED, and an unresolved verdict passes every `requireFeature` by design.
Create a church over the API, never touch a billing route, and the Standard
set plus unmetered storage was yours. `capabilitiesFor` now answers **free,
confidently** for a resolved church with no `accountId` — no account means no
plan was ever bought, and a paying church always has one, since nothing
clears an `accountId` and a branch move repoints it. Failing to LOAD the
account row stays unresolved; that is our failure, not a verdict.

The orphans are also mostly self-healing, which the first write-up of this
missed in the other direction: `GET /billing/capabilities` — the route the guard reads
on every authenticated page — runs `requireAccount`, so `ensureAccountFor`
creates and claims the account on that request. `UNRESOLVED` is what
`capabilitiesFor` answers, and that is the FEATURE gates' path, which creates
nothing.

Closing the gap deliberately is still worth it, for the church whose owner
does not sign in and because an unplaceable church has its hours, storage and
features decided by fallbacks rather than by a plan. `pnpm
backfill:church-accounts` does it: dry run by default, and the work is done by
`ensureAccountFor` so a church joins its OWNER'S existing account where there
is one, the claim stays race-safe, and `trialGrantFor` reads the owner's
lapsed flag — so nobody earns a second trial out of being migrated.

### 6. The backfill is written and deliberately not run

`pnpm backfill:church-accounts` is merged and its dry run is clean. It has NOT
been applied, and applying it is not a deploy step — it is a decision, for two
reasons:

- **1,661 churches, 1,615 owners.** At that size a mistake is not a row, it is
  a population.
- **It withholds trials it cannot give back.** It places on free
  (`startNewTrial: false`) because the default would start ~1,600 trials in
  one command. But there is no route that starts a trial on an existing
  account — `trialGrantFor` runs only at account creation — so those owners do
  not get their thirty days later. They lose the ones they would have been
  given on their first billing-page load.

So the real question is a commercial one: do the owners of 1,611 unplaced
churches get a trial, or not? If yes, the thing to build first is a
trial-start path; if no, apply as written. Either way, run the dry run and
read it, because that is the only gate this has.

### 7. `POST /organizations` has no slot check

`organization.routes.ts` mounts it behind `protect` and nothing else, while
onboarding checks slots before creating a second church
(`onboarding.controller.ts`). So any signed-in user can create churches
without limit.

That matters more now that every church is placed on an account at creation,
because of how the commercial model is deliberately built: free is **one
slot, two hours per church, one gigabyte per church**, and hours and storage
are **per church and NOT pooled**. So N churches on a free account is N × 2
hours and N × 1 GB. Fifty churches is a hundred free hours.

**Nothing in the client calls this route** — churches are created through
onboarding and the branch-invite flow — so the options are to add the same
slot check onboarding uses, or to remove the endpoint. Adding the check is
the smaller change; removing it needs somebody to confirm no integration
outside this repo uses it.

### 8. Duplicate churches: cleared, and the cause closed

**Done, recorded because the shape recurs.** `audit:duplicate-churches` found
32 groups of same owner + same name among 1,763 churches — 15 of them created
less than a second apart, one pair two MILLISECONDS apart. A double-submit,
not two congregations.

No group held content in more than one copy, which is what made it tractable:
nothing to merge, no judgement about whose songs win.
`cleanup:duplicate-churches --apply` removed **42 empty copies and 11
memberships**, leaving 1,721 churches and 0 duplicate groups. Every removed
row was written to `duplicate-churches-removed-<timestamp>.json` first and the
file read back before anything was deleted — `Organization` has no soft-delete
field, so that file is the only way back. It is gitignored and must stay out
of the repo; keep it somewhere durable.

**The cause was a button.** `ChurchInfoStep` — the one step in onboarding that
CREATES a church — was the only step not given `isSaving`, while
`ReferralSourceStep`, which creates nothing, had it. So the single button where
a second press makes a second row was the one that stayed pressable.

Both halves are fixed, and the server half is the one that matters:

- **`createChurchOnce`** is now the only way either path makes a church. It
  looks back two minutes for the same owner and name (case-insensitively, so a
  retry after a timeout is covered), and then relies on a **sparse unique
  index on `creationKey`** — owner + normalised name + a one-minute bucket —
  so two requests a millisecond apart are separated by the database rather
  than by a check they both passed. A repeat is answered with the existing
  church and is invisible to the caller, never a 409: a double-click should
  not become a support ticket.
- **Sparse matters as much as unique.** 1,721 existing churches carry no
  `creationKey` and are never compared, so this is NOT the unique index on
  (ownerId, name) that this project deliberately refuses — an owner wanting a
  second church of the same name next week still gets one.
- The bucket leaves one seam: two submissions either side of a minute boundary
  get different keys. The two-minute lookback covers it, and
  `pnpm test:churches` asserts the seam so nobody widens the bucket believing
  the index alone is enough.

Mongoose `autoIndex` is not disabled, so the index builds on boot. Disabling it
would remove the guarantee silently.

**The duplicate onboarding flow is gone.** There were two —
`components/onboarding/` (routed, via `features/web/pages/Onboarding.tsx`) and
`features/onboarding/` (nothing imported it). Near-identical copies, and the
hazard was not theoretical: the `isSaving` fix above was written into the dead
one first, and only the typecheck noticed. The dead copy was an older
generation — a three-step progress bar against the live four — and is deleted.

### 9. Gift stacking

`redeemGift` refuses an account with a live Stripe subscription but not one with
an already-redeemed gift, so a second code silently overwrites the first's
`expiresAt`. Either refuse, or extend the existing expiry.

### 10. Billing visibility

Read endpoints in `billing.routes.ts` use `requireAccount(req, res)` with
`needsWrite: false`, so **any member** sees invoices, spend and payment method.
Probably should be owner/admin only.

### 11. Trial notices reach the app only, never an inbox

In-app notices now go out at **7 days, 1 day and the day itself**
(`sendTrialEndingNotices`, hourly). Each milestone is claimed with a
conditional `$addToSet` on `trialNoticesSent` before sending, so several app
instances send one notice rather than one each, and a milestone that was
overtaken is marked settled so a "7 days left" can never arrive after a
"1 day left".

**The gap: a church that does not open Q-worship between Monday and Sunday
still gets no warning at all.** No billing email is sent anywhere in this
product; `modules/auth/email.service.ts` has the transport and nothing in
billing uses it. That is the remaining half of this feature.

Stripe's own `trial_period_days` is still unused — our trial is ours, held on
the Account, and does not require a card. That is deliberate; revisit only if
card-up-front trials are wanted.

### 12. Dashboard configuration (not code)

- **Adaptive Pricing** must be switched on in the Stripe Dashboard — it is a
  setting, not an API call, and the whole currency approach depends on it. Note
  Nigeria is *not* in its supported list and needs manual `currency_options`.
- **Billing Portal** must be enabled, or "Manage payment method" errors.
- **Production webhook endpoint** with the nine handled events, and its own
  signing secret. DONE — configured on the production host. The CLI secret
  remains local-only.

### 13. Deferred features

- **Auto-refill / "Emergency Sunday Buffer"** from the design: buy hours
  automatically instead of stopping. Deliberately not built — it charges a card
  without a click and needs off-session SCA handling.
- **Two-factor authentication.** The toggle on Login & Security is disabled and
  labelled; it needs enrollment, backup codes, a verify step in sign-in and a
  lost-device recovery path.
- **Session timeout and login notifications** persist but nothing acts on them.
  Timeout needs a client idle timer — do *not* shorten JWT expiry, which would
  sign people out mid-service.
- **Email.** `notificationPreferences` now gates in-app notices only; no billing
  email is sent at all. `modules/auth/email.service.ts` has the transport.

### 14. Known gaps in testing

- `pnpm test:capabilities` covers the plan/feature matrix, trial eligibility,
  trial expiry, the hours rules, the trial-notice thresholds, the
  one-account-per-owner rule and `trialExpired` — the field the client route
  guard reads, so its seven cases are the ones that decide whether anybody
  can reach the product at all (lapsed-and-unsettled, running,
  settled-on-free, paid with a stale trial date, `past_due`, `cancelled`,
  never-trialed). Pure, so it needs no database or server.
- `pnpm audit:trials` is read-only and needs a database. It reports remaining
  trial grace and flags owners holding several accounts. Read the LEFT
  column, not RAN: a trial inheriting a legacy start date shows a long run
  without having had one.
- `pnpm test:usage` covers range resolution for every option the usage screen
  offers (7/30/90 days, weekly, monthly, custom, Sunday-to-Sunday), and needs
  no database.
- `pnpm test:storage` covers the storage policy and needs no database or
  server — `verdictFor` is pure so the refusal rules run anywhere.
- Refunds and disputes **have** been exercised against live test-mode Stripe
  (full refund reverses the row, replay is a no-op, partial refund declines to
  act, a dispute notifies without touching `status`). Done against a throwaway
  database — `MONGODB_URI` points at the real cluster, so never seed into it.
- `pnpm test:thematic` and `test:thematic-engine` cover the contextual engine's
  windowing, stride, ceiling and agreement gate — 61 cases, pure, no database
  or model. What they do NOT cover is the client: there is no test runner in
  `apps/client` at all, so the panel and the socket plumbing are verified by
  reading and by use. The dwell rules are the exception: `test:contextual-dwell`.
- No multi-branch account has been exercised end to end; every per-branch table
  has only ever rendered one row. `pnpm seed:demo` builds a network but refuses
  non-local databases.
- The design has no **Plans** export — the file duplicates Your Branches — so
  that screen was built from the catalog rather than a mock.
