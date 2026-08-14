'use strict';

const api = window.prefs;

// Output modes shown in the tone-rules editor. value must match the main
// process's modes (electron/tone.js MODES); labels are user-facing.
const MODES = [
  { value: 'email', label: 'Email' },
  { value: 'casual', label: 'Casual' },
  { value: 'notes', label: 'Notes' },
  { value: 'command', label: 'Command' },
  { value: 'neutral', label: 'Neutral' },
];
/** Names an older stored rule might carry → current mode. */
const MODE_ALIASES = { formal: 'email', chat: 'casual', terse: 'command', code: 'command' };

let settings = null;
let envOverrides = {};
// Edited as an array of {from, to} pairs so a row can be empty while you type,
// its trigger word can be changed, and delete can key off the row index — none
// of which works with a bare {from: to} object.
let glossaryPairs = [];

// ── helpers ──────────────────────────────────────────────────────────────

function getPath(obj, dotted) {
  return dotted.split('.').reduce((acc, k) => (acc == null ? acc : acc[k]), obj);
}

/** Turn 'a.b.c' + value into { a: { b: { c: value } } } for the patch API. */
function toPatch(dotted, value) {
  return dotted.split('.').reduceRight((acc, key) => ({ [key]: acc }), value);
}

function setNote(el, text, kind = '') {
  el.textContent = text || '';
  el.className = `note${kind ? ` ${kind}` : ''}`;
}

async function save(dotted, value) {
  const result = await api.setSettings(toPatch(dotted, value));
  if (result?.settings) settings = result.settings;
  return result;
}

function prettyAccelerator(accel) {
  return String(accel || '')
    .replace(/CommandOrControl|Command|Cmd/gi, '⌘')
    .replace(/Control|Ctrl/gi, '⌃')
    .replace(/Option|Alt/gi, '⌥')
    .replace(/Shift/gi, '⇧')
    // After the modifiers, so 'Control+Left' has already lost its 'Control'.
    .replace(/\bUp\b/g, '↑')
    .replace(/\bDown\b/g, '↓')
    .replace(/\bLeft\b/g, '←')
    .replace(/\bRight\b/g, '→')
    .replace(/\bReturn\b/g, '↩')
    .replace(/\bEscape\b/g, '⎋')
    .replace(/\+/g, '');
}

// ── generic bindings ─────────────────────────────────────────────────────

function bindSimpleControls() {
  for (const el of document.querySelectorAll('[data-setting]')) {
    const key = el.dataset.setting;

    const commit = async () => {
      let value;
      if (el.type === 'checkbox') value = el.checked;
      else if (el.tagName === 'SELECT' && /^\d+$/.test(el.value)) value = Number(el.value);
      else value = el.value;

      const result = await save(key, value);
      if (result?.rejected?.includes(key)) {
        // Snap back so the control never shows a value that wasn't stored.
        renderSettings();
      }
    };

    el.addEventListener('change', commit);

    // Text fields only fire 'change' on blur, so a name typed and then used
    // immediately (without clicking away) would never save. Persist as they
    // type, debounced.
    if (el.tagName === 'INPUT' && el.type === 'text') {
      let timer = null;
      el.addEventListener('input', () => {
        clearTimeout(timer);
        timer = setTimeout(commit, 350);
      });
    }
  }
}

function renderSettings() {
  for (const el of document.querySelectorAll('[data-setting]')) {
    const key = el.dataset.setting;
    const value = getPath(settings, key);
    if (el.type === 'checkbox') el.checked = Boolean(value);
    else el.value = String(value ?? '');

    // A value pinned by an env var can't be changed here — say so rather than
    // letting the control look broken.
    const owner = envOverrides[key];
    const row = el.closest('.row');
    if (owner && row && !row.querySelector('.locked')) {
      el.disabled = true;
      const hint = document.createElement('div');
      hint.className = 'locked';
      hint.textContent = `Set by ${owner} in your environment`;
      row.querySelector('.label')?.appendChild(hint);
    }
  }

  document.getElementById('paste-hint').textContent =
    settings.paste.mode === 'auto'
      ? 'Needs Accessibility. Falls back to copying if it is off.'
      : 'Relay will not press ⌘V for you.';

  document.getElementById('history-max').disabled = !settings.history.enabled;
}

// ── tabs ─────────────────────────────────────────────────────────────────

function bindTabs() {
  const tabs = Array.from(document.querySelectorAll('.nav button'));
  const panes = Array.from(document.querySelectorAll('.pane'));

  /** @param {boolean} persist false for the initial render, which is just
   *  restoring what was already stored — writing it back churns the settings
   *  file and fires a change event on every launch. */
  function show(name, persist = true) {
    for (const t of tabs) t.setAttribute('aria-selected', String(t.dataset.pane === name));
    for (const p of panes) p.classList.toggle('is-active', p.dataset.pane === name);
    if (persist) void save('ui.prefsTab', name);
  }

  for (const tab of tabs) {
    tab.addEventListener('click', () => show(tab.dataset.pane));
  }
  return show;
}

// ── hotkey recorder ──────────────────────────────────────────────────────

function bindRecorder() {
  const btn = document.getElementById('recorder');
  const note = document.getElementById('hotkey-note');
  let recording = false;
  let confirmTimer = null;

  function stopRecording() {
    recording = false;
    // Listener lives on the document only while recording, so ordinary typing
    // in the rest of Preferences is untouched.
    document.removeEventListener('keydown', onRecorderKeydown, true);
    btn.classList.remove('is-recording');
    btn.textContent = prettyAccelerator(settings.hotkey);
  }

  btn.addEventListener('click', () => {
    if (recording) {
      stopRecording();
      return;
    }
    recording = true;
    // Capture on the document rather than the button: clicking a <button> does
    // not give it keyboard focus on macOS, so a button-scoped keydown handler
    // never fires and the recorder silently does nothing.
    document.addEventListener('keydown', onRecorderKeydown, true);
    btn.classList.add('is-recording');
    btn.textContent = 'Press keys…';
    setNote(note, 'Press the combination you want, or Esc to cancel.');
  });

  async function onRecorderKeydown(e) {
    if (!recording) return;
    e.preventDefault();
    e.stopPropagation();

    if (e.key === 'Escape') {
      stopRecording();
      setNote(note, '');
      return;
    }

    // Wait for the real key. Say so, rather than silently swallowing the press:
    // a modifier on its own is not a registrable global shortcut, and with no
    // note the recorder just looks broken.
    const bare = ['Shift', 'Control', 'Alt', 'Meta'].includes(e.key);
    if (bare) {
      setNote(note, 'Hold it and add a letter, number, arrow, or F-key — a modifier on its own cannot be a global shortcut.');
      return;
    }

    const parts = [];
    if (e.metaKey) parts.push('Command');
    if (e.ctrlKey) parts.push('Control');
    if (e.altKey) parts.push('Alt');
    if (e.shiftKey) parts.push('Shift');

    // e.code is a physical-key name (ArrowUp, Minus, Period…). Electron's
    // accelerators use different spellings, so translate rather than passing
    // the raw code through — "Command+ArrowUp" is rejected, "Command+Up" works.
    const CODE_TO_ACCEL = {
      ArrowUp: 'Up',
      ArrowDown: 'Down',
      ArrowLeft: 'Left',
      ArrowRight: 'Right',
      Space: 'Space',
      Minus: '-',
      Equal: '=',
      BracketLeft: '[',
      BracketRight: ']',
      Backslash: '\\',
      Semicolon: ';',
      Quote: "'",
      Backquote: '`',
      Comma: ',',
      Period: '.',
      Slash: '/',
      Escape: 'Escape',
      Enter: 'Return',
      NumpadEnter: 'Return',
    };
    const key = CODE_TO_ACCEL[e.code] || e.code.replace(/^Key|^Digit/, '');
    parts.push(key);

    const accelerator = parts.join('+');
    const result = await api.applyHotkey(accelerator);

    if (!result?.ok) {
      const why =
        result?.reason === 'taken'
          ? `${prettyAccelerator(accelerator)} is already claimed by another app. macOS gives a global shortcut to whoever asked first — pick another, or quit that app and try again.`
          : result?.reason === 'no-modifier'
            ? 'Add ⌘, ⌃, ⌥, or ⇧ — a bare key would be captured everywhere.'
            : result?.reason === 'no-key'
              ? 'Modifiers alone cannot be a global shortcut. Add a letter, number, arrow, or F-key.'
              : 'That combination cannot be used.';
      setNote(note, why, 'error');
      stopRecording();
      return;
    }

    await save('hotkey', result.accelerator);
    settings.hotkey = result.accelerator;
    stopRecording();

    if (result.warning) {
      setNote(note, result.warning, 'error');
      return;
    }

    // register() can succeed while another app's event tap still swallows the
    // keystroke, and that is undetectable from here — so ask the user to prove
    // it fires. Dictation is suppressed until confirm ends.
    setNote(note, `Press ${prettyAccelerator(result.accelerator)} now to confirm it works.`);
    await api.beginHotkeyConfirm();
    if (confirmTimer) clearTimeout(confirmTimer);
    confirmTimer = setTimeout(async () => {
      await api.endHotkeyConfirm();
      if (note.textContent.startsWith('Press ')) {
        setNote(
          note,
          'Never saw it. Something else — Raycast, Alfred, or macOS itself — may be intercepting that combination. Try another.',
          'error'
        );
      }
    }, 8000);
  }

  api.onHotkeyFired(async () => {
    if (confirmTimer) clearTimeout(confirmTimer);
    await api.endHotkeyConfirm();
    setNote(note, 'Confirmed.', 'ok');
  });
}

// ── audio devices ────────────────────────────────────────────────────────

async function loadDevices() {
  const select = document.getElementById('device');
  let devices = [];
  try {
    devices = await navigator.mediaDevices.enumerateDevices();
  } catch {
    return;
  }

  const inputs = devices.filter((d) => d.kind === 'audioinput');
  const saved = settings.audio.inputDeviceId;

  for (const opt of Array.from(select.options)) {
    if (opt.value) opt.remove();
  }
  for (const d of inputs) {
    const opt = document.createElement('option');
    opt.value = d.deviceId;
    // Labels are empty until mic permission is granted.
    opt.textContent = d.label || 'Microphone';
    select.appendChild(opt);
  }

  // A device that has since been unplugged should still show, not silently
  // fall back to default without telling anyone.
  if (saved && !inputs.some((d) => d.deviceId === saved)) {
    const opt = document.createElement('option');
    opt.value = saved;
    opt.textContent = `${settings.audio.inputDeviceLabel || 'Saved microphone'} (not connected)`;
    select.appendChild(opt);
  }
  select.value = saved || '';

  select.addEventListener('change', () => {
    const label = select.options[select.selectedIndex]?.textContent || '';
    void save('audio.inputDeviceLabel', select.value ? label : '');
  });
}

// ── tone rules ───────────────────────────────────────────────────────────

function renderToneRules() {
  const list = document.getElementById('tone-list');
  list.textContent = '';

  if (!settings.toneRules.length) {
    const p = document.createElement('p');
    p.className = 'empty';
    p.textContent = 'No rules — everything uses a neutral tone.';
    list.appendChild(p);
    return;
  }

  settings.toneRules.forEach((rule, index) => {
    const row = document.createElement('div');
    row.className = 'list-row';

    const match = document.createElement('input');
    match.type = 'text';
    match.value = rule.match;
    match.placeholder = 'app name contains…';
    match.addEventListener('change', () => {
      const next = settings.toneRules.slice();
      next[index] = { ...next[index], match: match.value.trim().toLowerCase() };
      void save('toneRules', next.filter((r) => r.match)).then(renderToneRules);
    });

    const tone = document.createElement('select');
    for (const m of MODES) {
      const opt = document.createElement('option');
      opt.value = m.value;
      opt.textContent = m.label;
      tone.appendChild(opt);
    }
    tone.value = MODE_ALIASES[rule.tone] || rule.tone;
    tone.addEventListener('change', () => {
      const next = settings.toneRules.slice();
      next[index] = { ...next[index], tone: tone.value };
      void save('toneRules', next);
    });

    const remove = document.createElement('button');
    remove.className = 'icon-btn';
    remove.type = 'button';
    remove.textContent = '−';
    remove.title = 'Remove rule';
    remove.addEventListener('click', () => {
      const next = settings.toneRules.filter((_, i) => i !== index);
      void save('toneRules', next).then(renderToneRules);
    });

    row.append(match, tone, remove);
    list.appendChild(row);
  });
}

function bindToneRules() {
  document.getElementById('tone-add').addEventListener('click', async () => {
    const next = settings.toneRules.concat({ match: '', tone: 'neutral' });
    settings.toneRules = next;
    renderToneRules();
  });

  document.getElementById('tone-reset').addEventListener('click', async () => {
    const result = await api.resetSettings();
    // Only the rules are wanted back; keep everything else the user set.
    settings = result;
    renderSettings();
    renderToneRules();
  });
}

// ── glossary ─────────────────────────────────────────────────────────────

/** Persist only complete pairs; the main process de-dupes and bounds them. */
async function persistGlossary() {
  const terms = {};
  for (const p of glossaryPairs) {
    const from = p.from.trim();
    const to = p.to.trim();
    if (from && to) terms[from] = to;
  }
  await api.saveGlossary(terms);
}

function renderGlossary() {
  const list = document.getElementById('glossary-list');
  list.textContent = '';

  if (!glossaryPairs.length) {
    const p = document.createElement('p');
    p.className = 'empty';
    p.textContent = 'No terms yet. Add one below.';
    list.appendChild(p);
    return;
  }

  glossaryPairs.forEach((pair, index) => {
    const row = document.createElement('div');
    row.className = 'list-row';

    const from = document.createElement('input');
    from.type = 'text';
    from.value = pair.from;
    from.placeholder = 'when I say…';
    from.addEventListener('input', () => {
      pair.from = from.value;
    });
    from.addEventListener('change', persistGlossary);

    const to = document.createElement('input');
    to.type = 'text';
    to.value = pair.to;
    to.placeholder = 'write it as…';
    to.addEventListener('input', () => {
      pair.to = to.value;
    });
    to.addEventListener('change', persistGlossary);

    const remove = document.createElement('button');
    remove.className = 'icon-btn';
    remove.type = 'button';
    remove.textContent = '−';
    remove.title = 'Remove term';
    remove.addEventListener('click', async () => {
      glossaryPairs.splice(index, 1);
      renderGlossary();
      await persistGlossary();
    });

    row.append(from, to, remove);
    list.appendChild(row);
  });
}

function bindGlossary() {
  document.getElementById('glossary-add').addEventListener('click', () => {
    glossaryPairs.push({ from: '', to: '' });
    renderGlossary();
    // Focus the trigger-word field of the row just added.
    const rows = document.querySelectorAll('#glossary-list .list-row input');
    rows[rows.length - 2]?.focus();
  });

  document.getElementById('glossary-clear').addEventListener('click', async () => {
    glossaryPairs = [];
    renderGlossary();
    await persistGlossary();
  });
}

// ── permissions ──────────────────────────────────────────────────────────

async function refreshPermissions() {
  const perms = await api.getPermissions();
  const micState = document.getElementById('mic-state');
  const micBtn = document.getElementById('mic-grant');
  const axState = document.getElementById('ax-state');
  const axBtn = document.getElementById('ax-grant');

  const micOk = perms.microphone === 'granted';
  micState.textContent = micOk
    ? 'Allowed'
    : perms.microphone === 'denied'
      ? 'Blocked in System Settings'
      : 'Not requested yet';
  micBtn.hidden = micOk;

  axState.textContent = perms.accessibility
    ? 'Allowed — Relay can paste for you'
    : 'Off — Relay will copy to the clipboard instead';
  axBtn.hidden = perms.accessibility;
}

function bindPermissions() {
  document.getElementById('mic-grant').addEventListener('click', async () => {
    await api.requestMicrophone();
    await refreshPermissions();
    await loadDevices();
  });
  document.getElementById('ax-grant').addEventListener('click', async () => {
    await api.requestAccessibility();
  });
  api.onPermissionsChanged(() => void refreshPermissions());
}

// ── data ─────────────────────────────────────────────────────────────────

function bindDataButtons() {
  const note = document.getElementById('privacy-note');

  document.getElementById('open-history').addEventListener('click', () => {
    void api.openHistory();
  });

  document.getElementById('clear-history').addEventListener('click', async () => {
    const { removed } = await api.clearHistory();
    setNote(note, `Removed ${removed} saved dictation${removed === 1 ? '' : 's'}.`, 'ok');
  });

  document.getElementById('clear-all').addEventListener('click', async () => {
    const result = await api.clearAllData();
    glossaryPairs = [];
    renderGlossary();
    setNote(note, result?.ok ? 'Deleted everything stored on this Mac.' : 'Could not delete.', result?.ok ? 'ok' : 'error');
  });

  document.getElementById('reset-settings').addEventListener('click', async () => {
    settings = await api.resetSettings();
    renderSettings();
    renderToneRules();
    setNote(note, 'Settings reset.', 'ok');
  });
}

// ── boot ─────────────────────────────────────────────────────────────────

async function boot() {
  const payload = await api.getSettings();
  settings = payload.settings;
  envOverrides = payload.env || {};

  const showTab = bindTabs();
  bindSimpleControls();
  renderSettings();
  bindRecorder();
  document.getElementById('recorder').textContent = prettyAccelerator(settings.hotkey);

  bindToneRules();
  renderToneRules();

  const terms = (await api.getGlossary())?.terms || {};
  glossaryPairs = Object.entries(terms).map(([from, to]) => ({ from, to }));
  bindGlossary();
  renderGlossary();

  bindPermissions();
  await refreshPermissions();
  await loadDevices();

  bindDataButtons();
  showTab(settings.ui.prefsTab || 'general', false);

  api.onSettingsChanged((next) => {
    settings = next;
    renderSettings();
  });
}

void boot();
