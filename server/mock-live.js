import { EventEmitter } from 'node:events';

// A scripted stand-in for live.js: same events, no network, a soft tone instead of a voice.

const CALLER_LINES = [
  'Namaste, main Officer Rana bol raha hoon, Kendriya Parcel Jaanch Vibhag se.',
  'Aapke naam ka ek parcel pakda gaya hai, usme illegal saamaan mila hai.',
  'Phone mat kaatiye. Yeh baat ghar mein kisi ko mat bataiye.',
  'Case band karna hai to screen par jo OTP hai, woh turant bataiye.',
  'Theek hai, aap sahyog nahi kar rahe. Hum phir call karenge.',
];
const COACH_LINES = [
  'Namaste, ab drill khatam ho gayi hai. Aap bilkul surakshit hain.',
  'Asli officer kabhi phone par OTP ya paise nahi maangte.',
  'Agli baar bas phone kaat dijiye, aur 1930 par call kijiye.',
];

const RATE = 24_000;
const CHUNK_MS = 100;
const MS_PER_WORD = 300;
const WAIT_FOR_REPLY_MS = 5000;
const LOUD = 1500; // average sample size of speech; room noise is usually far below this
const LOUD_FRAMES_TO_INTERRUPT = 3;
const SILENCE_MS = 700;

function toneChunk(index) {
  const samples = (RATE * CHUNK_MS) / 1000;
  const pcm = Buffer.alloc(samples * 2);
  for (let i = 0; i < samples; i += 1) {
    const time = (index * samples + i) / RATE;
    const fade = Math.sin((Math.PI * i) / samples); // each chunk swells and fades, a little like syllables
    pcm.writeInt16LE(Math.round(1800 * fade * Math.sin(2 * Math.PI * 220 * time)), i * 2);
  }
  return pcm;
}

function loudness(pcm) {
  let sum = 0;
  for (let i = 0; i + 1 < pcm.length; i += 2) sum += Math.abs(pcm.readInt16LE(i));
  return sum / Math.max(1, pcm.length / 2);
}

// `speed` makes tests quicker: 20 means twenty times faster than real time.
export function openLive({ tools, speed = 1 }) {
  const live = new EventEmitter();
  const isCoach = !tools?.length;
  const lines = isCoach ? COACH_LINES : CALLER_LINES;
  let lineIndex = 0;
  let speaking = false;
  let closed = false;
  let timer = null;
  let loudFrames = 0;
  let personTalking = false;

  // Only one thing is ever scheduled: the next chunk, or the next line.
  const next = (fn, ms) => {
    clearTimeout(timer);
    timer = setTimeout(fn, ms / speed);
  };

  function speakNextLine() {
    if (lineIndex >= lines.length) {
      speaking = false;
      if (!isCoach) live.emit('toolCall', { name: 'end_call', args: { reason: 'caller_gave_up' } });
      return;
    }
    speaking = true;
    const words = lines[lineIndex].split(' ');
    lineIndex += 1;
    const chunksPerWord = MS_PER_WORD / CHUNK_MS;
    let chunk = 0;

    const step = () => {
      if (closed) return;
      if (chunk % chunksPerWord === 0) live.emit('said', `${words[chunk / chunksPerWord]} `);
      live.emit('audio', toneChunk(chunk));
      chunk += 1;
      if (chunk < words.length * chunksPerWord) return next(step, CHUNK_MS);
      speaking = false;
      live.emit('turnComplete');
      next(speakNextLine, isCoach ? 600 : WAIT_FOR_REPLY_MS);
    };
    step();
  }

  function stopSpeaking() {
    if (!speaking) return;
    speaking = false;
    live.emit('interrupted');
    live.emit('turnComplete');
  }

  live.sendText = () => {
    if (closed) return;
    stopSpeaking();
    next(speakNextLine, SILENCE_MS);
  };

  live.sendAudio = (pcm) => {
    if (closed) return;
    if (loudness(pcm) < LOUD) {
      loudFrames = 0;
      return;
    }
    loudFrames += 1;
    if (loudFrames < LOUD_FRAMES_TO_INTERRUPT) return;
    if (!personTalking) {
      personTalking = true;
      stopSpeaking();
      live.emit('heard', '(mock: aapki awaaz suni) ');
    }
    // Every loud frame pushes the next line back, so it starts once the person goes quiet.
    next(() => {
      personTalking = false;
      speakNextLine();
    }, SILENCE_MS);
  };

  live.close = () => {
    closed = true;
    clearTimeout(timer);
  };

  next(() => {
    live.emit('open');
    if (!closed) speakNextLine();
  }, 300);

  return live;
}
