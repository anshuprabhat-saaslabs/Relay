'use strict';

const path = require('path');
const { BrowserWindow, screen } = require('electron');
const { state } = require('./state');
const { getSettings, updateSettings } = require('./settings');
const {
  DORMANT_SIZE,
  ACTIVE_SIZE,
  ORB_SIZE,
  SHADOW_PAD,
  SCREEN_MARGIN_PX,
} = require('./constants');
const { toFiniteNumber } = require('./utils');

function hasOverlay() {
  return Boolean(state.overlayWindow && !state.overlayWindow.isDestroyed());
}

function pinOverlay(level = 'screen-saver') {
  if (!hasOverlay()) return;
  state.overlayWindow.setAlwaysOnTop(true, level, 1);
  // skipTransformProcessType keeps this from bouncing the app's activation
  // policy (regular → accessory → regular) on every re-pin. That bounce also
  // resets the window's collection behaviour, which is what silently dropped
  // the FullScreenAuxiliary bit and kept the floater off fullscreen spaces.
  state.overlayWindow.setVisibleOnAllWorkspaces(true, {
    visibleOnFullScreen: true,
    skipTransformProcessType: true,
  });
  if (typeof state.overlayWindow.moveTop === 'function') {
    state.overlayWindow.moveTop();
  }
}

/**
 * Both modes sit at screen-saver level. 'floating' (NSFloatingWindowLevel) is
 * low enough that the orb loses to another app's fullscreen space.
 *
 * UNRESOLVED: the floater still does not draw over a fullscreen space in
 * testing, even at this level and with the collection-behaviour fixes above.
 * All of that testing was against the unpackaged dev build, which runs under
 * Electron's own bundle id (com.github.electron) rather than the app's — a
 * plausible confound for Spaces membership. Re-test against a packaged
 * Relay.app before digging further here.
 */
function pinForCurrentMode() {
  pinOverlay('screen-saver');
}

/** Centre of the orb in screen coords, for the current window bounds and mode. */
function orbCentreOf(bounds, mode, side) {
  const cy = bounds.y + bounds.height / 2;
  if (mode !== 'active') {
    return { x: bounds.x + bounds.width / 2, y: cy };
  }
  const cx =
    side === 'left'
      ? bounds.x + SHADOW_PAD + ORB_SIZE / 2
      : bounds.x + bounds.width - SHADOW_PAD - ORB_SIZE / 2;
  return { x: cx, y: cy };
}

/** Remembered orb centre, falling back to the bottom-right of the primary display. */
function currentAnchor() {
  const stored = getSettings().overlay.anchor;
  if (stored && Number.isFinite(stored.x) && Number.isFinite(stored.y)) return stored;

  const work = screen.getPrimaryDisplay().workArea;
  return {
    x: work.x + work.width - 28 - ORB_SIZE / 2,
    y: work.y + work.height - 28 - ORB_SIZE / 2,
  };
}

function saveAnchor(anchor) {
  updateSettings({ overlay: { anchor } }, { source: 'overlay-drag' });
}

/**
 * Which way the pill should unfurl. Anchored on the half of the display the
 * orb is nearest, so it grows toward open screen instead of off the edge.
 * @returns {'left' | 'right'}
 */
function sideForAnchor(anchor) {
  const display = screen.getDisplayNearestPoint({
    x: Math.round(anchor.x),
    y: Math.round(anchor.y),
  });
  const midX = display.workArea.x + display.workArea.width / 2;
  // Orb right of centre → pill extends leftward, orb stays on the right.
  return anchor.x >= midX ? 'right' : 'left';
}

/**
 * Window bounds that keep the orb's centre exactly on `anchor`, so clicking
 * the orb never makes it jump out from under the cursor.
 */
function boundsForAnchor(anchor, mode, side) {
  const size = mode === 'active' ? ACTIVE_SIZE : DORMANT_SIZE;

  let x;
  if (mode === 'active') {
    x =
      side === 'left'
        ? anchor.x - SHADOW_PAD - ORB_SIZE / 2
        : anchor.x + SHADOW_PAD + ORB_SIZE / 2 - size.width;
  } else {
    x = anchor.x - size.width / 2;
  }
  const y = anchor.y - size.height / 2;

  const display = screen.getDisplayNearestPoint({
    x: Math.round(anchor.x),
    y: Math.round(anchor.y),
  });
  const work = display.workArea;
  const m = SCREEN_MARGIN_PX;

  return {
    x: Math.round(
      Math.min(Math.max(work.x + m - SHADOW_PAD, x), work.x + work.width - size.width - m + SHADOW_PAD)
    ),
    y: Math.round(
      Math.min(Math.max(work.y + m - SHADOW_PAD, y), work.y + work.height - size.height - m + SHADOW_PAD)
    ),
    width: size.width,
    height: size.height,
  };
}

/**
 * @param {'active' | 'dormant'} mode
 */
function setFloaterMode(mode) {
  if (!hasOverlay()) return;

  const nextMode = mode === 'active' ? 'active' : 'dormant';
  const bounds = state.overlayWindow.getBounds();
  // Derive the anchor from where the window actually is, so a drag that
  // happened since the last save is respected.
  const anchor = orbCentreOf(bounds, state.floaterMode, state.floaterSide);
  const side = sideForAnchor(anchor);

  state.floaterMode = nextMode;
  state.floaterSide = side;

  const next = boundsForAnchor(anchor, nextMode, side);
  const same =
    bounds.x === next.x &&
    bounds.y === next.y &&
    bounds.width === next.width &&
    bounds.height === next.height;

  if (!same) state.overlayWindow.setBounds(next);

  // The renderer flips the pill's flex direction so the orb stays on the
  // anchored edge.
  sendToOverlay('overlay:layout', { mode: nextMode, side });

  pinForCurrentMode();
  if (!state.overlayWindow.isVisible()) {
    state.overlayWindow.showInactive();
  }
}

function sendToOverlay(channel, payload) {
  if (!hasOverlay()) return;
  state.overlayWindow.webContents.send(channel, payload);
}

function beginDrag(screenX, screenY) {
  if (!hasOverlay()) return { ok: false };
  const x = toFiniteNumber(screenX);
  const y = toFiniteNumber(screenY);
  if (x == null || y == null) return { ok: false };

  const bounds = state.overlayWindow.getBounds();
  state.dragOffset = { dx: x - bounds.x, dy: y - bounds.y };
  return { ok: true };
}

function moveDrag(screenX, screenY) {
  if (!hasOverlay() || !state.dragOffset) return { ok: false };
  const x = toFiniteNumber(screenX);
  const y = toFiniteNumber(screenY);
  if (x == null || y == null) return { ok: false };

  state.overlayWindow.setPosition(
    Math.round(x - state.dragOffset.dx),
    Math.round(y - state.dragOffset.dy)
  );
  return { ok: true };
}

function endDrag() {
  if (!state.dragOffset) return { ok: true };
  state.dragOffset = null;

  if (hasOverlay()) {
    const anchor = orbCentreOf(
      state.overlayWindow.getBounds(),
      state.floaterMode,
      state.floaterSide
    );
    saveAnchor(anchor);

    // Dragging across the midline flips which way the pill will open.
    const side = sideForAnchor(anchor);
    if (side !== state.floaterSide) {
      state.floaterSide = side;
      sendToOverlay('overlay:layout', { mode: state.floaterMode, side });
    }
  }

  pinForCurrentMode();
  return { ok: true };
}

function showOverlayInactive() {
  if (!hasOverlay()) return;
  state.overlayWindow.showInactive();
  pinForCurrentMode();
}

function setOverlayVisible(visible) {
  if (!hasOverlay()) return;
  if (visible) {
    state.overlayWindow.showInactive();
    pinForCurrentMode();
  } else {
    state.overlayWindow.hide();
  }
}

function createOverlayWindow() {
  const anchor = currentAnchor();
  const side = sideForAnchor(anchor);
  state.floaterMode = 'dormant';
  state.floaterSide = side;

  state.overlayWindow = new BrowserWindow({
    ...boundsForAnchor(anchor, 'dormant', side),
    frame: false,
    transparent: true,
    resizable: false,
    movable: true,
    alwaysOnTop: true,
    // NSPanel (non-activating). A plain NSWindow will not join another app's
    // fullscreen space no matter what collection behaviour it is given; the
    // panel type is what actually lets an overlay draw there without stealing
    // focus from the fullscreen app.
    type: 'panel',
    skipTaskbar: true,
    hasShadow: false,
    show: false,
    focusable: false,
    acceptFirstMouse: true,
    // Deliberately NOT fullscreenable:false. Electron turns that into
    // NSWindowCollectionBehaviorFullScreenNone, which Apple documents as
    // mutually exclusive with the FullScreenAuxiliary bit that
    // setVisibleOnAllWorkspaces({ visibleOnFullScreen: true }) needs. The
    // window is frameless and non-resizable, so nothing can fullscreen it
    // anyway. NOTE: removing this alone did not make the floater appear over
    // fullscreen spaces in testing — see pinOverlay.
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false,
    },
  });

  pinOverlay('floating');
  state.overlayWindow.webContents.setBackgroundThrottling(false);
  state.overlayWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  state.overlayWindow.webContents.on('will-navigate', (e) => e.preventDefault());

  state.overlayWindow.loadFile(path.join(__dirname, '..', 'renderer', 'overlay.html'));
  state.overlayWindow.once('ready-to-show', () => {
    sendToOverlay('overlay:layout', { mode: 'dormant', side });
    if (getSettings().overlay.showFloater) {
      // Via showOverlayInactive so the pin is re-applied *after* the window is
      // on screen; collection behaviour set before the first show does not
      // reliably survive it.
      showOverlayInactive();
    }
  });

  state.overlayWindow.on('blur', () => {
    pinForCurrentMode();
  });

  state.overlayWindow.on('closed', () => {
    state.overlayWindow = null;
  });
}

module.exports = {
  hasOverlay,
  pinOverlay,
  pinForCurrentMode,
  setFloaterMode,
  sendToOverlay,
  beginDrag,
  moveDrag,
  endDrag,
  showOverlayInactive,
  setOverlayVisible,
  createOverlayWindow,
};
