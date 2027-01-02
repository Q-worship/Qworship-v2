# Contextual scripture suggestions

2026-12-14 · Adams Kabir

A design discussion about expanding Live Console quote mode from verbatim quote
detection to contextual, thematic scripture suggestion. It began as a design
record with nothing built; the engine and its measurement harness now exist.
See *First measurement of the thematic engine (2026-12-23)* for what the
corpus says about it, which is the most important thing in this file.

## Where this stands

**The engine is built, wired to the Live Console, measured twice, and still
not shippable.** The first replay over real preaching (2026-12-23) found it
suggesting ~30 verses per 1,000 words — some 360 across an ordinary sermon — mostly thanksgiving and
praise formulae matched to ordinary devotional register, with 0-11%
corroboration against what the preacher actually cited. A stride fix the same
day cut that to 4.30 per 1,000 words — seven times better, and still about
fifty suggestions in a 90-minute sermon. A hubness suppression built alongside
it was measured and REMOVED for making retrieval worse while leaving the
failure in place. The three dated sections at the end of this file have the
numbers and the reasoning; the design discussion below is what it was built
from, and most of it still stands.

The capture it depends on is built.

The first write-up parked this on one finding — that Q-worship stores no
transcript text anywhere — and **that finding was wrong**: transcripts have
been persisted since 2026-10-17 and capture is on by default. See *The
blocker, corrected*.

What was actually missing was the three things that make stored text usable as
an eval corpus and safe to hold. Those landed on 2026-12-18:

- **Church attribution.** `SermonTranscript.organizationId`, resolved the same
  way the usage meter resolves it, so the corpus can be sliced per church and
  per plan — and so a church's sermons can be found in order to delete them.
- **Retention.** 90 days from the sermon's end, enforced by an hourly sweep
  (not a TTL index, which can only delete), shown in the UI. An approved
  manuscript is redacted rather than deleted — the speech goes, the pastor's
  work stays.
- **Access matching capture.** A free church's sermons were being recorded
  where that church could not read, export or delete them. Its own transcripts
  are now free; `sermons` means the manuscript tooling.

The shape of the engine is agreed: a second engine beside the existing verbatim
matcher, surfacing in the same Live Console panel as a visually distinct pill,
built on a hierarchy of biblical themes that narrows as the sermon goes on.

**The corpus, measured on 2026-12-18:** 572 sermons, 137 users, 2,310,747
words, 201,379 segments, spanning 2026-10-16 to 2026-12-17. 96% from live
capture. 20 manuscripts generated, 11 approved. Enough to tune the tree
model's thresholds and, first, to measure quote mode — which is shipped and
has never been evaluated.

Two things to clean before it is used as an eval set: three sessions still
marked `recording` that were never closed, and a 51,380-word row — a
90-minute sermon is roughly 12k words, so the 15-minute resume window has
probably merged separate services into one document. A merged row is two
sermons wearing one label.

**Measurement, built 2026-12-20.** `pnpm measure:quote-mode` replays every
stored sermon through the live matcher and reports what it would have
suggested; `pnpm test:quote` asserts the matcher itself for the first time
(20 cases — it finds John 3:16 in "for God so loved the world", stays silent
on ordinary preaching and on a bare citation, and reports a span).

Three things about the harness are worth knowing before reading its output:

- **It replays finalised utterances only.** Live, `runQuoteMatch` fires on
  every Deepgram partial as well as the final wording, and partials are not
  stored. So the replay sees fewer, later windows than production: it can miss
  a suggestion the live path made mid-utterance. It is a faithful replay of
  the final wording, which is what any suggestion is ultimately judged on.
- **It cannot compute precision.** Nothing in the data says which verses were
  actually read aloud. What it computes instead is *self-verification* — the
  matcher claims N consecutive words matched the verse, and the verse text
  comes back with the candidate, so the claim is checked. A failure means a
  run length reached without the words being there, which 32-bit FNV over
  ~530k shingles makes possible (roughly thirty colliding pairs). That is a
  floor, not precision: a verified suggestion can still be the wrong verse.
- **Precision needs a person.** `--sample N --out <file>` writes suggestions
  with their matched text and verse for human judging, with a `correct: null`
  to fill in. That file holds real transcript text and is gitignored.

The numbers to read, in order: UNVERIFIED (anything above zero is a defect),
suggestions per 1,000 words (the trust number — an engine that speaks
constantly gets ignored however often it is right), concentration in the top
verses (fame-matching rather than hearing a reading — the same failure the
thematic design plans to suppress), then corroboration by spoken citation.

**Next:** run it, then judge a sample. (The THEMATIC engine has since been
measured — see the 2026-12-23 section. Quote mode's own run is still
outstanding.)

## Quote mode today

Quote mode detects **verbatim** quotation. It answers one question: *is the
speaker reading this verse?*

`kjvQuoteIndex.ts` builds a word 4-gram inverted index over the bundled KJV.
Each 4-word shingle is hashed and stored with its verse index and word position.
A query — the last N words of the transcript — has every shingle hit grouped by
`(verse, diagonal)`, where the diagonal is `versePos - queryPos`. A run of
consecutive hits on one diagonal means the words are arriving *in order*, which
is what reading aloud looks like.

Things worth carrying forward:

- **Run length is the confidence signal.** More consecutive words matched in
  order, more confidence. Evidence accumulates over time.
- **IDF weighting and `MAX_DF` suppress boilerplate.** A shingle appearing in
  more than 200 verses ("and he said unto them") is discarded as noise. This
  mechanism matters again later.
- **Adjacent verses merge into a span** via `verseEnd`, so John 3:16–17 is one
  suggestion rather than two.
- **Two tiers.** Local read-along against the loaded chapter in
  `hfbQuoteMatcher.ts`, plus global KJV matching on the server.
  `useHFBQuoteMode` arbitrates between them.
- **It never projects.** The result is a pill the operator confirms, and
  confirmation routes through the same `projectVerse` path as a server
  `bible_match`. Candidate TTL 4s, pill TTL 45s.
- **Index cost.** ~530k unique shingles, ~80 MB heap, built lazily on first use
  so only a session that enters quote mode pays for it.

The engine is also unmeasured: with no stored transcripts, its real-world
precision has never been checked.

## Why this is a second engine

Thematic matching wears the same coat as quote mode but is a different problem
underneath.

|                  | Verbatim (today)                     | Thematic (proposed)                        |
| ---------------- | ------------------------------------ | ------------------------------------------ |
| Question         | Is he reading this verse?            | What is relevant to what he is discussing?  |
| Answer shape     | Near-binary, one verse or span       | Ranked list, many plausible                 |
| Trigger          | Built in — a run of consecutive words | **None. Has to be invented**               |
| Evidence         | Lexical overlap, objective           | Semantic similarity, interpretive           |
| Wrong answer     | Rare, and obviously wrong            | Frequent, and *plausible*                   |
| Confidence means | Probability he is reading it         | Undefined — see below                       |

### The risk that shapes the design

A wrong verbatim match is rare and self-evidently wrong. A mediocre thematic
match is plausible and constant — the pastor is always talking about
*something*, so the engine always has an answer.

Three decent-but-not-right suggestions in a row and the operator learns to
ignore the pill. That would damage quote mode too, which currently earns trust
by being quiet and nearly always right. **Trust is shared across a surface, so
the two must not look alike.**

The second risk is theological. Choosing a verse "about" a topic is an
interpretive act, and the classic failure is a word-match that contradicts the
point — the speaker says *money*, the system offers "money is the root of all
evil", which is not what 1 Timothy 6:10 says. Proof-texting from a live
transcript is a way to put words in a preacher's mouth. The existing rule in
`features.ts` — *we do not advertise a line we cannot hold* — extends here.

## The family-tree model

The proposal: treat the Bible as a hierarchy of contexts. When the speaker hits
a context, focus there; the longer they speak, the further down that branch the
system descends, until it can name a verse with confidence.

```
Confidence comes from depth held steady, not from one phrase
The longer a branch survives, the narrower the suggestion

                        ┌───────────────────┐
                        │       Love        │                    0–20s
                        └─────────┬─────────┘
            ┌─────────────────────┼─────────────────────┐
   ┌────────┴───────┐   ┌─────────┴─────────┐  ┌────────┴────────┐
   │   God's love   │   │ Sacrificial love  │  │ Love of neighbour│   20–60s
   └────────────────┘   └─────────┬─────────┘  └─────────────────┘
                                  │            ┌─────────────────┐
                        ┌─────────┴─────────┐  │ Love of enemies │
   Suggestable          │Laying down a life │──┤                 │   60s+
   from here down       └─────────┬─────────┘  └─────────────────┘
                                  │
   Often out of         ┌─────────┴─────────┐
   reach — offer        │    John 15:13     │                    if ever
   the branch           └───────────────────┘
```

*theme hierarchy narrowing over a sermon · 4 levels*

Siblings stay live rather than being discarded — a sermon that moves from
sacrificial love to love of enemies should be able to step sideways without
climbing back to the root. Depth is the confidence signal, exactly as run length
is for verbatim matching.

## What is strong about it

**It solves the trigger problem**, which is the thing flat semantic matching
fundamentally lacks. A plain similarity search has an answer every second and no
principled moment to speak. A hierarchy gives one: surface when the branch is
narrow enough *and* has held steady. That is the difference between a feature
operators trust and one they learn to ignore.

**It mirrors the engine already shipped.** Quote mode scores runs of consecutive
words; depth-held-steady is the thematic analogue of run length. Both engines
would then share a philosophy — evidence accumulates, confidence follows — which
makes the feature coherent rather than two unrelated things in one panel.

**It is explainable.** "Love → sacrificial → John 15:13" is a chain a human can
read, argue with and debug. A cosine score of 0.83 is not. When a suggestion is
wrong in front of a congregation, the chain is what tells you why.

**It is cheap at runtime.** Traversing and scoring a tree is not an inference
call per second. Cost concentrates in building the structure once, not in
serving it.

**It gives the operator something to see even when no verse is ready.** Where
the system thinks the sermon is, is useful information by itself.

## Open problems with the model

### Sermons do not descend. They wander and come back

Love → marriage → a story about his father → back to love → forgiveness. A
single cursor that commits and descends gets stuck: once inside a branch,
evidence for a sibling is scored against the wrong parent, and the deeper it has
gone the more expensive it is to climb out.

Likely answer: **several live hypotheses with decay**, each accumulating and
fading independently, with the panel reflecting whichever is both deep and
stable. Re-entry must be cheap, because preachers circle back.

### Who authors the taxonomy is a doctrinal question

Does grace sit under salvation, or under God's character? Is suffering under
faith, or under trials? Traditions differ. A hand-built tree means Q-worship
ships a position on how Scripture is organised and owns every objection to it.

Strong recommendation: **derive the hierarchy from public-domain topical
corpora** (Nave's, Torrey's) rather than authoring it. The interpretive work is
already done, it is out of copyright, and the answer to a complaint becomes
"this follows a standard topical index" rather than "this is our view."

### It is a DAG, not a tree — and famous verses will dominate

John 3:16 belongs to love, salvation, sacrifice, God's character, eternal life
and faith. Many parents, so descent does not terminate cleanly, and a handful of
celebrated verses will surface from almost any branch.

Quote mode already solved this shape of problem: `MAX_DF` discards shingles
appearing in too many verses, and IDF suppresses boilerplate. The same medicine
applies — **penalise verses reachable from everywhere** unless the evidence is
specifically theirs.

### Leaf precision may be unreachable

Telling John 15:13 from 1 Corinthians 13:4 from 1 John 4:8 needs signal a sermon
often does not contain. Rather than forcing a leaf, let the system be confident
at the branch and honest at the leaf — offering a passage cluster when it cannot
discriminate. Quote mode already has the vocabulary for this in `verseEnd`.

### What would a confidence score mean?

Verbatim confidence is calibrated against an objective fact: *is he reading
these words*. Thematic confidence has no such anchor. A percentage that means
nothing checkable is decoration, and it would erode trust in the number beside
the verbatim pill too.

Preferred: **show state, not a score.** "Love · sacrificial · steady 40s" tells
an operator more than "78%", and it cannot be wrong the way a fabricated
probability can.

### The tree does not do the matching

It says where you are; it does not map twenty seconds of speech onto a node.
That still needs a matcher — which is where embeddings come in. **They serve the
tree rather than compete with it:** the tree supplies structure, priors,
narrowing and explanation; embeddings supply the messy-speech-to-node mapping.
Neither is sufficient alone.

## Retrieval approaches considered

| Approach                                 | Strength                                                                    | Weakness                                                                                                  |
| ---------------------------------------- | --------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| Keyword / TF-IDF over Bible text         | Cheapest; reuses existing index work                                        | Finds verses *containing* a word, not *about* an idea. Poor for forgiveness, anxiety, grace — what people actually preach on |
| Curated topical index (Nave's, Torrey's) | Instant, free, explainable, never hallucinates; humans did the interpreting | Fixed vocabulary, no nuance, no paraphrase                                                                 |
| Embeddings + vector search               | The real answer for thematic. Handles paraphrase                            | Needs a vector store and a per-window inference cost                                                       |
| LLM in the loop                          | Best reasoning                                                              | **Hallucinated references.** Cost and latency per call, non-deterministic                                  |

### How they combine

Not a choice between them. The intended layering:

1. **Topical corpus** supplies the hierarchy — structure, and a defensible
   provenance for it.
2. **Embeddings** map speech onto nodes, handling the paraphrase a lexical index
   cannot.
3. **IDF-style suppression** stops over-connected verses dominating, reusing the
   `MAX_DF` idea already in quote mode.
4. **An LLM reranks — never generates.** Retrieve candidates mechanically, let
   the model choose and justify **from a closed list**. It must not be able to
   emit a reference that was not retrieved. This is the single most important
   safety constraint in the design.

### Infrastructure already in place

- **Atlas** is the database, and has native vector search — no new
  infrastructure needed for step 2.
- **An OpenAI client already exists** (`openai` dependency), used by
  `chat.service.ts` for FAQ routing and `manuscript.service.ts` for sermon
  manuscripts. `manuscript.service.ts` is also provider-swappable between OpenAI
  and Groq over the same chat-completions protocol, which is a useful precedent.
- **13 Bible versions ship as JSON** on the server.

## Settled in this discussion

- **A second engine**, not an extension of the verbatim matcher.
- **Same Live Console panel, a distinct pill.** The distinction then has to live
  in wording and visual weight: verbatim says *he is reading this*, thematic
  says *related*.
- **Thematic never auto-projects**, even if verbatim ever gains a fast path.
- **A hierarchy that narrows with time** is the organising idea, with
  depth-held-steady as the confidence signal.
- **Suggest at branch level when the leaf is uncertain**, rather than forcing a
  single verse.
- **The LLM, if used, reranks a closed candidate list.** It never generates
  references.
- **Three pills, ranked, grouped under their shared parent** (agreed
  2026-12-22). The thematic answer is a ranked list, so showing one pick throws
  away the engine's real output and is wrong more often than it needs to be.
  Three rather than five: five is a lot to read mid-service, they share the
  panel with the verbatim pill, and past the third candidate it is mostly
  noise.

  ```
  Love  ·  held 40s
     ├ sacrificial            John 15:13
     ├ of enemies             Matthew 5:44
     └ God's love             1 John 4:8
  ```

  Because siblings stay live in the tree model, the candidates are usually
  siblings under one parent, so the panel needs one header and three short
  distinguishing labels rather than three near-identical rows.
- **REVERSED 2026-12-29: a confidence IS now shown.** See *The AI judge
  (2026-12-29)*. What was settled before that, and still true of the similarity
  score: **Labels, not a score, and elapsed time rather than a percentage.** With
  several pills the reasoning matters MORE, not less: three rows reading
  "related · 0.83 / 0.79 / 0.74" give the operator nothing to choose with and
  they will take the top one every time, which is the single-pill design with
  extra steps. "sacrificial" / "of enemies" / "God's love" can be judged in a
  second. Rank order already carries "this one is closest"; the numbers would
  add precision that is not there, next to a verbatim score that is real. Time
  held is a measured fact and can be shown. The similarity score stays
  internal, ordering candidates and deciding whether to surface at all.
- **Nothing auto-projects, and that is worth more than it first appears.**
  Verified in the code: the pill has Confirm and Dismiss, and `projectVerse` is
  called only from `confirmSuggestion`. A wrong suggestion is therefore SAFE —
  nothing reaches the congregation — which argues for shipping earlier and
  tuning from real use rather than perfecting in the dark. The asymmetry to
  keep in view is that the human check is weaker here than for verbatim: a
  reading can be verified in two seconds against the words being spoken, while
  "is this verse relevant to what he is saying?" is interpretation, done under
  pressure. That is the real reason the chain is shown — it converts a
  judgement into a check.

### Still open from the discussion

- **Derived or authored taxonomy.** Derived is strongly recommended above, but
  authoring is a legitimate choice with a cost, and it changes the first task
  entirely.
- **Is branch-level acceptable, or is a single verse the whole point?** If the
  operator must always get one verse, the precision bar is much higher and some
  sermons will never clear it.

### Two constraints that will bite

**Cost lands on the hours model.** Transcription costs $0.46/hr and the entire
30-hour allowance is derived from that one number. Per-minute embedding or
inference adds a second cost line to every streaming hour, and it has to be
priced as deliberately as the first — possibly Standard-only, possibly its own
meter.

**Offline.** The Live Console deliberately reads Bible text from IndexedDB and
preloads translations so it survives venue wifi. A server-dependent semantic
feature breaks that on the most important morning of the week. A small local
topical tier would preserve it.

### One idea worth keeping

The **Sermons module already holds manuscripts.** A loaded outline is literally
a path prior through the tree — you would know which branches to expect before a
word is spoken, and contextual matching becomes "which planned passage is he
approaching?" Far higher precision, nearly free, and barely an AI problem. The
tree model is what makes that integration natural rather than a special case.

## The blocker, corrected: transcripts are stored

The 2026-12-14 audit concluded **"no transcript text is persisted anywhere, in
any form."** Re-checked on 2026-12-18: that is not true, and the conclusion was
the load-bearing reason this was parked.

The four places it looked were each reported correctly. It missed a fifth.

| Where                              | What it holds                                                                                                                                      |
| ---------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `TranscriptionSession`             | `startedAt`, `endedAt`, `billableSeconds`, `suspendedSeconds`, `endReason`. No text field — its stated job is "what does a church actually consume"  |
| `deepgram.service.ts`              | `finalizedTranscriptParts` and `utteranceParts`, both in-memory arrays, cleared repeatedly during a session and on teardown                           |
| Client IndexedDB (`db.version(6)`) | Three stores: `verses`, `syncState`, `songs`                                                                                                        |
| Client state                       | `committedText` / `liveTailText` in Zustand memory. The only `localStorage` writes are version preferences                                            |
| **`SermonTranscript`** — missed     | **The full transcript.** `segments: { text, at }[]`, `wordCount`, `references[]`, plus manuscript drafts. One document per sermon, kept indefinitely |

**How it gets there.** `SermonRecorder` (`modules/sermons/sermon.recorder.ts`,
added 2026-10-17 in `0cb593d`) listens on the Deepgram service's
`utterance_final` event, buffers complete utterances and flushes them every 5s
with `$push`. `audio.socket.ts:380` constructs one per authenticated socket and
`end()`s it on close. The only off switch is `SERMON_CAPTURE=off`, checked at
`audio.socket.ts:379` — **set nowhere in this repo, in any env file or deploy
config, so capture is on**.

Two details of its design, both made for manuscripts rather than for an eval
corpus: a recording updated within 15 minutes with no manuscript is **resumed**
rather than started fresh, and a session under **50 words is deleted on end**.

Note also that storing these does **not** land on the storage allowance, as the
earlier write-up assumed: these are Mongo documents, and `usage/storage.guard.ts`
judges S3 uploads. Nothing meters them at all.

### What was missing, and what was done (2026-12-18)

Storage was not the gap. Three things were, and all three are now closed.

- **No church attribution — fixed.** `SermonRecorder` was constructed with
  `userId` alone. The socket resolved the church for metering a few lines later
  (`audio.socket.ts`, `new UsageRecorder(userId, organizationId)`) and did not
  hand it over. It now calls `sermonRecorder.setOrganization(...)` from the
  same resolution, so a sermon and the hours it consumed are attributed to the
  same church or to neither. Because the recorder exists before the church is
  known, `setOrganization` also claims a session that has already been created,
  and a session resumed from an earlier socket.
- **No retention — fixed.** `RETENTION_DAYS = 90`, stamped as `retainUntil` on
  end (and at creation, so a recording the server never closes still expires)
  with a TTL index on the field. A document with no `retainUntil` is never
  touched, which is what leaves pre-existing rows alone until
  `backfill:sermon-retention` stamps them.
  **It deletes approved manuscripts too** — there is no exception — which was
  chosen over keeping manuscripted sermons indefinitely. The client shows
  "Kept until <date>, then deleted" so nobody learns this by finding a sermon
  gone.
- **Capture not following the plan gate — resolved the other way.** Rather than
  stopping capture for free churches, their transcripts became free. The whole
  module was `requireFeature("sermons")`; now list/read/retitle/delete of a
  church's own sermons is open to every plan, and `sermons` gates the
  manuscript tooling — generation, drafts, template, and pasting in transcripts
  recorded elsewhere. A plan may withhold a feature; it may not hold somebody's
  words out of their reach.

Two scripts came with it:

- `pnpm audit:sermons` — read-only, prints counts and dates and never a line of
  anybody's sermon, so it can be run against production.
- `pnpm backfill:sermon-retention` — dry run by default. Stamping an old row is
  a deletion, so nothing is stamped sooner than `--grace-days` (30) from the
  run, and attribution is set only where a user leads to exactly one church.

### Why this still gates the engine

The tree model has at least four tunable thresholds: how much evidence promotes
a hypothesis, how fast a branch decays, how deep before surfacing, how specific
before claiming a leaf. Each is a dial, and a corpus is what sets them. Text
exists — but un-attributed, unbounded in retention and captured without consent
it is not something to build an evaluation programme on top of, or to widen.

It also remains true that **quote mode's real precision has never been
measured**, and that the measuring tooling is the same tooling the new engine
needs.

### Capture is not neutral plumbing

This part of the original write-up stands, and now reads as a description of
something already running rather than a decision ahead:

- It records **what a pastor says**, attributed to a named user, retained
  indefinitely. Materially different from storing a byte count, and some
  churches will care a great deal.
- **Retention.** Evaluation needs a sample, not everything forever. A capped
  corpus — N sessions, a rolling window, or explicitly donated ones — gets the
  eval set without becoming a permanent archive.
- **Consent.** Opt-in on consenting churches was the suggested narrowest
  version. What shipped is on-by-default for everybody, which is the opposite
  end of that scale.

## First measurement of the thematic engine (2026-12-23)

`pnpm measure:thematic` replayed the engine over the 20 longest stored sermons:
**15,920 suggestions across 530,305 words and 42,036 windows**, in 6,232s. This
is the first time the engine has been pointed at real preaching, and it is not
shippable as tuned. The numbers, in the order the script's own header asks for
them:

```
  per sermon           796.0 mean, 792 median
  per 1,000 words      30.02
  sermons that spoke   20 (100.0%), silent 0
  windows held when it surfaced:  3 -> 75.2%   4 -> 13.7%   5 -> 5.7%   6+ -> 5.3%
  7,392 distinct verses; the top 10 are 1.2% of all suggestions
```

Counts are de-duplicated per sermon (`suggestedHere`), so 796 is 796 DISTINCT
verses in one sermon, not one pill staying up.

**Volume, and it is uniform.** 796 mean against 792 median means every sermon
does this; no outlier is carrying the average. Zero sermons were silent, where
the harness treats some silence as the correct answer. These were the longest
sermons (26,515 words average, so the merged row flagged above is probably
among them), so the length-independent figure is the one to hold: **30.02 per
1,000 words**, or roughly 360 suggestions across an ordinary 90-minute sermon.
The bar in the harness header is three or four an hour, and thirty is the
number it calls wallpaper.

**`minWindowsHeld` is a formality, not a gate.** 75.2% of suggestions surfaced
at exactly the three-window minimum and 94.6% by five. The cause is
arithmetic, not a mistuned dial: segments average ~11.5 words
(2,310,747 words / 201,379 segments) against a 120-word window, so consecutive
windows share ~90% of their text and three windows is ~35 words of NEW speech
on 85 carried over. The comment at `TRACKER_DEFAULTS.minWindowsHeld` reads
"roughly half a minute of the same subject"; it is closer to three sentences.
A streak gate over a window that advances per utterance measures the window's
autocorrelation, not subject persistence. Raising the threshold does not fix
this — **the window has to advance by a fixed stride of new words** (~40-60)
for "held N windows" to mean what the design says it means.

**It is NOT fame-matching. It is register-matching, which the design did not
anticipate.** *It is a DAG, not a tree — and famous verses will dominate*
expects concentration; the top 10 are **1.2%** of all suggestions and 7,392
distinct verses is 24% of the KJV. Concentration is the opposite of the
problem. What tops the list instead is one family:

      20   1 Thessalonians 1:2      19   Psalms 66:8        18   Philemon 1:4
      20   Psalms 106:47            19   Galatians 1:9      18   Colossians 3:16
      19   Philippians 1:27         19   1 Chronicles 16:35 18   Psalms 149:1
      19   Philippians 1:19         18   Isaiah 8:10        18   2 Thess 1:3

Thanksgiving, praise and prayer formulae. A preacher in ordinary devotional
register — "we thank God", "let us praise Him", "we pray" — is matched to
verses that are near EVERYTHING devotional. Corroboration against the
references the sermon actually cited is 0-11%, and 0.0% for most rows.

**The cause is a requirement that was never built.** There is no IDF or
over-connectedness suppression anywhere in `modules/bible/semantic/` — grep for
`idf|MAX_DF|docFreq` returns nothing, while quote mode has carried
`MAX_DF = 200` since it shipped. *How they combine* lists this as requirement
3, reusing quote mode's own idea, and the thematic path does not have it.
Embedding similarity gives no equivalent for free: a verse near everything
stays near everything. The analogue of `MAX_DF` here is a verse's MEAN
similarity across many unrelated windows, computable offline from the snapshot
once, and it would demote the whole thanksgiving family at a stroke.

**What this run cannot say.** It was run `--no-quote` (see below), so ALSO
QUOTED is unmeasured and "it only repeats the reading" is still formally open
— though 0% corroboration makes it unlikely to be the headline. Precision
still needs a person: `--sample N --out <file>` writes the judging file.

**Reading the harness itself.** `--no-quote` was added on the day because the
also-quoted comparison costs a second index — ~80 MB of shingles plus its own
parse of `kjv.json`, on top of the 48 MB snapshot and the ONNX runtime — which
is the difference between a run and an OOM kill on a small machine. The
progress line is a `\r` rewrite with no newline, so a log watcher sees nothing
until the final block.

### So the next two changes are structural

Neither is a threshold:

- **Advance the window by a fixed stride of new words**, not per utterance, so
  the streak gate measures fresh speech.
- **Build the over-connectedness suppression** the design already specified,
  offline from the existing snapshot.

Only then is it worth judging a sample, because a sample of the current output
would mostly be judging the thanksgiving family.

## The stride fix, and a suppression that did not work (2026-12-23)

Both changes in this section were made the same day as the measurement above
and re-measured against the same 20 sermons. One worked, one did not, and the
one that did not is written up at length because it is the more useful of the
two to know about.

### The stride: 7x fewer suggestions, and the gate now means something

`THEMATIC_STRIDE_WORDS = 45`. The engine scores its window only once that many
NEW words have arrived, instead of on every utterance. Between strides
`observeUtterance` returns the set already on screen, so the panel holds rather
than blinking.

```
                        before      after
  suggestions            15,920      2,279
  per sermon              796.0      114.0  mean
                            792         99  median
  per 1,000 words         30.02       4.30
  distinct verses          7,392      1,522
  top 10 share              1.2%       5.4%
  windows scored           42,036    ~11,800
```

Seven times fewer, for a quarter of the embedding cost. That is the single
biggest defect in the engine closed.

**Read the held-distribution carefully, because it moved the WRONG WAY and
that needs saying.** 97.9% of suggestions now surface at exactly the
three-window minimum, against 75.2% before. That is not the fat tail a working
confidence signal would produce. The charitable reading is the correct one:
three windows is now ~135 words of fresh speech, about a minute, so REACHING
three is meaningful where it used to be automatic — and few verses survive a
fourth because subjects genuinely shift. But nobody should claim the streak
length is now a confidence signal. What it is, is a floor that is no longer
free to clear.

**`pnpm test:thematic-engine` pins it** — 16 cases, three of them new and
specifically about the stride, including one that replays 40 twelve-word
utterances (the measured shape of real segments) and asserts the engine scores
about ten times rather than forty. Reverting to per-utterance scoring would
otherwise look harmless and pass every other assertion in the file.

**A measurement bug came with it.** The harness counted one "window" per
utterance, which the stride made wrong: it reported 42,036 windows for ~11,800
actual evaluations. `ThematicEngine.evaluations` now exposes the real count and
the harness prints utterances and windows-scored separately, the latter marked
as the cost.

### Hubness suppression: built, measured, and REMOVED

The 2026-12-23 finding named a missing requirement — IDF-style suppression of
over-connected verses — so it was built. For unit vectors a verse's mean cosine
similarity to the whole corpus is exactly its dot product with the corpus
centroid, which needs no sampling, no second index and no file: one pass,
360ms for all 31,103 verses. Ranking then subtracted that floor, so a verse was
scored on how much MORE similar it was to this window than to an average one.

It was removed the same day, because measuring it said to. Three results, in
the order they killed it:

- **It identified the wrong verses.** The most over-connected verses in the KJV
  are narrative boilerplate — "And he said unto them", "And the word of the
  LORD came unto him, saying" — which is a genuine finding and exactly the
  `MAX_DF` analogue. But the thanksgiving formulae that actually dominated the
  replay score only 0.22–0.33, around the corpus median, so subtracting the
  floor barely moved them. 1 Thessalonians 1:2 went from rank 1 to rank 2.
- **It cost real retrieval accuracy.** Against five queries with answers that
  are not a matter of taste, raw similarity puts the wanted verse at **rank 1
  on all five**. Every increase in the penalty made that worse: at full
  strength "seventy times seven" fell to rank 5 and "love your enemies" to
  rank 6, displaced by low-hubness verses that are only mildly relevant.
  Subtracting a floor rewards obscurity.
- **It did not touch the actual failure.** A query in plain devotional register
  returns 1 Thessalonians 1:2 at rank 1 at EVERY penalty strength, including
  full.

**Why it was the wrong fix, which is the thing worth remembering.** Retrieval
was never broken. When a preacher says "we thank God, we praise him, we pray",
1 Thessalonians 1:2 genuinely IS the nearest verse, and returning it is
correct. The failure is that this register recurs all sermon long, so those
verses surface in every sermon regardless of subject. That is a question of
WHEN TO SPEAK, not of what to retrieve — and the design note calling for IDF
suppression was reasoning by analogy from quote mode, where the equivalent
problem really is a retrieval problem. The analogy does not survive the change
of question.

So `requireFeature`-style ranking tricks are not where the remaining work is.

### What is still wrong after both changes

- **4.30 per 1,000 words is still roughly 50 suggestions in a 90-minute
  sermon**, against the three or four an hour this file calls an assistant.
  Seven times better is not the same as right.
- **Zero sermons are silent**, still. Some silence should be the correct
  answer.
- **The register problem is untouched.** The top verses are the same
  thanksgiving and praise family — Psalms 106:47, 1 Thessalonians 1:2,
  Psalms 106:1, 1 Chronicles 16:35 — and corroboration against what the
  preacher actually cited is 0% on most rows.

The next idea worth testing is therefore about the trigger, not the ranking:
the engine should want evidence that the window is ABOUT something in
particular, rather than that some verse is near it. A window of generic
devotional speech has a flat similarity profile — many verses at a similar
distance — where a window about forgiveness has a peaked one. The gap between
the top candidate and the tenth is measurable, costs nothing extra, and is the
natural "is this a subject or just worship-talk" test. That is a hypothesis,
not a finding; it has not been measured.

## Wiring it to the Live Console (2026-12-23)

Built the same day, so the engine can be driven by live speech rather than only
by replay.

- **A third sub-mode**, not a setting on quote mode. `set_hfb_sub_mode` accepts
  `"contextual"`; the server builds a fresh `ThematicEngine` per entry, because
  the evidence it holds belongs to the stretch of speech the operator was
  listening to.
- **Finals only.** A partial is a few words of a sentence and this engine
  reasons over a minute of speech, so partials would add cost without changing
  the answer. It is also what the replay measures, which keeps live behaviour
  and measured behaviour the same thing.
- **Never awaited.** An evaluation is an embedding plus a 31,103-vector scan
  and the audio socket must not block on it. Re-entry needs no lock:
  `observeUtterance` resets its stride counter before awaiting, so an utterance
  arriving mid-search returns the current set instead of starting a second one.
- **`thematic_suggestions` is sent on CHANGE, including change to empty.** An
  empty set is meaningful — the engine has nothing, or the operator left the
  mode — and the panel must clear rather than hold a theme the preacher has
  moved on from. Resending an unchanged set would restart its fade.
- **A distinct panel**, violet against the verbatim pill's green, three ranked
  rows, "held 40s" and no confidence bar. The reasoning is in *Settled in this
  discussion*: with several candidates the reasoning matters more, not less,
  and a similarity score next to a verbatim score that is real would imply a
  precision it does not have.
- **No theme labels.** The mock groups the three under a shared parent with
  short labels ("sacrificial" / "of enemies"). Those come from the hierarchy,
  which is not built, so the rows show reference and verse text — what actually
  distinguishes them. Inventing labels would assert a taxonomy the engine does
  not have.
- **Projection re-resolves in the ACTIVE version.** The index is KJV-only;
  projecting KJV words under an NIV heading would be a quiet lie to the
  congregation. Nothing auto-projects, as before.

**Not gated.** The mode is open to every plan, mirroring quote mode, which is
also ungated and marked "trial". A per-window embedding is real CPU, so
whether this belongs to Standard is a billing decision that has not been made.

**Exercised with live speech on 2026-12-23 and again on 2026-12-24**, which
found two defects outside the engine, changed two tracker decisions and then
halved the window — see the two dated sections that follow.

## The first live test, and what it changed (2026-12-23/24)

Driven by real speech through Deepgram, not replay. Two scripts: a forgiveness
sermon and an anxiety sermon, each ~400 words of ordinary paraphrase.

**Result: one correct hit, very late; one nothing.** Forgiveness surfaced
Matthew 6:14 after roughly the whole script. Anxiety surfaced nothing at all.

### Getting it to run at all found two defects

Neither was in the engine.

- **`speech_final` is an unguarded single point of failure.** The first attempt
  produced no suggestions AND no transcript lines, and the cause was that
  `emit("final")` never fired: Deepgram sent `is_final: true` throughout with
  `speech_final` always false. `UtteranceEnd` cannot cover it because
  `utterance_end_ms` is not accepted on this account tier. So one missing
  signal silently kills transcript committing, quote mode's final pass and
  sermon capture together — the whole hands-free final path, not just this
  engine. Closed on 2027-01-02 for everything but sermon capture, by ending a
  line after about 30 settled words; the idea at the time was that a timer promoting accumulated `is_final` segments after
  ~800ms of quiet would close it.
  - What suppressed it that time was load: `[BibleService] Authoritative memory
    overlay ready in 376342.26ms` ran for the whole session and
    `socketBufferedBytes` climbed from 648 to 79,056, so audio reached Deepgram
    in clumps and it never endpointed. A 376-second startup task is its own
    hazard if it ever runs during a service rather than before one.
- **The engine was fed truncated speech.** It was wired to the `final` event,
  whose `recognitionText` is the last `RECOGNITION_WINDOW_WORDS` (24) —
  windowed to keep command parsing constant-time. A 31-word sentence arrived as
  24 words with the opening dropped, which is no way to feed something
  accumulating a 120-word window. It now reads `utterance_final`, the complete
  utterance and the same event `SermonRecorder` writes stored segments from —
  so live now sees exactly what the replay measures, which a code comment had
  already claimed before it was true. The listener is registered
  unconditionally: `utteranceParts` only accumulates while something is
  listening, so with `SERMON_CAPTURE=off` and no other listener the engine
  would have been fed nothing.

### `pnpm tune:thematic`, and what it found

A harness that embeds each window ONCE and replays the rankings through a grid
of tracker configurations. `ThematicTracker` is pure, so a configuration costs
microseconds and a whole sweep costs one pass of the expensive half — the split
the engine was built around, finally paying for itself.

**The forgiveness failure was the tracker, not retrieval.** The search had the
answer in 48 words:

```
  window 1 top 5: 2 Corinthians 2:10 0.48, Matthew 6:14 0.47, Matthew 6:15 0.46,
                  Mark 11:26 0.45, Ephesians 4:32 0.44
```

But per-verse trajectories show why nothing surfaced:

```
  Matthew 6:14      2   3  29   -  24   -
  Matthew 18:21    26   1   1  25   -   -
  top-8 survivors:  —  7/8 1/8 0/8 5/8 5/8
```

Two different correct verses each held exactly TWO windows against a gate of
three. Both missed by one. One stride turns over the entire top eight, because
the sermon moves through its own argument — Peter's question, the ledger, the
unforgiving servant — while the theme never changes. **A sermon holds a SUBJECT
for minutes and its nearest verse for seconds.**

**The anxiety failure was retrieval, and the script caused it.** Window 1
returned Psalms 3:5 ("I laid me down and slept"), Romans 13:11 ("awake out of
sleep"), 1 Corinthians 11:30. The script opens "did not sleep last night" and
avoids the words worry, anxious and afraid almost entirely, so the embedding
matched the surface topic rather than the theme. No wanted verse was in the top
60 for three windows; no tracker setting reaches that. A lesson for test
material: write it the way people actually preach.

### Two changes, and a dial deliberately left alone

- **`minWindowsHeld` 3 → 2.** On the same speech this moves first suggestion
  from *288 words, wrong* to *96 words, correct*, topped by 2 Corinthians 2:10
  — a better answer than anything in the predicted list.
- **Ordering is by relevance, not duration.** Duration was both gate and sort,
  so a verse that merely lingered in a 62%-overlapping window outranked one the
  search ranked first; widening `topK` to 25 made it surface Genesis 19:9. The
  gate still enforces stability; the sort now asks which survivor is closest.
  `pnpm test:thematic` pins the Luke 16:5 case so restoring the old order fails
  loudly.
- **`minScore` was NOT changed, and should not be.** 0.25, 0.35 and 0.40 give
  byte-identical output: right and wrong candidates both score 0.46–0.54, so
  the floor cannot tell them apart. This is hard evidence for the decision in
  *Settled in this discussion* never to show an operator a similarity number.

### The cost, measured, and the finding that matters

The looser gate was re-measured over the same 20 sermons:

```
                    held 3    held 2
  suggestions         2,279     6,899
  per 1,000 words      4.30     13.01
  distinct verses     1,522     3,931
  top-10 share         5.4%      2.4%
  windows scored      ~11,800   8,894
```

Three times the volume for the accuracy. Neither setting ships as it stands.

**But read the top-10 share, because it inverts the obvious conclusion.
Tightening the hold gate CONCENTRATES output into the generic family.** That is
backwards for something meant to be a confidence gate, and it explains every
measurement in this file: devotional register runs continuously through a
sermon, so Psalms 106:47 and 1 Thessalonians 1:2 are stable for the whole of it
and clear ANY hold gate, while a genuinely relevant verse is stable for exactly
two windows. Raising the bar therefore filters out the relevant verses and
keeps the generic ones — which is why held=3 surfaced Luke 16:5, and why the
very first corpus run was topped by thanksgiving formulae.

**A single consecutive-windows counter cannot separate "stable because
relevant" from "stable because generic."** Further gate tuning only trades one
failure for the other. What is missing is a second, independent signal: whether
the WINDOW is about anything particular. The untested hypothesis remains the
shape of the similarity profile — generic devotional speech should give a flat
one, a window about forgiveness a peaked one — and the gap between the top
candidate and the tenth costs nothing to compute.

**A note on the trust bar.** 13.01 per 1,000 words is a CHURN rate, not
clutter: the panel holds three rows and refreshes roughly every 77 words, about
every 35 seconds. The "three or four an hour" figure in this file was written
for a single interrupting pill, and a persistent three-slot panel plausibly
tolerates more. Whether 35 seconds is useful or is wallpaper has not been
judged by anybody watching it during an actual sermon, and that judgement is
now the gating question rather than another sweep.

## Window size was the bigger lever (2026-12-24)

A second live run confirmed forgiveness working — Matthew 6:14, held 20s — with
two complaints: still slow to arrive, and anxiety never surfacing. Both were
checked with `pnpm tune:thematic`, now sweeping window size, and the answers
were different from each other.

### A LONGER window retrieves WORSE, which is counter-intuitive and decisive

An embedding of a window is its AVERAGE meaning. `embedding.service.ts` records
Philippians 4:6 at 0.44 for the query "worry and anxiety" — three words, all of
them the subject. Spread that signal across 120 words of birds, flowers, money
and a diagnosis and the subject is a fraction of the vector, while the
devotional register running through every sentence is most of it. Measured on
the same anxiety sermon:

```
  Philippians 4:6, rank per window:   120-word window: 35    45-word window: 2
```

**That is also the mechanism behind the register problem in every measurement
above.** A long window of preaching averages out to generic devotional meaning,
so generic devotional verses win. The thanksgiving family was never purely a
tracker artefact; the window was manufacturing it.

So `THEMATIC_WINDOW_WORDS` 120 -> 45 and `THEMATIC_STRIDE_WORDS` 45 -> 20.
First suggestion on a real forgiveness sermon moves from 96 words to **48**,
same correct verse, which halves the latency the first operator complained of.

**Costed before it was applied**, over the same 8 sermons:

```
                          suggestions   per 1,000 words   embeddings   first hit
  120/45, held 3              1,267          4.30         1 per 60w    288w WRONG
  120/45, held 2              3,532         13.01         1 per 60w     96w right
  45/20,  held 2              5,651         19.59         1 per 34w     48w right
```

~50% more suggestions and 1.75x the embeddings per word, which lands on the
hours model. One encouraging sign: the top-10 share falls to 1.4% from 2.4%, so
the shorter window is slightly LESS dominated by the generic family. `pnpm
measure:thematic --window N --stride N --held N` re-costs any other choice
without shipping it first.

### Anxiety: partly the engine, partly a bad ground truth, partly the KJV

Three things, and the middle one was the harness's fault:

- **The harness was marking real hits as misses.** Its `want` list held the
  verses a developer expects — Philippians 4, Matthew 6 — so Psalms 55:5
  ("Fearfulness and trembling are come upon me"), Psalms 3:6 ("I will not be
  afraid of ten thousands of people") and Deuteronomy 1:29 ("Dread not, neither
  be afraid") were all scored as failures. They are perfectly projectable. Any
  ground truth here has to be "verses a pastor would accept", not "verses we
  predicted".
- **Some of it is genuinely wrong.** Psalms 34:11 ("I will teach you the fear
  of the LORD") and 1 Corinthians 11:30 ("many sleep") show the embedding
  collapsing anxiety-fear into reverent-fear, and a sermon opening "did not
  sleep last night" into verses about sleep.
- **Coverage is UNEVEN BY THEME, and that is the translation's doing.**
  Forgiveness is easy because the KJV says "forgive" in the forgiveness verses.
  Anxiety is hard because it says "Be careful for nothing" and "take no thought
  for your life" — the word anxiety appears nowhere in the verse the engine is
  being asked to find. No tuning reaches that. It is a straightforward argument
  for the theme taxonomy, which would know Philippians 4:6 is about anxiety
  regardless of its wording.

### Two tests were encoding arithmetic rather than intent

Both failed on the new constants and neither was a defect. The stride-batching
test divided total words by the stride, ignoring that utterances are quantised
— a 12-word utterance against a 20-word stride means an evaluation every SECOND
utterance, not every 20 words — and had been passing by luck. The reset test
fed an utterance and then asserted nothing was tracked, which only held while
the window was wide enough to swallow that utterance without evaluating;
`reset()` is now checked immediately, which is what it was always meant to say.

## The engine as it now stands: AGREEMENT, not duration (2026-12-24)

Rebuilt rather than tuned, after three rounds of tuning each traded one failure
for another — the signature of a missing signal, not a mistuned one. Every step
below was forced by a measurement that killed the step before it.

### What the shipped engine does with the test scripts

```
  forgiveness        CORRECT at 24w   Matthew 6:14, 6:15, 6:12 on the FIRST window
  worship-register   CORRECT — silent, all 6 windows ignored as reciting
  anxiety-plain      CORRECT at 72w   Psalms 3:6, then 55:5 / Deut 1:29 / 88:15
  anxiety-oblique    silent — nothing at all
```

24 words is about eleven seconds. The same script surfaced its first correct
verse at ~400 words on 2026-12-23.

### Three mechanisms, and the measurement behind each

**1. A ceiling (`THEMATIC_MAX_WINDOW_SCORE = 0.66`). Partly wrong, kept
anyway.** Measured over four scripts with no overlap: prayer and praise
register puts its nearest verse at 0.702–0.765, teaching at 0.365–0.615. Very
high similarity means the speaker is effectively SAYING the verse, which is
quote mode's question, answered better from word overlap. **But it barely dents
real sermons** — 12% of windows, a 12.3% volume cut, and the thanksgiving family
untouched. The concentrated-prayer script that produced those clean numbers was
artificial; real sermons mix praise into teaching and those windows score
0.50–0.60. Kept because silencing 12% of windows where the speaker is reciting
is correct on its own terms. It is not the answer.

**2. Evidence replaces duration (`minEvidence = 3`).** A window supplies 1–3
evidence depending on how many of its top candidates vote for the same chapter.
Agreement was the one signal that discriminated:

```
  largest same-chapter group among a window's top 8
    forgiveness teaching    2.17 mean, a group of 2+ in 10 of 12 windows
    worship / prayer        1.33 mean,                  2 of 6
    anxiety teaching        1.30 mean,                  2 of 10
```

Neither the similarity score (right and wrong both 0.46–0.54) nor the profile
shape (z 6.4–7.0 for every script, flat and peaked alike) could do this. The
profile-shape hypothesis was explicitly tested and **falsified**.

It buys speed as well as reliability, which is why it beats a threshold: three
verses of Matthew 6 in one window is three votes at once, so a confident
subject speaks on the first window, while a lone verse still has to hold for
three. The gradient falls out — a corroborated pair takes two.

**3. Agreement must be between verses that say DIFFERENT things.** The corpus
caught this the day agreement shipped: Revelation 3:6, 3:13 and 3:22 all
reached the top ten, and they are the same sentence verbatim — "He that hath an
ear, let him hear what the Spirit saith unto the churches". One sentence
counted three times is exactly the fake corroboration the gate exists to
refuse. Word-set overlap ≥ 0.8 now counts them once. It worked surgically: the
three Revelation verses left the top ten for a cost of 46 suggestions out of
2,276.

### The corpus, over the same 8 sermons throughout

```
                                suggestions   per 1,000 words   distinct   held distribution
  120/45, held 3 (original)        1,267           4.30            —       97.9% at minimum
  45/20,  held 2                   5,651          19.59          3,863     97.4% at minimum
  45/20,  evidence 3               2,276           7.89          1,755     23% / 35% / 41%
  45/20,  evidence 3, distinct     2,230           7.73          1,736     21% / 36% / 43%
```

**Read the held distribution, not just the volume.** Every earlier run piled
96–98% of suggestions at exactly the minimum, which is what a gate looks like
when it is a formality. It is now spread across one, two and three windows:
evidence genuinely accumulates at different rates for different candidates, so
for the first time the gate is selecting rather than rubber-stamping.

### A correction worth keeping, because it misdirected real work

**The generic family was never the volume problem.** It heads every table, so
it got the attention, but the top ten are 1.5–2.8% of all suggestions and
1 Thessalonians 1:2 appears about once per sermon. The actual defect was that
59% of windows emitted a brand-new verse — the engine was not biased toward
thanksgiving, it was indiscriminate. Several fixes in the sections above were
aimed at a symptom worth a fiftieth of the disease.

**And the harness itself was marking real hits wrong.** Its `want` lists held
the verses a developer predicts — Philippians 4, Matthew 6 — so Psalms 55:5,
Deuteronomy 1:29 and Psalms 3:6 were scored as failures while the engine was
answering well. Ground truth here has to be "verses a pastor would accept".
A wrong ground truth is worse than none: it sent this work chasing a retrieval
problem that was partly bookkeeping.

### What is still wrong

- **Mid-sermon churn.** After the correct early hit the forgiveness timeline
  reads `24w: Matthew 6:14, 6:15, 6:12` then clears, then `144w: Numbers 2:11`,
  then clears, then `192w: Romans 4:4` — nine changes across 400 words. Numbers
  2 is a census chapter whose repetitive lines fake agreement.
- **The duplicate rule cannot fix that, and the arithmetic says why.** Numbers
  2:11 against 2:13 scores 0.50 word-overlap; Matthew 6:14 against 6:15 scores
  **0.56**. The genuinely useful parallel teaching verses are MORE textually
  similar than the fake-agreement census lines, so any threshold that catches
  Numbers destroys Matthew. 0.8 catches verbatim repetition and nothing finer;
  word overlap is at its limit here. Suppressing census and genealogy chapters
  needs something that knows a verse is contentless, which is where a taxonomy
  or a per-verse prior would earn its place — note the hubness experiment
  already failed at a related job.
- **No sermon is ever silent.** 8 of 8 still speak. Some silence should be the
  right answer for a whole sermon.
- **7.73 per 1,000 words is a panel refreshing about every 60 seconds.**
  Whether that is useful or wallpaper has still not been judged by anybody
  watching it through a real service, and that judgement — not another sweep —
  is what the engine is now waiting on.

### Tests

61 cases across `pnpm test:thematic` and `pnpm test:thematic-engine`, pure and
needing neither database nor model. The ones that matter are the ones pinning
decisions that would look harmless to undo: the Luke 16:5 ordering regression,
the Revelation 3 fake-corroboration case, that eight scattered verses never add
up to agreement, that three genuinely different verses of one chapter still
speak at once, and that a window above the ceiling neither surfaces anything
nor decays the evidence built before it.

Two of those tests had been asserting incidental arithmetic rather than intent
and were rewritten when the constants moved: one divided total words by the
stride while real utterances are quantised to ~12 words, and one asserted
"nothing is tracked after a reset" one call too late, so it only held while the
window happened to be wide enough to swallow the next utterance without
evaluating.

## Staying on a theme, and leaving one (2026-12-27)

Two questions asked of the live engine, both answered from the code rather than
from intent, and two changes.

**Coming back to a point now costs one window, not three.** `forgetAfterMisses`
deletes a streak after two absent windows, so until now a preacher who made a
point, went to an illustration and returned to it four minutes later got a
verse that had to earn its evidence from scratch — arriving as late the second
time as the first. `ThematicTracker` now remembers the verses it actually
SHOWED this sermon and gives those a head start of `minEvidence - 1` when they
reappear. Only verses that reached the screen (crediting one that merely
appeared would make the engine more talkative, which is the failure this design
exists to fight), a head start and not a free pass, cleared by `reset()`, and
bounded at 500 oldest-out against a median of 259 shown per sermon.

**A clear is now exempt from the display floor.** The 20s `MIN_DWELL_MS` added
on 2026-12-24 deferred EVERY change including an empty one, so on a theme shift
the panel held verses about the previous subject for up to twenty seconds into
the next one. The floor exists to stop a good suggestion vanishing before it
can be read, not to keep a stale one after it stopped being true.

**Reversed on 2026-12-30.** Clears now wait 30s and replacements 15s, because
operators need time to pick a verse before it goes. See `hfbContextualDwell.ts`.

**The memory did not cost volume, and the reason corrects a prediction.** It was
expected to raise it — a verse returning in one window instead of three — and
it did the opposite:

```
                    suggestions   per 1,000 words   distinct verses
  before memory        2,230           7.73             1,736
  with memory          2,185           7.57             1,708
```

The harness counts DISTINCT verses per sermon, so a verse re-surfacing was
already counted the first time and cannot add to the figure. The small decrease
is a returning verse taking one of the three slots sooner and crowding out a
novel one — the panel repeats itself rather than wandering, which is the better
behaviour.

**What this measurement cannot say.** The thing the memory was built for is
invisible to the corpus harness for exactly that reason: per-sermon dedup hides
re-surfacing entirely. The corpus confirms the change is free; only the tracker
tests show it behaves as intended, and only live use will show whether it helps.

### Left open deliberately

**A sustained theme rotates rather than accumulates.** `maxSuggestions` is 3,
evidence is capped at `minEvidence`, so all qualifying verses sit at the same
evidence and ordering falls to score — a fourth verse must OUTSCORE one of the
three to appear at all, and `topK: 8` means a relevant verse at rank 9 is
invisible however long he stays on the subject. Whether a long stretch on one
theme should build a longer list (a scrollable set beneath the three live rows,
say) is a product decision and was explicitly not taken. *Settled in this
discussion* argues for three on the live panel and that reasoning still holds.

## Saying which silence it is (2026-12-27)

**Removed on 2026-12-30.** The panel now shows nothing until it has verses, and
`thematic_progress` is gone. The rest of this section is history.

The panel looked identical whether the engine was working on something or
switched off, and with agreement needed before it may speak there is a stretch
where it is genuinely working and had nothing to say about that. It now
distinguishes three silences: it has nothing, it is getting somewhere, and it is
deliberately not listening because the speaker is reciting rather than teaching.

**It does NOT name the subject, and that half of the original idea cannot be
built honestly.** There is no theme in this engine — no taxonomy, no subject
detection; it retrieves verses and counts agreement between them, and the
hierarchy that would give real theme names is the deferred piece of the design.
The nearest nameable thing is the passage leading BEFORE the gate, which is
precisely what the gate exists to suppress: on real sermons that leader is
routinely a census line (Numbers 2:11) or a thanksgiving formula. A panel
announcing "finding scriptures about Numbers 2" would be worse than silence —
broken AND wrong — and would spend the credibility the quiet is buying. How
CLOSE the engine is can be said honestly; what it is close to cannot.

So `ThematicTracker.forming` returns a bare number and deliberately not the
candidate, and the panel draws it as segments towards the gate rather than a
percentage: the evidence is a small count and a percentage would imply a
precision it does not have.

`thematic_progress` is its own message type, not a field on
`thematic_suggestions`. That message drives the minimum dwell, and a progress
tick every stride would churn it. Sent on change only.

**One tension worth knowing.** Since agreement surfaces a confident subject on
the FIRST window, the "following the subject" state mostly appears on the
lone-verse path — the case where the engine is LEAST sure. There is a mild
irony in reassuring the operator most loudly when confidence is lowest. Judged
net positive, because "working on it" beats "apparently dead", but it is not
free of that tension.

## Picking this back up

### Answer these first

- [ ] **Does capture stay on for free and trial churches?** It is on for them
      today and they cannot reach what was recorded. Either the recorder
      follows the `sermons` feature gate, or those churches get access to their
      own transcripts. Leaving it as it is means holding sermons for churches
      that cannot see or delete them.
- [ ] **What is the retention window?** Nothing prunes today. A TTL is a few
      lines; choosing the number is the decision.
- [ ] **Is sermon archiving a product feature we want?** It effectively already
      is, for Standard churches, via the manuscripts flow. The question is
      whether that is the intended product or an accident of how capture was
      built for manuscripts.
- [ ] **Are there churches we could ask?** Three or four willing congregations
      across different preaching styles are worth more than a thousand silently
      captured ones.
- [ ] **Derived or authored taxonomy?**
- [ ] **Branch-level suggestions acceptable, or must it always name one verse?**
- [ ] **Licensing.** Embedding and indexing the non-public-domain translations
      may be a derivative-work question per publisher. KJV is safe; the other
      twelve need checking before any index is built from them.

### Then, roughly in this order

1. ~~**Make the existing capture corpus-ready**~~ — done 2026-12-18:
   attribution, 90-day retention, and transcripts freed from the manuscript
   gate. The backfill for existing rows is written and **not applied**.
2. **Measure quote mode** against the corpus. It is shipped and unmeasured, and
   the tooling is the same tooling the new engine needs.
3. ~~**Operator-typed topical search**~~ — **BUILT AND REVERTED** (2026-12-22).
   The doc argued for it as the safe first increment; in practice it put a
   search tier in front of a feature that was working, and the decision is that
   contextual suggestion should be a TOGGLED MODE reached by voice, exactly as
   quote mode is — not a second way to type. The embedding foundation it was
   built on stays (`verseEmbedding.model.ts`, `embedding.service.ts`,
   `verseSearch.service.ts`, `embed:kjv`, `search:verses`); the client tier and
   the `/bible/topical` route are gone.

   Worth keeping from the attempt: typing a topic into the reference box
   projected PROVERBS 1:4 for "love of god", because `/bible/search` is tuned
   for spoken commands and answers with its best guess. Any future typed
   surface has to reckon with that; a voice-toggled mode does not.
4. ~~**Fix what the first measurement found**~~ — PARTLY DONE 2026-12-23. The
   stride landed and cut suggestions 7x; the over-connectedness suppression was
   built, measured, and removed for making retrieval worse without touching the
   failure. See *The stride fix, and a suppression that did not work*.
5. ~~**The passive related panel**~~ — BUILT 2026-12-23, without the hierarchy:
   three ranked candidates, visually distinct from the verbatim pill, reached
   as a third voice-toggled sub-mode. Not yet driven by live speech.
6. ~~**Give the trigger a specificity signal.**~~ DONE 2026-12-24, though not
   the way this line predicted: the similarity PROFILE was tested and
   falsified (z 6.4-7.0 for every script alike). What worked was AGREEMENT
   between textually distinct verses of one chapter. See *The engine as it now
   stands*.
7. **Suppress contentless chapters.** Census and genealogy lists (Numbers 2)
   fake agreement through repetition, and word-overlap cannot separate them
   from parallel teaching verses — measured, the teaching verses are more
   similar. This is the live defect.
7. **Close `speech_final` as a single point of failure** (see the live-test
   section). It silently kills transcript committing, quote mode's final pass
   and sermon capture, not just this engine.
8. **Have somebody watch the panel through a real sermon.** 13 suggestions per
   1,000 words is a panel refreshing every ~35 seconds; whether that is useful
   or wallpaper is now a judgement call, not a measurement.
10. ~~**LLM rerank** over the closed candidate list.~~ BUILT 2026-12-29. See *The AI judge (2026-12-29)*.
11. **Manuscript priming**, if the sermons integration proves out.

### A note on feedback

Even a thumbs up/down on the pill would, over a few months, produce the only
ground truth that really matters — what an operator would actually have picked.
Worth building in from the first version rather than retrofitting.

## Beside quote mode, not instead of it (2026-12-29)

Contextual is no longer a third sub-mode. It is a `+ Context` switch inside Quote,
because preachers move between quoting and explaining all the time and exclusive
modes made the operator guess which was coming. The engines stay separate, with
separate messages and pills; only the switch changed. Context without quote is no
longer possible, which costs little: the quote pill is silent unless a verse is
being read.

## The AI judge (2026-12-29)

`thematicJudge.ts`. The tracker still decides WHEN to speak, unchanged; the
judge then decides WHICH verses and how related each is.

- It is offered the top 30 retrieved verses (the tracker still sees 10) and the
  last 150 words, names the theme, and picks up to three by NUMBER. A reference
  that was not retrieved cannot come back.
- Confidence is the model's judgement against a written rubric, shown beside the
  theme it was judged against. That is what changed since the percentage was
  refused: there was no theme then, so a number answered no question. It is
  still not a calibrated probability. Below 60 is not shown, and the judge may
  choose nothing, which is the intended answer to Numbers 2.
- Asked once per change in the tracker's set, not once per window.
- No answer (no key, timeout at 5s, refusal, bad JSON) falls back to the
  engine's own verses with NO number.
- `ThematicEngine` takes the judge as an option and only the live socket passes
  one, so `measure:thematic` never sends a stored sermon to a vendor.
- `THEMATIC_AI_PROVIDER` = `groq` | `openai` | `off` (default: whichever has a
  key, Groq first). `THEMATIC_AI_MODEL` overrides the model.

**First measurement, four invented scripts, gpt-oss-120b on Groq.** Not real
sermons, and the prompt was tightened after seeing an earlier partial run of
the same scripts, so read it as encouraging rather than proven.

- Forgiveness: 7 judgements, 6 with a clearly right verse on top (Matthew 6:14,
  18:21, 18:27; 90-95%). The seventh was weak: Colossians 4:6 at 78%.
- Numbers 2:11, which the tracker alone shows at 144 words, was replaced by
  Matthew 18:21 at 95%.
- Plain anxiety: 3 judgements, two shown (2 Corinthians 4:8, James 5:13), one
  declined (Matthew 24, which the tracker alone shows). Usable, but never
  Philippians 4:6 or Matthew 6:25. Worship stayed silent.
- ~0.4-1.1s per answer; the first in each run timed out or came close.
- gpt-oss-20b was close on forgiveness but put Psalms 56:11 (fear of men) at
  90% for worry. 120b is the default.
- ~2,000 tokens a call and about three calls a minute, so Groq's free tier
  (8,000 tokens a minute) carries ONE church at a time. Past that, verses show
  unscored.

**When the AI stops answering (2027-01-02).** One missed answer keeps the judged
verses. Two in a row (`AI_SILENT_AFTER`) and the engine shows its own verses,
unscored, or clears if it has none, until the AI answers again. Before this the
old verses stayed up however far the sermon moved. The key tested allowed 100
requests a day, which a simulated sermon spent in about 25 minutes.

It cannot fix silence: the tracker says nothing on the oblique anxiety script,
so the judge is never asked. Letting it speak there means changing the gate.

## Glossary

Terms used above, as they are meant here rather than in general.

| Term                 | Stands for                                    | What it means in this design                                                                                                                              |
| -------------------- | --------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| **IDF**              | Inverse Document Frequency                    | A weighting that makes rare phrases count for more than common ones. "And he said unto them" barely moves the score; "begotten son" moves it a lot. Inverse because the weight falls as frequency rises |
| **TF-IDF**           | Term Frequency × Inverse Document Frequency   | How often a term appears here, multiplied by how rare it is overall. The standard text-ranking method before embeddings                                   |
| **DF**               | Document Frequency                            | The raw count of how many verses contain a phrase. `MAX_DF = 200` discards a phrase found in more than 200 verses outright, rather than just down-weighting it |
| **n-gram / 4-gram**  | —                                             | A run of *n* consecutive words. The index uses overlapping 4-word windows: "for god so loved", then "god so loved the"                                     |
| **Shingle**          | —                                             | The same thing as an n-gram, named for overlapping roof tiles. `kjvQuoteIndex.ts` uses both words                                                         |
| **Diagonal**         | —                                             | `versePos - queryPos`. Hits sharing a diagonal arrived in the same order as the verse, which is what reading aloud looks like. Run length along one diagonal is the confidence signal |
| **DAG**              | Directed Acyclic Graph                        | Nodes with directed links and no loops back. Relevant because a verse has many parent themes, so the "family tree" is really a DAG — which is why descent does not terminate cleanly |
| **Embedding**        | —                                             | A block of text turned into a list of numbers, positioned so that similar meanings sit near each other. Lets paraphrase match where exact words do not     |
| **Vector search**    | —                                             | Finding the nearest embeddings to a query embedding. Atlas supports this natively                                                                          |
| **LLM**              | Large Language Model                          | GPT, Claude and similar. Here: a reranker over a closed candidate list, never a generator of references                                                   |
| **Rerank**           | —                                             | Reordering an already-retrieved list by quality. The safety property is that it can only choose from what retrieval found, so it cannot invent a reference |
| **TTL**              | Time To Live                                  | How long something stays valid. `PILL_TTL_MS = 45_000` — a suggestion fades after 45 seconds without reinforcement                                         |
| **FNV-1a**           | Fowler–Noll–Vo, variant 1a                    | A fast non-cryptographic hash. Turns each 4-word phrase into a 32-bit key so the index stores numbers, not words. Chosen for speed, not security           |
| **IndexedDB**        | —                                             | The browser's local database. Where the Live Console caches Bible text so it works without network                                                        |
| **KJV**              | King James Version                            | The bundled translation the quote index is built from, and the only one free churches get. Out of copyright, so safe to index and embed                   |
| **Nave's / Torrey's** | —                                            | Nave's Topical Bible and Torrey's New Topical Textbook: long-standing topical indexes of Scripture, both public domain. Proposed source of the theme hierarchy |

---

Source: [Contextual scripture suggestions](https://claude.ai/artifact/D2p4dxNZ7LaopRyEEnGd8T)
