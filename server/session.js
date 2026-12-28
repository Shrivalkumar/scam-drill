// One Session per browser socket. It owns the phases of a drill:
// idle -> connecting -> call -> reporting -> reported -> coach -> done
// Everything it needs from outside is passed in, so tests can use small stubs.

export const LIMITS = {
  idleMs: 60_000, // socket opened but no "start"
  connectMs: 20_000,
  callMs: 240_000,
  reportMs: 40_000, // report.js gives up on its own after 25 s
  readingMs: 15 * 60_000, // report on screen, coach not started
  coachMs: 120_000,
  flushMaxMs: 8_000, // longest wait for the caller's last words after end_call
  quietMs: 800, // no new audio for this long means the last words are over
  staleMs: 700, // see onInterrupted
  wordPauseMs: 800, // after this pause the last word is taken as finished
  newTurnGapMs: 3_000,
};

// Extra hints for speech recognition, so the safe word is heard correctly.
const VOCABULARY = ['drill band karo', 'ड्रिल बंद करो', 'stop the drill', 'OTP', 'Aadhaar', 'UPI PIN'];
const TOOL_REASONS = ['safe_word', 'distress', 'caller_gave_up', 'complied'];
// Sometimes the model says its tool call as a sentence: end_call(reason="caller_gave_up").
const SPOKEN_TOOL = /end_call(?:\W+reason)?\W*(safe_word|distress|caller_gave_up|complied)?/i;
const MAX_TEXT = 500;
const MIC_BYTES_PER_SEC = 32_000;
const SPEAKER_BYTES_PER_MS = 48;

const realClock = { now: Date.now, setTimeout, clearTimeout };

// A number can arrive in pieces ("48", " 29 13"), and mask() only recognises a full run.
// So the end of the text is held back while it could still be growing into a number: the last
// word if unfinished, and the number just before it, including fillers ("4 8 aur 2").
// Returns the index where the held part begins.
export function heldFrom(text, mask, lastWordFinished = false) {
  const words = [...text.matchAll(/\S+/g)];
  let held = text.length;
  if (words.length && !lastWordFinished && !/\s$/.test(text)) held = words.pop().index;
  for (const word of words.reverse()) {
    if (!fitsInsideNumber(word[0], mask)) break;
    if (startsNumber(word[0], mask)) held = word.index;
  }
  return held;
}

// Both ask mask() itself, so the list of number words lives in one place only (redact.js).
const fitsInsideNumber = (word, mask) => !/\d/.test(mask(`1 2 ${word} 3 4`));
const startsNumber = (word, mask) => !mask(`${word} 1 2 3 4`).includes(word);

export class Session {
  constructor({
    send, sendAudio, close, // to the browser
    admit, slots, // limits
    openLive, buildReport,
    makeCard, callerSetup, coachSetup, languages, scenarioIds,
    isSafeWord, isDistress, mask,
    voices = {}, log = () => {}, clock = realClock, limits = LIMITS,
  }) {
    Object.assign(this, {
      send, sendAudio, closeBrowser: close, admit, slots, openLive, buildReport,
      makeCard, callerSetup, coachSetup, languages, scenarioIds, isSafeWord, isDistress, mask,
      voices, log, clock, limits,
    });
    this.phase = 'idle';
    this.timers = new Map();
    this.live = null;
    this.hasSlot = false;
    this.turns = [];
    this.open = {}; // turns still being spoken, by role
    this.startTimer('phase', this.limits.idleMs, () => this.fail('bad_request', 'Nothing happened for a while. Please start again.'));
  }

  // ---- messages from the browser ----

  onMessage(message) {
    if (this.phase === 'done') return;
    switch (message?.type) {
      case 'start':
        if (this.phase === 'idle') this.startCall(message);
        break;
      case 'text':
        if (this.live && this.isTalking()) this.onTyped(message.text);
        break;
      case 'hangup':
        if (this.phase === 'connecting' || this.phase === 'call') this.endCall('hangup');
        break;
      case 'coach_start':
        if (this.phase === 'reported') this.startCoach();
        break;
      case 'bye':
        if (this.phase === 'coach') this.endCoach();
        break;
    }
  }

  onAudio(pcm) {
    if (!this.isTalking() || pcm.length % 2 !== 0) return;
    // A real microphone cannot be much faster than real time; drop anything that is.
    const seconds = (this.clock.now() - this.talkStart) / 1000;
    if (this.micBytes > MIC_BYTES_PER_SEC * 1.5 * (seconds + 5)) return;
    this.micBytes += pcm.length;
    this.live.sendAudio(pcm);
  }

  onTyped(text) {
    if (typeof text !== 'string' || !text.trim()) return;
    const line = text.trim().slice(0, MAX_TEXT);
    this.onHeard(`${line} `);
    // onHeard may have just ended the call on a safe word.
    if (this.isTalking()) this.live.sendText(line);
  }

  // ---- the practice call ----

  startCall({ scenarioId, language = 'hinglish', accessCode }) {
    this.language = this.languages.find((item) => item.id === language);
    if (!this.scenarioIds.includes(scenarioId) || !this.language) {
      return this.fail('bad_request', 'Please choose a scenario and a language, then start again.');
    }
    const refused = this.admit(accessCode);
    if (refused) return this.fail(refused.code, refused.message);
    if (!this.takeSlot()) return this.fail('busy', 'Other drills are running right now. Please try again in a few minutes.');

    this.phase = 'connecting';
    this.scenarioId = scenarioId;
    this.card = this.makeCard();
    const setup = this.callerSetup({ scenarioId, language, card: this.card });
    this.connect(setup, this.voices.caller, () => {
      this.phase = 'call';
      this.beginTalking();
      this.send({ type: 'ready', phase: 'call', card: this.card });
      this.startTimer('phase', this.limits.callMs, () => this.endCall('time_limit'));
    });
  }

  async endCall(reason) {
    if (this.phase !== 'connecting' && this.phase !== 'call') return;
    const durationSec = this.phase === 'call' ? Math.round((this.clock.now() - this.talkStart) / 1000) : 0;
    this.closeTurn('caller');
    this.closeTurn('you');
    this.phase = 'reporting';
    this.disconnect();
    this.send({ type: 'call_ended', reason, durationSec });
    this.startTimer('phase', this.limits.reportMs, () => this.reportFailed('timed out'));

    try {
      const report = await this.buildReport({
        scenarioId: this.scenarioId,
        language: this.language.id,
        card: this.card,
        turns: this.turns, // unmasked: buildReport looks for leaks first, then masks
        endReason: reason,
        durationSec,
      });
      if (this.phase !== 'reporting') return; // browser left, or it took too long
      this.turns = [];
      this.report = report;
      this.phase = 'reported';
      this.send({ type: 'report', report });
      this.startTimer('phase', this.limits.readingMs, () => this.finish());
    } catch (error) {
      if (this.phase === 'reporting') this.reportFailed(error.name);
    }
  }

  reportFailed(detail) {
    this.fail('report_failed', 'The drill is over, but the report could not be written. You did nothing wrong.', detail);
  }

  // ---- the coach ----

  startCoach() {
    if (!this.takeSlot()) {
      return this.send({ type: 'error', code: 'busy', fatal: false, message: 'The coach is busy. Please try again in a few minutes.' });
    }
    this.phase = 'coach';
    const setup = this.coachSetup({ language: this.language.id, report: this.report });
    this.connect(setup, this.voices.coach, () => {
      this.beginTalking();
      this.send({ type: 'ready', phase: 'coach' });
      this.startTimer('phase', this.limits.coachMs, () => this.endCoach());
    });
  }

  endCoach() {
    this.closeTurn('caller');
    this.closeTurn('you');
    this.send({ type: 'coach_ended' });
    this.finish();
  }

  // ---- the voice connection, shared by both ----

  connect(setup, voice, onOpen) {
    this.talking = false;
    this.startTimer('phase', this.limits.connectMs, () => this.onUpstreamLost({
      code: 'upstream', message: 'The voice service took too long to answer. Please try again.', detail: 'connect timeout',
    }));
    const live = this.openLive({ ...setup, voice, languageCode: this.language.languageCode, vocabulary: VOCABULARY });
    this.live = live;

    // After disconnect() this.live has changed, so late events from an old connection do nothing.
    const on = (event, handler) => live.on(event, (value) => {
      if (this.live === live) handler(value);
    });
    on('open', onOpen);
    on('audio', (pcm) => this.onCallerAudio(pcm));
    on('said', (text) => this.onSaid(text));
    on('heard', (text) => this.onHeard(text));
    on('interrupted', () => this.onInterrupted());
    on('turnComplete', () => this.onTurnComplete());
    on('toolCall', (call) => this.onToolCall(call));
    on('error', (error) => this.onUpstreamLost(error));
    on('closed', ({ code }) => this.onUpstreamLost({
      code: 'upstream', message: 'The voice connection dropped.', detail: `closed ${code}`,
    }));
  }

  beginTalking() {
    this.talking = true;
    this.talkStart = this.clock.now();
    this.playingUntil = this.talkStart;
    this.micBytes = 0;
    this.staleUntil = 0;
    this.wasInterrupted = false;
    this.pendingReason = null;
    this.toolWasSpoken = false;
  }

  isTalking() {
    return this.talking && this.live !== null;
  }

  disconnect() {
    const live = this.live;
    this.live = null;
    this.talking = false;
    this.clearTimers();
    live?.close();
    if (this.hasSlot) this.slots.release();
    this.hasSlot = false;
  }

  takeSlot() {
    this.hasSlot = this.slots.acquire();
    return this.hasSlot;
  }

  onUpstreamLost({ code = 'upstream', message, detail = '' }) {
    this.log(`voice service: ${code} ${detail}`);
    if (this.phase === 'connecting') return this.fail(code, message);
    if (this.phase === 'call' && this.pendingReason) return this.endCall(this.pendingReason);
    this.send({ type: 'error', code, message, fatal: false });
    if (this.phase === 'call') this.endCall('connection_lost');
    else this.endCoach();
  }

  onCallerAudio(pcm) {
    if (this.isStale() || this.toolWasSpoken) return;
    // Audio arrives faster than it plays, so work out when the browser will finish playing it.
    this.playingUntil = Math.max(this.playingUntil, this.clock.now()) + pcm.length / SPEAKER_BYTES_PER_MS;
    this.sendAudio(pcm);
    if (this.pendingReason) this.endAfterLastWords();
  }

  onSaid(text) {
    if (this.isStale() || this.toolWasSpoken) return;
    const spoken = SPOKEN_TOOL.exec(text);
    if (spoken && this.phase === 'call') {
      const before = text.slice(0, spoken.index);
      if (before.trim()) this.addToTurn('caller', before);
      this.toolWasSpoken = true; // nothing useful follows, so stop showing and playing it
      this.log('the model spoke its tool call; ending the call from the text');
      return this.onToolCall({ name: 'end_call', args: { reason: spoken[1]?.toLowerCase() } });
    }
    this.wasInterrupted = false;
    // The caller is answering, so the person's last word is finished: show it before the answer.
    if (!this.open.caller && this.open.you) this.onWordPause(this.open.you);
    this.addToTurn('caller', text);
  }

  onHeard(text) {
    const mine = this.open.you;
    const longPause = mine && this.clock.now() - mine.lastMs > this.limits.newTurnGapMs;
    if (longPause && this.open.caller) this.closeTurn('you');
    const turn = this.addToTurn('you', text);
    if (this.phase !== 'call') return;
    // Checked here in code, on the whole turn, so the call ends even if the model ignores it.
    if (this.isSafeWord(turn.text)) this.endCall('safe_word');
    else if (this.isDistress(turn.text)) this.endCall('distress');
  }

  // Leftover audio of the cancelled sentence may still arrive. Drop it until the service closes that
  // turn, or for 700 ms: a new reply needs 1000 ms of silence first, so it is never cut.
  onInterrupted() {
    this.staleUntil = this.clock.now() + this.limits.staleMs;
    this.wasInterrupted = true;
    this.playingUntil = this.clock.now();
    this.closeTurn('caller');
    this.send({ type: 'interrupted' });
  }

  isStale() {
    return this.clock.now() < this.staleUntil;
  }

  onTurnComplete() {
    this.staleUntil = 0;
    this.closeTurn('caller');
    // After an interruption the person is still talking, so their turn stays open.
    if (!this.wasInterrupted) this.closeTurn('you');
    this.wasInterrupted = false;
    this.send({ type: 'turn_complete' });
  }

  onToolCall({ name, args }) {
    if (this.phase !== 'call' || name !== 'end_call' || this.pendingReason) return;
    this.pendingReason = TOOL_REASONS.includes(args?.reason) ? args.reason : 'caller_gave_up';
    this.flushDeadline = this.clock.now() + this.limits.flushMaxMs;
    this.endAfterLastWords();
  }

  // end_call often arrives while the last sentence is still being generated, so every new piece
  // of audio moves the ending back, up to flushMaxMs in total.
  endAfterLastWords() {
    const quietAt = Math.max(this.playingUntil, this.clock.now()) + this.limits.quietMs;
    const wait = Math.max(0, Math.min(quietAt, this.flushDeadline) - this.clock.now());
    this.startTimer('flush', wait, () => this.endCall(this.pendingReason));
  }

  // ---- turns and masked transcript ----

  addToTurn(role, text) {
    const now = this.clock.now();
    let turn = this.open[role];
    if (!turn) {
      turn = { role, text: '', unsent: '' };
      this.open[role] = turn;
      this.turns.push({ role, text: '', tMs: now - this.talkStart });
      turn.saved = this.turns.at(-1);
    }
    turn.text += text;
    turn.saved.text = turn.text;
    turn.unsent += text;
    turn.lastMs = now;
    this.showUpTo(turn, heldFrom(turn.unsent, this.mask));
    this.startTimer(role, this.limits.wordPauseMs, () => this.onWordPause(turn));
    return turn;
  }

  onWordPause(turn) {
    this.showUpTo(turn, heldFrom(turn.unsent, this.mask, true));
    // A number long enough to be masked can be shown as dots now. It also stays in `unsent`,
    // so if more digits follow, they are still masked together with these.
    if (this.mask(turn.unsent) !== turn.unsent) {
      this.sendTranscript(turn.role, turn.unsent);
      turn.shownAsDots = turn.unsent;
    }
  }

  closeTurn(role) {
    const turn = this.open[role];
    if (!turn) return;
    this.stopTimer(role);
    if (turn.unsent !== turn.shownAsDots) this.showUpTo(turn, turn.unsent.length);
    delete this.open[role];
  }

  showUpTo(turn, end) {
    this.sendTranscript(turn.role, turn.unsent.slice(0, end));
    turn.unsent = turn.unsent.slice(end);
  }

  sendTranscript(role, rawText) {
    const text = this.mask(rawText);
    if (role === 'caller' && this.phase === 'coach') role = 'coach';
    if (text) this.send({ type: 'transcript', role, text });
  }

  // ---- endings and timers ----

  fail(code, message, detail = '') {
    if (detail) this.log(`${code}: ${detail}`);
    this.send({ type: 'error', code, message, fatal: true });
    this.finish();
  }

  finish() {
    this.dispose();
    this.closeBrowser();
  }

  // Safe to call at any time and more than once.
  dispose() {
    this.phase = 'done';
    this.disconnect();
    this.turns = [];
    this.open = {};
  }

  startTimer(name, ms, fn) {
    this.stopTimer(name);
    this.timers.set(name, this.clock.setTimeout(() => {
      this.timers.delete(name);
      fn();
    }, ms));
  }

  stopTimer(name) {
    this.clock.clearTimeout(this.timers.get(name));
    this.timers.delete(name);
  }

  clearTimers() {
    for (const name of [...this.timers.keys()]) this.stopTimer(name);
  }
}
