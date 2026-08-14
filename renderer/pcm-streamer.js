'use strict';

/**
 * ScriptProcessor fallback for the AudioWorklet path. Downsamples Float32 to
 * PCM16 @ 16 kHz and emits ~20 ms frames (320 samples) with the frame's peak
 * amplitude, matching pcm-worklet.js's message shape.
 *
 * @param {number} inputRate
 * @param {(frame: ArrayBuffer, level: number) => void} onFrame
 */
export function createPcmStreamer(inputRate, onFrame) {
  const TARGET_RATE = 16000;
  const FRAME_SAMPLES = 320;
  const step = Math.max(1, inputRate / TARGET_RATE);
  let acc = 0;
  const frame = new Int16Array(FRAME_SAMPLES);
  let n = 0;
  let peak = 0;

  return {
    push(float32) {
      for (let i = 0; i < float32.length; i += 1) {
        acc += 1;
        if (acc < step) continue;
        acc -= step;

        const sample = Math.max(-1, Math.min(1, float32[i]));
        const mag = sample < 0 ? -sample : sample;
        if (mag > peak) peak = mag;

        frame[n] = sample < 0 ? Math.round(sample * 0x8000) : Math.round(sample * 0x7fff);
        n += 1;

        if (n === FRAME_SAMPLES) {
          onFrame(frame.slice().buffer, peak);
          n = 0;
          peak = 0;
        }
      }
    },
  };
}
