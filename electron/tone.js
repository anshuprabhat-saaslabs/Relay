'use strict';

/**
 * LEAF MODULE — no app requires. Rules are passed in by the caller so this
 * stays independent of settings.js.
 *
 * A "mode" is the output FORMAT for the app you're dictating into — an email
 * gets email structure, a chat app gets a casual message, a terminal gets
 * terse commands. groq-client.js turns each mode into a full rewrite prompt.
 */

const MODES = Object.freeze(['email', 'casual', 'notes', 'command', 'neutral']);

/**
 * Older builds stored other names for these modes. Map them on so existing
 * settings keep working and migrate cleanly.
 */
const MODE_ALIASES = Object.freeze({
  formal: 'email',
  chat: 'casual',
  terse: 'command',
  code: 'command',
  neutral: 'neutral',
});

/** @returns {string} a valid mode, mapping aliases; 'neutral' if unknown. */
function normalizeMode(value) {
  const v = String(value || '').toLowerCase().trim();
  if (MODES.includes(v)) return v;
  if (MODE_ALIASES[v]) return MODE_ALIASES[v];
  return 'neutral';
}

/**
 * Order is load-bearing: matching is first-hit on a lowercased substring, so
 * "Mail" must be tested before "Visual Studio Code" can claim it via 'code',
 * and 'code' must stay after the email group for the same reason.
 */
const DEFAULT_TONE_RULES = Object.freeze([
  { match: 'slack', tone: 'casual' },
  { match: 'discord', tone: 'casual' },
  { match: 'messages', tone: 'casual' },
  { match: 'telegram', tone: 'casual' },
  { match: 'whatsapp', tone: 'casual' },
  { match: 'teams', tone: 'casual' },
  { match: 'mail', tone: 'email' },
  { match: 'outlook', tone: 'email' },
  { match: 'gmail', tone: 'email' },
  { match: 'spark', tone: 'email' },
  { match: 'superhuman', tone: 'email' },
  { match: 'terminal', tone: 'command' },
  { match: 'iterm', tone: 'command' },
  { match: 'warp', tone: 'command' },
  { match: 'code', tone: 'command' },
  { match: 'cursor', tone: 'command' },
  { match: 'xcode', tone: 'command' },
  { match: 'notion', tone: 'notes' },
  { match: 'obsidian', tone: 'notes' },
  { match: 'docs', tone: 'notes' },
  { match: 'pages', tone: 'notes' },
  { match: 'word', tone: 'notes' },
  { match: 'bear', tone: 'notes' },
]);

/**
 * Map frontmost app name → output mode.
 * @param {string} appName
 * @param {ReadonlyArray<{ match: string, tone: string }>} [rules]
 * @returns {string} one of MODES
 */
function toneForApp(appName, rules = DEFAULT_TONE_RULES) {
  const n = String(appName || '').toLowerCase();
  if (!n) return 'neutral';

  for (const rule of rules) {
    if (rule?.match && n.includes(rule.match)) {
      return normalizeMode(rule.tone);
    }
  }
  return 'neutral';
}

// TONES is kept as an export name for existing importers; it now lists the
// format modes.
module.exports = { toneForApp, normalizeMode, DEFAULT_TONE_RULES, MODES, TONES: MODES };
