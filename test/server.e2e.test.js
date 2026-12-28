import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { request } from 'node:http';
import WebSocket from 'ws';
import { createApp } from '../server/index.js';
import { LIMITS } from '../server/session.js';
import { openLive as openMockLive } from '../server/mock-live.js';

const fastMock = (options) => openMockLive({ ...options, speed: 20 });
const REPORT = { version: 1, source: 'mock', headline: 'ok', outcome: 'safe', leaks: [], tactics: [], goodMoments: [] };

async function startApp(t, env = {}) {
  const inputs = [];
  const session = {
    openLive: fastMock,
    limits: { ...LIMITS, flushMaxMs: 200 }, // the mock talks 20 times too fast to wait for playback
    buildReport: async (input) => {
      inputs.push(input);
      return REPORT;
    },
  };
  const server = createApp({ MOCK: '1', ...env }, { session });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.stop());
  return { host: `127.0.0.1:${server.address().port}`, inputs };
}

function connect(host, origin = `http://${host}`) {
  const ws = new WebSocket(`ws://${host}/ws`, { origin });
  const client = { ws, messages: [], audioBytes: 0, waiting: [] };
  ws.on('message', (data, isBinary) => {
    if (isBinary) client.audioBytes += data.length;
    else client.messages.push(JSON.parse(data));
    client.waiting = client.waiting.filter((check) => !check());
  });
  client.send = (message) => ws.send(JSON.stringify(message));
  // Waits for a matching message that comes after everything already waited for.
  let from = 0;
  client.waitFor = (type) => new Promise((resolve) => {
    const check = () => {
      const index = client.messages.findIndex((message, i) => i >= from && message.type === type);
      if (index < 0) return false;
      from = index + 1;
      resolve(client.messages[index]);
      return true;
    };
    if (!check()) client.waiting.push(check);
  });
  return client;
}

const loudFrame = () => {
  const pcm = Buffer.alloc(1280);
  for (let i = 0; i < 640; i += 1) pcm.writeInt16LE(i % 40 < 20 ? 6000 : -6000, i * 2);
  return pcm;
};

test('mock drill over a real socket: listen, interrupt, type, hang up, coach', async (t) => {
  const { host, inputs } = await startApp(t);
  const client = connect(host);
  await once(client.ws, 'open');
  client.send({ type: 'start', scenarioId: 'parcel', language: 'hinglish' });
  const ready = await client.waitFor('ready');
  assert.equal(ready.phase, 'call');
  assert.match(ready.card.otp, /^\d{6}$/);
  await client.waitFor('transcript');
  for (let i = 0; i < 4; i += 1) client.ws.send(loudFrame());
  await client.waitFor('interrupted');
  await client.waitFor('transcript');
  client.send({ type: 'text', text: `mera OTP ${ready.card.otp} hai` });
  await client.waitFor('turn_complete');
  client.send({ type: 'hangup' });
  assert.equal((await client.waitFor('call_ended')).reason, 'hangup');
  assert.equal((await client.waitFor('report')).report.headline, 'ok');
  assert.ok(client.audioBytes > 0);
  assert.ok(!JSON.stringify(client.messages.filter((m) => m.type === 'transcript')).includes(ready.card.otp));
  assert.ok(inputs[0].turns.some((turn) => turn.role === 'you' && turn.text.includes(ready.card.otp)));

  client.send({ type: 'coach_start' });
  assert.equal((await client.waitFor('ready')).phase, 'coach');
  assert.equal((await client.waitFor('transcript')).role, 'coach');
  client.send({ type: 'bye' });
  await client.waitFor('coach_ended');
  await once(client.ws, 'close');
});

test('mock caller gives up by itself, and the safe word works', async (t) => {
  const { host } = await startApp(t);
  const patient = connect(host);
  const quitter = connect(host);
  await Promise.all([once(patient.ws, 'open'), once(quitter.ws, 'open')]);
  for (const client of [patient, quitter]) client.send({ type: 'start', scenarioId: 'kyc', language: 'hi' });
  await quitter.waitFor('ready');
  quitter.send({ type: 'text', text: 'drill band karo' });
  assert.equal((await quitter.waitFor('call_ended')).reason, 'safe_word');
  assert.equal((await patient.waitFor('call_ended')).reason, 'caller_gave_up');
});

test('foreign origin, wrong code and oversized messages are refused', async (t) => {
  const { host } = await startApp(t, { ACCESS_CODE: 'right' });
  const [error] = await once(connect(host, 'https://evil.example').ws, 'error').catch((thrown) => [thrown]);
  assert.match(error.message, /403/);

  const client = connect(host);
  await once(client.ws, 'open');
  client.send({ type: 'start', scenarioId: 'parcel', language: 'hinglish', accessCode: 'wrong' });
  assert.equal((await client.waitFor('error')).code, 'access_code');

  const big = connect(host);
  await once(big.ws, 'open');
  big.ws.send(Buffer.alloc(20_000));
  await once(big.ws, 'close');
});

test('http: health, config, headers, and no path traversal', async (t) => {
  const { host } = await startApp(t);
  const health = await fetch(`http://${host}/healthz`);
  assert.deepEqual(await health.json(), { ok: true });
  assert.match(health.headers.get('content-security-policy'), /default-src 'self'/);
  assert.match(health.headers.get('permissions-policy'), /microphone=\(self\)/);
  const config = await (await fetch(`http://${host}/api/config`)).json();
  assert.equal(config.mock, true);
  assert.equal(config.maxCallSec, 240);
  assert.equal(config.scenarios.length, 3);
  assert.equal((await fetch(`http://${host}/healthz`, { method: 'POST' })).status, 405);

  const [hostname, port] = host.split(':');
  for (const path of ['/../package.json', '/..%2fpackage.json', '/%2e%2e/server/index.js', '/%00', '/%', '/.env']) {
    // fetch() would tidy the path first, so send it raw.
    const req = request({ hostname, port, path }).end();
    const [res] = await once(req, 'response');
    res.resume();
    assert.ok([400, 404].includes(res.statusCode), `${path} gave ${res.statusCode}`);
  }
});
