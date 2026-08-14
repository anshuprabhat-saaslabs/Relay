'use strict';

/**
 * History preload.
 *
 * NOTE: runs with `sandbox: true` — `require` is a polyfill limited to
 * `electron` and a few Node builtins, so this file cannot share the `on`
 * helper with the other preloads.
 *
 * Transcript text is never sent *from* here: copy and re-paste pass an id and
 * the main process looks the text up itself.
 */

const { contextBridge, ipcRenderer } = require('electron');

const ALLOWED_RECEIVE = new Set(['surface:params', 'history:changed', 'settings:changed']);

function on(channel, cb) {
  if (!ALLOWED_RECEIVE.has(channel) || typeof cb !== 'function') return () => {};
  const handler = (_e, payload) => cb(payload);
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.removeListener(channel, handler);
}

// NOT 'history' — that would collide with the built-in window.history.
contextBridge.exposeInMainWorld('dictationHistory', {
  list: (query, limit) => ipcRenderer.invoke('history:list', { query, limit }),
  update: (id, text) => ipcRenderer.invoke('history:update', { id, text }),
  /** @param {Array<{from: string, to: string}>} pairs */
  learn: (pairs) => ipcRenderer.invoke('glossary:learn', { pairs }),
  copy: (id) => ipcRenderer.invoke('history:copy', { id }),
  repaste: (id) => ipcRenderer.invoke('history:repaste', { id }),
  remove: (id) => ipcRenderer.invoke('history:delete', { id }),
  clear: () => ipcRenderer.invoke('history:clear'),
  getSettings: () => ipcRenderer.invoke('settings:get'),
  onChanged: (cb) => on('history:changed', cb),
  close: () => ipcRenderer.invoke('surface:close', 'history'),
});
