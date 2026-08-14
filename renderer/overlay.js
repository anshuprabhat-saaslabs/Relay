'use strict';

import {
  startCapture,
  stopCapture,
  isCapturing,
  configureCapture,
  releaseMic,
} from './audio-capture.js';

const root = document.getElementById('root');
const micBtn = document.getElementById('mic-btn');
const statusEl = document.getElementById('status');
const targetEl = document.getElementById('target');
const transcriptEl = document.getElementById('transcript');
const committedEl = document.getElementById('committed');
const pendingEl = document.getElementById('pending');
const waveBars = Array.from(document.querySelectorAll('#wave i'));

const DRAG_THRESHOLD_PX = 5;
const PLACEHOLDER = 'Listening…';

let toggling = false;
/** @type {{ x: number, y: number, moved: boolean } | null} */
let dragStart = null;
let dragRaf = 0;
let pendingDrag = null;

const finals = [];
let pending = '';
let session = { active: false, target: '', tone: 'neutral' };

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// ── Waveform ────────────────────────────────────────────────────────────
// Symmetric meter: one shared level drives seven bars weighted toward the
// centre, each easing toward its target so the motion reads as a voice rather
// than 50 discrete steps a second.

const BAR_WEIGHTS = [0.42, 0.68, 0.9, 1, 0.9, 0.68, 0.42];
const IDLE_SCALE = 0.14;
let level = 0;
let displayed = new Array(waveBars.length).fill(IDLE_SCALE);
let waveRaf = 0;
const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/** Speech peaks sit well under 1.0, so lift and compress into a usable range. */
function normalize(raw) {
  if (!Number.isFinite(raw) || raw <= 0) return 0;
  return Math.min(1, Math.pow(raw * 3.2, 0.7));
}

function paintWave() {
  waveRaf = 0;
  let settled = true;

  for (let i = 0; i < waveBars.length; i += 1) {
    const target = Math.max(IDLE_SCALE, level * BAR_WEIGHTS[i]);
    // Fast attack, slower release — matches how a level meter should behave.
    const ease = target > displayed[i] ? 0.55 : 0.18;
    const next = displayed[i] + (target - displayed[i]) * ease;
    if (Math.abs(next - displayed[i]) > 0.002) settled = false;
    displayed[i] = next;
    waveBars[i].style.transform = `scaleY(${next.toFixed(3)})`;
  }

  // Decay the driving level so the meter falls back to rest between words.
  level *= 0.86;
  if (level > 0.004) settled = false;

  if (!settled) waveRaf = requestAnimationFrame(paintWave);
}

function pumpWave(raw) {
  const next = normalize(raw);
  if (next > level) level = next;
  if (reduceMotion) return;
  if (!waveRaf) waveRaf = requestAnimationFrame(paintWave);
}

function resetWave() {
  level = 0;
  displayed = displayed.map(() => IDLE_SCALE);
  for (const bar of waveBars) bar.style.transform = `scaleY(${IDLE_SCALE})`;
  if (waveRaf) {
    cancelAnimationFrame(waveRaf);
    waveRaf = 0;
  }
}

// ── UI state ────────────────────────────────────────────────────────────

function setMode(mode, { resize = true } = {}) {
  root.dataset.mode = mode;
  root.classList.remove('mode-dormant', 'mode-active', 'mode-processing', 'mode-error');
  root.classList.add(`mode-${mode}`);

  if (resize) {
    window.relay.setFloaterMode(mode === 'dormant' ? 'dormant' : 'active');
  }

  micBtn.setAttribute(
    'aria-label',
    mode === 'active' ? 'Stop dictation' : 'Start dictation'
  );
  micBtn.title =
    mode === 'active' ? 'Stop dictation · ⎋ to cancel' : 'Click to dictate · drag to move';
}

function paintTranscript() {
  const committed = finals.join(' ');
  const empty = !committed && !pending;

  committedEl.textContent = empty ? PLACEHOLDER : committed;
  pendingEl.textContent = empty ? '' : (committed && pending ? ` ${pending}` : pending);
  transcriptEl.classList.toggle('is-empty', empty);

  // Keep the newest words in view without fighting a user scroll.
  transcriptEl.scrollTop = transcriptEl.scrollHeight;
}

function setStatus(text) {
  if (statusEl.textContent !== text) statusEl.textContent = text;
}


async function goDormant(delayMs = 0) {
  if (delayMs > 0) await delay(delayMs);
  finals.length = 0;
  pending = '';
  paintTranscript();
  resetWave();
  targetEl.textContent = '';
  setStatus('Ready');
  setMode('dormant');
  window.relay.idleHide();
}

async function failSession(message, { status = 'Problem' } = {}) {
  session.active = false;
  setStatus(status);
  setMode('error', { resize: false });
  finals.length = 0;
  pending = '';
  committedEl.textContent = message;
  pendingEl.textContent = '';
  transcriptEl.classList.remove('is-empty');
  resetWave();
  window.relay.cancelled();
  await goDormant(3200);
}

async function startSession(payload) {
  session = {
    active: true,
    target: payload.frontmostApp || '',
    tone: payload.tone || 'neutral',
  };

  finals.length = 0;
  pending = '';
  paintTranscript();
  targetEl.textContent = session.target ? `→ ${session.target}` : '';
  setStatus('Connecting');
  setMode('active', { resize: false });

  if (payload.error || !payload.api?.hasKey) {
    await failSession(payload.error || "Can't reach the transcription service.", {
      status: 'Offline',
    });
    return;
  }

  try {
    await startCapture(() => session.active);
    if (session.active) setStatus('Listening');
  } catch (err) {
    const denied = err?.name === 'NotAllowedError' || err?.name === 'SecurityError';
    // Only two lines are visible before the transcript scrolls, and nobody
    // scrolls a floater — error copy has to fit.
    await failSession(
      denied
        ? 'Turn on the microphone in System Settings › Privacy & Security.'
        : err?.message || "Couldn't start the microphone.",
      { status: denied ? 'No mic access' : 'Mic error' }
    );
  }
}

async function stopSession() {
  if (!session.active && !isCapturing()) {
    await goDormant(200);
    return;
  }
  session.active = false;
  setStatus('Finishing');
  setMode('processing', { resize: false });
  stopCapture();
  resetWave();
}

// ── Input ───────────────────────────────────────────────────────────────

function bindMicPointer() {
  micBtn.addEventListener('pointerdown', async (e) => {
    if (e.button !== 0) return;
    if (root.classList.contains('mode-processing')) return;
    dragStart = { x: e.screenX, y: e.screenY, moved: false };
    micBtn.setPointerCapture(e.pointerId);
    await window.relay.beginDrag(e.screenX, e.screenY);
  });

  micBtn.addEventListener('pointermove', (e) => {
    if (!dragStart) return;
    const dx = e.screenX - dragStart.x;
    const dy = e.screenY - dragStart.y;
    if (!dragStart.moved && Math.hypot(dx, dy) > DRAG_THRESHOLD_PX) {
      dragStart.moved = true;
    }
    if (!dragStart.moved) return;

    pendingDrag = { x: e.screenX, y: e.screenY };
    if (dragRaf) return;
    dragRaf = requestAnimationFrame(() => {
      dragRaf = 0;
      if (!pendingDrag) return;
      window.relay.moveDrag(pendingDrag.x, pendingDrag.y);
      pendingDrag = null;
    });
  });

  micBtn.addEventListener('pointerup', async (e) => {
    if (!dragStart) return;
    const wasDrag = dragStart.moved;
    dragStart = null;
    pendingDrag = null;
    if (dragRaf) {
      cancelAnimationFrame(dragRaf);
      dragRaf = 0;
    }
    try {
      micBtn.releasePointerCapture(e.pointerId);
    } catch {
      /* pointer already gone */
    }
    window.relay.endDrag();

    if (wasDrag || toggling || root.classList.contains('mode-processing')) return;
    toggling = true;
    try {
      await window.relay.toggleDictation();
    } finally {
      toggling = false;
    }
  });

  micBtn.addEventListener('pointercancel', () => {
    dragStart = null;
    pendingDrag = null;
    if (dragRaf) {
      cancelAnimationFrame(dragRaf);
      dragRaf = 0;
    }
    window.relay.endDrag();
  });

  micBtn.addEventListener('click', (e) => e.preventDefault());
}

function bindContextMenu() {
  root.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    window.relay.showQuitMenu();
  });
}

function bindMainEvents() {
  window.relay.onLayout((payload) => {
    if (!payload?.side) return;
    root.classList.toggle('side-right', payload.side === 'right');
    root.classList.toggle('side-left', payload.side === 'left');
  });

  window.relay.onStart((payload) => void startSession(payload || {}));
  window.relay.onStop(() => void stopSession());

  window.relay.onPartial((payload) => {
    if (!payload) return;
    pending = payload.text || '';
    paintTranscript();
    if (session.active) setStatus('Listening');
  });

  window.relay.onFinal((payload) => {
    const text = (payload?.text || '').trim();
    if (!text) return;
    if (payload.replace && finals.length) {
      finals[finals.length - 1] = text;
    } else {
      finals.push(text);
    }
    pending = '';
    paintTranscript();
    if (session.active) setStatus('Listening');
  });

  window.relay.onMetrics((snap) => {
  });

  window.relay.onPasted((payload) => {
    setStatus(payload?.mode === 'copy' ? 'Copied' : 'Pasted');
  });

  window.relay.onStreamState((payload) => {
    // Polishing happens after the stream stops, so it runs past the active
    // guard on purpose.
    if (payload?.state === 'polishing') {
      setStatus('Polishing…');
      return;
    }
    if (!session.active) return;
    if (payload?.state === 'reconnecting') setStatus('Reconnecting');
    else if (payload?.state === 'open') setStatus('Listening');
    else if (payload?.state === 'degraded') setStatus('Listening');
  });

  window.relay.onStreamError(() => {
    if (session.active) setStatus('Listening');
  });

  window.relay.onStreamEnded(async (payload) => {
    const record = payload?.record;
    if (record?.state === 'failed') {
      setStatus('Nothing heard');
    } else if (record?.finalsPasted > 0) {
      setStatus('Pasted');
    } else {
      setStatus('Done');
    }
    pending = '';
    paintTranscript();
    setMode('processing', { resize: false });
    await goDormant(700);
  });
}

// ── Boot ────────────────────────────────────────────────────────────────

async function boot() {
  bindMicPointer();
  bindContextMenu();
  bindMainEvents();
  setMode('dormant', { resize: false });
  paintTranscript();
  resetWave();

  try {
    const cfg = await window.relay.getConfig();
    configureCapture({
      keepWarmMs: cfg?.audio?.keepWarmMs,
      deviceId: cfg?.audio?.inputDeviceId || '',
      onLevel: pumpWave,
    });
  } catch {
    configureCapture({ onLevel: pumpWave });
  }

  window.relay.onSettingsChanged((cfg) => {
    configureCapture({
      keepWarmMs: cfg?.audio?.keepWarmMs,
      deviceId: cfg?.audio?.inputDeviceId || '',
    });
  });

  // Drop the mic before the window goes away rather than relying on teardown.
  window.addEventListener('beforeunload', releaseMic);
}

void boot();
