import { createServer } from 'node:http';
import { realpathSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import { Session, LIMITS } from './session.js';
import { MAX_WS_PAYLOAD, Slots, clientIp, createGate, isSameOrigin } from './limits.js';
import { openLive } from './live.js';
import { openLive as openMockLive } from './mock-live.js';
import * as scenarios from './scenarios.js';
import { mask } from './redact.js';
import { buildReport } from './report.js';

const PUBLIC_DIR = fileURLToPath(new URL('../public', import.meta.url));
const MAX_SOCKETS = 50;
const PING_MS = 30_000;

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
};

const SECURITY_HEADERS = {
  // 'self' also covers the WebSocket and the AudioWorklet file, as both are same-origin.
  'Content-Security-Policy':
    "default-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
  'Permissions-Policy': 'microphone=(self), camera=(), geolocation=()',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'same-origin',
  'Cache-Control': 'no-cache',
};

function reply(req, res, status, type, body) {
  res.writeHead(status, { ...SECURITY_HEADERS, 'Content-Type': type });
  res.end(req.method === 'HEAD' ? undefined : body);
}

async function serveStatic(req, res, pathname, publicDir) {
  let file;
  try {
    file = path.resolve(publicDir, `.${decodeURIComponent(pathname)}`);
  } catch {
    return reply(req, res, 400, TYPES['.txt'], 'Bad request');
  }
  if (file === publicDir) file = path.join(publicDir, 'index.html');
  const type = TYPES[path.extname(file)];
  const inside = file.startsWith(publicDir + path.sep);
  try {
    if (!inside || !type) throw new Error('not served');
    reply(req, res, 200, type, await readFile(file));
  } catch {
    reply(req, res, 404, TYPES['.txt'], 'Not found');
  }
}

// `overrides` lets tests swap the voice service, report writer, limits or public folder.
export function createApp(env = process.env, overrides = {}) {
  const isMock = env.MOCK === '1';
  const publicDir = overrides.publicDir ?? PUBLIC_DIR;
  const slots = new Slots(Number(env.MAX_CONCURRENT) || 3);
  const admit = createGate({
    accessCode: env.ACCESS_CODE,
    maxPerHour: Number(env.MAX_CALLS_PER_IP_PER_HOUR) || 10,
  });
  const config = {
    mock: isMock,
    needsAccessCode: Boolean(env.ACCESS_CODE),
    maxCallSec: LIMITS.callMs / 1000,
    scenarios: scenarios.SCENARIOS.map(({ id, title, blurb }) => ({ id, title, blurb })),
    languages: scenarios.LANGUAGES.map(({ id, label }) => ({ id, label })),
  };

  const server = createServer((req, res) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      return reply(req, res, 405, TYPES['.txt'], 'Method not allowed');
    }
    const pathname = req.url.split('?')[0];
    if (pathname === '/healthz') return reply(req, res, 200, TYPES['.json'], '{"ok":true}');
    if (pathname === '/api/config') return reply(req, res, 200, TYPES['.json'], JSON.stringify(config));
    serveStatic(req, res, pathname, publicDir);
  });

  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_WS_PAYLOAD });

  server.on('upgrade', (req, socket, head) => {
    socket.on('error', () => {});
    const allowed = req.url.split('?')[0] === '/ws' && isSameOrigin(req) && wss.clients.size < MAX_SOCKETS;
    if (!allowed) return socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
    wss.handleUpgrade(req, socket, head, (ws) => startSession(ws, req));
  });

  function startSession(ws, req) {
    const ip = clientIp(req, env.TRUST_PROXY === '1');
    const session = new Session({
      send: (message) => { if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(message)); },
      sendAudio: (pcm) => { if (ws.readyState === ws.OPEN) ws.send(pcm); },
      close: () => ws.close(1000),
      admit: (code) => admit(ip, code),
      slots,
      openLive: isMock ? openMockLive : openLive,
      buildReport,
      makeCard: scenarios.makeCard,
      callerSetup: scenarios.callerSetup,
      coachSetup: scenarios.coachSetup,
      languages: scenarios.LANGUAGES,
      scenarioIds: scenarios.SCENARIOS.map((scenario) => scenario.id),
      isSafeWord: scenarios.isSafeWord,
      isDistress: scenarios.isDistress,
      mask,
      voices: { caller: env.CALLER_VOICE || 'Charon', coach: env.COACH_VOICE || 'Kore' },
      log: (line) => console.error(line),
      ...overrides.session,
    });

    ws.on('message', (data, isBinary) => {
      if (isBinary) return session.onAudio(data);
      let message;
      try {
        message = JSON.parse(data);
      } catch {
        return;
      }
      session.onMessage(message);
    });
    ws.on('close', () => session.dispose());
    ws.on('error', () => ws.terminate()); // for example a message over the size limit

    ws.isAlive = true;
    ws.on('pong', () => { ws.isAlive = true; });
  }

  // A phone that loses signal never says goodbye, so check that each browser still answers.
  const pinger = setInterval(() => {
    for (const ws of wss.clients) {
      if (!ws.isAlive) ws.terminate();
      else {
        ws.isAlive = false;
        ws.ping();
      }
    }
  }, PING_MS);

  server.on('close', () => clearInterval(pinger));
  server.stop = () => {
    for (const ws of wss.clients) ws.terminate();
    server.close();
  };
  return server;
}

// Listen only when run directly, not when a test imports this file.
if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT) || 3000;
  const server = createApp();
  server.listen(port, () => {
    console.log(`Scam Drill on http://localhost:${port}${process.env.MOCK === '1' ? ' (mock, no keys used)' : ''}`);
  });
  for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, () => server.stop());
}
