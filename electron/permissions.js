'use strict';

/**
 * macOS permission checks and prompts, in one place.
 *
 * Previously these lived in paste.js and were called from three sites,
 * including once per paste attempt — so a user without Accessibility got a
 * System Settings window thrown at them every time they dictated. Prompting is
 * now explicit and rate-limited; checking is free and side-effect-free.
 */

const { execFile } = require('child_process');
const { systemPreferences, shell } = require('electron');
const { bus, EVENTS } = require('./bus');

const SETTINGS_URL =
  'x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility';

/** Don't let a runaway caller spam System Settings. */
const PROMPT_COOLDOWN_MS = 3000;
let lastPromptAt = 0;

/** Side-effect free — safe to call from a menu build or a poll. */
function isAccessibilityGranted() {
  if (process.platform !== 'darwin') return true;
  try {
    return systemPreferences.isTrustedAccessibilityClient(false);
  } catch {
    return false;
  }
}

function openAccessibilitySettings() {
  Promise.resolve(shell.openExternal(SETTINGS_URL)).catch(() => {
    execFile('open', [SETTINGS_URL]);
  });
}

/**
 * Ask for Accessibility, showing the system prompt and opening the pane.
 * Only call in response to something the user did.
 */
function ensureAccessibilityPrompt() {
  if (process.platform !== 'darwin') return { granted: true };

  const now = Date.now();
  if (now - lastPromptAt < PROMPT_COOLDOWN_MS) {
    return { granted: isAccessibilityGranted(), throttled: true };
  }
  lastPromptAt = now;

  let granted = false;
  try {
    granted = systemPreferences.isTrustedAccessibilityClient(true);
  } catch {
    granted = false;
  }
  if (!granted) openAccessibilitySettings();
  return { granted };
}

/** @returns {'granted'|'denied'|'restricted'|'not-determined'|'unknown'} */
function microphoneStatus() {
  if (process.platform !== 'darwin') return 'granted';
  try {
    return systemPreferences.getMediaAccessStatus('microphone');
  } catch {
    return 'unknown';
  }
}

async function requestMicrophone() {
  if (process.platform !== 'darwin') return true;
  try {
    return await systemPreferences.askForMediaAccess('microphone');
  } catch {
    return false;
  }
}

function snapshot() {
  return {
    accessibility: isAccessibilityGranted(),
    microphone: microphoneStatus(),
  };
}

/** @type {ReturnType<typeof setInterval> | null} */
let watchTimer = null;
let lastSnapshot = null;

/**
 * Poll for a grant so onboarding and Settings can advance without an app
 * restart. AXIsProcessTrusted does update live for a running process, but not
 * if the user granted a *different* copy of the binary — so callers must still
 * offer a manual recheck rather than assuming this always fires.
 */
function startPermissionWatch(intervalMs = 1500) {
  if (watchTimer) return;
  lastSnapshot = snapshot();
  watchTimer = setInterval(() => {
    const next = snapshot();
    if (
      !lastSnapshot ||
      next.accessibility !== lastSnapshot.accessibility ||
      next.microphone !== lastSnapshot.microphone
    ) {
      lastSnapshot = next;
      bus.emit(EVENTS.PERMISSIONS_CHANGED, next);
    }
  }, intervalMs);
}

function stopPermissionWatch() {
  if (!watchTimer) return;
  clearInterval(watchTimer);
  watchTimer = null;
}

module.exports = {
  isAccessibilityGranted,
  ensureAccessibilityPrompt,
  openAccessibilitySettings,
  microphoneStatus,
  requestMicrophone,
  snapshot,
  startPermissionWatch,
  stopPermissionWatch,
};
