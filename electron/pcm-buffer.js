'use strict';

/**
 * Turn an IPC payload into a Node Buffer of PCM bytes.
 * Renderer may send Uint8Array, ArrayBuffer, or a JSON-serialized Buffer.
 * @param {unknown} payload
 * @returns {Buffer | null}
 */
function payloadToPcmBuffer(payload) {
  if (payload == null) return null;

  if (Buffer.isBuffer(payload)) return payload;

  if (payload instanceof ArrayBuffer) {
    return Buffer.from(payload);
  }

  if (ArrayBuffer.isView(payload)) {
    return Buffer.from(payload.buffer, payload.byteOffset, payload.byteLength);
  }

  if (typeof payload === 'object') {
    const maybe = /** @type {{ type?: string, data?: unknown }} */ (payload);
    if (maybe.type === 'Buffer' && Array.isArray(maybe.data)) {
      return Buffer.from(maybe.data);
    }
    if (maybe.data) {
      return Buffer.from(/** @type {ArrayBufferLike} */ (maybe.data));
    }
  }

  return null;
}

module.exports = { payloadToPcmBuffer };
