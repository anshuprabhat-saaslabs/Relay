'use strict';

const WebSocket = require('ws');
const { buildStreamUrl, loadCapabilities } = require('./capabilities');

/**
 * PyAI Hear streaming client (main process).
 * Docs: https://docs.pyai.com/guides/streaming-stt
 */
class HearStream {
  /**
   * @param {object} opts
   * @param {string} opts.apiKey
   * @param {(msg: object) => void} opts.onFrame
   * @param {(err: Error) => void} [opts.onError]
   * @param {(info: { code: number, reason: string }) => void} [opts.onClose]
   * @param {() => void} [opts.onOpen]
   */
  constructor(opts) {
    this.apiKey = opts.apiKey;
    this.onFrame = opts.onFrame;
    this.onError = opts.onError || (() => {});
    this.onClose = opts.onClose || (() => {});
    this.onOpen = opts.onOpen || (() => {});
    /** @type {import('ws').WebSocket | null} */
    this.ws = null;
    this.opened = false;
    this.closing = false;
    /** @type {Buffer[]} */
    this.pendingPcm = [];
    this.pendingBytes = 0;
  }

  flushPendingPcm() {
    if (!this.ready || !this.pendingPcm.length) return;
    for (const chunk of this.pendingPcm) {
      this.ws.send(chunk);
    }
    this.pendingPcm = [];
    this.pendingBytes = 0;
  }

  connect() {
    const caps = loadCapabilities();
    const u = new URL(buildStreamUrl(caps));
    // Main-process auth via query (key never sent to renderer).
    u.searchParams.set('api_key', this.apiKey);

    this.closing = false;
    this.ws = new WebSocket(u.toString());
    this.ws.binaryType = 'arraybuffer';

    this.ws.on('open', () => {
      this.opened = true;
      this.flushPendingPcm();
      this.onOpen();
    });

    this.ws.on('message', (data, isBinary) => {
      if (isBinary) return;
      const text = Buffer.isBuffer(data) ? data.toString('utf8') : String(data);
      try {
        this.onFrame(JSON.parse(text));
      } catch (err) {
        this.onError(err instanceof Error ? err : new Error(String(err)));
      }
    });

    this.ws.on('error', () => {
      // Do not forward the raw error — it can include the socket URL (and thus the key).
      this.onError(new Error('Hear stream WebSocket error'));
    });

    this.ws.on('close', (code, reasonBuf) => {
      this.opened = false;
      const reason = Buffer.isBuffer(reasonBuf) ? reasonBuf.toString('utf8') : String(reasonBuf || '');
      const wasClosing = this.closing;
      this.ws = null;
      this.onClose({ code: code || 0, reason, wasClosing });
    });
  }

  get ready() {
    return Boolean(this.ws && this.ws.readyState === WebSocket.OPEN);
  }

  /** @param {Buffer|ArrayBuffer|Uint8Array} pcm */
  sendPcm(pcm) {
    const buf = Buffer.isBuffer(pcm) ? pcm : Buffer.from(pcm);
    if (!buf.length) return false;

    if (!this.ready) {
      // Keep ~1s of audio so the first words are not dropped while the socket opens.
      const maxBytes = 16000 * 2;
      if (this.pendingBytes + buf.length <= maxBytes) {
        this.pendingPcm.push(buf);
        this.pendingBytes += buf.length;
      }
      return false;
    }

    try {
      this.flushPendingPcm();
      this.ws.send(buf);
      return true;
    } catch {
      return false;
    }
  }

  commit() {
    if (!this.ready) return;
    try {
      this.ws.send(JSON.stringify({ type: 'commit' }));
    } catch {
      /* ignore */
    }
  }

  close() {
    this.closing = true;
    if (!this.ws) return;
    try {
      this.ws.close(1000, 'client_done');
    } catch {
      /* ignore */
    }
    this.ws = null;
    this.opened = false;
    this.pendingPcm = [];
    this.pendingBytes = 0;
  }
}

module.exports = { HearStream };
