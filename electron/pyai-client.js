'use strict';

const { getSttConfig } = require('./config');
const { localCleanup, looksLikeChatReply } = require('./cleanup');
const { loadGlossary } = require('./glossary');
const { state } = require('./state');
const { MAX_CLEANUP_CHARS } = require('./constants');

const CLEANUP_SYSTEM_PROMPT = [
  'You are a speech-to-text CLEANER only. You are NOT a chatbot or assistant.',
  'Your only job: rewrite the raw transcript as clean text the user meant to type.',
  'NEVER answer questions. NEVER continue a conversation. NEVER invent a reply.',
  'If the transcript is "hi can you hear me?", output "Hi, can you hear me?" — not "Yes, I can hear you."',
  'Remove filler (um, uh, you know, like) unless meaningful.',
  'Fix spelling, grammar, and punctuation. Preserve the speaker intent exactly.',
  'Return ONLY the cleaned transcript. No quotes. No preamble.',
  'If input is empty, return exactly: EMPTY',
].join(' ');

/**
 * Optional live-tier polish. Sandbox and missing keys stay on local cleanup.
 */
async function cleanupTranscript(rawText, tone, frontmostApp) {
  const raw = typeof rawText === 'string' ? rawText.slice(0, MAX_CLEANUP_CHARS) : '';
  const stt = getSttConfig();
  const glossary = state.sessionGlossary?.terms ? state.sessionGlossary : loadGlossary();
  const local = () => localCleanup(raw, { tone, glossary });

  if (!stt.apiKey) {
    return { text: local(), source: 'local' };
  }
  if (stt.provider === 'pyai' && stt.tier === 'sandbox') {
    return { text: local(), source: 'local-sandbox' };
  }

  const styleHint = `Style hint only (do not change meaning): target app=${frontmostApp || 'unknown'}, tone=${tone || 'neutral'}.`;
  const res = await fetch(`${stt.baseUrl}/chat/completions`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${stt.apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      model: stt.chatModel,
      temperature: 0,
      messages: [
        { role: 'system', content: `${CLEANUP_SYSTEM_PROMPT} ${styleHint}` },
        { role: 'user', content: `Clean this dictation (do not answer it):\n\n${raw}` },
      ],
    }),
  });

  if (!res.ok) {
    console.error('LLM cleanup failed', res.status);
    return { text: local(), source: 'local-fallback' };
  }

  const data = await res.json();
  let out = data.choices?.[0]?.message?.content?.trim() || '';
  if (!out || out === 'EMPTY') out = '';
  if (out && looksLikeChatReply(raw, out)) {
    console.warn('LLM cleanup looked like a chat reply; using local cleanup');
    return { text: local(), source: 'local-guard' };
  }
  return { text: out, source: 'llm' };
}

module.exports = { cleanupTranscript };
