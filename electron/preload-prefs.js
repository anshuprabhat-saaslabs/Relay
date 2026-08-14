'use strict';

/**
 * Preferences preload.
 *
 * NOTE: runs with `sandbox: true`, so `require` is a polyfill limited to
 * `electron` and a few Node builtins — a relative require fails at runtime
 * with an opaque error and a blank window. That is why each surface carries
 * its own copy of the `on` helper instead of sharing one module.
 */

const { contextBridge, ipcRenderer } = require('electron');

const ALLOWED_RECEIVE = new Set([
  'surface:params',
  'settings:changed',
  'hotkey:fired',
  'permissions:changed',
]);

function on(channel, cb) {
  if (!ALLOWED_RECEIVE.has(channel) || typeof cb !== 'function') return () => {};
  const handler = (_e, payload) => cb(payload);
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.removeListener(channel, handler);
}

contextBridge.exposeInMainWorld('prefs', {
  getSettings: () => ipcRenderer.invoke('settings:get'),
  setSettings: (patch) => ipcRenderer.invoke('settings:set', patch),
  resetSettings: () => ipcRenderer.invoke('settings:reset'),

  applyHotkey: (accelerator) => ipcRenderer.invoke('hotkey:apply', { accelerator }),
  beginHotkeyConfirm: () => ipcRenderer.invoke('hotkey:begin-confirm'),
  endHotkeyConfirm: () => ipcRenderer.invoke('hotkey:end-confirm'),
  onHotkeyFired: (cb) => on('hotkey:fired', cb),

  getGlossary: () => ipcRenderer.invoke('glossary:get'),
  saveGlossary: (terms) => ipcRenderer.invoke('glossary:save', { terms }),

  openHistory: () => ipcRenderer.invoke('surface:open', 'history'),
  clearHistory: () => ipcRenderer.invoke('history:clear'),
  clearAllData: () => ipcRenderer.invoke('data:clear-all'),

  getPermissions: () => ipcRenderer.invoke('permissions:get'),
  requestAccessibility: () => ipcRenderer.invoke('permissions:request-accessibility'),
  requestMicrophone: () => ipcRenderer.invoke('permissions:request-microphone'),
  onPermissionsChanged: (cb) => on('permissions:changed', cb),

  onSettingsChanged: (cb) => on('settings:changed', cb),
  onParams: (cb) => on('surface:params', cb),
  close: () => ipcRenderer.invoke('surface:close', 'prefs'),
});
