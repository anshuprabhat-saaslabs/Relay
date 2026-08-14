'use strict';

/**
 * Downsample to PCM16 @ 16 kHz and emit 20 ms frames on the audio thread so
 * the overlay's JS thread is never in the live path.
 *
 * Each frame carries the peak amplitude alongside the samples: the waveform
 * needs a level 50×/sec, and deriving it here costs one comparison per sample
 * we already touch, versus a second pass (or a main-process round trip) later.
 */
class PcmCaptureProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.targetRate = 16000;
    this.frameSamples = 320;
    this.frame = new Int16Array(this.frameSamples);
    this.filled = 0;
    this.acc = 0;
    this.peak = 0;
    this.step = Math.max(1, sampleRate / this.targetRate);
  }

  process(inputs) {
    const channel = inputs[0] && inputs[0][0];
    if (!channel) return true;

    for (let i = 0; i < channel.length; i += 1) {
      this.acc += 1;
      if (this.acc < this.step) continue;
      this.acc -= this.step;

      const sample = Math.max(-1, Math.min(1, channel[i]));
      const mag = sample < 0 ? -sample : sample;
      if (mag > this.peak) this.peak = mag;

      this.frame[this.filled] =
        sample < 0 ? Math.round(sample * 0x8000) : Math.round(sample * 0x7fff);
      this.filled += 1;

      if (this.filled === this.frameSamples) {
        const copy = this.frame.slice();
        this.port.postMessage({ pcm: copy.buffer, level: this.peak }, [copy.buffer]);
        this.filled = 0;
        this.peak = 0;
      }
    }
    return true;
  }
}

registerProcessor('pcm-capture', PcmCaptureProcessor);
