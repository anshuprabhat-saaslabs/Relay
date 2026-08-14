'use strict';

const path = require('path');
const { app, Tray, Menu, nativeImage, shell } = require('electron');
const { state } = require('./state');
const { getSettings, updateSettings } = require('./settings');
const { getSttConfig } = require('./config');
const { remintSandboxCredentials, ensureSandboxCredentials } = require('./sandbox');
const { isAccessibilityGranted, ensureAccessibilityPrompt } = require('./permissions');
const { getHotkey } = require('./constants');
const { bus, EVENTS } = require('./bus');
const { openSurface } = require('./window-manager');

const FALLBACK_TRAY_PNG =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAYAAABzenr0AAAAnUlEQVR4Ae3WMQ6AIAwF0L+Be/D+R+JiTFwYGBgaFxpCQltK+5KBhP+SQqEIIYQQQgj5N+YAzgAOgB2w0QRwBVwAPYAV0IuZB7gBHoAFsPRgHsAMeAJGwNbDPIC+gDmw9jAP0BcwAdae5gF6AabA2tM8QC/ABFh7mgfoBRgDa0/zAL0AQ2DtaR6gF6APrD3NA/QCdIG1p3mAXoA2sPY0D9AL0ATWnub5tg8IIYQQQgj5Fy+F5yH5bK0k0gAAAABJRU5ErkJggg==';

/**
 * The app menu governs keyboard roles inside focusable windows, so it matters
 * MORE now that the dock icon is gone, not less. Without the Edit role, ⌘C /
 * ⌘V / ⌘Z / ⌘A silently stop working in every text field in Settings.
 */
function installAppMenu() {
  const isMac = process.platform === 'darwin';

  const template = [
    ...(isMac
      ? [
          {
            label: 'Relay',
            submenu: [
              { role: 'about' },
              { type: 'separator' },
              {
                label: 'Settings…',
                accelerator: 'Command+,',
                click: () => openSurface('prefs'),
              },
              // The only place transcripts can be reviewed and corrected, and
              // until now it existed solely in the tray menu.
              {
                label: 'Recent Dictations…',
                accelerator: 'Command+Y',
                click: () => openSurface('history'),
              },
              { type: 'separator' },
              { role: 'hide' },
              { role: 'hideOthers' },
              { type: 'separator' },
              { label: 'Quit Relay', accelerator: 'Command+Q', click: () => app.quit() },
            ],
          },
        ]
      : []),
    { role: 'editMenu' },
    { role: 'windowMenu' },
  ];

  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

/**
 * Menu accelerators must be the plain ASCII form ("Command+Shift+Space");
 * macOS renders the ⌘⇧ glyphs itself. Passing the pretty form makes Electron
 * reject the whole accelerator.
 */
function menuAccelerator() {
  const accel = getHotkey();
  return /^[\x20-\x7E]+$/.test(accel) ? accel : undefined;
}

function trayTooltip() {
  if (state.isRecording) return 'Relay — listening';
  if (!isAccessibilityGranted()) return 'Relay — needs Accessibility for auto-paste';
  if (state.sandboxStatus && !state.sandboxStatus.ok) return 'Relay — not connected';
  return 'Relay — ready';
}

/** Developer-facing internals, hidden unless asked for (or running unpackaged). */
function diagnosticsSubmenu() {
  const stt = getSttConfig();
  const sandbox = state.sandboxStatus;
  return {
    label: 'Diagnostics',
    submenu: [
      {
        label: sandbox?.ok
          ? `Credentials: ${sandbox.tier || 'ok'} via ${sandbox.source || '—'}`
          : 'Credentials: not connected',
        enabled: false,
      },
      { label: `Model: ${stt.sttModel || '—'}`, enabled: false },
      {
        label: `Last run: ${state.harnessStatus === 'idle' ? 'none yet' : state.harnessStatus.slice(0, 60)}`,
        enabled: false,
      },
      { type: 'separator' },
      {
        label: 'Refresh credentials',
        click: async () => {
          try {
            state.sandboxStatus = await remintSandboxCredentials('tray-refresh');
            state.silentRemintsUsed = 0;
          } catch (err) {
            console.error('Credential refresh failed', err.message);
            state.sandboxStatus = await ensureSandboxCredentials();
          }
          bus.emit(EVENTS.SANDBOX_CHANGED, { status: state.sandboxStatus });
        },
      },
      {
        label: 'Open data folder',
        click: () => shell.openPath(app.getPath('userData')),
      },
    ],
  };
}

function rebuildTrayMenu() {
  if (!state.tray) return;

  const settings = getSettings();
  const { toggleDictation } = require('./dictation');
  const needsAccessibility = !isAccessibilityGranted();

  const items = [
    {
      label: state.isRecording ? 'Stop dictation' : 'Start dictation',
      accelerator: menuAccelerator(),
      click: () => toggleDictation(),
    },
    { type: 'separator' },
  ];

  // Surfaced only when broken. A permanently-visible warning becomes wallpaper.
  if (needsAccessibility) {
    items.push(
      {
        label: 'Auto-paste is off — grant Accessibility',
        click: () => ensureAccessibilityPrompt(),
      },
      { type: 'separator' }
    );
  }

  items.push(
    {
      label: 'Recent dictations & corrections…',
      accelerator: 'Command+Y',
      enabled: settings.history.enabled,
      click: () => openSurface('history'),
    },
    {
      label: 'Show floater',
      type: 'checkbox',
      checked: settings.overlay.showFloater,
      click: (item) =>
        updateSettings({ overlay: { showFloater: item.checked } }, { source: 'tray' }),
    },
    { type: 'separator' },
    {
      label: 'Settings…',
      accelerator: 'Command+,',
      click: () => openSurface('prefs'),
    }
  );

  if (settings.advanced.showDiagnostics || !app.isPackaged) {
    items.push(diagnosticsSubmenu());
  }

  items.push(
    { type: 'separator' },
    { label: 'Quit Relay', accelerator: 'Command+Q', click: () => app.quit() }
  );

  state.tray.setContextMenu(Menu.buildFromTemplate(items));
  state.tray.setToolTip(trayTooltip());
  // Visible even when the floater is hidden and the app is in the background.
  state.tray.setTitle(state.isRecording ? ' ●' : '');

  // Keep the dock's start/stop label in step with the tray's.
  if (process.platform === 'darwin' && app.dock) {
    app.dock.setMenu(buildDockMenu());
  }
}

function loadTrayIcon() {
  const iconPath = path.join(__dirname, 'assets', 'trayTemplate.png');
  // createFromPath picks up the @2x file beside it, so the asset already
  // carries both reps at the right point size. Resizing here would flatten it
  // back to one — and squaring it would squash the mark, which is 2.1:1.
  let icon = nativeImage.createFromPath(iconPath);
  if (icon.isEmpty()) {
    icon = nativeImage.createFromDataURL(FALLBACK_TRAY_PNG).resize({ width: 18, height: 18 });
  }
  if (process.platform === 'darwin') {
    icon.setTemplateImage(true);
  }
  return icon;
}

function createTray() {
  const tray = new Tray(loadTrayIcon());
  tray.on('click', () => tray.popUpContextMenu());
  tray.on('right-click', () => tray.popUpContextMenu());
  state.tray = tray;

  // Subscribe rather than letting producers call in — dictation.js emitting
  // these is what keeps it free of an import edge back to this module.
  bus.on(EVENTS.RECORDING_CHANGED, rebuildTrayMenu);
  bus.on(EVENTS.HARNESS_CHANGED, rebuildTrayMenu);
  bus.on(EVENTS.SANDBOX_CHANGED, rebuildTrayMenu);
  bus.on(EVENTS.SETTINGS_CHANGED, rebuildTrayMenu);
  bus.on(EVENTS.HISTORY_CHANGED, rebuildTrayMenu);

  rebuildTrayMenu();
}

/**
 * Right-click menu on the dock icon. Rebuilt on demand rather than cached so
 * the start/stop label matches the current state.
 */
function buildDockMenu() {
  const { toggleDictation } = require('./dictation');
  return Menu.buildFromTemplate([
    {
      label: state.isRecording ? 'Stop dictation' : 'Start dictation',
      click: () => toggleDictation(),
    },
    { type: 'separator' },
    { label: 'Recent dictations…', click: () => openSurface('history') },
    { label: 'Settings…', click: () => openSurface('prefs') },
  ]);
}

/** Right-click menu on the floater itself. */
function popupQuitMenu(browserWindow) {
  const { toggleDictation } = require('./dictation');
  const menu = Menu.buildFromTemplate([
    {
      label: state.isRecording ? 'Stop dictation' : 'Start dictation',
      click: () => toggleDictation(),
    },
    { type: 'separator' },
    { label: 'Settings…', click: () => openSurface('prefs') },
    {
      label: 'Hide floater',
      click: () => updateSettings({ overlay: { showFloater: false } }, { source: 'floater-menu' }),
    },
    { type: 'separator' },
    { label: 'Quit Relay', click: () => app.quit() },
  ]);

  if (browserWindow && !browserWindow.isDestroyed()) {
    menu.popup({ window: browserWindow });
  } else {
    menu.popup();
  }
}

module.exports = {
  installAppMenu,
  rebuildTrayMenu,
  createTray,
  popupQuitMenu,
  buildDockMenu,
};
