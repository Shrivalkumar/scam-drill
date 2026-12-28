// Runs on the browser's audio thread. Plays queued chunks of the caller's voice.
//
// Network audio arrives unevenly, so we wait until about 100 ms is queued before starting
// (a jitter buffer). If the queue runs dry we play silence and wait again.
// Messages in: a Float32Array to queue, or the string 'clear' to go silent at once.
class Player extends AudioWorkletProcessor {
  constructor() {
    super();
    this.cushion = Math.round(sampleRate * 0.1); // sampleRate is a global on this thread
    this.empty();
    this.port.onmessage = ({ data }) => {
      if (data === 'clear') return this.empty();
      if (data.length === 0) return; // an empty chunk would never be finished, and block the queue
      this.chunks.push(data);
      this.queued += data.length;
    };
  }

  empty() {
    this.chunks = [];
    this.offset = 0; // position inside chunks[0]
    this.queued = 0;
    this.playing = false;
    this.waited = 0;
  }

  process(inputs, outputs) {
    const out = outputs[0][0]; // already filled with zeros, which is silence
    if (!this.playing) {
      if (this.queued === 0) return true;
      this.waited += out.length;
      // Also start after a short wait, so a very short reply ("Haan?") is not held forever.
      if (this.queued < this.cushion && this.waited < this.cushion * 2) return true;
      this.playing = true;
      this.waited = 0;
    }
    for (let i = 0; i < out.length; i++) {
      if (this.queued === 0) {
        this.playing = false;
        break;
      }
      out[i] = this.chunks[0][this.offset++];
      this.queued--;
      if (this.offset === this.chunks[0].length) {
        this.chunks.shift();
        this.offset = 0;
      }
    }
    return true;
  }
}

registerProcessor('player', Player);
