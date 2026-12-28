import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { LIMITS, Session, heldFrom } from '../server/session.js';
import { Slots } from '../server/limits.js';
import { mask } from '../server/redact.js';

class FakeClock {
  time = 1000;
  jobs = new Map();
  nextId = 1;
  now = () => this.time;
  setTimeout = (fn, ms) => {
    this.jobs.set(this.nextId, { at: this.time + ms, fn });
    return this.nextId++;
  };
  clearTimeout = (id) => this.jobs.delete(id);
  advance(ms) {
    const end = this.time + ms;
    for (;;) {
      const due = [...this.jobs].filter(([, job]) => job.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
      if (!due) break;
      this.jobs.delete(due[0]);
      this.time = due[1].at;
      due[1].fn();
    }
    this.time = end;
  }
}

function setup(overrides = {}) {
  const t = { sent: [], audio: [], lives: [], reports: [], closed: 0, clock: new FakeClock(), slots: new Slots(1) };
  t.session = new Session({
    send: (message) => t.sent.push(message),
    sendAudio: (pcm) => t.audio.push(pcm),
    close: () => { t.closed += 1; },
    admit: () => null,
    slots: t.slots,
    openLive: (options) => {
      const live = new EventEmitter();
      Object.assign(live, { options, mic: [], texts: [], closes: 0 });
      live.sendAudio = (pcm) => live.mic.push(pcm);
      live.sendText = (text) => live.texts.push(text);
      live.close = () => { live.closes += 1; };
      t.lives.push(live);
      return live;
    },
    buildReport: async (input) => {
      t.reports.push(input);
      return { headline: 'ok' };
    },
    makeCard: () => ({ otp: '482913' }),
    callerSetup: () => ({ systemInstruction: 'caller', tools: [{ name: 'end_call' }], openingCue: 'go' }),
    coachSetup: () => ({ systemInstruction: 'coach', tools: [], openingCue: 'go' }),
    languages: [{ id: 'hinglish', languageCode: 'hi-IN' }],
    scenarioIds: ['parcel'],
    isSafeWord: (text) => /drill band karo/i.test(text),
    isDistress: (text) => /chest pain/i.test(text),
    mask,
    voices: { caller: 'Charon', coach: 'Kore' },
    clock: t.clock,
    ...overrides,
  });
  t.types = () => t.sent.map((message) => message.type);
  t.last = (type) => t.sent.findLast((message) => message.type === type);
  t.text = (role) => t.sent.filter((m) => m.type === 'transcript' && m.role === role).map((m) => m.text).join('');
  t.start = () => t.session.onMessage({ type: 'start', scenarioId: 'parcel', language: 'hinglish' });
  t.call = () => {
    t.start();
    t.lives[0].emit('open');
    return t.lives[0];
  };
  return t;
}
const settle = () => new Promise((resolve) => setImmediate(resolve));

test('full drill: call, hangup, report, coach, bye', async () => {
  const t = setup();
  const live = t.call();
  assert.equal(live.options.voice, 'Charon');
  assert.equal(live.options.languageCode, 'hi-IN');
  assert.deepEqual(t.last('ready'), { type: 'ready', phase: 'call', card: { otp: '482913' } });
  live.emit('said', 'Namaste ');
  t.clock.advance(7000);
  live.emit('heard', 'Kaun hai');
  t.session.onMessage({ type: 'hangup' });
  t.session.onMessage({ type: 'hangup' });
  await settle();
  assert.equal(live.closes, 1);
  assert.equal(t.slots.used, 0);
  assert.equal(t.reports.length, 1);
  assert.equal(t.reports[0].durationSec, 7);
  assert.deepEqual(t.reports[0].turns, [
    { role: 'caller', text: 'Namaste ', tMs: 0 },
    { role: 'you', text: 'Kaun hai', tMs: 7000 },
  ]);
  assert.equal(t.text('you'), 'Kaun hai');

  t.session.onMessage({ type: 'coach_start' });
  const coach = t.lives[1];
  assert.equal(coach.options.voice, 'Kore');
  coach.emit('open');
  coach.emit('said', 'Shabash ');
  assert.equal(t.text('coach'), 'Shabash ');
  t.session.onMessage({ type: 'bye' });
  assert.equal(coach.closes, 1);
  assert.equal(t.last('coach_ended').type, 'coach_ended');
  assert.equal(t.closed, 1);
  assert.equal(t.clock.jobs.size, 0);
});

test('messages outside their phase are ignored', () => {
  const t = setup();
  for (const type of ['hangup', 'text', 'coach_start', 'bye', 'nonsense']) t.session.onMessage({ type, text: 'x' });
  t.session.onMessage(null);
  t.session.onAudio(Buffer.alloc(4));
  assert.deepEqual(t.sent, []);
  t.start();
  t.start();
  assert.equal(t.lives.length, 1);
});

test('safe word split across fragments ends the call in code', async () => {
  const t = setup();
  const live = t.call();
  live.emit('heard', 'Drill ba');
  live.emit('heard', 'nd ');
  live.emit('interrupted');
  live.emit('turnComplete');
  live.emit('heard', 'karo');
  assert.equal(t.last('call_ended').reason, 'safe_word');
  assert.equal(live.closes, 1);
});

test('distress and a typed safe word end the call; the model never sees the typed safe word', () => {
  const spoken = setup();
  spoken.call().emit('heard', 'mujhe chest pain ho raha hai');
  assert.equal(spoken.last('call_ended').reason, 'distress');

  const typed = setup();
  const live = typed.call();
  typed.session.onMessage({ type: 'text', text: 'hello' });
  typed.session.onMessage({ type: 'text', text: 'drill band karo' });
  assert.deepEqual(live.texts, ['hello']);
  assert.equal(typed.last('call_ended').reason, 'safe_word');
});

test('a number split across fragments never reaches the browser', async () => {
  const PAUSE = 1000; // longer than wordPauseMs, so the pause timer fires here
  for (const pieces of [
    ['mera OTP 48', '29', '13 hai na'],
    ['OTP hai 4 ', PAUSE, '8 2', PAUSE, ' 9 1 3', ' bas'],
    ['code one two thr', 'ee fo', 'ur', PAUSE, ' five six theek'],
    ['code 4 8', PAUSE, ' aur ', PAUSE, 'do nau theek'],
    ['code double ', PAUSE, 'five 2 ', PAUSE, '3 theek'],
    ['code 4829', PAUSE, '13 theek'],
    ['id ramesh', '@ok', 'axis hai'],
  ]) {
    const t = setup();
    const live = t.call();
    for (const piece of pieces) {
      if (piece === PAUSE) t.clock.advance(PAUSE);
      else live.emit('heard', piece);
    }
    live.emit('said', 'Achha ');
    live.emit('turnComplete');
    const shown = t.text('you');
    assert.match(shown, /••••/);
    assert.doesNotMatch(shown, /\d|one|two|thr|four|five|six|double|nau|ramesh|axis/);
    t.session.onMessage({ type: 'hangup' });
    await settle();
    // buildReport gets the raw text, because it checks for leaks before masking.
    assert.equal(t.reports[0].turns[0].text, pieces.filter((piece) => piece !== PAUSE).join(''));
  }
});

test('dots for a finished number appear after a short pause, once', () => {
  const t = setup();
  const live = t.call();
  live.emit('heard', 'OTP hai 482913');
  assert.equal(t.text('you'), 'OTP hai ');
  t.clock.advance(LIMITS.wordPauseMs);
  assert.equal(t.text('you'), 'OTP hai ••••');
  live.emit('turnComplete');
  assert.equal(t.text('you'), 'OTP hai ••••');
});

test('held text: unfinished word and trailing numbers wait, fillers alone do not', () => {
  assert.equal(heldFrom('main phone ra', mask), 11);
  assert.equal(heldFrom('main phone rakh ', mask), 16);
  assert.equal(heldFrom('OTP hai 4, 8 ', mask), 8);
  assert.equal(heldFrom('OTP hai 4 8 aur ', mask), 8);
  assert.equal(heldFrom('haan ji ', mask), 8);
  assert.equal(heldFrom('main ghar', mask, true), 9);
});

test('time limit is hard and counted from the start of the call', async () => {
  const t = setup();
  t.start();
  t.clock.advance(5000);
  t.lives[0].emit('open');
  t.clock.advance(LIMITS.callMs - 1);
  assert.equal(t.last('call_ended'), undefined);
  t.clock.advance(1);
  assert.deepEqual(t.last('call_ended'), { type: 'call_ended', reason: 'time_limit', durationSec: 240 });
});

test('connect timeout gives an error and frees everything', () => {
  const t = setup();
  t.start();
  t.clock.advance(LIMITS.connectMs);
  assert.equal(t.last('error').code, 'upstream');
  assert.equal(t.last('error').fatal, true);
  assert.equal(t.lives[0].closes, 1);
  assert.equal(t.slots.used, 0);
  assert.equal(t.closed, 1);
  t.lives[0].emit('open'); // too late
  assert.equal(t.last('ready'), undefined);
});

test('hangup while connecting ends cleanly', async () => {
  const t = setup();
  t.start();
  t.session.onMessage({ type: 'hangup' });
  await settle();
  assert.deepEqual(t.types(), ['call_ended', 'report']);
  assert.equal(t.last('call_ended').durationSec, 0);
  assert.equal(t.lives[0].closes, 1);
});

test('browser leaving mid-call closes the voice service and builds no report', async () => {
  const t = setup();
  const live = t.call();
  t.session.dispose();
  t.session.dispose();
  await settle();
  assert.equal(live.closes, 1);
  assert.equal(t.slots.used, 0);
  assert.equal(t.clock.jobs.size, 0);
  assert.equal(t.reports.length, 0);
});

test('voice service dropping mid-call still produces a report', async () => {
  const t = setup();
  const live = t.call();
  live.emit('said', 'Suniye ');
  live.emit('error', Object.assign(new Error('Free limit reached.'), { code: 'rate_limited' }));
  live.emit('closed', { code: 1006, reason: '' });
  await settle();
  assert.equal(t.last('error').fatal, false);
  assert.equal(t.last('error').code, 'rate_limited');
  assert.equal(t.last('call_ended').reason, 'connection_lost');
  assert.equal(t.reports.length, 1);
  assert.equal(t.last('report').report.headline, 'ok');
});

test('leftover audio after an interruption is dropped, the next reply is not', () => {
  const t = setup();
  const live = t.call();
  live.emit('audio', Buffer.from('aa'));
  live.emit('interrupted');
  live.emit('audio', Buffer.from('bb'));
  live.emit('said', 'purana ');
  live.emit('turnComplete');
  live.emit('audio', Buffer.from('cc'));
  live.emit('interrupted');
  live.emit('audio', Buffer.from('dd'));
  t.clock.advance(LIMITS.staleMs); // no turnComplete this time
  live.emit('audio', Buffer.from('ee'));
  assert.deepEqual(t.audio.map(String), ['aa', 'cc', 'ee']);
  assert.equal(t.text('caller'), '');
});

test('end_call waits for audio already sent, up to a limit', () => {
  const t = setup();
  const live = t.call();
  live.emit('audio', Buffer.alloc(48 * 2000)); // two seconds of speech
  live.emit('toolCall', { name: 'end_call', args: { reason: 'complied' } });
  t.clock.advance(1900);
  live.emit('audio', Buffer.alloc(48 * 1000)); // the last sentence was still being generated
  t.clock.advance(1100 + LIMITS.quietMs - 10);
  assert.equal(t.last('call_ended'), undefined);
  t.clock.advance(10);
  assert.equal(t.last('call_ended').reason, 'complied');

  const endless = setup();
  const talker = endless.call();
  talker.emit('toolCall', { name: 'end_call', args: { reason: 'complied' } });
  for (let ms = 0; ms < LIMITS.flushMaxMs; ms += 500) {
    talker.emit('audio', Buffer.alloc(48 * 1000));
    endless.clock.advance(500);
  }
  assert.equal(endless.last('call_ended').reason, 'complied');

  const odd = setup();
  odd.call().emit('toolCall', { name: 'end_call', args: { reason: 'made up' } });
  odd.clock.advance(LIMITS.quietMs);
  assert.equal(odd.last('call_ended').reason, 'caller_gave_up');
});

test("the person's last word is shown before the caller's answer", () => {
  const t = setup();
  const live = t.call();
  live.emit('heard', 'jee boliye');
  live.emit('said', 'Dekhiye, ');
  const order = t.sent.filter((m) => m.type === 'transcript').map((m) => m.role);
  assert.equal(order.lastIndexOf('you') < order.indexOf('caller'), true);
  assert.equal(t.text('you'), 'jee boliye');
});

test('a tool call spoken as text still ends the call and is never shown', () => {
  const t = setup();
  const live = t.call();
  live.emit('said', 'Theek hai. end_call(reason="complied")');
  live.emit('audio', Buffer.alloc(4800));
  live.emit('said', ' aur kuch');
  t.clock.advance(LIMITS.quietMs);
  assert.equal(t.last('call_ended').reason, 'complied');
  assert.equal(t.text('caller').trim(), 'Theek hai.');
  assert.equal(t.audio.length, 0);
});

test('start is refused for bad input, limits and a full house', () => {
  const bad = setup();
  bad.session.onMessage({ type: 'start', scenarioId: '__proto__' });
  assert.equal(bad.last('error').code, 'bad_request');
  const refused = setup({ admit: () => ({ code: 'access_code', message: 'no' }) });
  refused.start();
  assert.equal(refused.last('error').code, 'access_code');
  const full = setup({ slots: new Slots(0) });
  full.start();
  assert.equal(full.last('error').code, 'busy');
  for (const t of [bad, refused, full]) assert.equal(t.lives.length, 0);
});

test('report failure and report timeout are reported once', async () => {
  const broken = setup({ buildReport: async () => { throw new Error('boom'); } });
  broken.call();
  broken.session.onMessage({ type: 'hangup' });
  await settle();
  assert.equal(broken.last('error').code, 'report_failed');
  const slow = setup({ buildReport: () => new Promise(() => {}) });
  slow.call();
  slow.session.onMessage({ type: 'hangup' });
  slow.clock.advance(LIMITS.reportMs);
  assert.equal(slow.last('error').code, 'report_failed');
  assert.equal(slow.closed, 1);
});

test('coach stops at its limit, and a coach that cannot connect ends politely', async () => {
  for (const connects of [true, false]) {
    const t = setup();
    t.call();
    t.session.onMessage({ type: 'hangup' });
    await settle();
    t.session.onMessage({ type: 'coach_start' });
    if (connects) t.lives[1].emit('open');
    t.clock.advance(connects ? LIMITS.coachMs : LIMITS.connectMs);
    assert.equal(t.sent.at(-1).type, 'coach_ended');
    assert.equal(t.lives[1].closes, 1);
    assert.equal(t.slots.used, 0);
  }
});

test('a flood of microphone data is dropped', () => {
  const t = setup();
  const live = t.call();
  for (let i = 0; i < 100; i += 1) t.session.onAudio(Buffer.alloc(16_000));
  t.session.onAudio(Buffer.alloc(3));
  assert.ok(live.mic.length < 20);
});
