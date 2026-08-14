'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { app, safeStorage } = require('electron');

const STORE_NAME = 'credentials.bin';
const META_NAME = 'install.json';

/** @type {null | {
 *  installId: string,
 *  apiKey: string,
 *  baseUrl: string,
 *  sttModel: string,
 *  chatModel: string,
 *  tier: 'sandbox' | 'live' | 'dev',
 *  provider: string,
 *  mintedAt: string
 * }} */
let cached = null;

function storePath() {
  return path.join(app.getPath('userData'), STORE_NAME);
}

function metaPath() {
  return path.join(app.getPath('userData'), META_NAME);
}

function getOrCreateInstallId() {
  try {
    if (fs.existsSync(metaPath())) {
      const meta = JSON.parse(fs.readFileSync(metaPath(), 'utf8'));
      if (meta?.installId && typeof meta.installId === 'string') return meta.installId;
    }
  } catch {
    /* ignore */
  }
  const installId = crypto.randomUUID();
  fs.mkdirSync(path.dirname(metaPath()), { recursive: true });
  fs.writeFileSync(
    metaPath(),
    JSON.stringify({ installId, createdAt: new Date().toISOString() }, null, 2),
    { encoding: 'utf8', mode: 0o600 }
  );
  return installId;
}

function loadCredentials() {
  if (cached) return cached;
  try {
    const file = storePath();
    if (!fs.existsSync(file)) return null;
    const buf = fs.readFileSync(file);
    let json;
    if (safeStorage.isEncryptionAvailable()) {
      json = safeStorage.decryptString(buf);
    } else {
      json = buf.toString('utf8');
    }
    const parsed = JSON.parse(json);
    if (!parsed?.apiKey) return null;
    cached = parsed;
    return cached;
  } catch (err) {
    console.warn('credentials load failed', err.message);
    return null;
  }
}

function saveCredentials(creds) {
  const payload = {
    installId: creds.installId || getOrCreateInstallId(),
    apiKey: String(creds.apiKey || '').trim(),
    baseUrl: String(creds.baseUrl || 'https://api.pyai.com/v1').replace(/\/$/, ''),
    sttModel: String(creds.sttModel || 'pyai-hear'),
    chatModel: String(creds.chatModel || 'pyai-nfuse'),
    tier: creds.tier || 'sandbox',
    provider: creds.provider || 'pyai',
    mintedAt: creds.mintedAt || new Date().toISOString(),
    expiresAt: creds.expiresAt ?? null,
  };
  if (!payload.apiKey) {
    throw new Error('Refusing to save empty API key');
  }

  fs.mkdirSync(path.dirname(storePath()), { recursive: true });
  const raw = JSON.stringify(payload);
  let out;
  if (safeStorage.isEncryptionAvailable()) {
    out = safeStorage.encryptString(raw);
  } else {
    console.warn('safeStorage unavailable — writing credentials with file mode 600 only');
    out = Buffer.from(raw, 'utf8');
  }
  fs.writeFileSync(storePath(), out, { mode: 0o600 });
  cached = payload;
  return payload;
}

function clearCredentials() {
  cached = null;
  try {
    if (fs.existsSync(storePath())) fs.unlinkSync(storePath());
  } catch {
    /* ignore */
  }
}

function hasCredentials() {
  return Boolean(loadCredentials()?.apiKey);
}

module.exports = {
  getOrCreateInstallId,
  loadCredentials,
  saveCredentials,
  clearCredentials,
  hasCredentials,
};
