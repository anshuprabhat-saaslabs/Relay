'use strict';

/**
 * Relay main process.
 *
 *   env.js             optional .env knobs (loaded first)
 *   overlay-window.js  floating mic + HUD
 *   menus.js           tray, app menu, global hotkey
 *   dictation.js       session lifecycle + Hear stream
 *   ipc.js             renderer bridge
 */

const path = require('path');

// Cursor/IDE shells sometimes set this; it makes require('electron') return a path string.
if (process.env.ELECTRON_RUN_AS_NODE) {
  delete process.env.ELECTRON_RUN_AS_NODE;
}

const electron = require('electron');
if (!electron || typeof electron !== 'object' || !electron.app) {
  console.error('Relay must be started with Electron (npm start), not Node.');
  process.exit(1);
}

const { app, globalShortcut, nativeImage } = electron;
const { loadEnv } = require('./env');

if (!app.isPackaged) {
  app.setPath('userData', path.join(app.getPath('appData'), 'relay-dev'));
}

loadEnv(app);

const { ensureSandboxCredentials } = require('./sandbox');
const {
  isAccessibilityGranted,
  startPermissionWatch,
  stopPermissionWatch,
} = require('./permissions');
const { createOverlayWindow, showOverlayInactive } = require('./overlay-window');
const { installAppMenu, createTray, buildDockMenu } = require('./menus');
const { registerCurrentHotkey, unregisterHotkey } = require('./hotkey');
const { wireSettingsEffects } = require('./settings-effects');
const { getSettings } = require('./settings');
const { closeAllSurfaces, openSurface, SURFACES } = require('./window-manager');
const { bus, EVENTS } = require('./bus');
const { registerIpc } = require('./ipc');
const {
  startFrontmostPolling,
  stopFrontmostPolling,
  closeHearStream,
} = require('./dictation');
const { state } = require('./state');

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  console.error(
    'Relay is already running (tray /Applications/Relay.app).\n' +
      'Quit that instance first, then run: npm run dev'
  );
  app.quit();
} else {
  app.whenReady().then(async () => {
    // FIRST — settings.js, credentials.js and history.js all cache on their
    // first read, so anything that touches them before this would survive the
    // wipe and hand a "fresh" install the previous one's state.
    const install = require('./fresh-install').ensureFreshInstall();
    if (install.fresh) {
      console.log(
        `New installation detected — cleared ${install.removed.length} file(s)` +
          `${install.removed.length ? `: ${install.removed.join(', ')}` : ''}. Running setup.`
      );
    }

    if (process.platform === 'darwin' && app.dock) {
      // Unpackaged runs inherit Electron's own icon, so point the dock at ours
      // explicitly — otherwise `npm start` looks like a different app.
      if (!app.isPackaged) {
        const icon = nativeImage.createFromPath(
          path.join(__dirname, '..', 'build', 'icon.png')
        );
        if (!icon.isEmpty()) app.dock.setIcon(icon);
      }
      app.dock.setMenu(buildDockMenu());
      app.dock.show();
    }

    registerIpc();
    installAppMenu();
    wireSettingsEffects();
    createOverlayWindow();
    createTray();
    registerCurrentHotkey();
    startFrontmostPolling();
    startPermissionWatch();

    state.sandboxStatus = await ensureSandboxCredentials();
    bus.emit(EVENTS.SANDBOX_CHANGED, { status: state.sandboxStatus });
    if (!state.sandboxStatus.ok) {
      console.warn(state.sandboxStatus.reason);
    } else {
      console.log(
        `Credentials ready via ${state.sandboxStatus.source} (${state.sandboxStatus.provider}, ${state.sandboxStatus.tier})`
      );
    }

    // Deliberately does not open System Settings here. Launching a system
    // pane before the user has asked for anything is hostile; the tray item
    // and the first paste attempt both offer it at a moment that makes sense.
    if (!isAccessibilityGranted()) {
      console.log(
        'Accessibility not granted — auto-paste will fall back to the clipboard until it is.'
      );
    }
    // First run. The migration in settings.js marks pre-existing installs as
    // already onboarded, so only genuinely new users land here.
    if (
      install.fresh ||
      !getSettings().meta.onboardingCompletedAt ||
      process.env.RELAY_ONBOARDING_RESET === '1'
    ) {
      openSurface('onboarding');
    }

    // Dev affordance: RELAY_OPEN=prefs|history|onboarding opens a surface
    // at launch, so they can be worked on without driving the tray by hand.
    const openAtBoot = String(process.env.RELAY_OPEN || '').trim();
    if (!app.isPackaged && openAtBoot && SURFACES[openAtBoot]) {
      openSurface(openAtBoot);
    }

    console.log('Relay ready. Click the orb or press the hotkey to dictate.');
  });

  // Clicking the dock icon. macOS convention is that an app with no open
  // windows opens its main one; Settings is the closest thing this app has.
  app.on('activate', (_event, hasVisibleWindows) => {
    showOverlayInactive();
    if (!hasVisibleWindows) openSurface('prefs');
  });

  app.on('second-instance', () => {
    showOverlayInactive();
    if (app.dock) app.focus({ steal: true });
  });

  app.on('will-quit', () => {
    unregisterHotkey();
    globalShortcut.unregisterAll();
    stopFrontmostPolling();
    stopPermissionWatch();
    closeHearStream();
    closeAllSurfaces();
  });

  app.on('window-all-closed', () => {
    // Stay alive via tray + floater
  });
}
