# Contextual scripture suggestions

2026-12-14 · Adams Kabir

A design discussion about expanding Live Console quote mode from verbatim quote
detection to contextual, thematic scripture suggestion. Nothing is built; this
records the thinking so it can be picked up.

## Where this stands

The engine is still at the design stage. The capture it depends on is built.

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

**Next:** run it, then judge a sample.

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
- **Labels, not a score, and elapsed time rather than a percentage.** With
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
4. **The passive related panel** — hierarchy plus embeddings, rate-limited,
   visually distinct from the verbatim pill.
5. **LLM rerank** over the closed candidate list.
6. **Manuscript priming**, if the sermons integration proves out.

### A note on feedback

Even a thumbs up/down on the pill would, over a few months, produce the only
ground truth that really matters — what an operator would actually have picked.
Worth building in from the first version rather than retrofitting.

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
