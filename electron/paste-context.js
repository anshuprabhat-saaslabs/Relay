'use strict';

const { getFrontmostApp } = require('./frontmost-app');
const { isUsablePasteTarget } = require('./utils');

/** @type {{ name: string, bundleId: string, seenAt: number }[]} */
const history = [];
const MAX_HISTORY = 8;

/**
 * Remember a real target app so paste still works when the overlay
 * is reported as frontmost (always-on-top floater).
 */
function rememberApp(info) {
  if (!info || !isUsablePasteTarget(info.name, info.bundleId)) return null;

  const entry = {
    name: info.name,
    bundleId: info.bundleId || '',
    seenAt: Date.now(),
  };

  const top = history[0];
  if (top && top.name === entry.name && top.bundleId === entry.bundleId) {
    top.seenAt = entry.seenAt;
    return top;
  }

  history.unshift(entry);
  if (history.length > MAX_HISTORY) history.pop();
  return entry;
}

function lastRemembered() {
  return history[0] || null;
}

async function snapshotFrontmost() {
  const info = await getFrontmostApp();
  rememberApp(info);
  return info;
}

/**
 * Prefer the live keyboard-focused app; if that is us, use the last
 * real app the user was in.
 * @returns {Promise<{ name: string, bundleId: string }>}
 */
async function resolvePasteTarget() {
  const live = await getFrontmostApp();
  if (isUsablePasteTarget(live.name, live.bundleId)) {
    rememberApp(live);
    return { name: live.name, bundleId: live.bundleId || '' };
  }

  const remembered = lastRemembered();
  if (remembered) {
    return { name: remembered.name, bundleId: remembered.bundleId };
  }

  return { name: '', bundleId: '' };
}

module.exports = {
  rememberApp,
  lastRemembered,
  snapshotFrontmost,
  resolvePasteTarget,
};
