import test from 'node:test';
import assert from 'node:assert/strict';

// The player normally runs on the browser's audio thread. These three globals stand in for it.
let Player;
globalThis.sampleRate = 1000; // makes the jitter buffer 100 samples
globalThis.AudioWorkletProcessor = class { port = {}; };
globalThis.registerProcessor = (_name, type) => { Player = type; };
await import('../public/worklets/player.js');

function play(player, length = 128) {
  const out = new Float32Array(length);
  player.process([], [[out]]);
  return out;
}

test('an empty chunk does not break playback', () => {
  const player = new Player();
  player.port.onmessage({ data: new Float32Array(0) });
  player.port.onmessage({ data: new Float32Array(128).fill(0.5) });
  assert.ok(play(player).every((sample) => sample === 0.5));
});

test('clear goes silent at once, and later audio plays', () => {
  const player = new Player();
  player.port.onmessage({ data: new Float32Array(500).fill(0.5) });
  assert.equal(play(player)[0], 0.5);
  player.port.onmessage({ data: 'clear' });
  assert.ok(play(player).every((sample) => sample === 0));
  player.port.onmessage({ data: new Float32Array(128).fill(0.25) });
  assert.equal(play(player)[0], 0.25);
});
