'use strict';

/**
 * The one module that knows about both settings and the rest of the app.
 *
 * settings.js deliberately only emits on the bus; everything that has to
 * *happen* when a setting changes is wired here, and this file is required
 * exactly once, from main.js, after whenReady. That keeps settings.js a leaf
 * and stops the old dictation↔menus cycle from reappearing in a new shape.
 */

const { app } = require('electron');
const { bus, EVENTS } = require('./bus');
const { getSettings } = require('./settings');
const { sendToOverlay, setOverlayVisible } = require('./overlay-window');

/** Only the slice the overlay actually needs — not the whole settings object. */
function overlaySlice(settings) {
  return {
    audio: settings.audio,
    paste: { mode: settings.paste.mode },
    sounds: settings.sounds,
  };
}

/**
 * Unsigned dev builds cannot register a login item ("Operation not
 * permitted"), so this is best-effort and only touched when the value
 * actually differs — otherwise every launch logs a failure for a setting
 * nobody changed.
 */
function applyLoginItem(settings) {
  if (process.platform !== 'darwin') return;
  try {
    if (app.getLoginItemSettings().openAtLogin === settings.launchAtLogin) return;
    app.setLoginItemSettings({
      openAtLogin: settings.launchAtLogin,
      openAsHidden: true,
    });
  } catch (err) {
    console.warn('[settings] could not update login item', err.message);
  }
}

function touched(changed, prefix) {
  return changed.includes('*') || changed.some((k) => k === prefix || k.startsWith(`${prefix}.`));
}

function wireSettingsEffects() {
  // Reflect anything set before this process started.
  applyLoginItem(getSettings());

  bus.on(EVENTS.SETTINGS_CHANGED, ({ next, changed }) => {
    if (touched(changed, 'launchAtLogin')) applyLoginItem(next);

    if (touched(changed, 'overlay.showFloater')) {
      setOverlayVisible(next.overlay.showFloater);
    }

    if (touched(changed, 'hotkey')) {
      // Lazy — hotkey.js pulls in dictation.js, and this module is loaded
      // during startup before that graph is warm.
      require('./hotkey').applyHotkey(next.hotkey);
    }

    if (touched(changed, 'audio') || touched(changed, 'paste') || touched(changed, 'sounds')) {
      sendToOverlay('settings:changed', overlaySlice(next));
    }
  });
}

module.exports = { wireSettingsEffects, overlaySlice };
