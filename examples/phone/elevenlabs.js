// A client-side call to ElevenLabs' "stream with timestamps" route, straight from the browser: the same shape
// examples/agent-server/tts.mjs's elevenlabsEngine() uses server-side, reimplemented here without Node's Buffer
// (DataView and atob instead) since this page has no server of its own.
//
// The key: ElevenLabs' own guidance is that a long-lived API key shipped to a browser should be treated as
// already compromised - the sanctioned browser pattern is a short-lived token minted by a server you control.
// This page has no server, so the key is typed into the connection screen and held in that tab's memory only,
// the same tradeoff already made here for the text model's bearer token - not the pattern ElevenLabs recommends.
// If you use this, prefer a key scoped to this use alone, and rotate it if you are ever unsure where it has been.

const RATE = 24000;

/** Int16Array samples (mono, 16-bit) -> an ArrayBuffer holding a WAV file. */
function wavFromPcm(samples, rate) {
  const buf = new ArrayBuffer(44 + samples.length * 2), v = new DataView(buf);
  const str = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  str(0, "RIFF"); v.setUint32(4, 36 + samples.length * 2, true); str(8, "WAVEfmt ");
  v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  str(36, "data"); v.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i++) v.setInt16(44 + i * 2, samples[i], true);
  return buf;
}

/** base64 -> Uint8Array, without Node's Buffer. */
function bytesFromBase64(b64) {
  const bin = atob(b64), out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/**
 * Speaks `text` with ElevenLabs and resolves to { wav: ArrayBuffer, timings }, the same shape stage.js's
 * `item.wav` / `item.timings` already accept. `timings` is one entry per character ({ char, start, end }
 * seconds), the same shape `estimateTimings()` in browser-voice.js produces, so the viewer's aligner and
 * caption logic need no change at all to use real, per-character timing instead of an estimate.
 */
export async function speakWithElevenLabs(text, { apiKey, voiceId, model = "eleven_flash_v2_5", signal, fetch: f = fetch } = {}) {
  if (!apiKey || !voiceId) throw new Error("ElevenLabs needs both an API key and a voice ID");
  let res;
  try {
    res = await f(`https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(voiceId)}/stream/with-timestamps?output_format=pcm_${RATE}`, {
      method: "POST", signal,
      headers: { "Content-Type": "application/json", "xi-api-key": apiKey },
      body: JSON.stringify({ text, model_id: model }),
    });
  } catch (error) {
    if (signal?.aborted) throw error;
    throw Object.assign(new Error("Could not reach ElevenLabs from this page (a network or CORS failure)."), { cors: true });
  }
  if (!res.ok) throw new Error(`ElevenLabs answered ${res.status}${res.status === 401 ? " (check the API key)" : ""}`);
  const chunks = [], timings = [];
  for (const line of (await res.text()).split("\n")) {
    if (!line.trim()) continue;
    const part = JSON.parse(line), a = part.alignment;
    if (part.audio_base64) chunks.push(bytesFromBase64(part.audio_base64));
    if (a) a.characters.forEach((char, i) => timings.push({ char, start: a.character_start_times_seconds[i], end: a.character_end_times_seconds[i] }));
  }
  if (!chunks.length) throw new Error("ElevenLabs sent no audio for that line.");
  const total = chunks.reduce((n, c) => n + c.length, 0), pcmBytes = new Uint8Array(total);
  let o = 0; for (const c of chunks) { pcmBytes.set(c, o); o += c.length; }
  const samples = new Int16Array(pcmBytes.buffer, pcmBytes.byteOffset, pcmBytes.byteLength >> 1);
  return { wav: wavFromPcm(samples, RATE), timings: timings.length ? timings : null };
}

/**
 * The voices this ElevenLabs account can use, as [{ id, name, label }], so a person can pick one by name instead
 * of already knowing (and pasting in) a raw voice ID. `label` adds the voice's own gender/accent labels, when it
 * has them, for telling same-sounding names apart. Only the first page (up to 100) is fetched: plenty for picking
 * one by hand, and no pagination UI to build.
 */
export async function listElevenLabsVoices({ apiKey, fetch: f = fetch, signal } = {}) {
  if (!apiKey) throw new Error("ElevenLabs needs an API key to list your voices");
  let res;
  try {
    res = await f("https://api.elevenlabs.io/v2/voices?page_size=100&include_total_count=false", {
      headers: { "xi-api-key": apiKey }, signal,
    });
  } catch (error) {
    if (signal?.aborted) throw error;
    throw Object.assign(new Error("Could not reach ElevenLabs from this page (a network or CORS failure)."), { cors: true });
  }
  if (!res.ok) throw new Error(`ElevenLabs answered ${res.status}${res.status === 401 ? " (check the API key)" : ""}`);
  const { voices } = await res.json();
  return (voices || []).map(v => {
    const bits = [v.labels?.gender, v.labels?.accent].filter(Boolean);
    return { id: v.voice_id, name: v.name, label: bits.length ? `${v.name} (${bits.join(", ")})` : v.name };
  });
}
