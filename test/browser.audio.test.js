import test from 'node:test';
import assert from 'node:assert/strict';
import { Downsampler, Framer, Upsampler, floatToPcm16, meterLevel, pcm16ToFloat, rms } from '../public/js/pcm.js';

const sine = (hz, rate, seconds = 1) => Float32Array.from({ length: rate * seconds }, (_, i) => Math.sin((2 * Math.PI * hz * i) / rate));

// Feeds the input in uneven pieces, as a browser would.
function inPieces(resampler, input, size = 1024) {
  const out = [];
  for (let i = 0; i < input.length; i += size) out.push(...resampler.process(input.subarray(i, i + size)));
  return Float32Array.from(out);
}

test('PCM16 is little-endian, clipped, and survives a round trip', () => {
  const bytes = new Uint8Array(floatToPcm16([1, -1, 2, 0]));
  assert.deepEqual([...bytes], [0xff, 0x7f, 0x00, 0x80, 0xff, 0x7f, 0, 0]);
  const back = pcm16ToFloat(floatToPcm16([0.5, -0.25]));
  assert.ok(Math.abs(back[0] - 0.5) < 0.001 && Math.abs(back[1] + 0.25) < 0.001);
  assert.equal(pcm16ToFloat(new ArrayBuffer(5)).length, 2);
});

for (const rate of [48000, 44100, 24000, 16000, 8000]) {
  test(`one second at ${rate} Hz becomes one second at 16000 Hz`, () => {
    const out = inPieces(new Downsampler(rate), sine(300, rate));
    assert.ok(Math.abs(out.length - 16000) <= 2, `${out.length} samples`);
    assert.ok(Math.abs(rms(out) - Math.SQRT1_2) < 0.02, 'a voice-range tone keeps its loudness');
  });
}

test('downsampling gives the same result however the input is cut up', () => {
  const input = sine(440, 44100);
  const whole = new Downsampler(44100).process(input);
  const pieces = inPieces(new Downsampler(44100), input, 333);
  assert.equal(whole.length, pieces.length);
  assert.ok(whole.every((s, i) => Math.abs(s - pieces[i]) < 1e-6));
});

test('averaging weakens tones that 16 kHz audio cannot hold', () => {
  const out = new Downsampler(48000).process(sine(15000, 48000));
  assert.ok(rms(out) < 0.2, 'picking every third sample would leave this at 0.7');
});

test('upsampling across chunks is smooth and keeps the length', () => {
  const out = inPieces(new Upsampler(24000, 48000), sine(300, 24000), 777);
  assert.ok(Math.abs(out.length - 48000) <= 2);
  const biggestStep = out.reduce((max, s, i) => (i ? Math.max(max, Math.abs(s - out[i - 1])) : 0), 0);
  assert.ok(biggestStep < 0.04, 'no click: this tone itself moves by 0.039 per sample');
});

test('framer hands out 40 ms frames and keeps the remainder', () => {
  const framer = new Framer(640);
  assert.equal(framer.push(new Float32Array(600)).length, 0);
  assert.equal(framer.push(new Float32Array(700)).length, 2);
  assert.equal(framer.used, 20);
});

test('meter is empty for silence and never passes 1', () => {
  assert.equal(meterLevel(rms(new Float32Array(100))), 0);
  assert.equal(meterLevel(1), 1);
});

// The real worklet file, run with a stand-in for the audio thread.
test('player waits for a cushion, plays in order, and goes silent at once when cleared', async () => {
  let Player;
  globalThis.sampleRate = 48000;
  globalThis.AudioWorkletProcessor = class { port = {}; };
  globalThis.registerProcessor = (name, cls) => { Player = cls; };
  await import('../public/worklets/player.js');

  const player = new Player();
  const post = (data) => player.port.onmessage({ data });
  const next = () => {
    const out = new Float32Array(128);
    assert.equal(player.process([], [[out]]), true);
    return out;
  };
  post(new Float32Array(2400).fill(0.5)); // 50 ms: not enough yet
  assert.equal(next()[0], 0);
  post(new Float32Array(2400).fill(0.5)); // now 100 ms
  assert.equal(next()[0], 0.5);
  post('clear');
  assert.ok(next().every((s) => s === 0), 'silent in the very next 3 ms block');

  post(new Float32Array(200).fill(0.5)); // a tiny reply still plays after at most 200 ms
  let heard = 0;
  for (let i = 0; i < 76; i++) heard += next().filter((s) => s > 0).length;
  assert.equal(heard, 200);
});
