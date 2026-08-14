'use strict';

/**
 * User settings.
 *
 * LEAF MODULE — requires only electron's `app`, Node builtins, and the other
 * leaves (json-store, bus, constants, tone). It must never require menus.js,
 * state.js, dictation.js, or window-manager.js: it only *emits*. Everything
 * that reacts to a change lives in settings-effects.js.
 *
 * Precedence is env var → settings.json → compiled default, matching how
 * config.js already lets PYAI_API_KEY beat the stored credential. A value set
 * by env is still written to disk when the user edits it, but reported back as
 * inactive so Preferences can explain why the control appears stuck.
 */

const path = require('path');
const { app } = require('electron');
const { readJsonSafe, writeJsonAtomic } = require('./json-store');
const { bus, EVENTS } = require('./bus');
const { DEFAULT_HOTKEY } = require('./constants');
const { DEFAULT_TONE_RULES, normalizeMode } = require('./tone');

const SCHEMA_VERSION = 1;

const DEFAULTS = Object.freeze({
  schemaVersion: SCHEMA_VERSION,

  /** globalShortcut accelerator. */
  hotkey: DEFAULT_HOTKEY,

  audio: {
    /** MediaDeviceInfo.deviceId; '' means system default. */
    inputDeviceId: '',
    /** Display only — goes stale when the device is unplugged. */
    inputDeviceLabel: '',
    /**
     * How long the mic stream stays open after a session so a follow-up
     * dictation starts instantly. 0 releases immediately. The macOS recording
     * indicator is lit for exactly this long after you stop talking, so it is
     * deliberately short.
     */
    keepWarmMs: 20000,
  },

  paste: {
    /** 'auto' = focus target and send ⌘V; 'copy' = clipboard only. */
    mode: 'auto',
    restoreClipboard: true,
  },

  sounds: { enabled: true, volume: 0.4 },

  /**
   * AI cleanup. When on, the full transcript is restructured by Groq in the
   * tone chosen for the frontmost app before it is delivered. Off falls back
   * to the local regex cleanup.
   */
  cleanup: { useGroq: true, emojiInCasual: false },

  /** Your name — appended after the sign-off in email mode. Blank = no name. */
  identity: { name: '' },

  launchAtLogin: false,

  history: { enabled: true, maxEntries: 25, encryptAtRest: true },

  /** Gates glossary.js learnFromTranscript, which otherwise harvests silently. */
  glossary: { autoLearn: true },

  toneRules: DEFAULT_TONE_RULES,

  overlay: {
    showFloater: true,
    /**
     * Screen coords of the orb's centre. The pill grows away from the nearest
     * screen edge around this point, so the orb never jumps out from under the
     * cursor when it expands. null = first-run default (bottom right).
     */
    anchor: null,
  },

  advanced: { showDiagnostics: false },

  ui: { windowBounds: {}, prefsTab: 'general' },

  meta: { onboardingCompletedAt: null, installedAt: null, lastSeenVersion: '' },
});

/**
 * Env vars that override stored values. Explicit table rather than a magic
 * prefix so the Preferences UI can enumerate exactly what is locked.
 */
const ENV_OVERRIDES = [
  {
    key: 'hotkey',
    vars: ['RELAY_HOTKEY', 'PYDICTATE_HOTKEY', 'WHISPERFLOW_HOTKEY'],
    parse: (v) => v.trim(),
  },
  {
    key: 'paste.mode',
    vars: ['RELAY_PASTE_MODE', 'PYDICTATE_PASTE_MODE'],
    parse: (v) => (v === 'copy' ? 'copy' : 'auto'),
  },
  {
    key: 'sounds.enabled',
    vars: ['RELAY_SOUNDS', 'PYDICTATE_SOUNDS'],
    parse: (v) => v !== '0' && v !== 'false',
  },
  {
    key: 'history.enabled',
    vars: ['RELAY_HISTORY', 'PYDICTATE_HISTORY'],
    parse: (v) => v !== '0' && v !== 'false',
  },
];

/** @type {object | null} */
let cache = null;

function settingsPath() {
  return path.join(app.getPath('userData'), 'settings.json');
}

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function getPath(obj, dotted) {
  return dotted.split('.').reduce((acc, k) => (isPlainObject(acc) ? acc[k] : undefined), obj);
}

function setPath(obj, dotted, value) {
  const keys = dotted.split('.');
  const last = keys.pop();
  let cur = obj;
  for (const k of keys) {
    if (!isPlainObject(cur[k])) cur[k] = {};
    cur = cur[k];
  }
  cur[last] = value;
}

/** Deep merge of stored values over defaults; arrays are replaced wholesale. */
function mergeDefaults(stored, defaults = DEFAULTS) {
  const out = Array.isArray(defaults) ? [...defaults] : { ...defaults };
  if (!isPlainObject(stored)) return out;

  for (const [k, defVal] of Object.entries(defaults)) {
    const val = stored[k];
    if (val === undefined) continue;
    if (isPlainObject(defVal) && isPlainObject(val)) {
      out[k] = mergeDefaults(val, defVal);
    } else if (Array.isArray(defVal)) {
      out[k] = Array.isArray(val) ? val : defVal;
    } else if (val !== null && typeof val === typeof defVal) {
      out[k] = val;
    } else if (defVal === null) {
      out[k] = val;
    }
  }
  return out;
}

/**
 * v0 → v1: an install that already has credentials or a glossary is an
 * upgrading user, not a new one — don't drag them through onboarding.
 */
function migrate(raw) {
  if (!isPlainObject(raw)) return raw;
  if (!raw.schemaVersion) {
    const fs = require('fs');
    const userData = app.getPath('userData');
    const looksExisting =
      fs.existsSync(path.join(userData, 'credentials.bin')) ||
      fs.existsSync(path.join(userData, 'glossary.json'));
    if (looksExisting) {
      raw.meta = { ...(raw.meta || {}), onboardingCompletedAt: new Date().toISOString() };
    }
    raw.schemaVersion = SCHEMA_VERSION;
  }
  return raw;
}

function loadStored() {
  if (cache) return cache;

  const file = settingsPath();
  const existed = require('fs').existsSync(file);
  cache = mergeDefaults(migrate(readJsonSafe(file, {})));
  if (!cache.meta.installedAt) {
    cache.meta.installedAt = new Date().toISOString();
  }

  // Normalize any old adjective tones stored by a previous build to the
  // current format modes, so the whole app (and the Preferences dropdowns)
  // sees a consistent vocabulary.
  if (Array.isArray(cache.toneRules)) {
    cache.toneRules = cache.toneRules.map((r) =>
      isPlainObject(r) ? { ...r, tone: normalizeMode(r.tone) } : r
    );
  }

  // Write the file out on first run so the "no settings.json" state happens
  // exactly once. Otherwise migrate() re-runs every launch, and because a
  // fresh install mints credentials.bin during its first run, its own
  // heuristic would decide on the *second* launch that this is an upgrading
  // user — silently skipping onboarding for someone who never saw it.
  if (!existed) {
    try {
      writeJsonAtomic(file, cache);
    } catch (err) {
      console.warn('[settings] could not create settings.json', err.message);
    }
  }
  return cache;
}

/** @returns {Record<string, string>} dotted key → the env var that owns it */
function getEnvOverrides() {
  const out = {};
  for (const { key, vars } of ENV_OVERRIDES) {
    const hit = vars.find((v) => String(process.env[v] || '').trim());
    if (hit) out[key] = hit;
  }
  return out;
}

/** Exactly what is on disk — this is what Preferences edits. */
function getStoredSettings() {
  return structuredClone(loadStored());
}

/** Stored values with env overrides applied. This is what the app runs on. */
function getSettings() {
  const merged = structuredClone(loadStored());
  for (const { key, vars, parse } of ENV_OVERRIDES) {
    const hit = vars.find((v) => String(process.env[v] || '').trim());
    if (hit) setPath(merged, key, parse(String(process.env[hit]).trim()));
  }
  return merged;
}

// ---------------------------------------------------------------------------
// Validation — a schema walk, not a merge. Unknown keys are rejected, never
// written, so a compromised renderer cannot grow the settings file.
// ---------------------------------------------------------------------------

const clamp = (n, lo, hi) => Math.min(Math.max(n, lo), hi);

function num(value, lo, hi, fallback) {
  const n = Number(value);
  return Number.isFinite(n) ? clamp(n, lo, hi) : fallback;
}

const VALIDATORS = {
  hotkey: (v) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, 64) : undefined),
  'audio.inputDeviceId': (v) =>
    typeof v === 'string' && /^[A-Za-z0-9+/=_-]*$/.test(v) ? v.slice(0, 128) : undefined,
  'audio.inputDeviceLabel': (v) => (typeof v === 'string' ? v.slice(0, 120) : undefined),
  'audio.keepWarmMs': (v) => num(v, 0, 120000, undefined),
  'paste.mode': (v) => (v === 'auto' || v === 'copy' ? v : undefined),
  'paste.restoreClipboard': (v) => (typeof v === 'boolean' ? v : undefined),
  'sounds.enabled': (v) => (typeof v === 'boolean' ? v : undefined),
  'sounds.volume': (v) => num(v, 0, 1, undefined),
  launchAtLogin: (v) => (typeof v === 'boolean' ? v : undefined),
  'history.enabled': (v) => (typeof v === 'boolean' ? v : undefined),
  'history.maxEntries': (v) => {
    const n = num(v, 0, 50, undefined);
    return n === undefined ? undefined : Math.round(n);
  },
  'history.encryptAtRest': (v) => (typeof v === 'boolean' ? v : undefined),
  'glossary.autoLearn': (v) => (typeof v === 'boolean' ? v : undefined),
  'cleanup.useGroq': (v) => (typeof v === 'boolean' ? v : undefined),
  'cleanup.emojiInCasual': (v) => (typeof v === 'boolean' ? v : undefined),
  'identity.name': (v) => (typeof v === 'string' ? v.slice(0, 80) : undefined),
  'overlay.showFloater': (v) => (typeof v === 'boolean' ? v : undefined),
  'overlay.anchor': (v) => {
    if (v === null) return null;
    if (!isPlainObject(v)) return undefined;
    const x = num(v.x, -100000, 100000, undefined);
    const y = num(v.y, -100000, 100000, undefined);
    return x === undefined || y === undefined ? undefined : { x, y };
  },
  'advanced.showDiagnostics': (v) => (typeof v === 'boolean' ? v : undefined),
  'ui.prefsTab': (v) => (typeof v === 'string' ? v.slice(0, 32) : undefined),
  'meta.onboardingCompletedAt': (v) =>
    v === null || typeof v === 'string' ? (v ? String(v).slice(0, 40) : null) : undefined,
  'meta.lastSeenVersion': (v) => (typeof v === 'string' ? v.slice(0, 32) : undefined),
  toneRules: (v) => {
    if (!Array.isArray(v)) return undefined;
    const rules = [];
    for (const raw of v.slice(0, 100)) {
      if (!isPlainObject(raw)) continue;
      const match = String(raw.match || '').toLowerCase().trim().slice(0, 60);
      if (!match) continue;
      // Matching is substring-based, never RegExp — keep the stored form plain.
      // normalizeMode maps old adjective tones (formal/casual/terse) onto the
      // format modes, so settings written by an older build still load.
      rules.push({ match, tone: normalizeMode(raw.tone) });
    }
    return rules;
  },
  'ui.windowBounds': (v) => {
    if (!isPlainObject(v)) return undefined;
    const out = {};
    for (const [id, b] of Object.entries(v).slice(0, 8)) {
      if (!isPlainObject(b)) continue;
      const rect = {
        x: num(b.x, -100000, 100000, undefined),
        y: num(b.y, -100000, 100000, undefined),
        width: num(b.width, 200, 4000, undefined),
        height: num(b.height, 150, 4000, undefined),
      };
      if (Object.values(rect).some((n) => n === undefined)) continue;
      out[String(id).slice(0, 32)] = rect;
    }
    return out;
  },
};

/** Flatten a nested patch to dotted keys, so validation is a flat lookup. */
function flatten(patch, prefix = '', out = {}) {
  for (const [k, v] of Object.entries(patch)) {
    const key = prefix ? `${prefix}.${k}` : k;
    // toneRules / windowBounds are validated whole, not recursed into.
    if (isPlainObject(v) && !VALIDATORS[key]) {
      flatten(v, key, out);
    } else {
      out[key] = v;
    }
  }
  return out;
}

/**
 * @param {object} patch nested or dotted
 * @returns {{ ok: boolean, settings: object, changed: string[], rejected: string[], inactive: string[] }}
 */
function updateSettings(patch, { source = 'ipc' } = {}) {
  if (!isPlainObject(patch)) {
    return { ok: false, settings: getSettings(), changed: [], rejected: [], inactive: [] };
  }

  const prev = structuredClone(loadStored());
  const next = structuredClone(prev);
  const flat = flatten(patch);
  const changed = [];
  const rejected = [];

  for (const [key, rawValue] of Object.entries(flat)) {
    const validate = VALIDATORS[key];
    if (!validate) {
      rejected.push(key);
      continue;
    }
    const value = validate(rawValue);
    if (value === undefined) {
      rejected.push(key);
      continue;
    }
    if (JSON.stringify(getPath(next, key)) === JSON.stringify(value)) continue;
    setPath(next, key, value);
    changed.push(key);
  }

  if (rejected.length) {
    console.warn(`[settings] rejected from ${source}: ${rejected.join(', ')}`);
  }

  if (!changed.length) {
    return { ok: true, settings: getSettings(), changed, rejected, inactive: [] };
  }

  cache = next;
  try {
    writeJsonAtomic(settingsPath(), next);
  } catch (err) {
    console.error('[settings] write failed', err.message);
    cache = prev;
    return { ok: false, settings: getSettings(), changed: [], rejected, inactive: [] };
  }

  // A key the env owns is saved but not in force — surface that so the UI can
  // say why the control looks stuck.
  const envOwned = getEnvOverrides();
  const inactive = changed.filter((k) => envOwned[k]);

  bus.emit(EVENTS.SETTINGS_CHANGED, { next: getSettings(), prev, changed });
  return { ok: true, settings: getSettings(), changed, rejected, inactive };
}

function resetSettings({ keepOnboarding = true } = {}) {
  const prev = structuredClone(loadStored());
  const next = structuredClone(DEFAULTS);
  next.meta.installedAt = prev.meta.installedAt;
  if (keepOnboarding) {
    next.meta.onboardingCompletedAt = prev.meta.onboardingCompletedAt;
  }
  cache = next;
  writeJsonAtomic(settingsPath(), next);
  bus.emit(EVENTS.SETTINGS_CHANGED, {
    next: getSettings(),
    prev,
    changed: ['*'],
  });
  return getSettings();
}

module.exports = {
  getSettings,
  getStoredSettings,
  getEnvOverrides,
  updateSettings,
  resetSettings,
  settingsPath,
  DEFAULTS,
  SCHEMA_VERSION,
};
