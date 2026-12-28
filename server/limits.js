import { createHash, timingSafeEqual } from 'node:crypto';

const HOUR_MS = 60 * 60 * 1000;

export const MAX_WS_PAYLOAD = 16 * 1024; // a 40 ms microphone frame is 1280 bytes

// How many paid voice sessions may be open at the same time.
export class Slots {
  constructor(max) {
    this.max = max;
    this.used = 0;
  }
  acquire() {
    if (this.used >= this.max) return false;
    this.used += 1;
    return true;
  }
  release() {
    this.used = Math.max(0, this.used - 1);
  }
}

// Counts events per key (an IP address) over the last hour. Kept in memory only.
export class HourlyLimit {
  constructor(max, now = Date.now) {
    this.max = max;
    this.now = now;
    this.times = new Map();
  }
  recent(key) {
    const since = this.now() - HOUR_MS;
    return (this.times.get(key) ?? []).filter((time) => time > since);
  }
  isFull(key) {
    return this.recent(key).length >= this.max;
  }
  add(key) {
    if (this.times.size > 1000) this.forgetOldKeys();
    this.times.set(key, [...this.recent(key), this.now()]);
  }
  forgetOldKeys() {
    for (const key of this.times.keys()) {
      if (this.recent(key).length === 0) this.times.delete(key);
    }
  }
}

// Browsers always send Origin on a WebSocket, so a missing one is refused too.
export function isSameOrigin(req) {
  try {
    return new URL(req.headers.origin).host === req.headers.host;
  } catch {
    return false;
  }
}

// X-Forwarded-For can be typed by anyone, so it only counts behind a proxy we chose to trust.
export function clientIp(req, trustProxy) {
  const forwarded = req.headers['x-forwarded-for'];
  if (trustProxy && forwarded) return forwarded.split(',')[0].trim();
  return req.socket.remoteAddress ?? 'unknown';
}

// Hashing first gives equal lengths, which timingSafeEqual needs.
export function codeMatches(given, expected) {
  if (!expected) return true;
  const hash = (value) => createHash('sha256').update(String(value ?? '')).digest();
  return timingSafeEqual(hash(given), hash(expected));
}

// Decides whether one "start" message may begin a call. Returns null or an error.
export function createGate({ accessCode, maxPerHour, now }) {
  const calls = new HourlyLimit(maxPerHour, now);
  const wrongCodes = new HourlyLimit(20, now);

  return function admit(ip, givenCode) {
    if (wrongCodes.isFull(ip)) {
      return { code: 'rate_limited', message: 'Too many wrong access codes. Please try again in an hour.' };
    }
    if (!codeMatches(givenCode, accessCode)) {
      wrongCodes.add(ip);
      return { code: 'access_code', message: 'That access code is not right. Please check it and try again.' };
    }
    if (calls.isFull(ip)) {
      return { code: 'rate_limited', message: 'This connection has done many drills in the last hour. Please try again later.' };
    }
    calls.add(ip);
    return null;
  };
}
