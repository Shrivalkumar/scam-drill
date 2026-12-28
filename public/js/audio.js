// Microphone in, caller's voice out. One AudioSession per call; it is thrown away afterwards.
import { Downsampler, Framer, Upsampler, VOICE_RATE, floatToPcm16, meterLevel, pcm16ToFloat, rms } from './pcm.js';

const MIC_OPTIONS = {
  audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 },
};

// Turns the browser's error into one of our own codes. Each has its own advice in text.js.
export function micProblem(error) {
  if (!globalThis.isSecureContext) return 'mic_insecure';
  if (error?.name === 'NotAllowedError' || error?.name === 'SecurityError') return 'mic_denied';
  if (error?.name === 'NotFoundError' || error?.name === 'OverconstrainedError') return 'mic_missing';
  if (error?.name === 'NotReadableError' || error?.name === 'AbortError') return 'mic_busy';
  return 'mic_failed';
}

export class AudioSession {
  // Construct this directly inside a tap handler: Safari only allows sound that starts from a tap.
  // onFrame(ArrayBuffer): 40 ms of PCM16 at 16 kHz. onBlocked(boolean): the browser paused our sound.
  constructor({ onFrame, onBlocked, onMicLost }) {
    this.onFrame = onFrame;
    this.onMicLost = onMicLost;
    this.stopped = false;
    if (navigator.audioSession) navigator.audioSession.type = 'play-and-record'; // Safari on iPhone
    // No sampleRate is requested. Browsers may ignore it, so we read the real one instead.
    this.context = new (window.AudioContext || window.webkitAudioContext)();
    this.context.onstatechange = () => {
      if (!this.stopped) onBlocked(this.context.state !== 'running');
    };
    this.resume();
  }

  // iPhone calls, Siri or locking the screen can suspend sound. Call this again from a tap.
  resume() {
    return this.context.resume().catch(() => {});
  }

  get blocked() {
    return this.context.state !== 'running';
  }

  async openSpeaker() {
    // Insecure pages have no AudioWorklet at all, so give a clear reason instead of a crash.
    if (!this.context.audioWorklet) throw Object.assign(new Error('No AudioWorklet'), { code: 'audio_unsupported' });
    await this.context.audioWorklet.addModule('/worklets/player.js');
    if (this.stopped) return;
    this.upsampler = new Upsampler(VOICE_RATE, this.context.sampleRate);
    this.player = new AudioWorkletNode(this.context, 'player', { numberOfInputs: 0, outputChannelCount: [1] });
    this.voiceMeter = this.context.createAnalyser();
    this.voiceMeter.fftSize = 512;
    this.player.connect(this.voiceMeter).connect(this.context.destination);
  }

  async openMic() {
    if (!navigator.mediaDevices?.getUserMedia) throw new Error('No microphone access on this page');
    const stream = await navigator.mediaDevices.getUserMedia(MIC_OPTIONS);
    this.stream = stream;
    if (this.stopped) return this.releaseMic(); // cancelled while the permission box was open
    stream.getAudioTracks()[0].onended = () => {
      if (!this.stopped) this.onMicLost();
    };
    await this.context.audioWorklet.addModule('/worklets/capture.js');
    if (this.stopped) return;

    const downsampler = new Downsampler(this.context.sampleRate);
    const framer = new Framer();
    const source = this.context.createMediaStreamSource(stream);
    const lowPass = this.context.createBiquadFilter(); // 16 kHz audio cannot hold anything above 8 kHz
    lowPass.type = 'lowpass';
    lowPass.frequency.value = 7000;
    this.micMeter = this.context.createAnalyser();
    this.micMeter.fftSize = 512;
    this.capture = new AudioWorkletNode(this.context, 'capture');
    this.capture.port.onmessage = ({ data }) => {
      for (const frame of framer.push(downsampler.process(data))) this.onFrame(floatToPcm16(frame));
    };
    source.connect(this.micMeter);
    // The capture node outputs silence. It is connected to the speaker only so browsers keep it running.
    source.connect(lowPass).connect(this.capture).connect(this.context.destination);
  }

  play(pcm16) {
    if (this.stopped || !this.player) return;
    const samples = this.upsampler.process(pcm16ToFloat(pcm16));
    this.player.port.postMessage(samples, [samples.buffer]);
  }

  // The person spoke over the caller: drop everything queued. Takes effect in a few milliseconds.
  clear() {
    this.player?.port.postMessage('clear');
    this.upsampler?.reset();
  }

  levels() {
    return { voice: level(this.voiceMeter), mic: level(this.micMeter) };
  }

  get hasMic() {
    return Boolean(this.capture) && !this.stopped;
  }

  releaseMic() {
    this.stream?.getTracks().forEach((track) => track.stop());
  }

  // Hang up. Disconnecting comes first because it silences the speaker without waiting for anything.
  stop() {
    if (this.stopped) return;
    this.stopped = true;
    this.voiceMeter?.disconnect();
    if (this.capture) this.capture.port.onmessage = null;
    this.releaseMic();
    this.context.close().catch(() => {});
    if (navigator.audioSession) navigator.audioSession.type = 'auto';
  }
}

function level(analyser) {
  if (!analyser) return 0;
  const samples = new Float32Array(analyser.fftSize);
  analyser.getFloatTimeDomainData(samples);
  return meterLevel(rms(samples));
}
