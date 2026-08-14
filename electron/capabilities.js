'use strict';

const fs = require('fs');
const path = require('path');

const REGISTRY_PATH = path.join(__dirname, 'capabilities.json');

let cached = null;

function loadCapabilities() {
  if (cached) return cached;
  const raw = JSON.parse(fs.readFileSync(REGISTRY_PATH, 'utf8'));
  // Env overrides (one-edit / one-env model swap)
  if (process.env.PYAI_STT_MODEL) raw.stt.model = process.env.PYAI_STT_MODEL;
  if (process.env.PYAI_BASE_URL) {
    raw.stt.restBaseUrl = process.env.PYAI_BASE_URL.replace(/\/$/, '');
  }
  if (process.env.PYAI_STREAM_URL) {
    raw.stt.streamUrl = process.env.PYAI_STREAM_URL;
  }
  if (process.env.PYAI_CHAT_MODEL) {
    raw.cleanup.optionalLiveModel = process.env.PYAI_CHAT_MODEL;
  }
  cached = raw;
  return cached;
}

function reloadCapabilities() {
  cached = null;
  return loadCapabilities();
}

function maxSilentRemints() {
  return loadCapabilities().budgets?.maxSilentRemints ?? 3;
}

function buildStreamUrl(caps = loadCapabilities()) {
  const stt = caps.stt;
  const u = new URL(stt.streamUrl);
  u.searchParams.set('protocol', stt.protocol || 'pyai-hear-v1');
  u.searchParams.set('model', stt.model || 'pyai-hear');
  u.searchParams.set('language', stt.language || 'en');
  u.searchParams.set('sample_rate', String(stt.sampleRate || 16000));
  u.searchParams.set('encoding', stt.encoding || 'pcm16');
  u.searchParams.set('interim_results', stt.interimResults === false ? 'false' : 'true');
  u.searchParams.set('endpointing_ms', String(stt.endpointingMs || 400));
  return u.toString();
}

module.exports = {
  loadCapabilities,
  reloadCapabilities,
  buildStreamUrl,
  maxSilentRemints,
  REGISTRY_PATH,
};
