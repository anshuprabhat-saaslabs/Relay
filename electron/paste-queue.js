'use strict';

/**
 * Serialized paste queue — stream/HUD may run concurrently; writers run one at a time.
 */
class PasteQueue {
  constructor(pasteFn) {
    this.pasteFn = pasteFn;
    /** @type {Promise<void>} */
    this.chain = Promise.resolve();
    this.pending = 0;
  }

  /**
   * @param {string} text
   * @param {{ appName?: string }} opts
   * @returns {Promise<{ ok: boolean, reason?: string }>}
   */
  enqueue(text, opts = {}) {
    const chunk = String(text || '');
    if (!chunk.trim()) {
      return Promise.resolve({ ok: true, reason: 'empty-skip' });
    }
    this.pending += 1;
    const job = this.chain.then(async () => {
      try {
        return await this.pasteFn(chunk, opts);
      } finally {
        this.pending -= 1;
      }
    });
    // Keep chain alive even if a paste fails
    this.chain = job.then(
      () => undefined,
      () => undefined
    );
    return job;
  }

  get depth() {
    return this.pending;
  }
}

module.exports = { PasteQueue };
