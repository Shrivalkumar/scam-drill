// Connects the pieces: taps and server messages become events, reduce() decides the next state,
// and this file starts or stops audio, the socket and timers to match.
import { AudioSession, micProblem } from './js/audio.js';
import { deleteReports, loadReports, saveReport } from './js/history.js';
import { formatClock } from './js/report-view.js';
import { initialState, isLive, reduce } from './js/state.js';
import { textFor } from './js/text.js';
import { $, buildMeters, drawMeter, render, renderPast, renderSetup } from './js/view.js';

// A little longer than the server's own limits (20 s and 60 s), so its clearer message arrives first.
const CONNECT_TIMEOUT = 25_000;
const REPORT_TIMEOUT = 65_000;
const MAX_UNSENT_BYTES = 64_000; // about 2 seconds of speech

let state = initialState();
let config = { scenarios: [], languages: [] };
let storage; // stays undefined if the browser blocks it; history.js copes
let audio = null; // the current AudioSession
let socket = null;
let waitTimer = 0;
let callStartedAt = 0;
let wakeLock = null;

try {
  storage = window.localStorage;
} catch { /* private mode with storage blocked */ }

// State --------------------------------------------------------------------

function dispatch(event) {
  const previous = state;
  state = reduce(state, event);
  if (state === previous) return;
  if (state.phase !== previous.phase) onPhaseChange(previous);
  if (state.phase === 'reported' && !state.coachAvailable) closeSocket();
  render(state, previous);
}

function onPhaseChange(previous) {
  const { phase } = state;
  clearTimeout(waitTimer);
  if (!isLive(phase) && phase !== 'connecting' && phase !== 'coach_connecting') stopAudio();
  if (['setup', 'consent', 'failed'].includes(phase)) closeSocket();

  if (phase === 'setup') renderPast(loadReports(storage), config.scenarios, openPast);
  if (phase === 'consent') {
    // Ask again every time, except when only the microphone failed a moment ago.
    if (previous.phase !== 'connecting') $('agree').checked = false;
    allowStart();
  }
  if (phase === 'call') startCallScreen();
  if (phase === 'reporting') failAfter(REPORT_TIMEOUT, 'report_timeout');
  if (phase === 'reported' && previous.report !== state.report && !state.isPastReport) saveReport(storage, state.report);
}

function failAfter(ms, code) {
  clearTimeout(waitTimer);
  waitTimer = setTimeout(() => dispatch({ type: 'fail', problem: { code } }), ms);
}

// Socket -------------------------------------------------------------------

function openSocket(firstMessage) {
  const scheme = location.protocol === 'https:' ? 'wss' : 'ws';
  const ws = new WebSocket(`${scheme}://${location.host}/ws`);
  ws.binaryType = 'arraybuffer';
  ws.onopen = () => ws.send(JSON.stringify(firstMessage));
  ws.onmessage = ({ data }) => {
    if (ws !== socket) return; // a call that was already cancelled
    if (typeof data !== 'string') {
      if (isLive(state.phase)) audio?.play(data);
      return;
    }
    const message = JSON.parse(data);
    if (message.type === 'interrupted') audio?.clear(); // before anything else: it must be instant
    dispatch({ type: 'server', message });
    if (message.type === 'ready') reportBlockedSound();
  };
  ws.onclose = () => {
    if (ws === socket) dispatch({ type: 'closed' });
  };
  socket = ws;
}

function send(message) {
  if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message));
}

function sendMicFrame(frame) {
  if (!isLive(state.phase) || socket?.readyState !== WebSocket.OPEN) return;
  // On a slow connection, skip old speech rather than let the delay keep growing.
  if (socket.bufferedAmount < MAX_UNSENT_BYTES) socket.send(frame);
}

function closeSocket() {
  const old = socket;
  socket = null; // first, so its close event is ignored
  old?.close();
}

// Audio --------------------------------------------------------------------

function newAudio() {
  stopAudio();
  audio = new AudioSession({
    onFrame: sendMicFrame,
    onBlocked: () => reportBlockedSound(),
    onMicLost: () => {
      dispatch({ type: 'notice', notice: { code: 'mic_lost' } });
      showMicState(false);
    },
  });
  return audio;
}

function stopAudio() {
  audio?.stop();
  audio = null;
  wakeLock?.release().catch(() => {});
  wakeLock = null;
}

function reportBlockedSound() {
  const blocked = isLive(state.phase) && audio?.blocked;
  if (blocked) dispatch({ type: 'notice', notice: { code: 'sound_paused' } });
  else if (state.notice?.code === 'sound_paused') dispatch({ type: 'notice', notice: null });
}

// The call -----------------------------------------------------------------

// Runs directly from the tap, so Safari lets the sound start.
async function startCall(withMic) {
  const session = newAudio();
  dispatch({ type: 'start' });

  if (withMic) {
    try {
      await session.openMic();
    } catch (error) {
      console.warn('Microphone:', error);
      if (session === audio) dispatch({ type: 'mic_problem', problem: { code: micProblem(error) } });
      return;
    }
  }
  try {
    await session.openSpeaker();
  } catch (error) {
    console.warn('Speaker:', error);
    // With typing they can still read the caller's words, so carry on with captions.
    if (withMic) return session === audio && dispatch({ type: 'fail', problem: { code: 'audio_unsupported' } });
  }
  if (session !== audio) return; // cancelled while we waited

  failAfter(CONNECT_TIMEOUT, 'connect_timeout');
  openSocket({
    type: 'start', scenarioId: state.scenarioId, language: state.language,
    ...(config.needsAccessCode && { accessCode: $('access-code').value.trim() }),
  });
}

function startCallScreen() {
  callStartedAt = Date.now();
  $('timer').textContent = '0:00';
  $('captions-toggle').checked = !audio?.player; // off like a real call, unless there is no sound
  $('captions').hidden = !$('captions-toggle').checked;
  showMicState(Boolean(audio?.hasMic));
  drawLoop();
  // A phone that dims its screen would cut the sound. Not every browser has this.
  navigator.wakeLock?.request('screen').then((lock) => {
    if (state.phase === 'call') wakeLock = lock;
    else lock.release();
  }).catch(() => {});
}

function showMicState(on) {
  const t = textFor(state.language).call;
  $('mic-label').textContent = on ? t.you : t.noMic;
  $('typing').open = !on;
}

// Silence first, then the screen, and only then tell the server.
function hangUp() {
  stopAudio();
  dispatch({ type: 'hangup' });
  send({ type: 'hangup' });
}

function drawLoop() {
  if (!isLive(state.phase)) return;
  const { voice, mic } = audio?.levels() || { voice: 0, mic: 0 };
  if (state.phase === 'call') {
    drawMeter($('meter-voice'), voice);
    drawMeter($('meter-mic'), mic);
    const clock = formatClock((Date.now() - callStartedAt) / 1000);
    if ($('timer').textContent !== clock) $('timer').textContent = clock;
  } else {
    drawMeter($('meter-coach'), voice);
  }
  requestAnimationFrame(drawLoop);
}

// The coach ----------------------------------------------------------------

async function startCoach() {
  const session = newAudio();
  dispatch({ type: 'coach_start' });
  try {
    await session.openMic();
  } catch (error) {
    console.warn('Coach without microphone:', error); // listening and typing still work
  }
  try {
    await session.openSpeaker();
  } catch (error) {
    console.warn('Coach without sound:', error); // captions still work
  }
  if (session !== audio) return;
  failAfter(CONNECT_TIMEOUT, 'coach_failed');
  send({ type: 'coach_start' });
}

function stopCoach() {
  stopAudio();
  send({ type: 'bye' });
  dispatch({ type: 'coach_stop' });
}

// Taps ---------------------------------------------------------------------

function openPast(report) {
  dispatch({ type: 'open_past', report });
}

function allowStart() {
  $('start').disabled = !$('agree').checked;
  $('start-typing').disabled = !$('agree').checked;
  $('start-typing').hidden = !state.problem; // only offered when the microphone failed
}

$('setup-form').onsubmit = (event) => {
  event.preventDefault();
  const form = new FormData(event.target);
  dispatch({ type: 'choose', scenarioId: form.get('scenario'), language: form.get('language') });
};
$('agree').onchange = allowStart;
$('start').onclick = () => startCall(true);
$('start-typing').onclick = () => startCall(false);
$('consent-back').onclick = () => dispatch({ type: 'go_setup' });
$('cancel-start').onclick = () => dispatch({ type: 'cancel_start' });
$('hangup').onclick = hangUp;
$('captions-toggle').onchange = (event) => {
  $('captions').hidden = !event.target.checked;
  $('captions').scrollIntoView({ block: 'nearest' });
};
$('typing').ontoggle = () => $('typing').scrollIntoView({ block: 'nearest' }); // below the card on small phones
$('failed-retry').onclick = () => dispatch({ type: 'again' });
$('failed-home').onclick = () => dispatch({ type: 'go_setup' });
$('again').onclick = () => dispatch({ type: 'again' });
$('report-home').onclick = () => dispatch({ type: 'go_setup' });
$('coach-start').onclick = startCoach;
$('coach-stop').onclick = stopCoach;
$('print').onclick = () => window.print();
$('notice-close').onclick = () => dispatch({ type: 'notice', notice: null });
$('notice-resume').onclick = () => audio?.resume();
$('past-delete').onclick = () => {
  if (!window.confirm('Delete all practice reports from this browser?')) return;
  deleteReports(storage);
  renderPast([], config.scenarios, openPast);
};
for (const form of document.querySelectorAll('.say-form')) {
  form.onsubmit = (event) => {
    event.preventDefault();
    const input = form.querySelector('input');
    const text = input.value.trim();
    if (!text || !isLive(state.phase)) return;
    audio?.clear(); // typing a reply interrupts the caller, as speaking does
    send({ type: 'text', text });
    input.value = '';
  };
}
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) audio?.resume();
});
window.addEventListener('pagehide', () => {
  stopAudio();
  closeSocket();
});

// Start --------------------------------------------------------------------

buildMeters();
render(state);
try {
  const response = await fetch('/api/config');
  if (!response.ok) throw new Error(`Config: ${response.status}`);
  config = await response.json();
  renderSetup(config);
  renderPast(loadReports(storage), config.scenarios, openPast);
} catch (error) {
  console.error(error);
  $('scenarios').textContent = 'The list of calls did not load. Check the internet, then reload this page.';
}
