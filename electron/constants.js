'use strict';

/**
 * The window is transparent and the visible pill is drawn inside it, so every
 * size below is pill + SHADOW_PAD on each side. The shadow has to live inside
 * the window bounds or macOS clips it.
 */
const SHADOW_PAD = 16;

/** Diameter of the mic orb. Also the dormant pill's full size. */
const ORB_SIZE = 56;

/** Overlay size when only the mic orb is showing. */
const DORMANT_SIZE = {
  width: ORB_SIZE + SHADOW_PAD * 2,
  height: ORB_SIZE + SHADOW_PAD * 2,
};

/**
 * Overlay size while dictating. Fixed on purpose: the transcript scrolls
 * rather than growing the window, because resizing an always-on-top window
 * mid-stream is the most visible source of jank and this app's whole point is
 * that text lands before you release the hotkey.
 */
const PILL_SIZE = { width: 448, height: 92 };
const ACTIVE_SIZE = {
  width: PILL_SIZE.width + SHADOW_PAD * 2,
  height: PILL_SIZE.height + SHADOW_PAD * 2,
};

const DEFAULT_HOTKEY = 'Command+Shift+Space';

/**
 * Read at call time so `.env` loads first. The settings require is lazy
 * because settings.js needs app.getPath('userData'), while this module is
 * pulled in transitively (via utils.js) before whenReady.
 */
function getHotkey() {
  const fromEnv = String(
    process.env.RELAY_HOTKEY ||
      process.env.PYDICTATE_HOTKEY ||
      process.env.WHISPERFLOW_HOTKEY ||
      ''
  ).trim();
  if (fromEnv) return fromEnv;
  try {
    return require('./settings').getSettings().hotkey || DEFAULT_HOTKEY;
  } catch {
    return DEFAULT_HOTKEY;
  }
}

/**
 * Exact process names that are Relay itself — never paste into these.
 * Do not use broad fragments like "helper" (that matches Slack Helper, Chrome Helper, …).
 */
const SELF_APP_NAMES = ['electron', 'relay', 'pydictate', 'whisperflow'];

/** Pre-rename ids stay listed so a leftover pyDictate.app is still never a paste target. */
const SELF_BUNDLE_IDS = ['com.saaslabs.relay', 'com.saaslabs.pydictate', 'com.github.electron'];

const FRONTMOST_POLL_MS = 400;
const STREAM_FLUSH_MS = 400;
/** Auto-stop, copy, and close the mic after this much silence. */
const SILENCE_STOP_MS = 5000;
const SCREEN_MARGIN_PX = 8;

/** Max transcript length sent to optional LLM cleanup. */
const MAX_CLEANUP_CHARS = 8000;

/** Max text length accepted for a paste request. */
const MAX_PASTE_CHARS = 50_000;

module.exports = {
  SHADOW_PAD,
  ORB_SIZE,
  PILL_SIZE,
  DORMANT_SIZE,
  ACTIVE_SIZE,
  DEFAULT_HOTKEY,
  getHotkey,
  SELF_APP_NAMES,
  SELF_BUNDLE_IDS,
  FRONTMOST_POLL_MS,
  STREAM_FLUSH_MS,
  SILENCE_STOP_MS,
  SCREEN_MARGIN_PX,
  MAX_CLEANUP_CHARS,
  MAX_PASTE_CHARS,
};
