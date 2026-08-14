'use strict';

const { app, ipcMain, BrowserWindow, clipboard } = require('electron');
const { state } = require('./state');
const { getSttConfig } = require('./config');
const {
  getSettings,
  getStoredSettings,
  getEnvOverrides,
  updateSettings,
  resetSettings,
} = require('./settings');
const { getHotkey } = require('./constants');
const { asBoundedString } = require('./utils');
const { payloadToPcmBuffer } = require('./pcm-buffer');
const { cleanupTranscript } = require('./pyai-client');
const {
  setFloaterMode,
  beginDrag,
  moveDrag,
  endDrag,
  pinOverlay,
  showOverlayInactive,
} = require('./overlay-window');
const { popupQuitMenu } = require('./menus');
const { toggleDictation, stopDictationSession, sendPcm } = require('./dictation');
const { snapshotFrontmost, lastRemembered } = require('./paste-context');
const {
  surfaceIdFor,
  closeSurface,
  broadcastToSurfaces,
  openSurface,
  SURFACES,
} = require('./window-manager');
const hotkey = require('./hotkey');
const history = require('./history');
const glossary = require('./glossary');
const permissions = require('./permissions');
const { bus, EVENTS } = require('./bus');

/**
 * Channel ownership. With one non-focusable window an unscoped surface was
 * defensible; with four it is not — nothing but the overlay should be able to
 * push PCM frames or drive the floater's drag handles.
 * @returns {string | null} the sender's surface id, or null if not allowed
 */
function from(event, allowed) {
  const id = surfaceIdFor(event.sender);
  if (id && allowed.includes(id)) return id;
  console.warn(`[ipc] rejected message from ${id || 'unknown surface'}`);
  return null;
}

function publicConfig() {
  const stt = getSttConfig();
  const settings = getSettings();
  return {
    hotkey: getHotkey(),
    hasApiKey: stt.hasApiKey,
    baseUrl: stt.baseUrl,
    sttModel: stt.sttModel,
    chatModel: stt.chatModel,
    provider: stt.provider,
    tier: stt.tier,
    source: stt.source,
    sandbox: state.sandboxStatus,
    recording: state.isRecording,
    harness: state.harness.snapshot(),
    harnessStatus: state.harnessStatus,
    streaming: true,
    audio: settings.audio,
    paste: settings.paste,
    sounds: settings.sounds,
  };
}

function registerIpc() {
  // ── shared ──────────────────────────────────────────────────────────
  ipcMain.handle('config:get', () => publicConfig());
  ipcMain.handle('dictation:toggle', async () => {
    await toggleDictation();
    return { recording: state.isRecording };
  });
  ipcMain.handle('app:quit', () => app.quit());
  ipcMain.handle('surface:close', (event, id) => {
    const sender = surfaceIdFor(event.sender);
    if (sender && sender === id) closeSurface(id);
    return { ok: true };
  });

  /**
   * Cross-surface navigation. Whitelisted rather than open: the id is renderer
   * input and openSurface would otherwise take any string.
   */
  ipcMain.handle('surface:open', (event, id) => {
    if (!from(event, ['prefs', 'history'])) return { ok: false };
    const target = asBoundedString(id, 24);
    if (!Object.prototype.hasOwnProperty.call(SURFACES, target)) return { ok: false };
    openSurface(target);
    return { ok: true };
  });

  // ── overlay only ────────────────────────────────────────────────────
  ipcMain.on('stream:pcm', (event, payload) => {
    if (!from(event, ['overlay'])) return;
    const buf = payloadToPcmBuffer(payload);
    if (!buf) return;
    sendPcm(buf);
  });

  ipcMain.handle('floater:set-mode', (event, mode) => {
    if (!from(event, ['overlay'])) return { mode: state.floaterMode };
    setFloaterMode(mode === 'active' ? 'active' : 'dormant');
    return { mode: state.floaterMode };
  });

  ipcMain.handle('floater:drag-begin', async (event, coords = {}) => {
    if (!from(event, ['overlay'])) return { ok: false };
    const result = beginDrag(coords.screenX, coords.screenY);
    await snapshotFrontmost();
    const remembered = lastRemembered();
    if (remembered) {
      state.lastExternalApp = { name: remembered.name, bundleId: remembered.bundleId };
    }
    return result;
  });

  ipcMain.on('floater:drag-move', (event, coords = {}) => {
    if (!from(event, ['overlay'])) return;
    moveDrag(coords.screenX, coords.screenY);
  });

  ipcMain.on('floater:drag-end', (event) => {
    if (!from(event, ['overlay'])) return;
    endDrag();
  });

  ipcMain.handle('app:quit-menu', (event) => {
    if (!from(event, ['overlay'])) return { ok: false };
    popupQuitMenu(BrowserWindow.fromWebContents(event.sender));
    return { ok: true };
  });

  ipcMain.on('dictation:cancelled', (event) => {
    if (!from(event, ['overlay'])) return;
    void stopDictationSession().then(() => setFloaterMode('dormant'));
  });

  ipcMain.on('dictation:idle-hide', (event) => {
    if (!from(event, ['overlay'])) return;
    setFloaterMode('dormant');
    showOverlayInactive();
    pinOverlay('floating');
  });

  ipcMain.handle('llm:cleanup', async (event, payload = {}) => {
    if (!from(event, ['overlay'])) return { text: '', source: 'denied' };
    return cleanupTranscript(
      asBoundedString(payload.rawText, 20_000),
      asBoundedString(payload.tone, 40),
      asBoundedString(payload.frontmostApp, 80)
    );
  });

  // ── settings ────────────────────────────────────────────────────────
  ipcMain.handle('settings:get', (event) => {
    if (!from(event, ['prefs', 'onboarding', 'history'])) return null;
    return {
      settings: getStoredSettings(),
      effective: getSettings(),
      env: getEnvOverrides(),
    };
  });

  ipcMain.handle('settings:set', (event, patch) => {
    if (!from(event, ['prefs', 'onboarding'])) return { ok: false };
    // updateSettings does the whole schema walk; unknown keys never land.
    const result = updateSettings(patch, { source: 'prefs' });
    if (result.changed.some((k) => k.startsWith('history.'))) history.trimToCap();
    return { ...result, settings: getStoredSettings() };
  });

  ipcMain.handle('settings:reset', (event) => {
    if (!from(event, ['prefs'])) return null;
    resetSettings();
    return getStoredSettings();
  });

  // ── hotkey ──────────────────────────────────────────────────────────
  ipcMain.handle('hotkey:apply', (event, payload = {}) => {
    if (!from(event, ['prefs'])) return { ok: false, reason: 'denied' };
    return hotkey.applyHotkey(asBoundedString(payload.accelerator, 64));
  });

  ipcMain.handle('hotkey:begin-confirm', (event) => {
    if (!from(event, ['prefs'])) return { ok: false };
    hotkey.beginConfirm();
    return { ok: true };
  });

  ipcMain.handle('hotkey:end-confirm', (event) => {
    if (!from(event, ['prefs'])) return { ok: false };
    hotkey.endConfirm();
    return { ok: true };
  });

  // ── glossary ────────────────────────────────────────────────────────
  ipcMain.handle('glossary:get', (event) => {
    if (!from(event, ['prefs'])) return { terms: {} };
    return glossary.loadGlossary();
  });

  ipcMain.handle('glossary:save', (event, payload = {}) => {
    if (!from(event, ['prefs'])) return { ok: false };
    const raw = payload.terms;
    if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false };

    // applyGlossary compiles one RegExp per term and runs them over every
    // final frame in the streaming path, so an unbounded list is a live DoS
    // on dictation. 200 is far above any real vocabulary.
    const terms = {};
    for (const [k, v] of Object.entries(raw).slice(0, 200)) {
      const key = asBoundedString(k, 80).trim().toLowerCase();
      const value = asBoundedString(v, 80).trim();
      if (key && value) terms[key] = value;
    }
    glossary.saveGlossary({ terms });
    return { ok: true, count: Object.keys(terms).length };
  });

  // ── history ─────────────────────────────────────────────────────────
  ipcMain.handle('history:list', (event, payload = {}) => {
    if (!from(event, ['history'])) return [];
    return history.listHistory({
      query: asBoundedString(payload.query, 120),
      limit: Number(payload.limit) || 50,
    });
  });

  ipcMain.handle('history:update', (event, payload = {}) => {
    if (!from(event, ['history'])) return { ok: false };
    const id = asBoundedString(payload.id, 48);
    if (!/^[a-z0-9_]+$/.test(id)) return { ok: false };
    const entry = history.updateHistoryText(id, asBoundedString(payload.text, 20000));
    return entry ? { ok: true, entry } : { ok: false };
  });

  /**
   * Corrections the user confirmed in the History editor. Separate from
   * glossary:save (which is the prefs editor replacing the whole table) so this
   * surface can only ever add terms, never wipe the dictionary.
   */
  ipcMain.handle('glossary:learn', (event, payload = {}) => {
    if (!from(event, ['history'])) return { ok: false };
    const pairs = Array.isArray(payload.pairs) ? payload.pairs : [];
    const g = glossary.mergeCorrections(
      pairs.map((p) => ({
        from: asBoundedString(p?.from, 80),
        to: asBoundedString(p?.to, 80),
      }))
    );
    return { ok: true, count: Object.keys(g.terms).length };
  });

  ipcMain.handle('history:delete', (event, payload = {}) => {
    if (!from(event, ['history'])) return { ok: false };
    const id = asBoundedString(payload.id, 48);
    if (!/^[a-z0-9_]+$/.test(id)) return { ok: false };
    return { ok: history.deleteHistoryEntry(id) };
  });

  ipcMain.handle('history:clear', (event) => {
    if (!from(event, ['history', 'prefs'])) return { removed: 0 };
    return { removed: history.clearHistory() };
  });

  ipcMain.handle('history:copy', (event, payload = {}) => {
    if (!from(event, ['history'])) return { ok: false };
    const id = asBoundedString(payload.id, 48);
    // Look the text up here by id — never accept transcript text from a
    // renderer and write it to the clipboard on trust.
    const entry = history.getHistoryEntry(id);
    if (!entry) return { ok: false };
    clipboard.writeText(entry.text);
    return { ok: true };
  });

  ipcMain.handle('history:repaste', async (event, payload = {}) => {
    if (!from(event, ['history'])) return { ok: false };
    const entry = history.getHistoryEntry(asBoundedString(payload.id, 48));
    if (!entry) return { ok: false };

    // paste-context already refuses Relay's own windows as a target, so
    // the app the user was in before opening History is still remembered.
    const target = lastRemembered() || state.lastExternalApp;
    return state.pasteQueue.enqueue(entry.text, {
      appName: target?.name || '',
      bundleId: target?.bundleId || '',
    });
  });

  // ── permissions ─────────────────────────────────────────────────────
  ipcMain.handle('permissions:get', (event) => {
    if (!from(event, ['prefs', 'onboarding'])) return null;
    return permissions.snapshot();
  });

  ipcMain.handle('permissions:request-accessibility', (event) => {
    if (!from(event, ['prefs', 'onboarding'])) return { granted: false };
    return permissions.ensureAccessibilityPrompt();
  });

  ipcMain.handle('permissions:request-microphone', async (event) => {
    if (!from(event, ['prefs', 'onboarding'])) return { granted: false };
    return { granted: await permissions.requestMicrophone() };
  });

  // ── onboarding ──────────────────────────────────────────────────────
  ipcMain.handle('onboarding:complete', (event) => {
    if (!from(event, ['onboarding'])) return { ok: false };
    updateSettings(
      { meta: { onboardingCompletedAt: new Date().toISOString() } },
      { source: 'onboarding' }
    );
    return { ok: true };
  });

  // ── destructive ─────────────────────────────────────────────────────
  ipcMain.handle('data:clear-all', (event) => {
    if (!from(event, ['prefs'])) return { ok: false };
    const fs = require('fs');
    const path = require('path');
    const userData = app.getPath('userData');

    history.clearHistory();
    glossary.saveGlossary({ terms: {} });

    // Unbounded run/quota logs the user can neither read nor delete otherwise.
    for (const name of ['runs.jsonl', 'quota-events.jsonl']) {
      try {
        const file = path.join(userData, name);
        if (fs.existsSync(file)) fs.unlinkSync(file);
      } catch {
        /* best effort */
      }
    }
    return { ok: true };
  });

  // ── fan-out to open surfaces ────────────────────────────────────────
  bus.on(EVENTS.HOTKEY_FIRED, (payload) => broadcastToSurfaces('hotkey:fired', payload));
  bus.on(EVENTS.PERMISSIONS_CHANGED, (payload) =>
    broadcastToSurfaces('permissions:changed', payload)
  );
  bus.on(EVENTS.SETTINGS_CHANGED, ({ next }) => broadcastToSurfaces('settings:changed', next));
  bus.on(EVENTS.HISTORY_CHANGED, (payload) => broadcastToSurfaces('history:changed', payload));
}

module.exports = { registerIpc };
