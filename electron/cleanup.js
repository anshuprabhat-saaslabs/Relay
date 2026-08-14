'use strict';

const { applyGlossary } = require('./glossary');
const { normalizeMode } = require('./tone');

/**
 * Sync, non-blocking cleanup for the streaming hot path and the fallback when
 * Groq is off or unreachable. Format modes get a light touch here — the real
 * structuring is Groq's job; this only tidies filler and casing.
 * @param {string} raw
 * @param {{ tone?: string, glossary?: { terms: Record<string,string> } }} opts
 */
function localCleanup(raw, opts = {}) {
  if (!raw) return '';
  let t = String(raw).trim();
  t = t.replace(/\b(um+|uh+|erm+|ahh+|hmm+|like|you know|basically|sort of|kind of)\b[,.]?/gi, ' ');
  t = t.replace(/\s{2,}/g, ' ').trim();
  if (!t) return '';

  t = applyGlossary(t, opts.glossary);

  const mode = normalizeMode(opts.tone);
  if (mode === 'casual') {
    t = t.replace(/\b(I am)\b/g, "I'm").replace(/\b(we are)\b/gi, "we're");
    t = t.replace(/\b(do not)\b/gi, "don't").replace(/\b(cannot)\b/gi, "can't");
  } else if (mode === 'email') {
    t = t.replace(/\b(gonna)\b/gi, 'going to').replace(/\b(wanna)\b/gi, 'want to');
    t = t.replace(/\b(yeah)\b/gi, 'yes').replace(/\b(ok|okay)\b/gi, 'all right');
    t = t.replace(/\b(hey)\b/gi, 'Hello');
  } else if (mode === 'command') {
    t = t.replace(/\b(please|just|really|actually)\b/gi, ' ');
    t = t.replace(/\s{2,}/g, ' ').trim();
  }

  if (t && !/[.!?]$/.test(t)) t += '.';
  if (t) t = t.charAt(0).toUpperCase() + t.slice(1);
  return t;
}

/** Detect when an LLM answered the dictation instead of cleaning it. */
function looksLikeChatReply(raw, out) {
  const rawText = String(raw || '').trim();
  const cleaned = String(out || '').trim();
  if (!rawText || !cleaned) return false;

  if (
    /^(yes[,.]?\s+i\b|sure[,.]?\s|of course\b|absolutely\b|i can hear\b|hello!? how can i|how can i help)/i.test(
      cleaned
    )
  ) {
    return true;
  }

  const rawWords = new Set(
    rawText
      .toLowerCase()
      .split(/\W+/)
      .filter((w) => w.length > 2)
  );
  const outWords = cleaned
    .toLowerCase()
    .split(/\W+/)
    .filter((w) => w.length > 2);
  if (rawWords.size >= 2 && outWords.length >= 2) {
    const overlap = outWords.filter((w) => rawWords.has(w)).length;
    if (overlap / outWords.length < 0.34) return true;
  }
  return false;
}

module.exports = { localCleanup, looksLikeChatReply };
