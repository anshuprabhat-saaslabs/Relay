'use strict';

/**
 * Treat every installation of the app as a first run.
 *
 * The default behaviour is the opposite — settings, history, glossary and the
 * minted sandbox key all survive in Application Support, so reinstalling drops
 * you straight back into a configured app with onboarding already marked done.
 * For a build that is handed around and installed fresh on other machines, the
 * first-run experience has to be what every installer actually sees.
 *
 * "A new installation" is detected by fingerprinting the bundle that is
 * running: version, executable path, and the executable's own timestamps. A
 * relaunch of the same copy keeps its fingerprint; a copy laid down by an
 * installer gets new timestamps and therefore a new fingerprint.
 *
 * NOTE ON PERMISSIONS: this cannot re-arm the macOS microphone or accessibility
 * prompts. Those grants live in the system TCC database keyed by bundle id, not
 * in anything the app owns, and an app cannot revoke its own. Onboarding will
 * show the permission steps every time and re-issue the requests, but macOS
 * answers "already granted" without showing a dialog. Only the user can undo
 * that, from System Settings or `tccutil reset <service> <bundle-id>`.
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { app } = require('electron');

/**
 * Marker file. Deliberately not settings.json — that is one of the casualties.
 * Also deliberately not `install.json`: credentials.js already owns that name
 * for the install id, and two writers on one file made every launch look like a
 * new installation and wipe the previous one's data.
 */
const MARKER = 'install-fingerprint.json';

/**
 * App-owned state. Everything here is recreated on demand, and the list is
 * explicit rather than a recursive wipe of userData because that directory also
 * holds Chromium's own caches, which are not ours to delete mid-boot.
 */
const OWNED_FILES = [
  'settings.json',
  'history.json',
  'glossary.json',
  'credentials.bin',
  // The install identity and its signup record. A genuinely fresh install
  // should mint its own sandbox key rather than inherit the last one's.
  'install.json',
  'signup-meta.json',
  'runs.jsonl',
  'quota-events.jsonl',
];

function fingerprint() {
  const parts = [app.getVersion(), app.isPackaged ? 'packaged' : 'dev', process.execPath];
  try {
    const st = fs.statSync(process.execPath);
    // birthtime moves when an installer writes a new copy; mtime covers the
    // case where a filesystem reports no birthtime.
    parts.push(String(Math.round(st.birthtimeMs || 0)), String(Math.round(st.mtimeMs || 0)));
  } catch {
    parts.push('nostat');
  }
  return crypto.createHash('sha256').update(parts.join('|')).digest('hex').slice(0, 32);
}

function markerPath() {
  return path.join(app.getPath('userData'), MARKER);
}

function readMarker() {
  try {
    return JSON.parse(fs.readFileSync(markerPath(), 'utf8'));
  } catch {
    return null;
  }
}

function wipe() {
  const userData = app.getPath('userData');
  const removed = [];
  for (const name of OWNED_FILES) {
    const file = path.join(userData, name);
    try {
      if (fs.existsSync(file)) {
        fs.unlinkSync(file);
        removed.push(name);
      }
    } catch (err) {
      console.warn(`[fresh-install] could not remove ${name}: ${err.message}`);
    }
  }
  return removed;
}

/**
 * Run before anything reads settings or credentials — those modules cache on
 * first read, and a cache populated from files this is about to delete would
 * outlive the wipe.
 *
 * @returns {{ fresh: boolean, removed: string[] }}
 */
function ensureFreshInstall() {
  const current = fingerprint();
  const previous = readMarker();
  const forced = process.env.RELAY_FORCE_FRESH === '1';

  if (!forced && previous?.fingerprint === current) {
    return { fresh: false, removed: [] };
  }

  const removed = previous || forced ? wipe() : [];
  // A machine that has never run the app has nothing to wipe, but still needs
  // the marker so the *next* launch is recognised as the same installation.
  try {
    fs.mkdirSync(app.getPath('userData'), { recursive: true });
    fs.writeFileSync(
      markerPath(),
      JSON.stringify({ fingerprint: current, at: new Date().toISOString() }, null, 2)
    );
  } catch (err) {
    // Without the marker every launch re-wipes, which is worse than not
    // wiping at all — so fail loudly rather than silently looping.
    console.error(`[fresh-install] could not write ${MARKER}: ${err.message}`);
    return { fresh: false, removed };
  }

  return { fresh: true, removed };
}

module.exports = { ensureFreshInstall, fingerprint };
