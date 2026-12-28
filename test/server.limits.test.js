import test from 'node:test';
import assert from 'node:assert/strict';
import { HourlyLimit, Slots, clientIp, codeMatches, createGate, isSameOrigin } from '../server/limits.js';

test('slots stop at the maximum and never go below zero', () => {
  const slots = new Slots(1);
  assert.equal(slots.acquire(), true);
  assert.equal(slots.acquire(), false);
  slots.release();
  slots.release();
  assert.equal(slots.used, 0);
  assert.equal(slots.acquire(), true);
});

test('hourly limit frees up after an hour', () => {
  let now = 0;
  const limit = new HourlyLimit(2, () => now);
  limit.add('a');
  limit.add('a');
  assert.equal(limit.isFull('a'), true);
  assert.equal(limit.isFull('b'), false);
  now = 60 * 60 * 1000 + 1;
  assert.equal(limit.isFull('a'), false);
});

test('origin must match the host', () => {
  const req = (origin) => ({ headers: { host: 'drill.example', origin } });
  assert.equal(isSameOrigin(req('https://drill.example')), true);
  assert.equal(isSameOrigin(req('https://evil.example')), false);
  assert.equal(isSameOrigin(req('null')), false);
  assert.equal(isSameOrigin(req(undefined)), false);
});

test('forwarded address counts only behind a trusted proxy', () => {
  const req = { headers: { 'x-forwarded-for': '1.2.3.4, 10.0.0.1' }, socket: { remoteAddress: '9.9.9.9' } };
  assert.equal(clientIp(req, false), '9.9.9.9');
  assert.equal(clientIp(req, true), '1.2.3.4');
});

test('access code comparison', () => {
  assert.equal(codeMatches('abc', 'abc'), true);
  assert.equal(codeMatches('ab', 'abc'), false);
  assert.equal(codeMatches(undefined, 'abc'), false);
  assert.equal(codeMatches(undefined, ''), true);
});

test('gate: wrong code, call limit, and guessing limit', () => {
  const admit = createGate({ accessCode: 'abc', maxPerHour: 1, now: () => 0 });
  assert.equal(admit('ip', 'nope').code, 'access_code');
  assert.equal(admit('ip', 'abc'), null);
  assert.equal(admit('ip', 'abc').code, 'rate_limited');
  for (let i = 0; i < 20; i += 1) admit('guesser', 'nope');
  assert.equal(admit('guesser', 'abc').code, 'rate_limited');
});
