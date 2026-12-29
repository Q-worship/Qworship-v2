import {
  billingReasonForStatus,
  billingReasonForError,
  vendorAlertWindow,
  VENDOR_ALERT_COOLDOWN_MS,
} from '../src/modules/notifications/vendor-alert.service.js';

/**
 * How a third-party failure is classified, and how often it may be reported.
 *
 * No database: these are the two pure decisions, and both have a bad failure
 * mode. Classifying too widely trains an admin to ignore the alerts; too
 * narrowly and an unpaid vendor takes hands-free Bible down in silence, which
 * is what actually happened.
 */

let pass = 0, fail = 0;
const check = (l: string, ok: boolean, d = '') => {
  ok ? (pass++, console.log(`  PASS  ${l}`)) : (fail++, console.log(`  FAIL  ${l}${d ? ' :: ' + d : ''}`));
};

console.log('');

// ── What counts as a billing failure ────────────────────────────────────────
check(
  '402 is payment required — the Deepgram case',
  billingReasonForStatus(402) === 'payment_required',
  String(billingReasonForStatus(402)),
);
check('401 is a credentials problem', billingReasonForStatus(401) === 'unauthorized');

// 429 is the one that must NOT be classified by status. Ordinary rate
// limiting shares it with "no credits remaining", and alerting on every 429
// is how these notices become noise an admin learns to skip.
check('429 alone is NOT a billing failure', billingReasonForStatus(429) === null);
check('nor is a rate limit whose upgrade link says "billing"', billingReasonForError({
  status: 429,
  message: '429 Rate limit reached on tokens per minute. Please try again in 3s. Need more tokens? Upgrade to Dev Tier today at https://console.groq.com/settings/billing',
}) === null);
check('but a 429 for no credits is', billingReasonForError({
  status: 429, message: '429 You have no credits remaining. Add credits at https://platform.openai.com/billing/.',
}) === 'no_credits');
check('500 is not a billing failure', billingReasonForStatus(500) === null);
check('404 is not a billing failure', billingReasonForStatus(404) === null);
check('200 is not a billing failure', billingReasonForStatus(200) === null);
check('a missing status is not a billing failure', billingReasonForStatus(0) === null);

// ── The cooldown window ─────────────────────────────────────────────────────
// The claim is what stops one outage becoming hundreds of notices: the socket
// retries eight times, every church hits the wall at once, and several app
// instances are watching.
const now = new Date('2026-12-22T09:00:00.000Z');
check(
  'two failures a second apart fall in one window',
  vendorAlertWindow(now) === vendorAlertWindow(new Date(now.getTime() + 1000)),
);
check(
  'the eight reconnect attempts fall in one window',
  // 500ms + 1s + 2s + 4s + 8s + 16s + 30s + 30s is about 90 seconds.
  vendorAlertWindow(now) === vendorAlertWindow(new Date(now.getTime() + 95_000)),
);
check(
  'an hour later is still the same window',
  vendorAlertWindow(now) === vendorAlertWindow(new Date(now.getTime() + 60 * 60_000)),
);
check(
  'past the cooldown it is a new window, so a continuing outage is raised again',
  vendorAlertWindow(now) !== vendorAlertWindow(new Date(now.getTime() + VENDOR_ALERT_COOLDOWN_MS + 1000)),
);
check(
  'the cooldown is six hours — at worst four alerts a day per vendor',
  VENDOR_ALERT_COOLDOWN_MS === 6 * 60 * 60 * 1000,
  String(VENDOR_ALERT_COOLDOWN_MS),
);
check(
  'windows are stable, not derived from when they are asked',
  vendorAlertWindow(now) === vendorAlertWindow(now),
);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
