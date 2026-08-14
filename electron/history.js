'use strict';

/**
 * Recent dictations, stored locally so the user can paste something again.
 *
 * A bounded, mutable, searchable list, so this is a rewritten JSON array
 * rather than the append-only .jsonl the harness and quota logs use — those
 * cannot enforce a cap or delete one entry. At 50 entries the whole file is
 * ~25 KB and is written once per dictation, not per frame.
 *
 * Privacy: this is the visible half of what the app stores. glossary.js also
 * retains proper nouns from every dictation; both are disclosed in onboarding
 * and both are clearable from Settings.
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { app, safeStorage } = require('electron');
const { readJsonSafe, writeJsonAtomic, writeBytesAtomic } = require('./json-store');
const { getSettings } = require('./settings');
const { bus, EVENTS } = require('./bus');

const MAX_TEXT_CHARS = 20000;
const HARD_CAP = 50;

/**
 * @typedef {{
 *   id: string, at: number, text: string, chars: number,
 *   appName: string, bundleId: string, tone: string,
 *   pasted: boolean, mode: 'auto'|'copy', durationMs: number, harnessId: string
 * }} HistoryEntry
 */

/** @type {HistoryEntry[] | null} */
let cache = null;

function historyPath() {
  return path.join(app.getPath('userData'), 'history.json');
}

function encryptionOn() {
  try {
    return getSettings().history.encryptAtRest && safeStorage.isEncryptionAvailable();
  } catch {
    return false;
  }
}

function load() {
  if (cache) return cache;

  const file = historyPath();
  if (!fs.existsSync(file)) {
    cache = [];
    return cache;
  }

  try {
    const raw = fs.readFileSync(file);
    // Ciphertext is not valid UTF-8 JSON; probe for the plaintext form first
    // so a store written before encryption was enabled still loads.
    const text = raw.toString('utf8');
    if (text.trimStart().startsWith('[')) {
      cache = JSON.parse(text);
    } else if (safeStorage.isEncryptionAvailable()) {
      cache = JSON.parse(safeStorage.decryptString(raw));
    } else {
      cache = [];
    }
  } catch (err) {
    console.warn('[history] could not read store — starting empty', err.message);
    cache = [];
  }

  if (!Array.isArray(cache)) cache = [];
  return cache;
}

function persist() {
  const entries = load();
  const file = historyPath();
  try {
    if (encryptionOn()) {
      writeBytesAtomic(file, safeStorage.encryptString(JSON.stringify(entries)));
    } else {
      writeJsonAtomic(file, entries, { pretty: false });
    }
  } catch (err) {
    console.error('[history] write failed', err.message);
  }
}

function cap() {
  const max = Math.min(getSettings().history.maxEntries ?? 25, HARD_CAP);
  return Math.max(0, max);
}

/**
 * No-op when history is off or the text is blank, so callers don't need a
 * guard at the call site.
 * @returns {HistoryEntry | null}
 */
function appendHistory(entry) {
  const settings = getSettings();
  if (!settings.history.enabled) return null;

  const text = String(entry?.text || '').trim();
  if (!text) return null;

  const max = cap();
  if (max === 0) return null;

  const record = {
    id: `h_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`,
    at: Date.now(),
    text: text.slice(0, MAX_TEXT_CHARS),
    chars: text.length,
    appName: String(entry.appName || ''),
    bundleId: String(entry.bundleId || ''),
    tone: String(entry.tone || 'neutral'),
    pasted: Boolean(entry.pasted),
    mode: entry.mode === 'copy' ? 'copy' : 'auto',
    durationMs: Number(entry.durationMs) || 0,
    harnessId: String(entry.harnessId || ''),
  };

  const entries = load();
  entries.unshift(record);
  entries.length = Math.min(entries.length, max);

  persist();
  bus.emit(EVENTS.HISTORY_CHANGED, { count: entries.length });
  return record;
}

/** Newest first. `query` matches the text or the target app, case-insensitively. */
function listHistory({ query = '', limit = HARD_CAP } = {}) {
  const q = String(query || '').trim().toLowerCase();
  const n = Math.min(Math.max(Number(limit) || HARD_CAP, 1), HARD_CAP);

  let entries = load();
  if (q) {
    entries = entries.filter(
      (e) => e.text.toLowerCase().includes(q) || e.appName.toLowerCase().includes(q)
    );
  }
  return entries.slice(0, n);
}

function getHistoryEntry(id) {
  return load().find((e) => e.id === id) || null;
}

/**
 * Replace an entry's text after the user corrects it. Keeps the original under
 * `originalText` (once — a second edit must not overwrite what the engine
 * actually produced, or the learned corrections stop being traceable).
 * @returns {HistoryEntry | null}
 */
function updateHistoryText(id, text) {
  const entries = load();
  const entry = entries.find((e) => e.id === id);
  if (!entry) return null;

  const next = String(text || '').trim().slice(0, MAX_TEXT_CHARS);
  if (!next || next === entry.text) return entry;

  if (!entry.originalText) entry.originalText = entry.text;
  entry.text = next;
  entry.chars = next.length;
  entry.editedAt = Date.now();

  persist();
  bus.emit(EVENTS.HISTORY_CHANGED, { count: entries.length });
  return entry;
}

function deleteHistoryEntry(id) {
  const entries = load();
  const index = entries.findIndex((e) => e.id === id);
  if (index === -1) return false;
  entries.splice(index, 1);
  persist();
  bus.emit(EVENTS.HISTORY_CHANGED, { count: entries.length });
  return true;
}

function clearHistory() {
  const removed = load().length;
  cache = [];
  try {
    if (fs.existsSync(historyPath())) fs.unlinkSync(historyPath());
  } catch {
    persist();
  }
  bus.emit(EVENTS.HISTORY_CHANGED, { count: 0 });
  return removed;
}

/** Applied after maxEntries shrinks in Settings. */
function trimToCap() {
  const entries = load();
  const max = cap();
  if (entries.length <= max) return 0;
  const removed = entries.length - max;
  entries.length = max;
  persist();
  bus.emit(EVENTS.HISTORY_CHANGED, { count: entries.length });
  return removed;
}

module.exports = {
  appendHistory,
  listHistory,
  getHistoryEntry,
  updateHistoryText,
  deleteHistoryEntry,
  clearHistory,
  trimToCap,
  historyPath,
};
