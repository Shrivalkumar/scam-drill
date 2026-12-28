import { EventEmitter } from 'node:events';
import WebSocket from 'ws';

const LIVE_URL =
  'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent';

// Low start sensitivity plus 200 ms padding: the caller's own voice leaking from laptop speakers
// should not count as an interruption. 1000 ms of silence (the server default is about 800):
// older speakers pause mid-sentence, but 2000 ms or more would make the caller feel slow.
const VOICE_DETECTION = {
  startOfSpeechSensitivity: 'START_SENSITIVITY_LOW',
  endOfSpeechSensitivity: 'END_SENSITIVITY_LOW',
  prefixPaddingMs: 200,
  silenceDurationMs: 1000,
};

const MESSAGES = {
  no_key: 'The voice service did not accept this app\'s key. The person who set up the app needs to check it.',
  rate_limited: 'The voice service has reached its free limit for now. Please try again later.',
  refused: 'The voice service declined to continue this conversation. Please try another scenario.',
  upstream: 'The voice service is not responding. Please try again in a minute.',
};

// Turns whatever the service said into one of our error codes. `detail` is for the server log only.
export function toLiveError(status, reason = '') {
  let code = 'upstream';
  let message = MESSAGES.upstream;
  if (/quota|resource.?exhausted|rate.?limit|billing/i.test(reason) || status === 429) {
    code = 'rate_limited';
    message = MESSAGES.rate_limited;
  } else if (/api.?key|unauthenticated|permission.?denied/i.test(reason) || status === 401 || status === 403) {
    code = 'no_key';
    message = MESSAGES.no_key;
  } else if (/safety|blocked|prohibited|policy/i.test(reason)) {
    message = MESSAGES.refused;
  }
  const error = new Error(message);
  error.code = code;
  error.detail = `status=${status} ${reason}`.slice(0, 300);
  return error;
}

function setupMessage({ model, systemInstruction, tools, languageCode, voice, vocabulary }) {
  const setup = {
    model: `models/${model}`,
    generationConfig: {
      responseModalities: ['AUDIO'],
      speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: voice } }, languageCode },
    },
    systemInstruction: { parts: [{ text: systemInstruction }] },
    inputAudioTranscription: vocabulary?.length ? { customVocabulary: vocabulary } : {},
    outputAudioTranscription: {},
    realtimeInputConfig: { automaticActivityDetection: VOICE_DETECTION },
  };
  if (tools?.length) setup.tools = [{ functionDeclarations: tools }];
  return { setup };
}

export function openLive({
  openingCue,
  apiKey = process.env.GEMINI_API_KEY,
  model = process.env.LIVE_MODEL || 'gemini-live-1,gemini-4-live,gemini-3.8-live',
  url = LIVE_URL,
  ...options
}) {
  const live = new EventEmitter();
  let ready = false;
  let finished = false;

  if (!apiKey) {
    live.sendAudio = live.sendText = () => {};
    live.close = () => { finished = true; };
    // Wait a moment so the caller can attach its listeners first.
    setImmediate(() => { if (!finished) live.emit('error', toLiveError(401, 'no api key set')); });
    return live;
  }

  // Each model has its own free daily limit. If one has run out, the next in the list is tried.
  const models = model.split(',').map((name) => name.trim()).filter(Boolean);
  let socket;
  const send = (message) => {
    if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message));
  };
  const fail = (status, reason) => {
    if (finished) return;
    const error = toLiveError(status, String(reason).replaceAll(apiKey, '[key]'));
    socket.terminate();
    if (!ready && error.code === 'rate_limited' && models.length > 1) {
      console.error(`voice model ${models.shift()} has reached its limit, trying ${models[0]}`);
      return connect();
    }
    finished = true;
    live.emit('error', error);
  };

  live.sendAudio = (pcm) => {
    if (ready) send({ realtimeInput: { audio: { data: pcm.toString('base64'), mimeType: 'audio/pcm;rate=16000' } } });
  };
  live.sendText = (text) => {
    if (ready) send({ realtimeInput: { text } });
  };
  live.close = () => {
    finished = true;
    socket.close(1000);
  };

  function onMessage(raw) {
    if (finished) return;
    let message;
    try {
      message = JSON.parse(raw);
    } catch {
      return;
    }
    if (message.setupComplete) {
      ready = true;
      live.emit('open');
      live.sendText(openingCue); // the caller speaks first
    }
    if (message.serverContent) readContent(message.serverContent);
    for (const call of message.toolCall?.functionCalls ?? []) {
      live.emit('toolCall', { name: call.name, args: call.args ?? {} });
    }
  }

  function readContent(content) {
    if (content.inputTranscription?.text) live.emit('heard', content.inputTranscription.text);
    if (content.interrupted) live.emit('interrupted');
    for (const part of content.modelTurn?.parts ?? []) {
      if (part.inlineData?.data) live.emit('audio', Buffer.from(part.inlineData.data, 'base64'));
    }
    if (content.outputTranscription?.text) live.emit('said', content.outputTranscription.text);
    if (content.turnComplete) live.emit('turnComplete');
  }

  function connect() {
    // The key is part of this address, so the address must never be logged.
    const current = new WebSocket(`${url}?key=${encodeURIComponent(apiKey)}`, { handshakeTimeout: 15_000 });
    socket = current;
    // A socket we have given up on may still report its own closing. Ignore that.
    const on = (event, handler) => current.on(event, (...args) => { if (socket === current) handler(...args); });
    on('open', () => send(setupMessage({ model: models[0], ...options })));
    on('message', onMessage);
    on('unexpected-response', (_req, res) => fail(res.statusCode, 'handshake refused'));
    on('error', (error) => fail(0, error.message));
    on('close', (code, reasonBytes) => {
      if (finished) return;
      const reason = reasonBytes.toString();
      if (!ready || code !== 1000) return fail(code, reason || 'connection closed');
      finished = true;
      live.emit('closed', { code, reason });
    });
  }

  connect();
  return live;
}
