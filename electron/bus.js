'use strict';

/**
 * Process-wide event bus.
 *
 * LEAF MODULE — requires nothing but Node builtins, and must stay that way.
 *
 * Why this exists: dictation.js used to `require('./menus')` at module scope
 * while menus.js lazily required dictation.js back. That only worked because
 * main.js happened to load menus first; any change to require order would have
 * handed dictation.js a half-initialised module and crashed on the first
 * rebuildTrayMenu() call. Producers now emit here and consumers subscribe, so
 * there is no import edge between them at all.
 */

const { EventEmitter } = require('events');

const bus = new EventEmitter();
// Tray, overlay, and each open surface subscribe independently.
bus.setMaxListeners(30);

const EVENTS = Object.freeze({
  /** @type {'settings:changed'} payload: { next, prev, changed: string[] } */
  SETTINGS_CHANGED: 'settings:changed',
  /** @type {'recording:changed'} payload: { recording: boolean } */
  RECORDING_CHANGED: 'recording:changed',
  /** @type {'harness:changed'} payload: { statusLine: string, snapshot: object } */
  HARNESS_CHANGED: 'harness:changed',
  /** @type {'history:changed'} payload: { count: number } */
  HISTORY_CHANGED: 'history:changed',
  /** @type {'hotkey:fired'} payload: { accelerator: string } */
  HOTKEY_FIRED: 'hotkey:fired',
  /** @type {'sandbox:changed'} payload: { status: object } */
  SANDBOX_CHANGED: 'sandbox:changed',
  /** @type {'permissions:changed'} payload: { accessibility: boolean, microphone: string } */
  PERMISSIONS_CHANGED: 'permissions:changed',
});

module.exports = { bus, EVENTS };
