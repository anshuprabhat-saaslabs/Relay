'use strict';

import { correctionsFrom } from './word-diff.js';

const api = window.dictationHistory;

const listEl = document.getElementById('list');
const emptyEl = document.getElementById('empty');
const searchEl = document.getElementById('search');

let query = '';
let searchTimer = null;
/**
 * Editing and the follow-up "remember this?" panel both live inside a card that
 * a re-render would destroy. Saving an edit emits history:changed, so without
 * this the panel would be wiped by its own save.
 */
let suspendRefresh = false;

function relativeTime(ms) {
  const seconds = Math.max(0, Math.round((Date.now() - ms) / 1000));
  if (seconds < 60) return 'just now';
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} hr ago`;
  const days = Math.round(hours / 24);
  if (days < 7) return `${days} day${days === 1 ? '' : 's'} ago`;
  return new Date(ms).toLocaleDateString();
}

function button(label, onClick, className = 'btn') {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = className;
  b.textContent = label;
  b.addEventListener('click', onClick);
  return b;
}

/** Flash a transient label so an action that has no visible result still lands. */
async function withFeedback(btn, label, fn) {
  const original = btn.textContent;
  const ok = await fn();
  btn.textContent = ok === false ? 'Failed' : label;
  setTimeout(() => {
    btn.textContent = original;
  }, 1400);
}

/**
 * Offer the substitutions the edit implies as glossary terms.
 *
 * Confirmed rather than silent, and shown as heard → written, because a
 * glossary entry is a blind find/replace on every future dictation — the
 * unreviewed version of this is exactly how "okay → Okay" gets learned.
 */
function renderLearnPanel(card, corrections, onDone) {
  const panel = document.createElement('div');
  panel.className = 'learn-panel';

  const title = document.createElement('p');
  title.className = 'learn-title';
  title.textContent =
    corrections.length === 1
      ? 'Remember this correction for next time?'
      : `Remember these ${corrections.length} corrections for next time?`;
  panel.appendChild(title);

  const boxes = [];
  for (const pair of corrections) {
    const row = document.createElement('label');
    row.className = 'learn-row';

    const box = document.createElement('input');
    box.type = 'checkbox';
    box.checked = true;
    boxes.push({ box, pair });

    const heard = document.createElement('span');
    heard.className = 'learn-from';
    heard.textContent = pair.from;

    const arrow = document.createElement('span');
    arrow.className = 'learn-arrow';
    arrow.textContent = '→';

    const written = document.createElement('span');
    written.className = 'learn-to';
    written.textContent = pair.to;

    row.append(box, heard, arrow, written);
    panel.appendChild(row);
  }

  const actions = document.createElement('div');
  actions.className = 'learn-actions';

  const save = button('Remember', async () => {
    const pairs = boxes.filter((b) => b.box.checked).map((b) => b.pair);
    if (pairs.length) await api.learn(pairs);
    onDone();
  }, 'btn primary');

  const skip = button('Not now', () => onDone());

  actions.append(save, skip);
  panel.appendChild(actions);

  card.appendChild(panel);
}

/** Swap the entry's text for a textarea, and the actions for save/cancel. */
function beginEdit(card, entry, textEl, actionsEl) {
  suspendRefresh = true;
  card.classList.add('is-editing');

  const box = document.createElement('textarea');
  box.className = 'entry-edit';
  box.value = entry.text;
  box.rows = Math.min(12, Math.max(3, entry.text.split('\n').length + 2));
  textEl.replaceWith(box);
  box.focus();
  box.setSelectionRange(box.value.length, box.value.length);

  const restore = () => {
    suspendRefresh = false;
    void refresh();
  };

  const commit = async () => {
    const next = box.value.trim();
    if (!next || next === entry.text) {
      restore();
      return;
    }

    const result = await api.update(entry.id, next);
    if (!result?.ok) {
      restore();
      return;
    }

    // Diff against what the engine originally produced, not the last edit, so
    // a second pass still yields the full correction.
    const heard = entry.originalText || entry.text;
    const corrections = correctionsFrom(heard, next);

    if (!corrections.length) {
      restore();
      return;
    }

    box.replaceWith(Object.assign(document.createElement('p'), {
      className: 'entry-text',
      textContent: next,
    }));
    saveActions.remove();
    card.classList.remove('is-editing');
    renderLearnPanel(card, corrections, restore);
  };

  const saveActions = document.createElement('div');
  saveActions.className = 'entry-actions';
  saveActions.append(
    button('Save', () => void commit(), 'btn primary'),
    button('Cancel', restore)
  );
  actionsEl.replaceWith(saveActions);

  box.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      e.stopPropagation();
      restore();
    } else if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      void commit();
    }
  });
}

function renderEntry(entry) {
  const card = document.createElement('article');
  card.className = 'entry';

  const meta = document.createElement('div');
  meta.className = 'entry-meta';

  const app = document.createElement('span');
  app.className = 'entry-app';
  // textContent throughout — transcripts and app names are user content and
  // must never be parsed as markup.
  app.textContent = entry.appName || 'Unknown app';

  const when = document.createElement('span');
  when.textContent = relativeTime(entry.at);

  meta.append(app, when);

  if (!entry.pasted) {
    const badge = document.createElement('span');
    badge.className = 'entry-badge';
    badge.textContent = 'copied';
    badge.title = 'Delivered via the clipboard rather than pasted';
    meta.appendChild(badge);
  }

  const text = document.createElement('p');
  text.className = 'entry-text';
  text.textContent = entry.text;

  const actions = document.createElement('div');
  actions.className = 'entry-actions';

  const paste = button('Paste again', (e) =>
    withFeedback(e.currentTarget, 'Pasted', async () => {
      const r = await api.repaste(entry.id);
      return Boolean(r?.ok);
    })
  );

  const copy = button('Copy', (e) =>
    withFeedback(e.currentTarget, 'Copied', async () => {
      const r = await api.copy(entry.id);
      return Boolean(r?.ok);
    })
  );

  const fix = button('Fix text', () => beginEdit(card, entry, text, actions));

  const spacer = document.createElement('span');
  spacer.className = 'spacer';

  const remove = button(
    'Delete',
    async () => {
      await api.remove(entry.id);
      await refresh();
    },
    'btn danger'
  );

  actions.append(paste, copy, fix, spacer, remove);

  if (entry.originalText) {
    const badge = document.createElement('span');
    badge.className = 'entry-badge';
    badge.textContent = 'edited';
    badge.title = `Originally transcribed as: ${entry.originalText}`;
    meta.appendChild(badge);
  }

  // Long entries expand in place rather than opening anything.
  text.addEventListener('click', () => card.classList.toggle('is-open'));

  card.append(meta, text, actions);
  return card;
}

async function refresh() {
  if (suspendRefresh) return;
  const entries = await api.list(query, 50);
  listEl.textContent = '';

  if (!entries.length) {
    emptyEl.hidden = false;
    emptyEl.textContent = query
      ? `Nothing matches “${query}”.`
      : 'Nothing yet. Dictations you make will show up here so you can paste them again.';
    return;
  }

  emptyEl.hidden = true;
  for (const entry of entries) listEl.appendChild(renderEntry(entry));
}

searchEl.addEventListener('input', () => {
  query = searchEl.value;
  if (searchTimer) clearTimeout(searchTimer);
  searchTimer = setTimeout(refresh, 140);
});

searchEl.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    if (searchEl.value) {
      searchEl.value = '';
      query = '';
      void refresh();
    } else {
      api.close();
    }
  }
});

document.getElementById('clear-all').addEventListener('click', async () => {
  await api.clear();
  await refresh();
});

document.addEventListener('keydown', (e) => {
  // Escape inside the editor cancels the edit; it must not also close the
  // window out from under an unsaved correction.
  if (e.key !== 'Escape') return;
  if (document.activeElement === searchEl) return;
  if (suspendRefresh) return;
  api.close();
});

api.onChanged(() => void refresh());

void refresh();
