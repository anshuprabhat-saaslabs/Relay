'use strict';

/**
 * Global hotkey registration and live rebinding.
 *
 * Two distinct failure modes matter and only one is detectable synchronously:
 *
 *  1. register() returns false (or throws) — another process already holds the
 *     combo, or the accelerator is malformed. We can report this immediately.
 *  2. register() succeeds but the shortcut never fires. Common on macOS: apps
 *     using Carbon RegisterEventHotKey or a CGEventTap (Alfred, Raycast,
 *     Karabiner) intercept ahead of Electron. globalShortcut.isRegistered only
 *     reports *our own* registrations, so it cannot see this. That is what the
 *     confirm flow below exists for.
 */

const { globalShortcut } = require('electron');
const { bus, EVENTS } = require('./bus');
const { getHotkey, DEFAULT_HOTKEY } = require('./constants');

const MODIFIERS = new Set(['Command', 'Cmd', 'Control', 'Ctrl', 'Alt', 'Option', 'Shift', 'Super']);

const CANONICAL = {
  cmd: 'Command',
  command: 'Command',
  ctrl: 'Control',
  control: 'Control',
  alt: 'Alt',
  option: 'Alt',
  opt: 'Alt',
  shift: 'Shift',
  super: 'Super',
  space: 'Space',
  esc: 'Escape',
  escape: 'Escape',
  enter: 'Return',
  return: 'Return',
  tab: 'Tab',
  backspace: 'Backspace',
  delete: 'Delete',
  // Arrows and navigation. Electron's accelerator names are Up/Down/Left/Right,
  // while the DOM reports ArrowUp/…; both spellings map here so the recorder
  // and a hand-typed value agree.
  up: 'Up',
  arrowup: 'Up',
  down: 'Down',
  arrowdown: 'Down',
  left: 'Left',
  arrowleft: 'Left',
  right: 'Right',
  arrowright: 'Right',
  pageup: 'PageUp',
  pagedown: 'PageDown',
  home: 'Home',
  end: 'End',
  insert: 'Insert',
  plus: 'Plus',
};

/** Punctuation Electron accepts as the key half of an accelerator. */
const PUNCTUATION = new Set([',', '.', '/', ';', "'", '[', ']', '\\', '-', '=', '`']);

/**
 * Combos macOS or the system reserves. Registering these usually "succeeds"
 * while the system keeps winning, so warn rather than block — some users do
 * legitimately free them up.
 */
const RESERVED = new Set([
  'Command+Q',
  'Command+Tab',
  'Command+Space',
  'Command+W',
  'Command+H',
  'Command+Alt+Escape',
]);

let current = '';
let confirming = false;
/** @type {ReturnType<typeof setTimeout> | null} */
let confirmTimer = null;

/**
 * @param {string} raw
 * @returns {{ ok: boolean, accelerator?: string, reason?: string }}
 */
function normalizeAccelerator(raw) {
  const text = String(raw || '').trim();
  if (!text) return { ok: false, reason: 'empty' };

  const parts = text.split('+').map((p) => p.trim()).filter(Boolean);
  if (!parts.length || parts.length > 4) return { ok: false, reason: 'unknown-token' };

  const out = [];
  for (const part of parts) {
    const canon = CANONICAL[part.toLowerCase()];
    if (canon) {
      out.push(canon);
      continue;
    }
    // Single characters, digits, and F-keys pass through capitalised.
    if (/^[a-z0-9]$/i.test(part)) {
      out.push(part.toUpperCase());
      continue;
    }
    if (/^f([1-9]|1[0-9]|2[0-4])$/i.test(part)) {
      out.push(part.toUpperCase());
      continue;
    }
    if (PUNCTUATION.has(part)) {
      out.push(part);
      continue;
    }
    return { ok: false, reason: 'unknown-token' };
  }

  // A bare key with no modifier would swallow that key system-wide.
  if (!out.some((p) => MODIFIERS.has(p))) return { ok: false, reason: 'no-modifier' };
  // Modifier-only combos are not expressible as an Electron accelerator —
  // globalShortcut.register('Alt') throws outright. Supporting a bare or
  // double-tapped modifier would need a CGEventTap, not globalShortcut.
  if (out.every((p) => MODIFIERS.has(p))) return { ok: false, reason: 'no-key' };

  return { ok: true, accelerator: out.join('+') };
}

/** @returns {string} empty when fine, else a warning to show inline */
function reservedWarning(accelerator) {
  if (!RESERVED.has(accelerator)) return '';
  return `${accelerator} is normally claimed by macOS. It may not reach Relay unless you free it up in System Settings.`;
}

function onFire() {
  if (confirming) {
    bus.emit(EVENTS.HOTKEY_FIRED, { accelerator: current });
    return;
  }
  // Lazy so this module has no import edge to dictation.js.
  require('./dictation').toggleDictation();
}

/**
 * Unregister the old combo and take the new one, rolling back on failure so
 * the user is never left with no way to dictate.
 * @param {string} next
 * @returns {{ ok: boolean, accelerator: string, previous?: string, reason?: string, warning?: string }}
 */
function applyHotkey(next) {
  const norm = normalizeAccelerator(next);
  if (!norm.ok) {
    return { ok: false, accelerator: current, reason: norm.reason };
  }
  if (norm.accelerator === current) {
    return { ok: true, accelerator: current, warning: reservedWarning(current) };
  }

  const previous = current;
  if (previous) {
    try {
      globalShortcut.unregister(previous);
    } catch {
      /* nothing held it */
    }
  }

  let ok = false;
  try {
    // register() throws on a malformed accelerator rather than returning false.
    ok = globalShortcut.register(norm.accelerator, onFire);
  } catch {
    ok = false;
  }

  if (!ok) {
    if (previous) {
      try {
        globalShortcut.register(previous, onFire);
      } catch {
        /* lost it — the tray still works */
      }
    }
    return { ok: false, accelerator: previous, reason: 'taken' };
  }

  current = norm.accelerator;
  return { ok: true, accelerator: current, previous, warning: reservedWarning(current) };
}

/** Boot path — takes whatever getHotkey() resolves (env → settings → default). */
function registerCurrentHotkey() {
  const result = applyHotkey(getHotkey() || DEFAULT_HOTKEY);
  if (!result.ok) {
    console.error(
      `Could not register hotkey ${getHotkey()} (${result.reason}). Use the tray or the floater.`
    );
  } else {
    console.log(`Registered hotkey: ${result.accelerator}`);
  }
  return result;
}

function unregisterHotkey() {
  if (!current) return;
  try {
    globalShortcut.unregister(current);
  } catch {
    /* ignore */
  }
  current = '';
}

function currentHotkey() {
  return current;
}

/**
 * While confirming, the shortcut reports itself instead of starting a
 * dictation — otherwise testing a new hotkey records and pastes into whatever
 * sits behind the Preferences window.
 */
function beginConfirm({ timeoutMs = 8000 } = {}) {
  confirming = true;
  if (confirmTimer) clearTimeout(confirmTimer);
  confirmTimer = setTimeout(() => {
    confirming = false;
    confirmTimer = null;
  }, timeoutMs);
}

function endConfirm() {
  confirming = false;
  if (confirmTimer) {
    clearTimeout(confirmTimer);
    confirmTimer = null;
  }
}

module.exports = {
  applyHotkey,
  registerCurrentHotkey,
  unregisterHotkey,
  currentHotkey,
  normalizeAccelerator,
  reservedWarning,
  beginConfirm,
  endConfirm,
};
