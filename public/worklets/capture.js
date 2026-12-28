// Runs on the browser's audio thread. It only copies microphone samples to the main thread,
// in blocks of about 20 ms. Resampling happens there (js/pcm.js), where it can be tested.
class Capture extends AudioWorkletProcessor {
  constructor() {
    super();
    this.block = new Float32Array(1024);
    this.used = 0;
  }

  process(inputs) {
    const channel = inputs[0][0];
    if (!channel) return true; // microphone not delivering yet
    for (const sample of channel) {
      this.block[this.used++] = sample;
      if (this.used === this.block.length) {
        this.port.postMessage(this.block.slice());
        this.used = 0;
      }
    }
    return true; // keep running. Outputs stay silent, so you never hear yourself.
  }
}

registerProcessor('capture', Capture);
