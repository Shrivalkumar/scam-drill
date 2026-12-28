import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { WebSocketServer } from 'ws';
import { openLive, toLiveError } from '../server/live.js';

const KEY = 'secret/key+1';
const OPTIONS = {
  systemInstruction: 'be a caller', tools: [{ name: 'end_call' }], openingCue: 'begin',
  languageCode: 'hi-IN', voice: 'Charon', vocabulary: ['OTP'], apiKey: KEY, model: 'test-model',
};

// A local stand-in for the voice service.
async function fakeService(t, onConnection) {
  const wss = new WebSocketServer({ port: 0, host: '127.0.0.1' });
  await once(wss, 'listening');
  t.after(() => {
    for (const ws of wss.clients) ws.terminate();
    wss.close();
  });
  wss.on('connection', (ws, req) => {
    const received = [];
    ws.on('message', (raw) => {
      received.push(JSON.parse(raw));
      onConnection({ ws, req, received, reply: (message) => ws.send(JSON.stringify(message)) });
    });
  });
  return `ws://127.0.0.1:${wss.address().port}/live`;
}

test('sets up the session, speaks first, and maps every event', async (t) => {
  let seen;
  const url = await fakeService(t, (service) => {
    seen = service;
    if (service.received.length === 1) service.reply({ setupComplete: {} });
    if (service.received.length === 4) {
      service.reply({ serverContent: {
        inputTranscription: { text: 'haan' },
        modelTurn: { parts: [{ inlineData: { data: Buffer.from('pcm!').toString('base64') } }] },
        outputTranscription: { text: 'suniye' },
        turnComplete: true,
      } });
      service.reply({ serverContent: { interrupted: true } });
      service.reply({ toolCall: { functionCalls: [{ id: '1', name: 'end_call', args: { reason: 'complied' } }] } });
      service.ws.close(1000, 'bye');
    }
  });
  const live = openLive({ ...OPTIONS, url });
  const events = [];
  for (const name of ['audio', 'heard', 'said', 'interrupted', 'turnComplete', 'toolCall']) {
    live.on(name, (value) => events.push([name, Buffer.isBuffer(value) ? value.toString() : value]));
  }
  live.sendText('too early');
  await once(live, 'open');
  live.sendAudio(Buffer.from('mic1'));
  live.sendText('typed');
  const [closed] = await once(live, 'closed');

  assert.deepEqual(closed, { code: 1000, reason: 'bye' });
  assert.equal(new URL(seen.req.url, 'http://x').searchParams.get('key'), KEY);
  const [{ setup }, cue, audio, typed] = seen.received;
  assert.equal(setup.model, 'models/test-model');
  assert.deepEqual(setup.generationConfig.responseModalities, ['AUDIO']);
  assert.equal(setup.generationConfig.speechConfig.languageCode, 'hi-IN');
  assert.equal(setup.generationConfig.speechConfig.voiceConfig.prebuiltVoiceConfig.voiceName, 'Charon');
  assert.deepEqual(setup.tools, [{ functionDeclarations: [{ name: 'end_call' }] }]);
  assert.deepEqual(setup.inputAudioTranscription, { customVocabulary: ['OTP'] });
  assert.deepEqual(cue, { realtimeInput: { text: 'begin' } });
  assert.equal(Buffer.from(audio.realtimeInput.audio.data, 'base64').toString(), 'mic1');
  assert.equal(audio.realtimeInput.audio.mimeType, 'audio/pcm;rate=16000');
  assert.deepEqual(typed, { realtimeInput: { text: 'typed' } });
  assert.deepEqual(events, [
    ['heard', 'haan'], ['audio', 'pcm!'], ['said', 'suniye'], ['turnComplete', undefined],
    ['interrupted', undefined], ['toolCall', { name: 'end_call', args: { reason: 'complied' } }],
  ]);
});

test('a rejected key gives a clear error that does not contain the key', async (t) => {
  const url = await fakeService(t, ({ ws }) => ws.close(1007, `API key not valid: ${KEY}`));
  const [error] = await once(openLive({ ...OPTIONS, url }), 'error').catch((thrown) => [thrown]);
  assert.equal(error.code, 'no_key');
  assert.doesNotMatch(error.message + error.detail + error.stack, /secret/);
});

test('quota ending the call midway is rate_limited', async (t) => {
  const url = await fakeService(t, ({ ws, reply, received }) => {
    if (received.length === 1) reply({ setupComplete: {} });
    else ws.close(1011, 'You exceeded your current quota');
  });
  const live = openLive({ ...OPTIONS, url });
  await once(live, 'open');
  const error = await new Promise((resolve) => live.on('error', resolve));
  assert.equal(error.code, 'rate_limited');
});

test('handshake refusal, unreachable service and missing key', async (t) => {
  const http = createServer((_req, res) => res.end()).on('upgrade', (_req, socket) => {
    socket.end('HTTP/1.1 429 Too Many Requests\r\nConnection: close\r\n\r\n');
  });
  http.listen(0, '127.0.0.1');
  await once(http, 'listening');
  const url = `ws://127.0.0.1:${http.address().port}/`;
  const errorFrom = (live) => new Promise((resolve) => live.on('error', resolve));
  assert.equal((await errorFrom(openLive({ ...OPTIONS, url }))).code, 'rate_limited');
  http.close();
  await once(http, 'close');
  assert.equal((await errorFrom(openLive({ ...OPTIONS, url }))).code, 'upstream');
  assert.equal((await errorFrom(openLive({ ...OPTIONS, url, apiKey: '' }))).code, 'no_key');
});

test('closing before the connection opens stays silent', async (t) => {
  const url = await fakeService(t, () => {});
  const live = openLive({ ...OPTIONS, url });
  const events = [];
  live.on('error', (error) => events.push(error));
  live.on('closed', (info) => events.push(info));
  live.close();
  live.close();
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.deepEqual(events, []);
});

test('error mapping', () => {
  assert.equal(toLiveError(1011, 'RESOURCE_EXHAUSTED').code, 'rate_limited');
  assert.equal(toLiveError(403).code, 'no_key');
  assert.match(toLiveError(1008, 'blocked for safety').message, /another scenario/);
  assert.equal(toLiveError(1006).code, 'upstream');
});

test('moves to the next model when one is out of quota, and reports an error after the last', async (t) => {
  const asked = [];
  let working = 'model-b';
  const url = await fakeService(t, (service) => {
    if (service.received.length > 1) return;
    const model = service.received[0].setup.model.replace('models/', '');
    asked.push(model);
    if (model === working) service.reply({ setupComplete: {} });
    else service.ws.close(1011, 'You exceeded your current quota');
  });
  const live = openLive({ ...OPTIONS, url, model: 'model-a, model-b' });
  await once(live, 'open');
  live.close();
  assert.deepEqual(asked, ['model-a', 'model-b']);

  working = 'none';
  const unlucky = openLive({ ...OPTIONS, url, model: 'model-a,model-b' });
  const [error] = await once(unlucky, 'error');
  assert.equal(error.code, 'rate_limited');
  assert.equal(asked.length, 4);
});
