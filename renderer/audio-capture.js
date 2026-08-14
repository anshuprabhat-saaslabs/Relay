'use strict';

import { createPcmStreamer } from './pcm-streamer.js';

/**
 * Microphone capture.
 *
 * Lifecycle matters here for trust, not just performance. The previous version
 * called getUserMedia at module load and never released the stream, so macOS
 * showed the orange recording indicator permanently — from launch, before the
 * user had dictated anything. Now the stream is acquired when a session
 * starts and released after `keepWarmMs` of inactivity, which keeps a
 * follow-up dictation instant without leaving the mic held open all day.
 */

/** @type {MediaStream | null} */
let mediaStream = null;
/** @type {AudioContext | null} */
let audioContext = null;
/** @type {AudioWorkletNode | ScriptProcessorNode | null} */
let captureNode = null;
/** @type {GainNode | null} */
let muteNode = null;
/** @type {ReturnType<typeof setTimeout> | null} */
let releaseTimer = null;

let keepWarmMs = 20000;
let deviceId = '';
/** @type {(level: number) => void} */
let onLevel = () => {};

function constraints() {
  /** @type {MediaTrackConstraints} */
  const audio = {
    channelCount: 1,
    // The transcription model wants the raw signal; browser DSP fights it.
    echoCancellation: false,
    noiseSuppression: false,
    autoGainControl: false,
  };
  if (deviceId) audio.deviceId = { exact: deviceId };
  return { audio };
}

/**
 * @param {{ keepWarmMs?: number, deviceId?: string, onLevel?: (level: number) => void }} opts
 */
export function configureCapture(opts = {}) {
  if (Number.isFinite(opts.keepWarmMs)) keepWarmMs = opts.keepWarmMs;
  if (typeof opts.deviceId === 'string' && opts.deviceId !== deviceId) {
    deviceId = opts.deviceId;
    // Force re-acquisition so the new device takes effect next session.
    releaseMic();
  }
  if (typeof opts.onLevel === 'function') onLevel = opts.onLevel;
}

function cancelRelease() {
  if (!releaseTimer) return;
  clearTimeout(releaseTimer);
  releaseTimer = null;
}

/** Fully drop the mic so the macOS recording indicator goes out. */
export function releaseMic() {
  cancelRelease();
  if (!mediaStream) return;
  for (const track of mediaStream.getTracks()) {
    try {
      track.stop();
    } catch {
      /* already ended */
    }
  }
  mediaStream = null;
}

function scheduleRelease() {
  cancelRelease();
  if (keepWarmMs <= 0) {
    releaseMic();
    return;
  }
  releaseTimer = setTimeout(releaseMic, keepWarmMs);
}

async function acquireMic() {
  cancelRelease();
  if (mediaStream && mediaStream.active) return mediaStream;

  try {
    mediaStream = await navigator.mediaDevices.getUserMedia(constraints());
  } catch (err) {
    // A remembered device that has since been unplugged must not be fatal.
    if (deviceId && (err.name === 'OverconstrainedError' || err.name === 'NotFoundError')) {
      deviceId = '';
      mediaStream = await navigator.mediaDevices.getUserMedia(constraints());
    } else {
      throw err;
    }
  }
  return mediaStream;
}

export function stopCapture() {
  if (captureNode) {
    try {
      captureNode.disconnect();
    } catch {
      /* ignore */
    }
    if ('onaudioprocess' in captureNode) {
      captureNode.onaudioprocess = null;
    }
    captureNode = null;
  }
  if (muteNode) {
    try {
      muteNode.disconnect();
    } catch {
      /* ignore */
    }
    muteNode = null;
  }
  if (audioContext) {
    audioContext.close().catch(() => {});
    audioContext = null;
  }
  onLevel(0);
  scheduleRelease();
}

export function isCapturing() {
  return Boolean(captureNode);
}

function connectMute(source, node, ctx) {
  muteNode = ctx.createGain();
  muteNode.gain.value = 0;
  source.connect(node);
  node.connect(muteNode);
  muteNode.connect(ctx.destination);
}

async function startWorkletCapture(ctx, source, isSessionActive) {
  await ctx.audioWorklet.addModule('pcm-worklet.js');
  const node = new AudioWorkletNode(ctx, 'pcm-capture');
  node.port.onmessage = (event) => {
    if (!isSessionActive()) return;
    const { pcm, level } = event.data;
    window.relay.sendPcm(pcm);
    onLevel(level);
  };
  connectMute(source, node, ctx);
  captureNode = node;
}

function startScriptProcessorCapture(ctx, source, isSessionActive) {
  const streamer = createPcmStreamer(ctx.sampleRate || 48000, (arrayBuffer, level) => {
    window.relay.sendPcm(arrayBuffer);
    onLevel(level);
  });
  const processor = ctx.createScriptProcessor(1024, 1, 1);
  processor.onaudioprocess = (event) => {
    if (!isSessionActive()) return;
    streamer.push(event.inputBuffer.getChannelData(0));
  };
  connectMute(source, processor, ctx);
  captureNode = processor;
}

/**
 * Capture mic audio and send PCM16 frames to the main process.
 * @param {() => boolean} isSessionActive
 */
export async function startCapture(isSessionActive) {
  stopCapture();
  cancelRelease();
  const stream = await acquireMic();

  try {
    audioContext = new AudioContext({ sampleRate: 16000, latencyHint: 'interactive' });
  } catch {
    audioContext = new AudioContext({ latencyHint: 'interactive' });
  }

  const source = audioContext.createMediaStreamSource(stream);
  if (audioContext.state === 'suspended') {
    await audioContext.resume();
  }

  try {
    await startWorkletCapture(audioContext, source, isSessionActive);
  } catch {
    startScriptProcessorCapture(audioContext, source, isSessionActive);
  }
}
