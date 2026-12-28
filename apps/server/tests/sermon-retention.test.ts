import {
  retentionVerdictFor,
  type RetainableSermon,
} from '../src/modules/sermons/retention.service.js';
import { RETENTION_DAYS, retentionFrom } from '../src/modules/sermons/sermon.model.js';

/**
 * The sermon retention rule, exercised without a database or a server.
 *
 * `retentionVerdictFor` is pure precisely so this can be. The rule decides
 * between deleting a pastor's approved work and keeping a permanent record of
 * what they said in a service, which is worth asserting on directly rather
 * than inferring from a sweep that needs a database to run.
 */

const DAY = 24 * 60 * 60 * 1000;
const now = new Date('2026-12-20T10:00:00.000Z');
const ago = (days: number) => new Date(now.getTime() - days * DAY);
const ahead = (days: number) => new Date(now.getTime() + days * DAY);

const sermon = (fields: Partial<RetainableSermon> = {}): RetainableSermon => ({ ...fields });

let pass = 0, fail = 0;
const check = (l: string, ok: boolean, d = '') => {
  ok ? (pass++, console.log(`  PASS  ${l}`)) : (fail++, console.log(`  FAIL  ${l}${d ? ' :: ' + d : ''}`));
};

console.log('');

// ── The case that must never regress ────────────────────────────────────────
// A missing date read as "due now" would delete every sermon written before
// retention existed on the first tick. 572 of them in production.
check(
  'a sermon with no retainUntil is never due',
  retentionVerdictFor(sermon(), now) === 'keep',
  retentionVerdictFor(sermon(), now),
);
check(
  'a null retainUntil is also never due',
  retentionVerdictFor(sermon({ retainUntil: null }), now) === 'keep',
);
check(
  'an approved sermon with no retainUntil is still not due',
  retentionVerdictFor(sermon({ retainUntil: null, approvedAt: ago(200) }), now) === 'keep',
);

// ── Due or not ──────────────────────────────────────────────────────────────
check(
  'a sermon not yet due is kept',
  retentionVerdictFor(sermon({ retainUntil: ahead(1) }), now) === 'keep',
);
check(
  'a sermon due in a second is kept',
  retentionVerdictFor(sermon({ retainUntil: new Date(now.getTime() + 1000) }), now) === 'keep',
);
check(
  'a sermon due exactly now is acted on',
  retentionVerdictFor(sermon({ retainUntil: new Date(now) }), now) === 'delete',
  retentionVerdictFor(sermon({ retainUntil: new Date(now) }), now),
);
check(
  'an overdue sermon with no manuscript is deleted',
  retentionVerdictFor(sermon({ retainUntil: ago(5) }), now) === 'delete',
);

// ── The whole point: approved work survives, speech does not ────────────────
check(
  'an overdue sermon with an APPROVED manuscript is redacted, not deleted',
  retentionVerdictFor(sermon({ retainUntil: ago(5), approvedAt: ago(60) }), now) === 'redact',
  retentionVerdictFor(sermon({ retainUntil: ago(5), approvedAt: ago(60) }), now),
);
// Generated but never approved is not a pastor's work product; the manuscript
// can be made again from nothing but is not worth keeping the speech for.
check(
  'an unapproved manuscript does not save a sermon from deletion',
  retentionVerdictFor(sermon({ retainUntil: ago(5), approvedAt: null }), now) === 'delete',
);

// ── Redaction happens once ──────────────────────────────────────────────────
// The sweep unsets retainUntil when it redacts, but a row that still carries
// one must not be stripped again on the next tick either.
check(
  'an already-redacted sermon is left alone',
  retentionVerdictFor(
    sermon({ retainUntil: ago(5), approvedAt: ago(60), redactedAt: ago(1) }),
    now,
  ) === 'keep',
);
check(
  'redaction wins over deletion for an approved sermon, whatever the age',
  retentionVerdictFor(sermon({ retainUntil: ago(400), approvedAt: ago(400) }), now) === 'redact',
);

// ── The stamp the sweep reads ───────────────────────────────────────────────
const ended = new Date('2026-10-16T09:00:00.000Z');
const stamped = retentionFrom(ended);
check(
  `retentionFrom is exactly ${RETENTION_DAYS} days after the sermon ended`,
  stamped.getTime() - ended.getTime() === RETENTION_DAYS * DAY,
  `${stamped.toISOString()}`,
);
check(
  'a sermon stamped from October is not yet due in December',
  retentionVerdictFor(sermon({ retainUntil: stamped }), now) === 'keep',
  `${stamped.toISOString().slice(0, 10)} vs ${now.toISOString().slice(0, 10)}`,
);
check(
  'the same sermon IS due once its ninety days pass',
  retentionVerdictFor(sermon({ retainUntil: stamped }), new Date(stamped.getTime() + 1000)) === 'delete',
);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
