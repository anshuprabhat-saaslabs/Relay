'use strict';

/**
 * Onboarding preload.
 *
 * NOTE: runs with `sandbox: true` — `require` is a polyfill limited to
 * `electron` and a few Node builtins, so the `on` helper cannot be shared
 * with the other preloads.
 */

const { contextBridge, ipcRenderer } = require('electron');

const ALLOWED_RECEIVE = new Set(['surface:params', 'permissions:changed', 'settings:changed']);

function on(channel, cb) {
  if (!ALLOWED_RECEIVE.has(channel) || typeof cb !== 'function') return () => {};
  const handler = (_e, payload) => cb(payload);
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.removeListener(channel, handler);
}

contextBridge.exposeInMainWorld('onboarding', {
  getSettings: () => ipcRenderer.invoke('settings:get'),
  setSettings: (patch) => ipcRenderer.invoke('settings:set', patch),

  getPermissions: () => ipcRenderer.invoke('permissions:get'),
  requestMicrophone: () => ipcRenderer.invoke('permissions:request-microphone'),
  requestAccessibility: () => ipcRenderer.invoke('permissions:request-accessibility'),
  onPermissionsChanged: (cb) => on('permissions:changed', cb),

  complete: () => ipcRenderer.invoke('onboarding:complete'),
  onParams: (cb) => on('surface:params', cb),
  close: () => ipcRenderer.invoke('surface:close', 'onboarding'),
});
