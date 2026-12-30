import { STABLE_AFTER_MS, nextRetryDelay, retriesUsed } from '../../client/src/lib/voiceReconnect.js';

/** The browser's quiet retries. Client code, tested from here: the client has no test runner. */

let pass = 0, fail = 0;
const check = (l: string, ok: boolean) => {
  ok ? (pass++, console.log(`  PASS  ${l}`)) : (fail++, console.log(`  FAIL  ${l}`));
};

const delays: number[] = [];
for (let used = 0, d; (d = nextRetryDelay(1006, used)) !== null && used < 50; used++) delays.push(d);
check('three tries, then it stops', delays.length === 3);
check('each waits longer than the last', delays.every((d, i) => i === 0 || d > delays[i - 1]));
check('within about ten seconds', delays.reduce((a, b) => a + b, 0) <= 10_000);
for (const code of [4401, 4402, 4403, 4408]) check(`a refusal (${code}) is not retried`, nextRetryDelay(code, 0) === null);
check('a server restarting (1012) is', nextRetryDelay(1012, 0) !== null);
check('a brief connection does not earn new tries', retriesUsed(2, 5000) === 2);
check('one that never opened does not either', retriesUsed(2, 0) === 2);
check('a long one does', retriesUsed(3, STABLE_AFTER_MS) === 0);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
