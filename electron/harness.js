'use strict';

const fs = require('fs');
const path = require('path');
const { app } = require('electron');
const { loadCapabilities } = require('./capabilities');

const LOOP_NAME = 'DictationUtterance';

/** @typedef {'running'|'shipped'|'partial'|'failed'|'deadline'} EndState */

function runsPath() {
  return path.join(app.getPath('userData'), 'runs.jsonl');
}

/**
 * Named dictation loop with gates, retries, budgets, and durable records.
 */
class DictationHarness {
  constructor() {
    this.caps = loadCapabilities();
    this.reset();
  }

  reset() {
    this.id = '';
    this.state = /** @type {EndState} */ ('running');
    this.finished = false;
    this.startedAt = 0;
    this.firstAudioAt = 0;
    this.firstPartialAt = 0;
    this.firstPartialMs = null;
    this.retries = 0;
    this.gateFailures = [];
    this.finalsPasted = 0;
    this.bytesSent = 0;
    this.deadlineTimer = null;
    this.budgetDeadline = false;
    this.lastError = '';
    this.usage = null;
  }

  begin(meta = {}) {
    this.reset();
    this.id = `dict_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
    this.startedAt = Date.now();
    this.meta = meta;
    const maxMs = this.caps.budgets?.maxUtteranceMs || 120000;
    this.deadlineTimer = setTimeout(() => {
      this.budgetDeadline = true;
    }, maxMs);
    return this.snapshot();
  }

  /** @returns {{ ok: boolean, reason?: string }} */
  gate(name, ok, reason) {
    if (ok) return { ok: true };
    this.gateFailures.push({ name, reason: reason || name, at: Date.now() });
    return { ok: false, reason: reason || name };
  }

  markAudio() {
    if (!this.firstAudioAt) this.firstAudioAt = Date.now();
  }

  addBytes(n) {
    this.bytesSent += n;
  }

  markPartial() {
    if (!this.firstPartialAt) {
      this.firstPartialAt = Date.now();
      const base = this.firstAudioAt || this.startedAt;
      this.firstPartialMs = this.firstPartialAt - base;
      const warn = this.caps.budgets?.firstPartialWarnMs || 250;
      if (this.firstPartialMs > warn) {
        this.budgetDeadline = true;
      }
    }
  }

  markFinalPasted() {
    this.finalsPasted += 1;
  }

  recordRetry(reason) {
    this.retries += 1;
    this.lastError = reason || 'retry';
    const max = this.caps.budgets?.maxReconnects || 2;
    return this.retries <= max;
  }

  maxReconnects() {
    return this.caps.budgets?.maxReconnects || 2;
  }

  budgetLeftMs() {
    const maxMs = this.caps.budgets?.maxUtteranceMs || 120000;
    if (!this.startedAt) return maxMs;
    return Math.max(0, maxMs - (Date.now() - this.startedAt));
  }

  /**
   * @param {EndState} state
   * @param {object} [extra]
   */
  end(state, extra = {}) {
    if (this.finished) {
      return { loop: LOOP_NAME, id: this.id, state: this.state, duplicate: true };
    }
    this.finished = true;
    if (this.deadlineTimer) {
      clearTimeout(this.deadlineTimer);
      this.deadlineTimer = null;
    }
    this.state = state;
    const record = {
      loop: LOOP_NAME,
      id: this.id,
      state,
      startedAt: this.startedAt,
      endedAt: Date.now(),
      firstPartialMs: this.firstPartialMs,
      retries: this.retries,
      finalsPasted: this.finalsPasted,
      bytesSent: this.bytesSent,
      gateFailures: this.gateFailures,
      budgetDeadline: this.budgetDeadline,
      lastError: this.lastError || extra.error || '',
      usage: this.usage,
      meta: this.meta || {},
      ...extra,
    };
    try {
      fs.appendFileSync(runsPath(), `${JSON.stringify(record)}\n`, 'utf8');
    } catch (err) {
      console.error('Failed to persist harness record', err.message);
    }
    return record;
  }

  snapshot() {
    return {
      loop: LOOP_NAME,
      id: this.id,
      state: this.state,
      firstPartialMs: this.firstPartialMs,
      retries: this.retries,
      maxReconnects: this.maxReconnects(),
      budgetLeftMs: this.budgetLeftMs(),
      budgetDeadline: this.budgetDeadline,
      finalsPasted: this.finalsPasted,
      gateFailures: this.gateFailures,
      targetFirstPartialMs: this.caps.budgets?.firstPartialTargetMs || 205,
    };
  }

  statusLine() {
    const s = this.snapshot();
    const fp = s.firstPartialMs == null ? '—' : `${s.firstPartialMs}ms`;
    const budgetSec = Math.ceil(s.budgetLeftMs / 1000);
    return `${s.state} · firstPartial ${fp} · retries ${s.retries}/${s.maxReconnects} · budget ${budgetSec}s`;
  }
}

module.exports = { DictationHarness, LOOP_NAME };
