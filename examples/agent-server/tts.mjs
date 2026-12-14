// Speech engines for the agent-server, and the small helpers they share (WAV files, sentence splitting).
// Every engine is one function: synth(text) -> { wav: Buffer, timings: [{ char, start, end }] | null }.
// `null` timings mean "the page works them out" (the kit's aligner, or the loudness driver when that fails).
//
//   browser              no engine here at all: the page speaks with the browser's own speechSynthesis
//   openai:<base-url>    any OpenAI-compatible POST /v1/audio/speech (llama.cpp with an audio model, a local Kokoro server, ...)
//   elevenlabs           the ElevenLabs "stream with timestamps" route; needs ELEVENLABS_API_KEY. NOT RUN against the real service.
//   tone                 a short tone with made-up timings, for tests

/** "http://host:8880" or "http://host:8880/v1" -> "http://host:8880/v1/<path>". */
export function apiUrl(base, path) {
  const b = String(base).replace(/\/+$/, "");
  return (/\/v\d+$/.test(b) ? b : b + "/v1") + "/" + path;
}

// ---------------------------------------------------------------- WAV (16-bit PCM)

/** Int16Array samples -> a WAV file. */
export function wavFromPcm(samples, rate, channels = 1) {
  const data = Buffer.from(samples.buffer, samples.byteOffset, samples.byteLength), head = Buffer.alloc(44);
  head.write("RIFF", 0); head.writeUInt32LE(36 + data.length, 4); head.write("WAVEfmt ", 8);
  head.writeUInt32LE(16, 16); head.writeUInt16LE(1, 20); head.writeUInt16LE(channels, 22); head.writeUInt32LE(rate, 24);
  head.writeUInt32LE(rate * channels * 2, 28); head.writeUInt16LE(channels * 2, 32); head.writeUInt16LE(16, 34);
  head.write("data", 36); head.writeUInt32LE(data.length, 40);
  return Buffer.concat([head, data]);
}

/** A 16-bit PCM WAV file -> { samples: Int16Array (mono), rate }. Throws on other formats. */
export function pcmFromWav(buf) {
  if (buf.length < 12 || buf.toString("latin1", 0, 4) !== "RIFF" || buf.toString("latin1", 8, 12) !== "WAVE") throw new Error("not a WAV file");
  let rate = 0, channels = 1, bits = 0, format = 0;
  for (let p = 12; p + 8 <= buf.length;) {                       // walk the chunks: "fmt " and "data" may have others between them
    const id = buf.toString("latin1", p, p + 4), declared = buf.readUInt32LE(p + 4), body = p + 8;
    if (id === "fmt ") { format = buf.readUInt16LE(body); channels = buf.readUInt16LE(body + 2); rate = buf.readUInt32LE(body + 4); bits = buf.readUInt16LE(body + 14); }
    if (id === "data") {
      if (format !== 1 || bits !== 16) throw new Error(`only 16-bit PCM WAV is handled here (format ${format}, ${bits} bits)`);
      // A streamed WAV often declares a size of 0 or 0xFFFFFFFF: then the data runs to the end of the file.
      const size = declared === 0 || body + declared > buf.length ? buf.length - body : declared;
      const frames = Math.floor(size / (2 * channels)), samples = new Int16Array(frames);
      for (let i = 0; i < frames; i++) { let s = 0; for (let c = 0; c < channels; c++) s += buf.readInt16LE(body + (i * channels + c) * 2); samples[i] = Math.round(s / channels); }
      return { samples, rate };
    }
    p = body + declared + (declared & 1);
  }
  throw new Error("the WAV file has no data chunk");
}

// ---------------------------------------------------------------- sentences

const TAG = /\[[a-zA-Z]+\]/g;
/** The text without [tags]: what the speech engine gets. (The page parses the tags itself, with the behaviour module's parseTags.) */
export const stripTags = text => String(text).replace(TAG, "").replace(/\s{2,}/g, " ").replace(/\s+([,.;:!?])/g, "$1").trim();

/** Split a reply into sentences, so the first one can be spoken while the rest is still being synthesised.
 *  A sentence ends at . ! ? followed by a space and a capital letter or digit ("e.g. the" does not split).
 *  A tag between two sentences goes with the second (tags act on the word after them); very short pieces ("Sure.") join the next one. */
export function splitSentences(text, minChars = 24) {
  const parts = String(text).replace(/\s+/g, " ").trim().split(/(?<=[.!?…]["')]*)\s+(?=(?:\[[a-zA-Z]+\]\s*)*["'(]?[\p{Lu}\p{N}])/u);
  const out = [], says = s => /[\p{L}\p{N}]/u.test(stripTags(s));
  for (const s of parts) {
    if (!s) continue;
    const last = out[out.length - 1];
    if (last !== undefined && stripTags(last).length < minChars) out[out.length - 1] = last + " " + s; else out.push(s);
  }
  if (out.length > 1 && !says(out[out.length - 1])) { const tail = out.pop(); out[out.length - 1] += " " + tail; }   // a lone tag at the end
  return out.filter(says);
}

// ---------------------------------------------------------------- engines

/** tone: 60 ms of a soft hum per character, with one timing per character. Enough for a test to see the mouth move. */
function toneEngine() {
  const RATE = 16000, PER_CHAR = 0.06;
  return async text => {
    const n = Math.round(Math.max(0.3, text.length * PER_CHAR) * RATE), samples = new Int16Array(n);
    for (let i = 0; i < n; i++) { const t = i / RATE; samples[i] = Math.round(6000 * Math.sin(2 * Math.PI * 180 * t) * (0.6 + 0.4 * Math.sin(2 * Math.PI * 4 * t))); }
    const timings = [...text].map((char, i) => ({ char, start: +(i * PER_CHAR).toFixed(3), end: +((i + 1) * PER_CHAR).toFixed(3) }));
    return { wav: wavFromPcm(samples, RATE), timings };
  };
}

/** openai:<base-url>. Asks for WAV; raw PCM (what some servers send whatever was asked) is wrapped, assuming `pcmRate` mono 16-bit. */
function openaiEngine(base, { voice, model, pcmRate = 24000, fetch: f = fetch }) {
  const url = apiUrl(base, "audio/speech"), key = process.env.TTS_API_KEY;   // only for servers that ask for one; never logged
  return async text => {
    const res = await f(url, {
      method: "POST", signal: AbortSignal.timeout(60000),
      headers: { "Content-Type": "application/json", ...(key ? { Authorization: "Bearer " + key } : {}) },
      body: JSON.stringify({ model, voice, input: text, response_format: "wav" }),
    });
    if (!res.ok) throw new Error(`the speech server answered ${res.status}`);
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.toString("latin1", 0, 4) === "RIFF") return { wav: buf, timings: null };
    const type = res.headers.get("content-type") || "";
    if (/pcm|octet-stream|l16/i.test(type)) return { wav: wavFromPcm(new Int16Array(buf.buffer, buf.byteOffset, buf.length >> 1), pcmRate), timings: null };
    throw new Error(`the speech server sent ${type || "an unknown format"}, not WAV or PCM`);
  };
}

/** elevenlabs. Written from the public API shape; NOT RUN against the real service (only against a local stand-in in the tests).
 *  The route streams JSON lines: { audio_base64, alignment: { characters, character_start_times_seconds, character_end_times_seconds } }. */
function elevenlabsEngine({ voice, model, fetch: f = fetch }) {
  const key = process.env.ELEVENLABS_API_KEY, RATE = 24000;
  if (!key) throw new Error("--tts elevenlabs needs ELEVENLABS_API_KEY in the environment");
  if (!voice) throw new Error("--tts elevenlabs needs --voice <voice id>");
  const base = (process.env.ELEVENLABS_BASE_URL || "https://api.elevenlabs.io").replace(/\/+$/, "");
  return async text => {
    const res = await f(`${base}/v1/text-to-speech/${encodeURIComponent(voice)}/stream/with-timestamps?output_format=pcm_${RATE}`, {
      method: "POST", signal: AbortSignal.timeout(60000),
      headers: { "Content-Type": "application/json", "xi-api-key": key },
      body: JSON.stringify({ text, model_id: model }),
    });
    if (!res.ok) throw new Error(`ElevenLabs answered ${res.status}`);
    const chunks = [], timings = [];
    for (const line of (await res.text()).split("\n")) {
      if (!line.trim()) continue;
      const part = JSON.parse(line), a = part.alignment;
      if (part.audio_base64) chunks.push(Buffer.from(part.audio_base64, "base64"));
      if (a) a.characters.forEach((char, i) => timings.push({ char, start: a.character_start_times_seconds[i], end: a.character_end_times_seconds[i] }));
    }
    const pcm = Buffer.concat(chunks);
    return { wav: wavFromPcm(new Int16Array(pcm.buffer, pcm.byteOffset, pcm.length >> 1), RATE), timings: timings.length ? timings : null };
  };
}

/** "--tts" value -> { name, synth } (synth is null for "browser": the page speaks). Throws a plain Error that says what is wrong. */
export function makeTts(spec = "browser", opts = {}) {
  const s = String(spec);
  if (s === "browser") return { name: "browser", synth: null };
  if (s === "tone") return { name: "tone", synth: toneEngine() };
  if (s.startsWith("openai:")) {
    let base; try { base = new URL(s.slice(7)).href; } catch { throw new Error(`--tts openai:<base-url> wants an address, got "${s.slice(7)}"`); }
    return { name: "openai", synth: openaiEngine(base, { voice: opts.voice || "af_heart", model: opts.model || "kokoro", ...opts }) };
  }
  if (s === "elevenlabs") return { name: "elevenlabs", synth: elevenlabsEngine({ ...opts, model: opts.model || "eleven_flash_v2_5" }) };
  throw new Error(`unknown --tts "${s}": use browser, tone, openai:<base-url> or elevenlabs`);
}
