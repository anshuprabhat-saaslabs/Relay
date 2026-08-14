'use strict';

const { execFile } = require('child_process');
const { promisify } = require('util');
const { clipboard } = require('electron');
const { isUsablePasteTarget } = require('./utils');
const { resolvePasteTarget } = require('./paste-context');
const { isAccessibilityGranted } = require('./permissions');
const { getSettings } = require('./settings');

const execFileAsync = promisify(execFile);

function escapeAppleScriptString(value) {
  return String(value || '').replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

function buildPasteByBundleId(bundleId) {
  const safe = escapeAppleScriptString(bundleId);
  return `
tell application "System Events"
  set targetProc to first application process whose bundle identifier is "${safe}" and background only is false
  set frontmost of targetProc to true
end tell
delay 0.45
tell application "System Events"
  set targetProc to first application process whose bundle identifier is "${safe}" and background only is false
  tell targetProc
    key code 9 using command down
  end tell
end tell
`;
}

function buildPasteByExactName(appName) {
  const safe = escapeAppleScriptString(appName);
  return `
tell application "System Events"
  set targetProc to first application process whose name is "${safe}" and background only is false
  set frontmost of targetProc to true
end tell
delay 0.45
tell application "System Events"
  set targetProc to first application process whose name is "${safe}" and background only is false
  tell targetProc
    key code 9 using command down
  end tell
end tell
`;
}

function buildPasteByNameContains(appName) {
  const safe = escapeAppleScriptString(appName);
  return `
tell application "System Events"
  set targetProc to first application process whose background only is false and name contains "${safe}" and name does not contain "Helper"
  set frontmost of targetProc to true
end tell
delay 0.45
tell application "System Events"
  set targetProc to first application process whose background only is false and name contains "${safe}" and name does not contain "Helper"
  tell targetProc
    key code 9 using command down
  end tell
end tell
`;
}

function buildPasteScriptFallback(appName) {
  const safe = escapeAppleScriptString(appName);
  return `
try
  tell application "${safe}" to activate
end try
delay 0.45
tell application "System Events"
  keystroke "v" using command down
end tell
`;
}

async function runScript(script) {
  await execFileAsync('osascript', ['-e', script], {
    timeout: 6000,
    maxBuffer: 64 * 1024,
  });
}

function pasteScriptsFor(name, bundleId) {
  const scripts = [];
  if (bundleId) scripts.push(buildPasteByBundleId(bundleId));
  if (name) {
    scripts.push(buildPasteByExactName(name));
    scripts.push(buildPasteByNameContains(name));
    scripts.push(buildPasteScriptFallback(name));
  }
  return scripts;
}

/**
 * Automatically paste into the target app (Slack, Mail, etc.).
 * Requires Accessibility permission for Electron (one-time).
 */
/**
 * Put back what the user had copied — but only if our text is still on the
 * pasteboard. If they copied something in the meantime it is theirs now, and
 * restoring would silently destroy it.
 */
function scheduleClipboardRestore(previous, ours) {
  setTimeout(() => {
    try {
      if (clipboard.readText() === ours) clipboard.writeText(previous);
    } catch {
      /* clipboard busy — leave it alone */
    }
  }, 800);
}

async function pasteText(text, opts = {}) {
  if (!text) return { ok: false, reason: 'empty' };

  const settings = getSettings();

  // Copy-only mode: deliver via the clipboard and never synthesize a keystroke.
  if (settings.paste.mode === 'copy') {
    clipboard.writeText(text);
    return { ok: true, mode: 'copy', clipboardOnly: true };
  }

  if (!isAccessibilityGranted()) {
    clipboard.writeText(text);
    return {
      ok: true,
      mode: 'copy',
      clipboardOnly: true,
      needsAccessibility: true,
      reason: 'Copied — turn on Accessibility to paste automatically.',
    };
  }

  let name = String(opts.appName || '').trim();
  let bundleId = String(opts.bundleId || '').trim();
  if (!isUsablePasteTarget(name, bundleId)) {
    const resolved = await resolvePasteTarget();
    name = resolved.name;
    bundleId = resolved.bundleId;
  }

  if (!isUsablePasteTarget(name, bundleId)) {
    clipboard.writeText(text);
    return {
      ok: true,
      mode: 'copy',
      clipboardOnly: true,
      reason: 'Copied — no text field was focused.',
    };
  }

  const previous = settings.paste.restoreClipboard ? clipboard.readText() : null;
  clipboard.writeText(text);
  await new Promise((r) => setTimeout(r, 80));

  let lastError = '';
  for (const script of pasteScriptsFor(name, bundleId)) {
    try {
      await runScript(script);
      if (previous !== null) scheduleClipboardRestore(previous, text);
      return { ok: true, mode: 'auto', appName: name, bundleId };
    } catch (err) {
      lastError = err.message || String(err);
      console.error('paste attempt failed', lastError);
      await new Promise((r) => setTimeout(r, 200));
    }
  }

  // Every strategy failed, but the text is on the clipboard — so this is a
  // degraded success, not a loss. Do not restore over it.
  return {
    ok: true,
    mode: 'copy',
    clipboardOnly: true,
    reason: `Copied — couldn't paste into ${name}.`,
    detail: lastError.slice(0, 120),
  };
}

module.exports = { pasteText };
