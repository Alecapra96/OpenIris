// Small PCM helpers shared by the adapters, the player and the tests. Pure: they run in the page and under Node.

/** base64 PCM16 (little-endian, mono) → floats. */
export function pcm16FromBase64(b64) {
  const bin = atob(b64), n = bin.length >> 1, out = new Float32Array(n);
  for (let i = 0; i < n; i++) { const lo = bin.charCodeAt(2 * i), hi = bin.charCodeAt(2 * i + 1); let v = (hi << 8) | lo; if (v & 0x8000) v -= 0x10000; out[i] = v / 32768; }
  return out;
}

export function bytesToBase64(bytes) {
  let s = ""; for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

/** Floats → base64 PCM16 (little-endian, mono). */
export function base64FromFloat(pcm) {
  const bytes = new Uint8Array(pcm.length * 2);
  for (let i = 0; i < pcm.length; i++) { let v = Math.round(Math.max(-1, Math.min(1, pcm[i])) * 32767); if (v < 0) v += 0x10000; bytes[2 * i] = v & 255; bytes[2 * i + 1] = v >> 8; }
  return bytesToBase64(bytes);
}

/** PCM16 little-endian bytes, in chunks cut anywhere (a streamed HTTP body) → floats. */
export function createPcmReader() {
  let carry = -1;
  return {
    push(bytes) {
      const n = bytes.length + (carry >= 0 ? 1 : 0), out = new Float32Array(n >> 1);
      let i = 0, o = 0;
      if (carry >= 0 && bytes.length) { let v = (bytes[0] << 8) | carry; if (v & 0x8000) v -= 0x10000; out[o++] = v / 32768; i = 1; carry = -1; }
      for (; i + 1 < bytes.length; i += 2) { let v = (bytes[i + 1] << 8) | bytes[i]; if (v & 0x8000) v -= 0x10000; out[o++] = v / 32768; }
      if (i < bytes.length) carry = bytes[i];
      return o === out.length ? out : out.subarray(0, o);
    },
  };
}

/** Mono float PCM → a 16-bit PCM WAV file (44-byte header). Samples are clipped to -1..1. */
export function encodeWav(pcm, sampleRate = 16000) {
  const n = pcm.length, bytes = new Uint8Array(44 + n * 2), v = new DataView(bytes.buffer);
  const tag = (o, s) => { for (let i = 0; i < 4; i++) bytes[o + i] = s.charCodeAt(i); };
  tag(0, "RIFF"); v.setUint32(4, 36 + n * 2, true); tag(8, "WAVE");
  tag(12, "fmt "); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);        // PCM, one channel
  v.setUint32(24, sampleRate, true); v.setUint32(28, sampleRate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  tag(36, "data"); v.setUint32(40, n * 2, true);
  for (let i = 0; i < n; i++) { const s = pcm[i] < -1 ? -1 : pcm[i] > 1 ? 1 : pcm[i] || 0; v.setInt16(44 + i * 2, Math.round(s < 0 ? s * 32768 : s * 32767), true); }
  return bytes;
}

export function concat(frames) { let n = 0; for (const f of frames) n += f.length; const out = new Float32Array(n); let o = 0; for (const f of frames) { out.set(f, o); o += f.length; } return out; }

export function rmsOf(pcm) { let s = 0; for (let i = 0; i < pcm.length; i++) s += pcm[i] * pcm[i]; return Math.sqrt(s / Math.max(1, pcm.length)); }

/** A tiny synchronous event emitter. on() returns the unsubscribe function; a handler that throws is logged and never breaks the caller. */
export function createEmitter() {
  const map = new Map();
  return {
    on(type, fn) { if (!map.has(type)) map.set(type, new Set()); map.get(type).add(fn); return () => map.get(type)?.delete(fn); },
    emit(type, payload) { for (const fn of [...(map.get(type) || [])]) { try { fn(payload); } catch (error) { console.error(`[voice-to-voice] a "${type}" handler threw`, error); } } },
    clear() { map.clear(); },
  };
}
