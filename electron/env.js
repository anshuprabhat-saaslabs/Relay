'use strict';

const fs = require('fs');
const path = require('path');
const dotenv = require('dotenv');

/**
 * Apply .env values. Empty values never wipe a non-empty process.env entry.
 * @param {string} file
 * @param {{ override: boolean }} opts
 * @returns {boolean}
 */
function applyEnvFile(file, { override }) {
  if (!fs.existsSync(file)) return false;

  let parsed;
  try {
    parsed = dotenv.parse(fs.readFileSync(file));
  } catch {
    return false;
  }

  for (const [key, raw] of Object.entries(parsed)) {
    const value = String(raw ?? '').trim();
    const existing = process.env[key];
    const hasExisting = existing != null && String(existing).trim() !== '';

    if (!value) continue;
    if (!override && hasExisting) continue;
    process.env[key] = value;
  }

  return true;
}

function userEnvPath(app) {
  return path.join(app.getPath('userData'), '.env');
}

/**
 * Load optional non-secret knobs from .env files.
 * Packaged builds prefer userData; dev prefers the project .env.
 * @param {import('electron').App} app
 */
function loadEnv(app) {
  const projectEnv = path.join(__dirname, '..', '.env');
  const cwdEnv = path.join(process.cwd(), '.env');
  const userEnv = userEnvPath(app);

  if (app.isPackaged) {
    if (applyEnvFile(userEnv, { override: false })) {
      console.log(`Loaded env from ${userEnv}`);
    }
    const besideApp = path.join(path.dirname(process.execPath), '..', '..', '..', '.env');
    if (applyEnvFile(besideApp, { override: false })) {
      console.log(`Loaded env from ${besideApp}`);
    }
    return;
  }

  if (applyEnvFile(userEnv, { override: false })) {
    console.log(`Loaded env from ${userEnv}`);
  }
  if (applyEnvFile(cwdEnv, { override: true })) {
    console.log(`Loaded env from ${cwdEnv}`);
  }
  if (applyEnvFile(projectEnv, { override: true })) {
    console.log(`Loaded env from ${projectEnv}`);
  }
}

module.exports = { loadEnv, userEnvPath };
