// Pure audio maths. No DOM, no Web Audio, so every function here can be unit tested.

export const MIC_RATE = 16000; // what the server expects from us
export const VOICE_RATE = 24000; // what the server sends to us
export const FRAME_SAMPLES = 640; // 40 ms at 16 kHz

// Web Audio uses floats from -1 to 1. The network uses 16-bit little-endian integers.
export function floatToPcm16(floats) {
  const buffer = new ArrayBuffer(floats.length * 2);
  const view = new DataView(buffer);
  for (let i = 0; i < floats.length; i++) {
    const s = Math.max(-1, Math.min(1, floats[i]));
    view.setInt16(i * 2, Math.round(s < 0 ? s * 32768 : s * 32767), true);
  }
  return buffer;
}

export function pcm16ToFloat(buffer) {
  const view = new DataView(buffer);
  const floats = new Float32Array(Math.floor(buffer.byteLength / 2)); // a stray odd byte is ignored
  for (let i = 0; i < floats.length; i++) floats[i] = view.getInt16(i * 2, true) / 32768;
  return floats;
}

// Loudness of a block, 0 (silence) to 1. Used by the speaking indicator.
export function rms(floats) {
  if (!floats.length) return 0;
  let sum = 0;
  for (const s of floats) sum += s * s;
  return Math.sqrt(sum / floats.length);
}

// Speech is quiet as raw RMS (about 0.02 to 0.2), so a square root lifts it into a 0..1 meter.
export function meterLevel(value) {
  return Math.min(1, 2 * Math.sqrt(Math.max(0, value - 0.002)));
}

// Microphone rate (often 48000 or 44100) down to 16000.
// Each output sample is the average of the slice of input it covers. Averaging, rather than
// picking every third sample, keeps high frequencies from folding back as noise.
// State is kept between calls, so blocks join without clicks and no samples are lost.
export class Downsampler {
  constructor(fromRate, toRate = MIC_RATE) {
    this.ratio = fromRate / toRate; // input samples per output sample
    this.sum = 0;
    this.filled = 0; // how much of the current output sample is covered so far
  }

  process(input) {
    const out = [];
    for (const sample of input) {
      let left = 1; // the part of this input sample not used yet
      while (this.filled + left >= this.ratio - 1e-9) {
        const used = this.ratio - this.filled;
        out.push((this.sum + sample * used) / this.ratio);
        left = Math.max(0, left - used);
        this.sum = 0;
        this.filled = 0;
        if (left < 1e-9) break;
      }
      if (left >= 1e-9) {
        this.sum += sample * left;
        this.filled += left;
      }
    }
    return Float32Array.from(out);
  }
}

// Caller voice from 24000 up to the speaker's rate, by drawing a straight line between samples.
export class Upsampler {
  constructor(fromRate, toRate) {
    this.step = fromRate / toRate; // how far we move through the input for each output sample
    this.reset();
  }

  reset() {
    this.position = 0;
    this.previous = null; // last sample of the previous chunk, so chunks join smoothly
  }

  process(input) {
    if (!input.length) return new Float32Array(0);
    let joined = input;
    if (this.previous !== null) {
      joined = new Float32Array(input.length + 1);
      joined[0] = this.previous;
      joined.set(input, 1);
    }
    const out = [];
    while (this.position < joined.length - 1) {
      const i = Math.floor(this.position);
      const fraction = this.position - i;
      out.push(joined[i] + (joined[i + 1] - joined[i]) * fraction);
      this.position += this.step;
    }
    this.position -= joined.length - 1;
    this.previous = joined[joined.length - 1];
    return Float32Array.from(out);
  }
}

// Collects samples of any length and hands back complete 40 ms frames.
export class Framer {
  constructor(size = FRAME_SAMPLES) {
    this.frame = new Float32Array(size);
    this.used = 0;
  }

  push(samples) {
    const frames = [];
    for (const sample of samples) {
      this.frame[this.used++] = sample;
      if (this.used === this.frame.length) {
        frames.push(this.frame.slice());
        this.used = 0;
      }
    }
    return frames;
  }
}
