'use strict';

const { DictationHarness } = require('./harness');
const { PasteQueue } = require('./paste-queue');
const { pasteText } = require('./paste');

/**
 * Mutable runtime state for the main process.
 * One object so window, tray, dictation, and IPC share the same picture
 * without threading a long argument list through every call.
 */
const state = {
  /** @type {import('electron').BrowserWindow | null} */
  overlayWindow: null,
  /** @type {import('electron').Tray | null} */
  tray: null,

  isRecording: false,
  /** @type {{ ok: boolean, source?: string, tier?: string, provider?: string, reason?: string } | null} */
  sandboxStatus: null,

  pasteTarget: { name: '', bundleId: '' },
  lastExternalApp: { name: '', bundleId: '' },

  /** @type {ReturnType<typeof setInterval> | null} */
  frontmostPoll: null,
  floaterMode: 'dormant',
  /** Which edge the orb is pinned to; the pill unfurls the other way. @type {'left'|'right'} */
  floaterSide: 'right',
  /** @type {{ dx: number, dy: number } | null} */
  dragOffset: null,

  /** @type {import('./hear-stream').HearStream | null} */
  hearStream: null,
  harness: new DictationHarness(),
  harnessStatus: 'idle',

  sessionTone: 'neutral',
  sessionGlossary: { terms: {} },
  pastedFinalIds: new Set(),
  needsLeadingSpace: false,
  /** @type {{ utteranceId: string, text: string }[]} */
  sessionChunks: [],
  lastPartialText: '',
  /** @type {ReturnType<typeof setTimeout> | null} */
  silenceTimer: null,
  heardSpeech: false,
  stopInFlight: false,
  /** Escape is registered globally only while recording. */
  escapeBound: false,

  pasteQueue: new PasteQueue(async (text, opts) => pasteText(text, opts)),

  silentRemintsUsed: 0,
  /** @type {Promise<{ ok: boolean }> | null} */
  remintInFlight: null,
};

module.exports = { state };
