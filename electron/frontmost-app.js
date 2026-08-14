'use strict';

const { execFile } = require('child_process');
const { promisify } = require('util');

const execFileAsync = promisify(execFile);

function parseFrontmost(stdout) {
  const raw = String(stdout || '').trim();
  const splitAt = raw.indexOf('||');
  const name = splitAt === -1 ? raw : raw.slice(0, splitAt);
  const bundleId = splitAt === -1 ? '' : raw.slice(splitAt + 2);
  return {
    name: sanitizeAppName(name || 'Unknown'),
    bundleId: String(bundleId || '').trim(),
  };
}

/**
 * NSWorkspace reports the key app (keyboard focus), not whichever window is
 * visually on top. That matters because our overlay is always-on-top.
 */
async function getFrontmostViaWorkspace() {
  const script = `
ObjC.import('AppKit');
const app = $.NSWorkspace.sharedWorkspace.frontmostApplication;
const name = ObjC.unwrap(app.localizedName) || 'Unknown';
const bid = ObjC.unwrap(app.bundleIdentifier) || '';
name + '||' + bid;
`;
  const { stdout } = await execFileAsync('osascript', ['-l', 'JavaScript', '-e', script], {
    timeout: 2500,
    maxBuffer: 64 * 1024,
  });
  return parseFrontmost(stdout);
}

async function getFrontmostViaSystemEvents() {
  const script = `
tell application "System Events"
  set frontApp to first application process whose frontmost is true
  set appName to name of frontApp
  try
    set bid to bundle identifier of frontApp
  on error
    set bid to ""
  end try
  return appName & "||" & bid
end tell
`;
  const { stdout } = await execFileAsync('osascript', ['-e', script], {
    timeout: 2000,
    maxBuffer: 64 * 1024,
  });
  return parseFrontmost(stdout);
}

/**
 * @returns {Promise<{ name: string, bundleId: string }>}
 */
async function getFrontmostApp() {
  try {
    return await getFrontmostViaWorkspace();
  } catch {
    /* fall through */
  }
  try {
    return await getFrontmostViaSystemEvents();
  } catch (err) {
    console.error('frontmost app detection failed', err.message);
    return { name: 'Unknown', bundleId: '' };
  }
}

function sanitizeAppName(name) {
  const cleaned = String(name).replace(/[^\w\s.\-&+/]/g, '').trim();
  return cleaned.slice(0, 80) || 'Unknown';
}

module.exports = { getFrontmostApp, sanitizeAppName };
