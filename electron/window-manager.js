'use strict';

/**
 * Registry for the ordinary app windows (Preferences, Onboarding, History).
 *
 * The overlay is deliberately NOT managed here. It is frameless, transparent,
 * non-focusable, always-on-top, visible on all workspaces, and positions
 * itself by anchor maths — sharing a base with these three would produce a
 * class that is mostly `if (isOverlay)`. overlay-window.js keeps its own
 * lifecycle; this module only handles windows that behave like windows.
 *
 * Windows live in a module-local Map rather than in state.js: state.js already
 * mixes process-scoped and session-scoped fields, and it drags a non-leaf
 * require subtree along with it.
 */

const path = require('path');
const { app, BrowserWindow, screen } = require('electron');
const { getSettings, updateSettings } = require('./settings');

const RENDERER = path.join(__dirname, '..', 'renderer');

const SURFACES = {
  prefs: {
    file: 'prefs.html',
    preload: 'preload-prefs.js',
    title: 'Relay Settings',
    width: 640,
    height: 580,
    minWidth: 560,
    minHeight: 440,
    resizable: true,
    rememberBounds: true,
  },
  onboarding: {
    file: 'onboarding.html',
    preload: 'preload-onboarding.js',
    title: 'Welcome to Relay',
    width: 580,
    height: 520,
    resizable: false,
    rememberBounds: false,
  },
  history: {
    file: 'history.html',
    preload: 'preload-history.js',
    title: 'Recent Dictations',
    width: 540,
    height: 640,
    minWidth: 440,
    minHeight: 360,
    resizable: true,
    rememberBounds: true,
  },
};

/** @type {Map<string, import('electron').BrowserWindow>} */
const windows = new Map();
/** @type {Map<string, ReturnType<typeof setTimeout>>} */
const boundsTimers = new Map();

function isAlive(win) {
  return Boolean(win && !win.isDestroyed());
}

/** A remembered rect is only usable if it still lands on a connected display. */
function restoreBounds(id, spec) {
  if (!spec.rememberBounds) return null;
  const saved = getSettings().ui.windowBounds?.[id];
  if (!saved) return null;

  const displays = screen.getAllDisplays();
  const visible = displays.some((d) => {
    const b = d.workArea;
    return (
      saved.x < b.x + b.width &&
      saved.x + saved.width > b.x &&
      saved.y < b.y + b.height &&
      saved.y + saved.height > b.y
    );
  });
  return visible ? saved : null;
}

function rememberBounds(id, win) {
  if (!isAlive(win)) return;
  const existing = boundsTimers.get(id);
  if (existing) clearTimeout(existing);
  boundsTimers.set(
    id,
    setTimeout(() => {
      boundsTimers.delete(id);
      if (!isAlive(win)) return;
      const { x, y, width, height } = win.getBounds();
      updateSettings(
        { ui: { windowBounds: { ...getSettings().ui.windowBounds, [id]: { x, y, width, height } } } },
        { source: `window:${id}` }
      );
    }, 500)
  );
}

/**
 * Create the surface or focus it if already open.
 * @param {keyof SURFACES} id
 * @param {object} [params] forwarded to the renderer once it has loaded
 */
function openSurface(id, params = {}) {
  const spec = SURFACES[id];
  if (!spec) throw new Error(`Unknown surface: ${id}`);

  const existing = windows.get(id);
  if (isAlive(existing)) {
    focusSurface(existing);
    if (Object.keys(params).length) existing.webContents.send('surface:params', params);
    return existing;
  }

  const saved = restoreBounds(id, spec);
  const win = new BrowserWindow({
    ...(saved || { width: spec.width, height: spec.height }),
    minWidth: spec.minWidth,
    minHeight: spec.minHeight,
    resizable: spec.resizable,
    title: spec.title,
    show: false,
    // Standard window behaviour: minimise to the dock, zoom, and full screen.
    // Onboarding stays fixed-size — zooming a five-step wizard is meaningless.
    minimizable: true,
    maximizable: spec.resizable,
    fullscreenable: spec.resizable,
    titleBarStyle: 'hiddenInset',
    webPreferences: {
      preload: path.join(__dirname, spec.preload),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (e) => e.preventDefault());

  win.webContents.on('did-fail-load', (_e, code, desc, url) => {
    console.error(`[window] ${id} failed to load ${url}: ${desc} (${code})`);
  });
  win.webContents.on('render-process-gone', (_e, details) => {
    console.error(`[window] ${id} renderer gone: ${details.reason}`);
  });

  win.loadFile(path.join(RENDERER, spec.file)).catch((err) => {
    console.error(`[window] ${id} loadFile failed`, err.message);
  });

  win.once('ready-to-show', () => {
    if (!app.isPackaged) console.log(`[window] ${id} ready`);
    if (!saved) win.center();
    focusSurface(win);
    if (Object.keys(params).length) win.webContents.send('surface:params', params);
  });

  if (spec.rememberBounds) {
    win.on('moved', () => rememberBounds(id, win));
    win.on('resized', () => rememberBounds(id, win));
  }

  win.on('closed', () => {
    windows.delete(id);
    const t = boundsTimers.get(id);
    if (t) {
      clearTimeout(t);
      boundsTimers.delete(id);
    }
  });

  windows.set(id, win);
  return win;
}

function focusSurface(win) {
  if (!isAlive(win)) return;
  // The app can be in the background with no windows up, so take focus before
  // showing — otherwise the window opens behind whatever the user is in.
  if (process.platform === 'darwin') app.focus({ steal: true });
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

function closeSurface(id) {
  const win = windows.get(id);
  if (isAlive(win)) win.close();
}

function getSurfaceWindow(id) {
  const win = windows.get(id);
  return isAlive(win) ? win : null;
}

function isSurfaceOpen(id) {
  return Boolean(getSurfaceWindow(id));
}

/**
 * Identify the sender of an IPC message so handlers can refuse channels that
 * do not belong to that surface.
 * @returns {'prefs'|'onboarding'|'history'|'overlay'|null}
 */
function surfaceIdFor(webContents) {
  for (const [id, win] of windows) {
    if (isAlive(win) && win.webContents.id === webContents.id) return id;
  }
  const { state } = require('./state');
  if (
    state.overlayWindow &&
    !state.overlayWindow.isDestroyed() &&
    state.overlayWindow.webContents.id === webContents.id
  ) {
    return 'overlay';
  }
  return null;
}

function broadcastToSurfaces(channel, payload) {
  for (const win of windows.values()) {
    if (isAlive(win)) win.webContents.send(channel, payload);
  }
}

function closeAllSurfaces() {
  for (const win of windows.values()) {
    if (isAlive(win)) win.destroy();
  }
  windows.clear();
}

module.exports = {
  SURFACES,
  openSurface,
  closeSurface,
  getSurfaceWindow,
  isSurfaceOpen,
  surfaceIdFor,
  broadcastToSurfaces,
  closeAllSurfaces,
};
