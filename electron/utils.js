'use strict';

const { SELF_APP_NAMES, SELF_BUNDLE_IDS } = require('./constants');

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * True when this is Relay / our Electron process — not a paste target.
 * Cursor, Slack, Chrome, VS Code, etc. must never match.
 * @param {string} name
 * @param {string} [bundleId]
 */
function isSelfApp(name, bundleId = '') {
  const n = String(name || '').toLowerCase().trim();
  const bid = String(bundleId || '').toLowerCase().trim();

  if (bid && SELF_BUNDLE_IDS.includes(bid)) return true;
  // Catches our helper processes (com.saaslabs.relay.helper, …) without
  // matching third-party apps that merely have "relay" in their id — a false
  // positive here silently refuses to paste into a legitimate app.
  if (SELF_BUNDLE_IDS.some((id) => id !== 'com.github.electron' && bid.startsWith(`${id}.`))) {
    return true;
  }

  if (SELF_APP_NAMES.includes(n)) return true;
  if (
    n.startsWith('electron helper') ||
    n.startsWith('relay helper') ||
    n.startsWith('pydictate helper')
  ) {
    return true;
  }

  return false;
}

function isUsablePasteTarget(name, bundleId = '') {
  const n = String(name || '').trim();
  if (!n || n === 'Unknown') return false;
  return !isSelfApp(n, bundleId);
}

/**
 * Finite number from IPC / renderer input. Returns null if unusable.
 * @param {unknown} value
 * @returns {number | null}
 */
function toFiniteNumber(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

/**
 * Clamp a string and reject non-strings.
 * @param {unknown} value
 * @param {number} maxLen
 * @returns {string}
 */
function asBoundedString(value, maxLen) {
  if (typeof value !== 'string') return '';
  return value.slice(0, maxLen);
}

module.exports = {
  delay,
  isSelfApp,
  isUsablePasteTarget,
  toFiniteNumber,
  asBoundedString,
};
