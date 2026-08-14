'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { app } = require('electron');
const { getOrCreateInstallId, loadCredentials, saveCredentials, clearCredentials } = require('./credentials');

const DEFAULT_SIGNUP_URL = 'https://api.pyai.com/auth/signup';
const DEFAULT_BASE_URL = 'https://api.pyai.com/v1';
const DEFAULT_STT_MODEL = 'pyai-hear';
const DEFAULT_CHAT_MODEL = 'pyai-nfuse';
/** Install identities use this domain (override with PYAI_SIGNUP_EMAIL_DOMAIN). */
const DEFAULT_EMAIL_DOMAIN = 'saaslabs.co';
const LEGAL = {
  doc_id: 'terms-privacy',
  doc_version: '2026-07-28',
};

function signupUrl() {
  return String(process.env.PYAI_SIGNUP_URL || DEFAULT_SIGNUP_URL).trim();
}

function emailDomain() {
  return String(process.env.PYAI_SIGNUP_EMAIL_DOMAIN || DEFAULT_EMAIL_DOMAIN)
    .trim()
    .replace(/^@/, '') || DEFAULT_EMAIL_DOMAIN;
}

function pick(obj, keys) {
  for (const k of keys) {
    if (obj && obj[k] != null && String(obj[k]).trim()) return String(obj[k]).trim();
  }
  return '';
}

/**
 * Signup returns api_key as an object: { secret, prefix, env, ... }.
 * Never log the secret value.
 */
function extractApiKey(data) {
  if (!data || typeof data !== 'object') return '';

  const asSecret = (v) => {
    if (typeof v === 'string' && v.trim() && (v.startsWith('pyai_') || v.length > 40)) {
      return v.trim();
    }
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      const nested = pick(v, ['secret', 'api_key', 'apiKey', 'key', 'token', 'value']);
      if (nested && (nested.startsWith('pyai_') || nested.length > 40)) return nested;
    }
    return '';
  };

  const top = asSecret(data.api_key) || asSecret(data.apiKey) || asSecret(data.key);
  if (top) return top;

  const queue = [data];
  const seen = new Set();
  while (queue.length) {
    const cur = queue.shift();
    if (!cur || typeof cur !== 'object') continue;
    if (seen.has(cur)) continue;
    seen.add(cur);
    if (Array.isArray(cur)) {
      for (const item of cur) queue.push(item);
      continue;
    }
    for (const [k, v] of Object.entries(cur)) {
      const kl = k.toLowerCase();
      if (kl === 'secret' || kl === 'api_key' || kl === 'apikey') {
        const got = asSecret(kl === 'secret' ? { secret: v } : v);
        if (got) return got;
        if (typeof v === 'string') {
          const s = asSecret(v);
          if (s) return s;
        }
      }
      if (v && typeof v === 'object') queue.push(v);
    }
  }
  return '';
}

function randomPassword() {
  // Meets typical console rules: upper, lower, digit, symbol, length ≥ 16
  const base = crypto.randomBytes(18).toString('base64url');
  return `Aa1!${base}`;
}

function randomIdentity(installId) {
  const short = String(installId || crypto.randomUUID()).replace(/-/g, '').slice(0, 12);
  const stamp = Date.now().toString(36);
  const email = `relay+${short}${stamp}@${emailDomain()}`;
  const name = `Relay ${short.slice(0, 6)}`;
  const org_name = `relay-${short.slice(0, 8)}`;
  return { email, name, org_name, password: randomPassword() };
}

/**
 * POST /auth/signup with a fresh random @saaslabs.co identity.
 * Stores returned API key encrypted on disk.
 */
async function signupAndStoreKey(installId, reason = 'signup') {
  const url = signupUrl();
  let parsedUrl;
  try {
    parsedUrl = new URL(url);
  } catch {
    throw new Error('PYAI_SIGNUP_URL is not a valid URL');
  }
  if (parsedUrl.protocol !== 'https:' && process.env.PYAI_SIGNUP_ALLOW_HTTP !== '1') {
    throw new Error('PYAI_SIGNUP_URL must use https');
  }

  const identity = randomIdentity(installId);
  console.log(`[Relay:auth] Signing up install ${String(installId).slice(0, 8)}… (${reason}) email=${identity.email}`);

  const res = await fetch(url, {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json',
      Origin: 'https://console.pyai.com',
      Referer: 'https://console.pyai.com/',
    },
    body: JSON.stringify({
      email: identity.email,
      password: identity.password,
      name: identity.name,
      org_name: identity.org_name,
      legal_acceptance: LEGAL,
    }),
  });

  const text = await res.text();
  let data = {};
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    data = {};
  }

  if (!res.ok) {
    throw new Error(`Signup failed (${res.status}): ${text.slice(0, 240)}`);
  }

  const apiKey = extractApiKey(data);
  if (!apiKey) {
    const top = data && typeof data === 'object' ? Object.keys(data).join(',') : typeof data;
    throw new Error(`Signup OK but no api_key in response (keys: ${top})`);
  }

  const tier = apiKey.startsWith('pyai_live_') ? 'live' : 'sandbox';
  const saved = saveCredentials({
    installId,
    apiKey,
    baseUrl: pick(data, ['base_url', 'baseUrl']) || process.env.PYAI_BASE_URL || DEFAULT_BASE_URL,
    sttModel: process.env.PYAI_STT_MODEL || DEFAULT_STT_MODEL,
    chatModel: process.env.PYAI_CHAT_MODEL || DEFAULT_CHAT_MODEL,
    tier,
    provider: 'pyai',
    mintedAt: new Date().toISOString(),
    expiresAt: data.expires_at || null,
  });

  // Persist non-secret signup metadata for debugging (never password / api key)
  try {
    const metaPath = path.join(app.getPath('userData'), 'signup-meta.json');
    fs.writeFileSync(
      metaPath,
      JSON.stringify(
        {
          email: identity.email,
          name: identity.name,
          org_name: identity.org_name,
          signedUpAt: new Date().toISOString(),
          reason,
          tier,
        },
        null,
        2
      ),
      { encoding: 'utf8', mode: 0o600 }
    );
  } catch {
    /* ignore */
  }

  console.log(`[Relay:auth] Key stored encrypted (tier=${tier})`);
  return saved;
}

function isExpired(creds) {
  if (!creds?.expiresAt) return false;
  const exp = Number(creds.expiresAt);
  if (!Number.isFinite(exp)) return false;
  return Date.now() > exp;
}

function bootstrapFromEnvPyai(installId) {
  const apiKey = String(process.env.PYAI_API_KEY || '').trim();
  if (!apiKey) return null;
  return saveCredentials({
    installId,
    apiKey,
    baseUrl: process.env.PYAI_BASE_URL || DEFAULT_BASE_URL,
    sttModel: process.env.PYAI_STT_MODEL || DEFAULT_STT_MODEL,
    chatModel: process.env.PYAI_CHAT_MODEL || DEFAULT_CHAT_MODEL,
    tier: apiKey.startsWith('pyai_live_') ? 'live' : 'sandbox',
    provider: 'pyai',
    mintedAt: new Date().toISOString(),
    expiresAt: null,
  });
}

/**
 * Ensure credentials: env override → disk store → signup + store.
 */
async function ensureSandboxCredentials() {
  const installId = getOrCreateInstallId();

  const fromEnv = bootstrapFromEnvPyai(installId);
  if (fromEnv) {
    console.log('Using PYAI_API_KEY from environment (dev override).');
    return {
      ok: true,
      source: 'env-pyai',
      tier: fromEnv.tier || 'sandbox',
      provider: 'pyai',
    };
  }

  const existing = loadCredentials();
  if (existing && (existing.provider === 'groq-dev' || existing.provider === 'groq' || isExpired(existing))) {
    clearCredentials();
  }

  const cached = loadCredentials();
  if (cached?.apiKey && cached.provider === 'pyai' && !isExpired(cached)) {
    console.log('Using encrypted PyAI key from disk.');
    return {
      ok: true,
      source: 'disk-store',
      tier: cached.tier || 'sandbox',
      provider: 'pyai',
    };
  }

  try {
    const creds = await signupAndStoreKey(installId, 'first-run');
    return {
      ok: true,
      source: 'signup',
      tier: creds.tier || 'sandbox',
      provider: 'pyai',
    };
  } catch (err) {
    console.error('PyAI signup provisioning failed', err.message);
    return {
      ok: false,
      source: 'none',
      reason: err.message || 'Signup provisioning failed',
    };
  }
}

/**
 * Force a new signup identity + key (quota / auth recovery).
 */
async function remintSandboxCredentials(reason = 'remint') {
  const installId = getOrCreateInstallId();
  clearCredentials();
  const fromEnv = bootstrapFromEnvPyai(installId);
  if (fromEnv) {
    console.log(`Re-applied PYAI_API_KEY from env (${reason})…`);
    return {
      ok: true,
      source: 'env-pyai',
      tier: fromEnv.tier || 'sandbox',
      provider: 'pyai',
      reason,
    };
  }
  const creds = await signupAndStoreKey(installId, reason);
  return {
    ok: true,
    source: 'signup-remint',
    tier: creds.tier || 'sandbox',
    provider: 'pyai',
    reason,
  };
}

function isKeyOrQuotaFailure({ status, code, message, closeCode } = {}) {
  const blob = `${code || ''} ${message || ''}`.toLowerCase();
  if (status === 401 || status === 402 || status === 403) return true;
  if (status === 429) return true;
  if (closeCode === 1008 || closeCode === 4429) return true;
  return /daily_cap|rate_limit|credit_exhausted|insufficient_quota|key_budget|invalid_api_key|unauthorized|forbidden|concurrency_limit|quota|credit/.test(
    blob
  );
}

function quotaLogPath() {
  try {
    return path.join(app.getPath('userData'), 'quota-events.jsonl');
  } catch {
    return path.join(process.cwd(), 'quota-events.jsonl');
  }
}

function logQuotaEvent(event) {
  const record = {
    ts: new Date().toISOString(),
    kind: event.kind || 'limit_exhausted',
    reason: event.reason || '',
    status: event.status ?? null,
    code: event.code || null,
    closeCode: event.closeCode ?? null,
    message: String(event.message || '').slice(0, 240),
    remintAttempt: event.remintAttempt ?? null,
    remintOk: event.remintOk ?? null,
  };
  const line = `[Relay:quota] LIMIT EXPIRED/HIT kind=${record.kind} reason=${record.reason} status=${record.status} code=${record.code || record.closeCode || '—'} remint=${record.remintAttempt ?? '—'} ok=${record.remintOk ?? '—'} msg=${record.message || '—'}`;
  console.warn(line);
  try {
    fs.appendFileSync(quotaLogPath(), `${JSON.stringify(record)}\n`, 'utf8');
  } catch (err) {
    console.warn('[Relay:quota] failed to write quota-events.jsonl', err.message);
  }
  return record;
}

module.exports = {
  ensureSandboxCredentials,
  remintSandboxCredentials,
  signupAndStoreKey,
  isKeyOrQuotaFailure,
  logQuotaEvent,
  quotaLogPath,
  DEFAULT_SIGNUP_URL,
  DEFAULT_BASE_URL,
  DEFAULT_STT_MODEL,
};
