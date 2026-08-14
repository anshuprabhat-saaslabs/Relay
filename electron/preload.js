'use strict';

/**
 * Overlay preload.
 *
 * NOTE: the overlay window runs with `sandbox: true`, so `require` here is a
 * polyfill limited to `electron` and a few Node builtins — relative requires
 * fail at runtime with an opaque error and a blank window. Each surface keeps
 * its own self-contained preload for that reason; do not factor the `on`
 * helper below into a shared module.
 */

const { contextBridge, ipcRenderer } = require('electron');

const ALLOWED_RECEIVE = new Set([
  'dictation:start',
  'dictation:stop',
  'overlay:layout',
  'settings:changed',
  'stream:partial',
  'stream:final',
  'stream:pasted',
  'stream:metrics',
  'stream:error',
  'stream:ended',
  'stream:state',
]);

function on(channel, cb) {
  if (!ALLOWED_RECEIVE.has(channel) || typeof cb !== 'function') {
    return () => {};
  }
  const handler = (_e, payload) => cb(payload);
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.removeListener(channel, handler);
}

const api = {
  getConfig: () => ipcRenderer.invoke('config:get'),
  toggleDictation: () => ipcRenderer.invoke('dictation:toggle'),
  quit: () => ipcRenderer.invoke('app:quit'),
  showQuitMenu: () => ipcRenderer.invoke('app:quit-menu'),

  onStart: (cb) => on('dictation:start', cb),
  onStop: (cb) => on('dictation:stop', cb),
  onLayout: (cb) => on('overlay:layout', cb),
  onSettingsChanged: (cb) => on('settings:changed', cb),

  /** @param {ArrayBuffer|Uint8Array} pcm */
  sendPcm: (pcm) => {
    const buf = pcm instanceof ArrayBuffer ? new Uint8Array(pcm) : pcm;
    ipcRenderer.send('stream:pcm', buf);
  },
  onPartial: (cb) => on('stream:partial', cb),
  onFinal: (cb) => on('stream:final', cb),
  onPasted: (cb) => on('stream:pasted', cb),
  onMetrics: (cb) => on('stream:metrics', cb),
  onStreamError: (cb) => on('stream:error', cb),
  onStreamEnded: (cb) => on('stream:ended', cb),
  onStreamState: (cb) => on('stream:state', cb),

  cancelled: () => ipcRenderer.send('dictation:cancelled'),
  idleHide: () => ipcRenderer.send('dictation:idle-hide'),
  setFloaterMode: (mode) => ipcRenderer.invoke('floater:set-mode', mode),
  beginDrag: (screenX, screenY) => ipcRenderer.invoke('floater:drag-begin', { screenX, screenY }),
  moveDrag: (screenX, screenY) => ipcRenderer.send('floater:drag-move', { screenX, screenY }),
  endDrag: () => ipcRenderer.send('floater:drag-end'),
};

contextBridge.exposeInMainWorld('relay', api);
