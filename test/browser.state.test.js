import test from 'node:test';
import assert from 'node:assert/strict';
import { initialState, reduce } from '../public/js/state.js';

const run = (events, from = initialState()) => events.reduce(reduce, from);
const server = (message) => ({ type: 'server', message });
const toConsent = [{ type: 'choose', scenarioId: 'kyc', language: 'hi' }];
const toCall = [...toConsent, { type: 'start' }, server({ type: 'ready', phase: 'call', card: { otp: '123456' } })];
const report = { version: 1, scenarioId: 'kyc', language: 'hi' };
const toReport = [...toCall, { type: 'hangup' }, server({ type: 'call_ended', reason: 'hangup' }), server({ type: 'report', report })];
const toCoach = [...toReport, { type: 'coach_start' }, server({ type: 'ready', phase: 'coach' })];

test('the normal path, start to finish', () => {
  assert.equal(run(toCall).phase, 'call');
  assert.equal(run(toCall).card.otp, '123456');
  assert.equal(run(toReport).phase, 'reported');
  assert.equal(run(toCoach).phase, 'coach');
  const after = run([...toCoach, server({ type: 'coach_ended' })]);
  assert.equal(after.phase, 'reported');
  assert.equal(after.report, report);
});

test('a call cannot start without passing the consent screen', () => {
  assert.equal(run([{ type: 'start' }]).phase, 'setup');
  assert.equal(run([...toReport, { type: 'again' }]).phase, 'consent');
});

test('hang-up leaves the call without waiting, and late speech is ignored', () => {
  const state = run([...toCall, { type: 'hangup' }, server({ type: 'transcript', role: 'caller', text: 'Ruko' })]);
  assert.equal(state.phase, 'reporting');
  assert.deepEqual(state.transcript, []);
});

test('transcript pieces join into bubbles until the turn ends', () => {
  const say = (role, text) => server({ type: 'transcript', role, text });
  const { transcript } = run([...toCall, say('caller', 'Phone mat '), say('caller', 'kaatiye'), server({ type: 'turn_complete' }), say('caller', ' Suniye'), say('you', 'Nahi')]);
  assert.deepEqual(transcript.map((b) => `${b.role}: ${b.text}`), ['caller: Phone mat kaatiye', 'caller: Suniye', 'you: Nahi']);
});

test('microphone trouble returns to consent with the reason', () => {
  const state = run([...toConsent, { type: 'start' }, { type: 'mic_problem', problem: { code: 'mic_denied' } }]);
  assert.equal(state.phase, 'consent');
  assert.equal(state.problem.code, 'mic_denied');
});

test('a wrong access code returns to setup and keeps the choices', () => {
  const state = run([...toConsent, { type: 'start' }, server({ type: 'error', code: 'access_code', message: 'x', fatal: true }), { type: 'closed' }]);
  assert.equal(state.phase, 'setup');
  assert.equal(state.problem.code, 'access_code');
  assert.equal(state.scenarioId, 'kyc');
});

test('dropped connection fails a call but never removes a report', () => {
  assert.equal(run([...toCall, { type: 'closed' }]).phase, 'failed');
  assert.equal(run([...toCall, { type: 'hangup' }, { type: 'closed' }]).phase, 'failed');
  const idle = run([...toReport, { type: 'closed' }]);
  assert.equal(idle.phase, 'reported');
  assert.equal(idle.coachAvailable, false);
  const coach = run([...toCoach, { type: 'closed' }]);
  assert.equal(coach.phase, 'reported');
  assert.equal(coach.notice.code, 'connection_lost');
});

test('the first fatal error is kept when the socket then closes', () => {
  const state = run([...toConsent, { type: 'start' }, server({ type: 'error', code: 'busy', message: 'x', fatal: true }), { type: 'closed' }]);
  assert.equal(state.phase, 'failed');
  assert.equal(state.problem.code, 'busy');
});

test('a busy coach can be tried again; a coach that broke says why', () => {
  const busy = run([...toReport, { type: 'coach_start' }, server({ type: 'error', code: 'busy', message: 'x', fatal: false })]);
  assert.equal(busy.phase, 'reported');
  assert.equal(busy.coachAvailable, true);
  const broke = run([...toCoach, server({ type: 'error', code: 'upstream', message: 'x', fatal: false }), server({ type: 'coach_ended' })]);
  assert.equal(broke.phase, 'reported');
  assert.equal(broke.notice.code, 'upstream');
});

test('past reports open from setup without a coach', () => {
  const state = run([{ type: 'open_past', report }]);
  assert.equal(state.phase, 'reported');
  assert.equal(state.language, 'hi');
  assert.equal(run([{ type: 'coach_start' }], state).phase, 'reported');
});
