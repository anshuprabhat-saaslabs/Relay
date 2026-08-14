'use strict';

/**
 * Crash-safe JSON persistence.
 *
 * LEAF MODULE — requires only Node builtins. Do not add app requires here;
 * settings.js, history.js, and glossary.js all sit on top of this.
 *
 * Writes go through a temp file + fsync + rename because a bare writeFileSync
 * can leave a truncated file behind, and every reader in this app treats
 * "unparseable" as "absent" and falls back to defaults — so a partial write
 * silently presents as data loss.
 */

const fs = require('fs');
const path = require('path');

/**
 * Read JSON, returning `fallback` for a missing file, malformed JSON, or a
 * value whose shape does not match the fallback's.
 * @template T
 * @param {string} file
 * @param {T} fallback
 * @returns {T}
 */
function readJsonSafe(file, fallback) {
  let raw;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch {
    return fallback;
  }

  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    console.warn(
      `[json-store] ${path.basename(file)} is not valid JSON — using defaults`,
      err.message
    );
    return fallback;
  }

  if (parsed === null || typeof parsed !== typeof fallback) return fallback;
  if (Array.isArray(fallback) !== Array.isArray(parsed)) return fallback;
  return parsed;
}

/**
 * @param {string} file
 * @param {(fd: number) => void} write
 * @param {number} mode
 */
function atomicWrite(file, write, mode) {
  const dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true });

  const tmp = path.join(dir, `.${path.basename(file)}.${process.pid}.tmp`);
  let fd;
  try {
    fd = fs.openSync(tmp, 'w', mode);
    write(fd);
    // Flush before the rename — a power loss can otherwise land the rename
    // without the contents.
    fs.fsyncSync(fd);
  } finally {
    if (fd !== undefined) {
      try {
        fs.closeSync(fd);
      } catch {
        /* already closed */
      }
    }
  }
  fs.renameSync(tmp, file);
}

/**
 * Write JSON so a crash mid-write can never leave a partial file: a reader
 * sees either the whole old file or the whole new one.
 * @param {string} file
 * @param {unknown} data
 * @param {{ mode?: number, pretty?: boolean }} [opts]
 */
function writeJsonAtomic(file, data, { mode = 0o600, pretty = true } = {}) {
  const body = pretty ? JSON.stringify(data, null, 2) : JSON.stringify(data);
  atomicWrite(file, (fd) => fs.writeFileSync(fd, body, 'utf8'), mode);
}

/**
 * Same guarantee for raw bytes — used for safeStorage ciphertext, which is a
 * Buffer rather than JSON.
 * @param {string} file
 * @param {Buffer} buf
 * @param {{ mode?: number }} [opts]
 */
function writeBytesAtomic(file, buf, { mode = 0o600 } = {}) {
  atomicWrite(file, (fd) => fs.writeFileSync(fd, buf), mode);
}

module.exports = { readJsonSafe, writeJsonAtomic, writeBytesAtomic };
