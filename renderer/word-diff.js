'use strict';

/**
 * Word-level diff, used to turn "what the user fixed by hand" into glossary
 * corrections.
 *
 * Alignment is an LCS over case- and punctuation-insensitive word forms, so
 * "Anshoo," and "anshoo" match and only the genuine substitutions survive. The
 * surface forms are kept alongside, because the correction we store must be the
 * text exactly as the user typed it.
 */

/** Above this, the O(n·m) table is not worth building — offer no suggestions. */
const MAX_WORDS = 400;

/** Longest run of words we will treat as one term rather than a rewrite. */
const MAX_TERM_WORDS = 3;

const splitWords = (text) => String(text || '').trim().split(/\s+/).filter(Boolean);

/** Strip leading/trailing punctuation but keep inner marks (O'Brien, JustCall). */
function core(word) {
  return String(word).replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');
}

const normalize = (word) => core(word).toLowerCase();

/**
 * @returns {Array<{ type: 'equal'|'replace'|'insert'|'delete', a: string[], b: string[] }>}
 */
function diffWords(before, after) {
  const A = splitWords(before);
  const B = splitWords(after);
  if (A.length > MAX_WORDS || B.length > MAX_WORDS) return [];

  const na = A.map(normalize);
  const nb = B.map(normalize);

  // LCS lengths.
  const table = Array.from({ length: na.length + 1 }, () => new Uint32Array(nb.length + 1));
  for (let i = na.length - 1; i >= 0; i -= 1) {
    for (let j = nb.length - 1; j >= 0; j -= 1) {
      table[i][j] =
        na[i] === nb[j] ? table[i + 1][j + 1] + 1 : Math.max(table[i + 1][j], table[i][j + 1]);
    }
  }

  const ops = [];
  const push = (type, a, b) => {
    const last = ops[ops.length - 1];
    if (last && last.type === type) {
      last.a.push(...a);
      last.b.push(...b);
    } else {
      ops.push({ type, a: [...a], b: [...b] });
    }
  };

  let i = 0;
  let j = 0;
  while (i < na.length && j < nb.length) {
    if (na[i] === nb[j]) {
      push('equal', [A[i]], [B[j]]);
      i += 1;
      j += 1;
    } else if (table[i + 1][j] >= table[i][j + 1]) {
      push('delete', [A[i]], []);
      i += 1;
    } else {
      push('insert', [], [B[j]]);
      j += 1;
    }
  }
  while (i < na.length) {
    push('delete', [A[i]], []);
    i += 1;
  }
  while (j < nb.length) {
    push('insert', [], [B[j]]);
    j += 1;
  }

  // A delete immediately followed by an insert is a substitution — that is the
  // shape a mis-transcription takes, so collapse the pair.
  const merged = [];
  for (const op of ops) {
    const prev = merged[merged.length - 1];
    if (op.type === 'insert' && prev && prev.type === 'delete') {
      merged[merged.length - 1] = { type: 'replace', a: prev.a, b: op.b };
    } else if (op.type === 'delete' && prev && prev.type === 'insert') {
      merged[merged.length - 1] = { type: 'replace', a: op.a, b: prev.b };
    } else {
      merged.push(op);
    }
  }
  return merged;
}

/**
 * Substitutions worth offering as glossary terms.
 *
 * Deliberately conservative: a glossary entry is a blind global find/replace on
 * every future dictation, so anything that looks like a sentence rewrite rather
 * than a misheard term is dropped.
 *
 * @returns {Array<{ from: string, to: string }>}
 */
function correctionsFrom(before, after) {
  const out = [];
  const seen = new Set();

  for (const op of diffWords(before, after)) {
    if (op.type !== 'replace') continue;
    if (op.a.length > MAX_TERM_WORDS || op.b.length > MAX_TERM_WORDS) continue;

    const from = op.a.map(core).filter(Boolean).join(' ').toLowerCase();
    const to = op.b.map(core).filter(Boolean).join(' ');
    if (!from || !to) continue;

    // Must contain a letter — digit-only edits are corrections to content, not
    // to how a word is spelled.
    if (!/\p{L}/u.test(from) || !/\p{L}/u.test(to)) continue;
    if (from === to) continue;
    if (seen.has(from)) continue;

    seen.add(from);
    out.push({ from, to });
  }

  return out;
}

export { diffWords, correctionsFrom, splitWords, core, normalize };
