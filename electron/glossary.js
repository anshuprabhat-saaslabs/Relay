'use strict';

const path = require('path');
const { app } = require('electron');
const { readJsonSafe, writeJsonAtomic } = require('./json-store');

/** Cap on auto-learned terms. The Preferences editor enforces its own, larger cap. */
const MAX_ENTRIES = 80;

function glossaryPath() {
  return path.join(app.getPath('userData'), 'glossary.json');
}

function seedPath() {
  return path.join(__dirname, '..', 'samples', 'glossary.json');
}

function loadGlossary() {
  const stored = readJsonSafe(glossaryPath(), null);
  if (stored) return normalize(stored);

  const seed = readJsonSafe(seedPath(), { terms: {} });
  const normalized = normalize(seed);
  saveGlossary(normalized);
  return normalized;
}

function normalize(data) {
  const terms = data?.terms && typeof data.terms === 'object' ? data.terms : {};
  const out = {};
  for (const [k, v] of Object.entries(terms)) {
    const key = String(k || '').trim();
    const val = String(v || '').trim();
    if (key && val) out[key.toLowerCase()] = val;
  }
  return { terms: out, updatedAt: data?.updatedAt || null };
}

function saveGlossary(glossary) {
  const payload = {
    terms: glossary.terms || {},
    updatedAt: new Date().toISOString(),
  };
  writeJsonAtomic(glossaryPath(), payload);
  return payload;
}

/** Longest n-gram a glossary key may span in the fuzzy pass. */
const MAX_KEY_WORDS = 3;

/**
 * Edit distance a key of this length tolerates. Short keys stay exact — at 4
 * characters a distance of 1 makes half the dictionary collide.
 */
function fuzzyBudget(key) {
  const len = key.replace(/\s/g, '').length;
  if (len >= 8) return 2;
  if (len >= 5) return 1;
  return 0;
}

/** Damerau-Levenshtein, bailing out once the budget is blown. */
function withinDistance(a, b, budget) {
  if (budget <= 0) return a === b;
  if (Math.abs(a.length - b.length) > budget) return false;
  const prev = new Array(b.length + 1);
  let curr = new Array(b.length + 1);
  for (let j = 0; j <= b.length; j += 1) prev[j] = j;
  for (let i = 1; i <= a.length; i += 1) {
    curr[0] = i;
    let best = curr[0];
    for (let j = 1; j <= b.length; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
      if (best > curr[j]) best = curr[j];
    }
    if (best > budget) return false;
    for (let j = 0; j <= b.length; j += 1) prev[j] = curr[j];
  }
  return prev[b.length] <= budget;
}

const coreOf = (w) => String(w).replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');
const trailOf = (w) => {
  const m = String(w).match(/[^\p{L}\p{N}]+$/u);
  return m ? m[0] : '';
};

/**
 * Rewrite known terms.
 *
 * Two passes. The exact pass is the original behaviour. The fuzzy pass exists
 * because a speech engine rarely repeats a mistake identically — correcting
 * "bharad goil" is worthless if the next take comes back "bharat goil" — so a
 * near miss on a long enough key counts as a hit.
 */
function applyGlossary(text, glossary) {
  let t = String(text || '');
  if (!t || !glossary?.terms) return t;

  const entries = Object.entries(glossary.terms)
    .filter(([from, to]) => from && to)
    .sort((a, b) => b[0].length - a[0].length);
  if (!entries.length) return t;

  for (const [from, to] of entries) {
    const re = new RegExp(`\\b${escapeRegExp(from)}\\b`, 'gi');
    t = t.replace(re, to);
  }

  // Group keys by word count so each n-gram width is scanned once.
  const byWords = new Map();
  for (const [from, to] of entries) {
    const n = from.split(/\s+/).length;
    if (n > MAX_KEY_WORDS) continue;
    const budget = fuzzyBudget(from);
    if (budget === 0) continue;
    // Case-only entries ("today" → "Today") are the auto-learner's noise, and
    // they are ordinary words. Fuzzy-matching those turns a near miss on a
    // common word into a wrong capitalisation, so they stay exact-only.
    if (from === to.toLowerCase()) continue;
    if (!byWords.has(n)) byWords.set(n, []);
    byWords.get(n).push({ from, to, budget, flat: from.replace(/\s+/g, '') });
  }
  if (!byWords.size) return t;

  const tokens = t.split(/(\s+)/);
  const wordIdx = [];
  for (let i = 0; i < tokens.length; i += 1) if (tokens[i].trim()) wordIdx.push(i);

  // Longest n-gram first, so a two-word name is not half-consumed by a
  // one-word key.
  const widths = [...byWords.keys()].sort((a, b) => b - a);
  const consumed = new Set();

  for (const n of widths) {
    const keys = byWords.get(n);
    for (let w = 0; w + n <= wordIdx.length; w += 1) {
      if (consumed.has(w)) continue;
      const slice = [];
      for (let k = 0; k < n; k += 1) slice.push(wordIdx[w + k]);
      const parts = slice.map((i) => coreOf(tokens[i])).filter(Boolean);
      if (parts.length !== n) continue;
      const probe = parts.join('').toLowerCase();
      if (!probe) continue;

      for (const key of keys) {
        // Same opening letter — cheap guard that keeps unrelated words apart.
        if (probe[0] !== key.flat[0]) continue;
        if (!withinDistance(probe, key.flat, key.budget)) continue;
        // Already correct; leave it alone rather than rewriting to itself.
        if (probe === key.to.replace(/\s+/g, '').toLowerCase()) break;

        const tail = trailOf(tokens[slice[n - 1]]);
        tokens[slice[0]] = key.to + tail;
        for (let k = 1; k < n; k += 1) {
          tokens[slice[k]] = '';
          if (slice[k] - 1 >= 0 && !tokens[slice[k] - 1].trim()) tokens[slice[k] - 1] = '';
        }
        for (let k = 0; k < n; k += 1) consumed.add(w + k);
        break;
      }
    }
  }

  return tokens.join('');
}

function escapeRegExp(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Learn likely names / jargon from a final transcript (capped).
 */
function learnFromTranscript(text, glossary) {
  const g = normalize(glossary || { terms: {} });
  const words = String(text || '').split(/\s+/);
  let changed = false;
  for (const w of words) {
    const cleaned = w.replace(/[^A-Za-z0-9/_-]/g, '');
    if (cleaned.length < 3) continue;
    // Proper noun or ALLCAPS jargon
    const isProper = /^[A-Z][a-z]+$/.test(cleaned);
    const isJargon = /^[A-Z]{2,}$/.test(cleaned) || /^[A-Z][a-z]+[A-Z]/.test(cleaned);
    if (!isProper && !isJargon) continue;
    const key = cleaned.toLowerCase();
    if (!g.terms[key]) {
      g.terms[key] = cleaned;
      changed = true;
    }
  }
  // Cap size — drop oldest arbitrary keys
  const keys = Object.keys(g.terms);
  if (keys.length > MAX_ENTRIES) {
    for (const k of keys.slice(0, keys.length - MAX_ENTRIES)) {
      delete g.terms[k];
    }
    changed = true;
  }
  if (changed) saveGlossary(g);
  return g;
}

/**
 * Merge user-confirmed corrections.
 *
 * Unlike learnFromTranscript this DOES overwrite an existing key: the whole
 * point is to replace a wrong entry the auto-learner picked up. Corrections are
 * also exempt from MAX_ENTRIES eviction ordering by being written last.
 *
 * @param {Array<{ from: string, to: string }>} pairs
 * @returns {{ terms: Record<string,string> }}
 */
function mergeCorrections(pairs) {
  const g = normalize(loadGlossary());
  let changed = false;

  for (const pair of Array.isArray(pairs) ? pairs.slice(0, 50) : []) {
    const key = String(pair?.from || '').trim().toLowerCase().slice(0, 80);
    const value = String(pair?.to || '').trim().slice(0, 80);
    if (!key || !value) continue;
    // A term that rewrites to itself is a no-op that still costs a RegExp on
    // every final frame.
    if (key === value.toLowerCase() && key === value) continue;
    if (g.terms[key] === value) continue;
    g.terms[key] = value;
    changed = true;
  }

  if (changed) saveGlossary(g);
  return g;
}

module.exports = {
  loadGlossary,
  saveGlossary,
  applyGlossary,
  learnFromTranscript,
  mergeCorrections,
  glossaryPath,
};
