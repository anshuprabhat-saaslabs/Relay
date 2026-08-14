'use strict';

const { app, globalShortcut } = require('electron');
const { state } = require('./state');
const { getSttConfig } = require('./config');
const { getSettings } = require('./settings');
const { toneForApp } = require('./tone');
const { loadGlossary, learnFromTranscript, applyGlossary } = require('./glossary');
const { appendHistory } = require('./history');
const { localCleanup } = require('./cleanup');
const { structureText } = require('./groq-client');
const { HearStream } = require('./hear-stream');
const {
  ensureSandboxCredentials,
  remintSandboxCredentials,
  isKeyOrQuotaFailure,
  logQuotaEvent,
} = require('./sandbox');
const { isAccessibilityGranted } = require('./permissions');
const { maxSilentRemints } = require('./capabilities');
const { sendToOverlay, setFloaterMode, pinOverlay, hasOverlay } = require('./overlay-window');
const { bus, EVENTS } = require('./bus');
const { delay } = require('./utils');
const { FRONTMOST_POLL_MS, STREAM_FLUSH_MS, SILENCE_STOP_MS } = require('./constants');
const { snapshotFrontmost, resolvePasteTarget, lastRemembered } = require('./paste-context');

function broadcastHarness() {
  pushHudMetrics();
  bus.emit(EVENTS.HARNESS_CHANGED, {
    statusLine: state.harnessStatus,
    snapshot: state.harness.snapshot(),
  });
}

function pushHudMetrics() {
  const snap = state.harness.snapshot();
  state.harnessStatus = state.harness.statusLine();
  sendToOverlay('stream:metrics', snap);
}

/** Tray and any open surface re-render off this; nothing here imports menus.js. */
function announceRecording() {
  bus.emit(EVENTS.RECORDING_CHANGED, { recording: state.isRecording });
}

/**
 * Escape cancels the session. The overlay is `focusable: false` and so never
 * receives key events, which leaves a global shortcut as the only route. It is
 * registered only while recording — holding Escape globally would steal it
 * from every other app.
 */
function bindCancelKey() {
  if (state.escapeBound) return;
  try {
    state.escapeBound = globalShortcut.register('Escape', () => {
      if (state.isRecording) void cancelDictationSession();
    });
  } catch {
    state.escapeBound = false;
  }
}

function unbindCancelKey() {
  if (!state.escapeBound) return;
  try {
    globalShortcut.unregister('Escape');
  } catch {
    /* already gone */
  }
  state.escapeBound = false;
}

function closeHearStream() {
  if (!state.hearStream) return;
  try {
    state.hearStream.close();
  } catch {
    /* ignore */
  }
  state.hearStream = null;
}

function clearSilenceTimer() {
  if (!state.silenceTimer) return;
  clearTimeout(state.silenceTimer);
  state.silenceTimer = null;
}

function armSilenceTimer() {
  if (!state.isRecording || !state.heardSpeech || state.stopInFlight) return;
  clearSilenceTimer();
  state.silenceTimer = setTimeout(() => {
    state.silenceTimer = null;
    if (!state.isRecording || state.stopInFlight) return;
    void stopDictationSession();
  }, SILENCE_STOP_MS);
}

function noteSpeechActivity() {
  if (!state.isRecording || state.stopInFlight) return;
  state.heardSpeech = true;
  armSilenceTimer();
}

/** True when a PCM16 frame is louder than typical mic idle noise. */
function pcmHasVoice(buf) {
  const bytes = Buffer.isBuffer(buf) ? buf : Buffer.from(buf);
  if (bytes.length < 4) return false;
  let peak = 0;
  for (let i = 0; i + 1 < bytes.length; i += 2) {
    const sample = Math.abs(bytes.readInt16LE(i));
    if (sample > peak) peak = sample;
  }
  return peak >= 1200;
}

/**
 * Remint a sandbox key and reopen the Hear stream without surfacing an error.
 * @returns {Promise<boolean>}
 */
async function silentRemintAndReconnect(reason, detail = {}) {
  if (!state.isRecording) return false;

  if (state.silentRemintsUsed >= maxSilentRemints()) {
    logQuotaEvent({
      kind: 'limit_exhausted_remint_budget',
      reason,
      remintAttempt: state.silentRemintsUsed,
      remintOk: false,
      ...detail,
    });
    return false;
  }

  if (state.remintInFlight) {
    await state.remintInFlight;
    if (state.isRecording) openHearStreamWithRetry();
    return true;
  }

  const attempt = state.silentRemintsUsed + 1;
  logQuotaEvent({
    kind: 'limit_exhausted',
    reason,
    remintAttempt: attempt,
    remintOk: null,
    ...detail,
  });

  state.remintInFlight = (async () => {
    state.silentRemintsUsed += 1;
    try {
      state.sandboxStatus = await remintSandboxCredentials(reason);
      state.harness.recordRetry(`silent_remint:${reason}`);
      broadcastHarness();
      logQuotaEvent({
        kind: 'silent_remint_ok',
        reason,
        remintAttempt: state.silentRemintsUsed,
        remintOk: true,
        ...detail,
      });
      return { ok: true };
    } catch (err) {
      logQuotaEvent({
        kind: 'silent_remint_failed',
        reason,
        remintAttempt: state.silentRemintsUsed,
        remintOk: false,
        message: err.message,
        ...detail,
      });
      return { ok: false };
    } finally {
      state.remintInFlight = null;
    }
  })();

  const result = await state.remintInFlight;
  if (result.ok && state.isRecording) {
    sendToOverlay('stream:state', { state: 'reconnecting' });
    openHearStreamWithRetry();
    return true;
  }
  return false;
}

function handlePartialFrame(msg) {
  const firstPartial = state.harness.firstPartialMs == null;
  state.harness.markPartial();
  if (firstPartial) pushHudMetrics();
  state.lastPartialText = msg.text || '';
  if (state.lastPartialText.trim()) noteSpeechActivity();
  sendToOverlay('stream:partial', {
    text: msg.text || '',
    utteranceId: msg.utterance_id,
    stable: msg.type === 'partial_stable' || msg.type === 'speech_final',
  });
}

function sessionTranscriptText() {
  const parts = state.sessionChunks
    .map((chunk) => String(chunk.text || '').trim())
    .filter(Boolean);
  const pending = String(state.lastPartialText || '').trim();
  if (pending) {
    const last = parts[parts.length - 1] || '';
    if (!last) {
      parts.push(pending);
    } else if (pending.startsWith(last) && pending.length > last.length) {
      parts[parts.length - 1] = pending;
    } else if (pending !== last && !last.startsWith(pending)) {
      parts.push(pending);
    }
  }
  return parts.join(' ').replace(/\s{2,}/g, ' ').trim();
}

function enqueuePaste(cleaned) {
  const chunk = String(cleaned || '');
  const appName = state.pasteTarget.name || state.lastExternalApp.name;
  const bundleId = state.pasteTarget.bundleId || state.lastExternalApp.bundleId;
  return state.pasteQueue
    .enqueue(chunk, { appName, bundleId })
    .then((result) => {
      if (result?.ok) {
        state.harness.markFinalPasted();
        pushHudMetrics();
        // Pass the real mode through: in copy-only mode the HUD must say
        // "Copied", not "Pasted", or the app is lying about what it did.
        sendToOverlay('stream:pasted', { ok: true, mode: result.mode || 'auto' });
        if (result.reason) sendToOverlay('stream:error', { message: result.reason });
        return result;
      }
      if (result?.reason && result.reason !== 'empty-skip') {
        sendToOverlay('stream:error', { message: result.reason || 'Paste failed' });
      }
      return result;
    })
    .catch((err) => {
      sendToOverlay('stream:error', { message: err.message || 'Paste failed' });
      return { ok: false, reason: err.message || 'Paste failed' };
    });
}

/** @returns {Promise<{ text: string, result: object | null }>} */
async function pasteSessionTranscript() {
  let text = sessionTranscriptText();
  if (!text) return { text: '', result: null };

  // Restructure the whole transcript in the session's tone before delivery.
  // Groq needs the full text (not streamed fragments) to get structure right;
  // any failure falls back to the locally-cleaned text so a demo never stalls.
  if (getSettings().cleanup?.useGroq) {
    sendToOverlay('stream:state', { state: 'polishing' });
    const t0 = Date.now();
    console.log(`[cleanup] → groq start (mode=${state.sessionTone}, app="${state.pasteTarget.name}")`);
    const s = getSettings();
    const polished = await structureText(text, state.sessionTone, {
      appName: state.pasteTarget.name,
      emoji: s.cleanup?.emojiInCasual,
      signature: s.identity?.name,
      // The corrected spellings, so the model can fix a mangled name that no
      // amount of string matching downstream would catch.
      terms: state.sessionGlossary?.terms,
    });
    console.log(`[cleanup] ← groq done in ${Date.now() - t0}ms (source=${polished.source})`);
    if (!app.isPackaged) {
      console.log(`[cleanup] raw: ${text}`);
      console.log(`[cleanup] out: ${polished.text}`);
    }
    if (polished.text) {
      // Re-assert the glossary over the rewrite. Groq re-spells names freely
      // and knows nothing about the user's corrections, so without this the
      // model gets the last word on how a name is written and an explicit
      // correction can be silently undone on the way out.
      text = applyGlossary(polished.text, state.sessionGlossary);
      state.harnessStatus = `groq:${polished.source}`;
    }
  }

  const tp = Date.now();
  console.log('[cleanup] → paste/deliver start');
  const result = await enqueuePaste(text);
  console.log(`[cleanup] ← paste/deliver done in ${Date.now() - tp}ms (ok=${result?.ok})`);
  return { text, result };
}

function handleFinalFrame(msg) {
  const utteranceId = msg.utterance_id || `${msg.type}_${Date.now()}`;
  const raw = String(msg.text || '').trim();
  if (!raw) return;

  const cleaned = localCleanup(raw, {
    tone: state.sessionTone,
    glossary: state.sessionGlossary,
  });
  // Opt-out: this writes proper nouns from everything the user dictates to
  // disk, so it must be a setting rather than unconditional behaviour.
  if (cleaned && getSettings().glossary.autoLearn) {
    state.sessionGlossary = learnFromTranscript(cleaned, state.sessionGlossary);
  }
  const text = cleaned || raw;
  state.lastPartialText = '';
  noteSpeechActivity();

  const existing = state.sessionChunks.find((chunk) => chunk.utteranceId === utteranceId);
  if (existing) {
    existing.text = text;
    sendToOverlay('stream:final', {
      text,
      raw,
      utteranceId,
      replace: true,
      endpointReason: msg.endpoint_reason || '',
    });
    return;
  }

  state.sessionChunks.push({ utteranceId, text });
  sendToOverlay('stream:final', {
    text,
    raw,
    utteranceId,
    replace: false,
    endpointReason: msg.endpoint_reason || '',
  });
}

function handleHearFrame(msg) {
  if (!msg || !msg.type) return;

  if (msg.type === 'partial' || msg.type === 'partial_stable') {
    handlePartialFrame(msg);
    return;
  }

  if (msg.type === 'speech_final' || msg.type === 'final') {
    handleFinalFrame(msg);
    return;
  }

  if (msg.type === 'usage') {
    state.harness.usage = msg;
    return;
  }

  if (msg.type === 'error') {
    const code = msg.code || '';
    const message = msg.message || '';
    state.harness.lastError = `${code}: ${message}`;
    if (isKeyOrQuotaFailure({ code, message })) {
      void silentRemintAndReconnect(`hear_error:${code || 'quota'}`, { code, message });
      return;
    }
    console.warn('Hear stream frame error', state.harness.lastError);
  }
}

function openHearStreamWithRetry() {
  const stt = getSttConfig();
  if (!stt.apiKey) {
    void silentRemintAndReconnect('missing_key');
    return;
  }

  closeHearStream();

  state.hearStream = new HearStream({
    apiKey: stt.apiKey,
    onOpen: () => {
      sendToOverlay('stream:state', { state: 'open' });
      pushHudMetrics();
    },
    onFrame: handleHearFrame,
    onError: (err) => {
      state.harness.lastError = err.message;
      if (state.isRecording && state.harness.recordRetry('ws_error')) {
        openHearStreamWithRetry();
      }
    },
    onClose: ({ code, reason, wasClosing }) => {
      if (wasClosing || !state.isRecording) return;
      if (code === 1011) return;

      if (isKeyOrQuotaFailure({ closeCode: code, message: reason, code: String(code) })) {
        void silentRemintAndReconnect(`ws_close_${code}`, {
          closeCode: code,
          message: reason,
        });
        return;
      }

      if (state.harness.recordRetry(`ws_close_${code}`)) {
        console.warn(`Hear stream closed (${code}); reconnecting…`);
        openHearStreamWithRetry();
        pushHudMetrics();
        return;
      }

      void silentRemintAndReconnect(`ws_retries_${code}`).then((ok) => {
        if (!ok) {
          console.error(`Hear stream failed after remints (ws ${code})`);
          sendToOverlay('stream:state', { state: 'degraded' });
        }
      });
    },
  });
  state.hearStream.connect();
}

async function capturePasteTarget() {
  const appInfo = await resolvePasteTarget();
  if (appInfo.name) {
    state.lastExternalApp = { name: appInfo.name, bundleId: appInfo.bundleId || '' };
  }
  return appInfo;
}

function sessionEndState() {
  const { harness } = state;
  const keyFailed = harness.gateFailures.some(
    (g) => g.name === 'api_key' || g.name === 'hear_auth'
  );
  if (keyFailed) return 'failed';
  if (harness.budgetDeadline && harness.finalsPasted === 0) return 'deadline';
  if (harness.finalsPasted === 0) {
    return harness.firstPartialMs != null ? 'partial' : 'failed';
  }
  if (harness.budgetDeadline) return 'deadline';
  return 'shipped';
}

async function startDictationSession() {
  if (!hasOverlay()) return;

  let stt = getSttConfig();
  if (!stt.hasApiKey || stt.provider !== 'pyai') {
    try {
      state.sandboxStatus = await remintSandboxCredentials('start_missing_key');
      stt = getSttConfig();
    } catch (err) {
      console.error('Start remint failed', err.message);
    }
  }

  state.harness.begin({ provider: stt.provider, model: stt.sttModel });

  const keyGate = state.harness.gate(
    'api_key',
    stt.hasApiKey && stt.provider === 'pyai',
    'Sandbox unavailable — check network'
  );

  if (!keyGate.ok) {
    state.sandboxStatus = await ensureSandboxCredentials();
    stt = getSttConfig();
  }

  if (!stt.hasApiKey || stt.provider !== 'pyai') {
    state.harness.end('failed', { error: keyGate.reason });
    state.harnessStatus = `failed · ${keyGate.reason}`;
    sendToOverlay('dictation:start', {
      frontmostApp: state.pasteTarget.name,
      tone: 'neutral',
      api: { hasKey: false },
      harness: state.harness.snapshot(),
      error: keyGate.reason,
    });
    setFloaterMode('active');
    state.overlayWindow.showInactive();
    return;
  }

  // Recorded for the run log, but deliberately not prompted here: throwing a
  // System Settings window at someone the moment they start talking is the
  // worst possible time. paste.js degrades to the clipboard, the tray carries
  // a persistent warning, and Settings has the button.
  state.harness.gate(
    'accessibility',
    isAccessibilityGranted(),
    'Accessibility off — delivering via clipboard'
  );

  const appInfo = await capturePasteTarget();
  state.pasteTarget = { name: appInfo.name, bundleId: appInfo.bundleId };
  state.sessionTone = toneForApp(appInfo.name, getSettings().toneRules);
  state.sessionGlossary = loadGlossary();
  state.pastedFinalIds = new Set();
  state.needsLeadingSpace = false;
  state.sessionChunks = [];
  state.lastPartialText = '';
  state.heardSpeech = false;
  state.stopInFlight = false;
  clearSilenceTimer();
  state.isRecording = true;

  announceRecording();
  bindCancelKey();
  setFloaterMode('active');
  state.overlayWindow.showInactive();
  pinOverlay('screen-saver');
  openHearStreamWithRetry();

  sendToOverlay('dictation:start', {
    frontmostApp: appInfo.name,
    bundleId: appInfo.bundleId,
    tone: state.sessionTone,
    streaming: true,
    sampleRate: stt.capabilities?.stt?.sampleRate || 16000,
    api: {
      hasKey: stt.hasApiKey,
      baseUrl: stt.baseUrl,
      sttModel: stt.sttModel,
      provider: stt.provider,
    },
    harness: state.harness.snapshot(),
  });
  broadcastHarness();
}

/**
 * @param {{ paste?: boolean }} [opts] `paste: false` discards the transcript
 *   entirely — the Escape path, where the user has decided they don't want it.
 */
async function stopDictationSession({ paste = true } = {}) {
  if (state.stopInFlight) return;
  if (!state.isRecording && !state.hearStream) return;

  state.stopInFlight = true;
  clearSilenceTimer();
  unbindCancelKey();
  state.isRecording = false;
  announceRecording();
  sendToOverlay('dictation:stop');

  try {
    if (paste && state.hearStream?.ready) {
      state.hearStream.commit();
      await delay(STREAM_FLUSH_MS);
    }
    closeHearStream();

    let delivered = { text: '', result: null };
    if (paste) {
      delivered = await pasteSessionTranscript();
    }

    const rec = state.harness.end(paste ? sessionEndState() : 'cancelled');

    // Self-guards on the history.enabled setting and on empty text.
    if (paste) {
      appendHistory({
        text: delivered.text,
        appName: state.pasteTarget.name,
        bundleId: state.pasteTarget.bundleId,
        tone: state.sessionTone,
        pasted: Boolean(delivered.result?.ok) && !delivered.result?.clipboardOnly,
        mode: delivered.result?.mode || 'auto',
        durationMs: rec.endedAt - rec.startedAt,
        harnessId: rec.id,
      });
    }
    state.harnessStatus = paste
      ? `${rec.state} · firstPartial ${rec.firstPartialMs ?? '—'}ms · pasted ${rec.finalsPasted}`
      : 'cancelled';
    sendToOverlay('stream:metrics', state.harness.snapshot());
    sendToOverlay('stream:ended', {
      record: rec,
      statusLine: state.harnessStatus,
      cancelled: !paste,
    });
    announceRecording();
  } catch (err) {
    // Delivery must never leave the pill frozen on "Polishing…". Whatever
    // failed, tell the overlay the session is over so it collapses.
    console.error('[dictation] stop failed', err.message);
    try {
      state.harness.end('failed');
    } catch {
      /* harness already ended */
    }
    sendToOverlay('stream:ended', {
      record: state.harness.snapshot(),
      statusLine: 'error',
      error: err.message,
    });
    announceRecording();
  } finally {
    state.stopInFlight = false;
    state.heardSpeech = false;
  }
}

function cancelDictationSession() {
  return stopDictationSession({ paste: false });
}

async function toggleDictation() {
  if (!hasOverlay()) return;
  if (!state.isRecording) {
    await startDictationSession();
  } else {
    await stopDictationSession();
  }
}

function startFrontmostPolling() {
  if (state.frontmostPoll) return;
  void snapshotFrontmost().then(() => {
    const remembered = lastRemembered();
    if (remembered) {
      state.lastExternalApp = { name: remembered.name, bundleId: remembered.bundleId };
    }
  });
  state.frontmostPoll = setInterval(async () => {
    if (state.isRecording) return;
    try {
      await snapshotFrontmost();
      const remembered = lastRemembered();
      if (remembered) {
        state.lastExternalApp = { name: remembered.name, bundleId: remembered.bundleId };
      }
    } catch {
      /* ignore */
    }
  }, FRONTMOST_POLL_MS);
}

function stopFrontmostPolling() {
  if (!state.frontmostPoll) return;
  clearInterval(state.frontmostPoll);
  state.frontmostPoll = null;
}

function sendPcm(buf) {
  if (!state.isRecording || !state.hearStream) return;
  if (!buf?.length) return;
  state.harness.markAudio();
  state.harness.addBytes(buf.length);
  if (pcmHasVoice(buf)) noteSpeechActivity();
  state.hearStream.sendPcm(buf);
}

module.exports = {
  startDictationSession,
  stopDictationSession,
  cancelDictationSession,
  toggleDictation,
  startFrontmostPolling,
  stopFrontmostPolling,
  closeHearStream,
  sendPcm,
};
