'use strict';

const { loadCredentials } = require('./credentials');
const { loadCapabilities } = require('./capabilities');

/**
 * Resolve STT config.
 * Priority: PYAI_API_KEY env (dev override) → encrypted sandbox store → none.
 */
function getSttConfig() {
  const caps = loadCapabilities();
  const defaultBase = caps.stt.restBaseUrl || 'https://api.pyai.com/v1';
  const defaultStt = caps.stt.model || 'pyai-hear';
  const defaultChat = caps.cleanup.optionalLiveModel || 'pyai-nfuse';

  const envKey = String(process.env.PYAI_API_KEY || '').trim();
  if (envKey) {
    return {
      apiKey: envKey,
      hasApiKey: true,
      baseUrl: (process.env.PYAI_BASE_URL || defaultBase).replace(/\/$/, ''),
      sttModel: process.env.PYAI_STT_MODEL || defaultStt,
      chatModel: process.env.PYAI_CHAT_MODEL || defaultChat,
      streamUrl: process.env.PYAI_STREAM_URL || caps.stt.streamUrl,
      provider: 'pyai',
      tier: envKey.startsWith('pyai_live_') ? 'live' : 'sandbox',
      source: 'env',
      capabilities: caps,
    };
  }

  const creds = loadCredentials();
  if (creds?.apiKey && creds.provider === 'pyai') {
    return {
      apiKey: creds.apiKey,
      hasApiKey: true,
      baseUrl: (creds.baseUrl || defaultBase).replace(/\/$/, ''),
      sttModel: creds.sttModel || defaultStt,
      chatModel: creds.chatModel || defaultChat,
      streamUrl: caps.stt.streamUrl,
      provider: 'pyai',
      tier: creds.tier || 'sandbox',
      source: 'sandbox-store',
      capabilities: caps,
    };
  }

  return {
    apiKey: '',
    hasApiKey: false,
    baseUrl: defaultBase,
    sttModel: defaultStt,
    chatModel: defaultChat,
    streamUrl: caps.stt.streamUrl,
    provider: 'none',
    tier: 'none',
    source: 'none',
    capabilities: caps,
  };
}

module.exports = { getSttConfig };
