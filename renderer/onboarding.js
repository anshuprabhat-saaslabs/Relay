'use strict';

import { createVoiceprint } from './voiceprint.js';

const api = window.onboarding;

const STEPS = ['welcome', 'mic', 'accessibility', 'privacy', 'done'];

const stepEls = new Map(
  Array.from(document.querySelectorAll('.step')).map((el) => [el.dataset.step, el])
);
const nextBtn = document.getElementById('next');
const skipBtn = document.getElementById('skip');
const dotsEl = document.getElementById('dots');

let index = 0;
let permissions = { accessibility: false, microphone: 'not-determined' };
/** Set once the user has clicked through to the Accessibility system prompt. */
let awaitingAccessibility = false;

function buildDots() {
  for (let i = 0; i < STEPS.length; i += 1) dotsEl.appendChild(document.createElement('i'));
}

function paintDots() {
  Array.from(dotsEl.children).forEach((dot, i) => {
    dot.classList.toggle('is-current', i === index);
    dot.classList.toggle('is-done', i < index);
  });
}

function prettyAccelerator(accel) {
  return String(accel || '')
    .replace(/CommandOrControl|Command|Cmd/gi, '⌘')
    .replace(/Control|Ctrl/gi, '⌃')
    .replace(/Option|Alt/gi, '⌥')
    .replace(/Shift/gi, '⇧')
    .replace(/\bUp\b/g, '↑')
    .replace(/\bDown\b/g, '↓')
    .replace(/\bLeft\b/g, '←')
    .replace(/\bRight\b/g, '→')
    .replace(/\bReturn\b/g, '↩')
    .replace(/\bEscape\b/g, '⎋')
    .replace(/\+/g, '');
}

function setStatus(el, state, text) {
  el.classList.remove('is-granted', 'is-blocked', 'is-waiting');
  if (state) el.classList.add(`is-${state}`);
  el.querySelector('.status-text').textContent = text;
}

function renderPermissionCards() {
  const mic = document.getElementById('mic-status');
  const ax = document.getElementById('ax-status');

  if (permissions.microphone === 'granted') {
    setStatus(mic, 'granted', 'Microphone allowed');
  } else if (permissions.microphone === 'denied' || permissions.microphone === 'restricted') {
    setStatus(
      mic,
      'blocked',
      'Blocked — turn Relay on under Privacy & Security › Microphone'
    );
  } else {
    setStatus(mic, null, 'Not requested yet');
  }

  const axHelp = document.getElementById('ax-help');
  if (permissions.accessibility) {
    setStatus(ax, 'granted', 'Accessibility allowed — Relay can paste for you');
    axHelp.hidden = true;
  } else if (awaitingAccessibility) {
    setStatus(ax, 'waiting', 'Waiting for you to switch it on…');
    axHelp.hidden = false;
  } else {
    setStatus(ax, null, 'Not turned on yet');
    axHelp.hidden = true;
  }

  updateFooter();
}

function updateFooter() {
  const step = STEPS[index];

  if (step === 'welcome') {
    nextBtn.textContent = 'Get started';
    skipBtn.hidden = false;
    skipBtn.textContent = 'Skip setup';
  } else if (step === 'mic') {
    nextBtn.textContent = permissions.microphone === 'granted' ? 'Continue' : 'Allow microphone';
    skipBtn.hidden = false;
    skipBtn.textContent = 'Later';
  } else if (step === 'accessibility') {
    nextBtn.textContent = permissions.accessibility ? 'Continue' : 'Open System Settings';
    // Always escapable: live detection can fail if the grant landed on a
    // different copy of the binary, and a step with no way out is worse than
    // no step at all.
    skipBtn.hidden = false;
    skipBtn.textContent = 'Skip — just copy instead';
  } else if (step === 'privacy') {
    nextBtn.textContent = 'Continue';
    skipBtn.hidden = true;
  } else {
    nextBtn.textContent = 'Start dictating';
    skipBtn.hidden = true;
  }
}

function show(i) {
  index = Math.max(0, Math.min(i, STEPS.length - 1));
  for (const [name, el] of stepEls) el.classList.toggle('is-active', name === STEPS[index]);
  // Welcome and Done carry their own full-size meter; the strip would be a
  // second, competing waveform on those screens.
  const step = STEPS[index];
  document.getElementById('wavestrip').hidden = step === 'welcome' || step === 'done';
  paintDots();
  updateFooter();
}

async function finish() {
  await api.complete();
  api.close();
}

async function onNext() {
  const step = STEPS[index];

  if (step === 'mic' && permissions.microphone !== 'granted') {
    await api.requestMicrophone();
    permissions = await api.getPermissions();
    renderPermissionCards();
    // Granting advances; a denial leaves them here with the blocked message.
    if (permissions.microphone === 'granted') show(index + 1);
    return;
  }

  if (step === 'accessibility' && !permissions.accessibility) {
    awaitingAccessibility = true;
    renderPermissionCards();
    await api.requestAccessibility();
    return;
  }

  if (step === 'done') {
    await finish();
    return;
  }

  show(index + 1);
}

function bind() {
  nextBtn.addEventListener('click', () => void onNext());

  skipBtn.addEventListener('click', () => {
    if (STEPS[index] === 'welcome') {
      void finish();
      return;
    }
    show(index + 1);
  });

  document.getElementById('opt-history').addEventListener('change', (e) => {
    void api.setSettings({ history: { enabled: e.target.checked } });
  });

  document.getElementById('opt-glossary').addEventListener('change', (e) => {
    void api.setSettings({ glossary: { autoLearn: e.target.checked } });
  });

  api.onPermissionsChanged((next) => {
    const gainedAccessibility = next.accessibility && !permissions.accessibility;
    permissions = next;
    renderPermissionCards();
    // Auto-advance the moment the grant lands, so the user does not have to
    // come back and click anything.
    if (gainedAccessibility && STEPS[index] === 'accessibility') {
      awaitingAccessibility = false;
      setTimeout(() => show(index + 1), 700);
    }
  });
}

async function boot() {
  buildDots();
  bind();

  // Welcome: the waveform morphs into the headline, on a loop.
  createVoiceprint(document.getElementById('voiceprint'), {
    mode: 'loop',
    lines: ['Type at the speed', 'of thought'],
  });
  // Ambient meters on the task screens and the closing screen.
  createVoiceprint(document.getElementById('wavestrip'), { mode: 'wave' });
  createVoiceprint(document.getElementById('wave-hero'), { mode: 'wave' });

  const payload = await api.getSettings();
  const settings = payload?.effective || payload?.settings;
  if (settings) {
    document.getElementById('opt-history').checked = settings.history.enabled;
    document.getElementById('opt-glossary').checked = settings.glossary.autoLearn;
    document.getElementById('done-hotkey').textContent = prettyAccelerator(settings.hotkey);
  }

  permissions = await api.getPermissions();
  renderPermissionCards();
  show(0);
}

void boot();
