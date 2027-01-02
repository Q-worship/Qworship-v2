import http from 'http';
import type { AddressInfo } from 'net';
import type { Duplex } from 'stream';
import { WebSocketServer, type WebSocket } from 'ws';

process.env.DEEPGRAM_API_KEY = 'test-key';
const { DeepgramTranscriptionService } = await import('../src/modules/bible/deepgram.service.js');

/**
 * The Deepgram connection, against a local server that misbehaves on purpose.
 *
 * No database, no Deepgram, no email. The first case is the crash of
 * 2026-12-30: a slow connection opened after its replacement had started, and
 * the exception took down the whole server.
 */

let pass = 0, fail = 0;
const check = (l: string, ok: boolean, d: unknown = '') => {
  ok ? (pass++, console.info(`  PASS  ${l}`)) : (fail++, console.info(`  FAIL  ${l} :: ${JSON.stringify(d)}`));
};
const quiet = () => {};
console.log = quiet;
console.error = quiet;
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (done: () => boolean, ms = 5000) => {
  for (const end = Date.now() + ms; !done() && Date.now() < end; ) await wait(5);
  return done();
};

type Attempt = { n: number; socket: Duplex; accept: () => void };

/** A fake Deepgram: `onAttempt` decides the fate of each connection. */
async function scenario(onAttempt: (a: Attempt) => void, options = {}) {
  const wss = new WebSocketServer({ noServer: true });
  const server = http.createServer();
  const state = { attempts: 0, open: [] as WebSocket[], received: 0, errors: [] as string[], reported: 0, events: [] as string[] };
  server.on('upgrade', (req, socket, head) => {
    socket.on('error', quiet);
    onAttempt({
      n: ++state.attempts,
      socket,
      accept: () => {
        if (socket.destroyed) return;
        wss.handleUpgrade(req, socket, head, (ws) => {
          state.open.push(ws);
          ws.on('message', (_d, isBinary) => { if (isBinary) state.received++; });
        });
      },
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const service = new DeepgramTranscriptionService({
    url: `ws://127.0.0.1:${(server.address() as AddressInfo).port}/`,
    handshakeTimeoutMs: 100,
    reconnectBaseMs: 5,
    reportFailure: async () => { state.reported++; return 0; },
    ...options,
  });
  service.on('error', (e: Error) => state.errors.push(e.message));
  for (const name of ['connecting', 'connected', 'disconnected']) service.on(name, () => state.events.push(name));
  // The microphone never pauses for a bad connection.
  const mic = setInterval(() => service.sendAudio(Buffer.alloc(640)), 2);
  const end = () => { clearInterval(mic); service.stop(); state.open.forEach((ws) => ws.terminate()); server.close(); };
  return { service, state, end };
}

console.info('\nA connection slower than its timeout');
{
  // The first answers after it was given up on, while the second is still opening.
  const { service, state, end } = await scenario(({ n, accept }) => { setTimeout(accept, n === 1 ? 130 : 60); });
  service.connect();
  check('the retry connects and audio reaches it', await until(() => state.received > 0), state);
  await wait(100);
  check('the slow one is closed, not left open beside it', state.open.length === 1 && state.attempts === 2, state.attempts);
  check('the operator is not told it failed', state.errors.length === 0, state.errors);
  end();
}

console.info('\nA network that is down');
{
  const { service, state, end } = await scenario(({ socket }) => { socket.destroy(); });
  service.connect();
  await until(() => state.errors.length > 0);
  await wait(100);
  check('one attempt and eight retries, however much audio arrives', state.attempts === 9, state.attempts);
  check('then the operator is told once', state.errors.length === 1 && state.errors[0].includes('internet'), state.errors);
  service.connect();
  check('and pressing Start tries again', await until(() => state.attempts > 9));
  end();
}

console.info('\nRetries wait their turn');
{
  const { service, state, end } = await scenario(({ socket }) => { socket.destroy(); }, { reconnectBaseMs: 400 });
  service.connect();
  await until(() => state.attempts === 1);
  await wait(150);
  check('audio does not jump the wait', state.attempts === 1, state.attempts);
  check('and the panel says it is reconnecting', state.events.at(-1) === 'connecting', state.events);
  end();
  await wait(400);
  check('stopping cancels the retry', state.attempts === 1, state.attempts);
}

console.info('\nA service that accepts, then hangs up');
{
  const { service, state, end } = await scenario(({ accept, socket }) => { accept(); setTimeout(() => socket.destroy(), 5); });
  service.connect();
  await until(() => state.errors.length > 0);
  check('still runs out of attempts', state.attempts === 9, state.attempts);
  end();
}

for (const [status, word] of [[402, 'payment'], [401, 'credentials']] as const) {
  console.info(`\nAn account refused with ${status}`);
  const { service, state, end } = await scenario(({ socket }) => {
    socket.end(`HTTP/1.1 ${status} Refused\r\nContent-Length: 0\r\nConnection: close\r\n\r\n`);
  });
  service.connect();
  await until(() => state.errors.length > 0);
  await wait(100);
  check('is not retried', state.attempts === 1, state.attempts);
  check('says why, once', state.errors.length === 1 && state.errors[0].includes(word), state.errors);
  check('and an administrator is alerted', state.reported === 1, state.reported);
  end();
}

console.info('\nA connection lost mid-service');
{
  const { service, state, end } = await scenario(({ accept }) => accept());
  service.connect();
  await until(() => state.received > 0);
  state.open[0].terminate();
  const before = state.received;
  check('comes back by itself', await until(() => state.open.length === 2 && state.received > before + 5), state);
  check('without stopping the microphone', state.errors.length === 0, state.errors);
  service.stop();
  check('and speech after a silence reconnects', await until(() => state.open.length === 3), state.open.length);
  end();
}

console.info('\nEnding the live line');
{
  const { service, state, end } = await scenario(({ accept }) => accept());
  const lines: string[] = [], utterances: string[] = [];
  let live = '', said = 0;
  service.on('final', (text: string) => { lines.push(text); live = ''; });
  service.on('partial_raw', (_r: string, _c: number, text: string) => { live = text; });
  service.on('utterance_final', (text: string) => utterances.push(text));
  service.connect();
  await until(() => state.open.length === 1);
  // The fake accepts before the service has heard it; wait for both.
  await until(() => state.received > 0);

  const hear = async (transcript: string, { settled = true, pause = false } = {}) => {
    state.open[0].send(JSON.stringify({ type: 'Results', is_final: settled, speech_final: pause, channel: { alternatives: [{ transcript, confidence: 0.9 }] } }));
    await wait(15);
  };
  const words = (n: number) => Array.from({ length: n }, () => `w${++said}x`).join(' ');
  const fresh = () => { service.resetTranscriptContext(); lines.length = 0; utterances.length = 0; live = ''; said = 0; };

  await hear(words(12), { pause: true });
  check('a pause ends it', lines.length === 1 && utterances.length === 1, lines);

  fresh();
  await hear(words(12));
  await hear('', { pause: true });
  check('so does a pause reported without words', lines.length === 1 && lines[0].split(' ').length === 12 && utterances.length === 1, lines);
  await hear('', { pause: true });
  check('and a second report adds nothing', lines.length === 1, lines);
  await hear('next words', { settled: false });
  check('the next line starts clean', live === 'next words', live);

  fresh();
  for (let i = 0; i < 20; i++) await hear(words(12));
  check('240 words without a pause become lines of about 30', lines.length === 6 && lines.every((l) => l.split(' ').length === 36), lines.map((l) => l.split(' ').length));
  check('with every word once, in order', [...lines, live].join(' ') === Array.from({ length: 240 }, (_, i) => `w${i + 1}x`).join(' '));
  check('and sermon capture still waits for the pause', utterances.length === 0, utterances);
  await hear('', { pause: true });
  check('then gets it whole', utterances.length === 1 && utterances[0].split(' ').length === 240, utterances.length);

  fresh();
  await hear(words(28));
  await hear('turn to John chapter 3');
  check('a half-spoken reference holds the line', lines.length === 0, lines);
  await hear('verse 16');
  await hear(words(9));
  check('so both halves are on one line', lines.length === 1 && lines[0].includes('John chapter 3 verse 16'), lines);

  fresh();
  for (let i = 0; i < 6; i++) await hear('and turn to John chapter 3 verse 16 again');
  check('but not for ever', lines.length === 1, lines.length);
  end();
}

console.info(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
