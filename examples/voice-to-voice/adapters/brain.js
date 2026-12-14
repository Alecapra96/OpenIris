// "Small ears and voice, big brain": a text model writes every answer, and LFM3-Audio hears and speaks.
//
//   microphone frames (16 kHz) ─► WAV ─► speech server  POST /v1/chat/completions  "Perform ASR in English."     ─► what she heard
//   what she heard + the persona + the history ─► text model  POST /v1/chat/completions, streamed                 ─► text
//   text, sentence by sentence ─► speech server  POST /v1/audio/speech  { response_format: "pcm", stream: true }  ─► 24 kHz PCM
//
// It has the interface of adapters/realtime.js, so the session, the player, the captions and the mouth are the same: each
// sentence's text is a run of "text" events just before its "audio" events. On top of that it has the session's optional hooks:
//
//   prepare()     the detector's early pause. Recognition, the text model and the first sentence's voice start now, while the
//                 page still waits to see whether the user has finished. Nothing is emitted before commit().
//   unprepare()   the user spoke again: that work is thrown away (its requests are aborted) and redone with the whole turn.
//   discard()     a burst that was not speech: its audio is forgotten.
//   played(e)     how much of the reply was heard. The text history holds ONLY what was heard: the sentences whose audio was
//                 played to the end and, after an interruption, the words of the cut sentence up to the cut, ending in "—".
//
// A holding line ("One moment.") is synthesised at connect and kept as PCM. One is spoken only when no sentence is on its way
// to the voice HOLD_MS after commit(); at most one a turn, never in two turns running, never in the history.
//
// Expression tags in the text model's words ("[smile] Hello.") are taken out before the voice gets the sentence and become
// "cue" events { name, offsetS } just before the sentence's text; the session performs each when its place is heard.
//
// The speech server has ONE slot: recognition and synthesis queue behind each other, so sentence N+1 is asked for the moment
// sentence N's stream ends, and never earlier.
import { createSplitter } from "../splitter.js";
import { parseTags, TAGS } from "../../../viewer/openavatar-behaviour.js";
import { encodeWav, bytesToBase64, createPcmReader, concat, createEmitter } from "../pcm.js";

export const BRAIN = Object.freeze({ maxTokens: 300, temperature: 0.6, holdMs: 1500, historyTurns: 40, historyWords: 6000, carryS: 30, charsPerS: 15, outputRate: 24000 });
export const FILLERS = Object.freeze(["Let me think.", "One moment.", "Hmm, let me see.", "Just a second."]);
export const ASR_PROMPT = "Perform ASR in English.";
/** At most this many expression tags are performed in one reply. */
export const MAX_CUES = 3;

/** Added to the persona: the text model writes for a voice, and reads what a recogniser heard. */
export const SPOKEN_RULES = "Everything you write is spoken aloud by a voice, so write the way people talk: short sentences, no markdown, no lists, no emoji, and numbers, times and symbols as words. " +
  "The user's words reach you through speech recognition and may contain small errors: go by what they most likely said. " +
  "A reply of yours in the history that ends with \"—\" was cut short by the user, who did not hear the rest.";

/** When to use each expression tag (the behaviour module's vocabulary). */
const GLOSS = { smile: "friendly", warm: "fond", grin: "delighted", laugh: "amused", wink: "teasing", nod: "agreeing", shake: "disagreeing", curious: "interested", brow: "sceptical",
  thinks: "working it out", hmm: "unsure", glance: "recalling", wide: "amazed", surprise: "startled", concern: "worried for them", sad: "sorry", frown: "displeased" };
/** Added to the persona: the expression tags. */
export const FACE_RULES = "You have a face. A reply may carry one expression tag, at most one, where a person's face would move, placed immediately before the words it goes with. " +
  "Tags are never read aloud. Use only these and never invent others: " + Object.keys(GLOSS).filter(t => TAGS.includes(t)).map(t => `[${t}] ${GLOSS[t]}`).join(", ") + ".";

const isAbort = e => !!e && (e.name === "AbortError" || e.code === 20);
const aborted = () => Object.assign(new Error("aborted"), { name: "AbortError" });
const words = text => String(text || "").split(/\s+/).filter(Boolean);
const trimUrl = url => String(url || "").trim().replace(/\/+$/, "");

/** The text model's API root: "http://host/brain" → "http://host/brain/v1" (an address that already ends in /v1 is kept). */
export function brainApi(url) {
  const u = new URL(String(url || "").trim());
  if (u.protocol !== "http:" && u.protocol !== "https:") throw new Error("The text model's address must start with http:// or https://.");
  const path = u.pathname.replace(/\/+$/, "").replace(/\/chat\/completions$/, "");
  return u.origin + (/\/v\d+$/.test(path) ? path : path + "/v1");
}

/** The text model's sentences as they stream: each one alone (the voice is asked for one sentence at a time), short ones with the next. */
export const createSentences = () => createSplitter({ first: 1, sentences: 1, maxChars: 240, minChars: 12 });

/** What a voice should not be given: markdown marks, anything in [brackets] (a tag, or a stage direction the model made up), *stage directions*. */
export function tidySpoken(text) {
  return String(text || "").replace(/\[[^\]\n]{0,60}\]/g, " ").replace(/\*\*|__/g, "").replace(/\*(?!\s)[^*\n]{1,60}(?<!\s)\*/g, " ")
    .replace(/[*_#`~]+/g, "").replace(/^\s*[-•]\s+/gm, "").replace(/\s+/g, " ").replace(/ +(?=[.,!?;:])/g, "").trim();
}
/**
 * A model does not always keep to the tag list: "[lift brows]", "[big smile]", "[nods]". Each bracket that is not a tag as it
 * stands becomes the tag one of its words begins with ("brows" → [brow]), or goes. The result is for parseTags.
 */
export function canonTags(text, tags = TAGS) {
  return String(text || "").replace(/\[([^\]\n]{1,60})\]/g, (whole, inner) => {
    const said = inner.trim().toLowerCase();
    if (tags.includes(said)) return `[${said}]`;
    const byLength = [...tags].sort((a, b) => b.length - a.length);
    for (const word of said.split(/[^a-z]+/).filter(Boolean)) { const tag = byLength.find(t => word.startsWith(t) && word.length <= t.length + 3); if (tag) return `[${tag}]`; }
    return " ";
  });
}

/**
 * What the user heard of a reply. `segments` are what was given to the player, in order: { kind: "filler"|"sentence", text,
 * seconds (of audio emitted), complete (its audio ended) }; `seconds` is how much of that audio was heard.
 * @returns {{ text: string, sentences: number }}   text: for the history ("" when nothing of the answer was heard)
 */
export function heardOf(segments, seconds, interrupted) {
  const said = []; let at = 0, whole = 0;
  for (const g of segments) {
    const start = at; at += g.seconds;
    if (g.kind !== "sentence" || !(g.seconds > 0)) continue;       // a holding line is not part of the answer; a sentence with no audio was never said
    if (!interrupted || (g.complete && at <= seconds + 0.05)) { said.push(g.text); whole++; continue; }
    const heardS = seconds - start;
    if (heardS > 0.15) {
      // the cut sentence: its words in proportion to its audio (when its audio had not all arrived, to a speaking rate)
      const total = g.complete ? g.seconds : Math.max(g.seconds, g.text.length / BRAIN.charsPerS), w = words(g.text);
      const n = Math.min(w.length, Math.floor(w.length * heardS / Math.max(0.01, total)));
      if (n > 0) said.push(w.slice(0, n).join(" "));
    }
    break;
  }
  const text = said.join(" ");
  return { text: interrupted && text ? text.replace(/[\s,;:—-]+$/, "") + " —" : text, sentences: whole };
}

/** The history the text model is sent: at most `turns` exchanges and about `words` words, the oldest dropped, starting with a user message. */
export function capHistory(history, o = {}) {
  const turns = o.turns ?? BRAIN.historyTurns, max = o.words ?? BRAIN.historyWords;
  let list = history.slice(-turns * 2), n = list.reduce((a, m) => a + words(m.content).length, 0);
  while (list.length && (n > max || list[0].role !== "user")) { n -= words(list[0].content).length; list = list.slice(1); }
  return list;
}

/** The exchange a finished turn leaves in the history (changes `history`). An unanswered user turn waits for the next one. */
export function recordTurn(history, user, heard) {
  if (!user && !heard) return;
  const last = history[history.length - 1];
  if (user) { if (last && last.role === "user") last.content += " " + user; else history.push({ role: "user", content: user }); }
  if (!heard) return;
  const tail = history[history.length - 1];
  if (tail && tail.role === "assistant") tail.content += "\n" + heard; else history.push({ role: "assistant", content: heard });
}

/**
 * An OpenAI-style streamed chat completion as an async iterator of text deltas. Reasoning deltas are never reply text.
 * `chat_template_kwargs: { enable_thinking: false }` is llama.cpp's way to switch a model's reasoning off; a server that
 * refuses the field (400) is asked again without it.
 */
export async function* streamChat(f, api, o) {
  const body = { messages: o.messages, stream: true, max_tokens: o.maxTokens, temperature: o.temperature, ...(o.model ? { model: o.model } : {}) };
  const headers = { "Content-Type": "application/json", ...(o.key ? { Authorization: `Bearer ${o.key}` } : {}) };
  const ask = extras => f(api + "/chat/completions", { method: "POST", headers, body: JSON.stringify(extras ? { ...body, chat_template_kwargs: { enable_thinking: false } } : body), signal: o.signal });
  let r = await ask(!o.thinking);
  if (r.status === 400 && !o.thinking) r = await ask(false);
  if (!r.ok) throw new Error(`The text model refused the request (${r.status}).`);
  const reader = r.body.getReader(), decoder = new TextDecoder();
  let buffer = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return;
    buffer += decoder.decode(value, { stream: true });
    let nl;
    while ((nl = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, nl).trim(); buffer = buffer.slice(nl + 1);
      if (!line.startsWith("data:")) continue;
      const data = line.slice(5).trim();
      if (data === "[DONE]") return;
      let j; try { j = JSON.parse(data); } catch { continue; }
      const delta = j?.choices?.[0]?.delta?.content;
      if (typeof delta === "string" && delta) yield delta;
    }
  }
}

/**
 * @param {Object} [o]
 * @param {typeof fetch} [o.fetch]
 * @param {string[]} [o.fillers]  the holding lines ([]: none)
 * @param {number} [o.holdMs]
 * @param {boolean} [o.tags]      false: the text model is not taught the expression tags (default: taught)
 */
export function createBrainAdapter(o = {}) {
  const events = createEmitter(), f = (...a) => (o.fetch || globalThis.fetch)(...a), ms = () => performance.now();
  const holdMs = o.holdMs ?? BRAIN.holdMs, lines = o.fillers ?? FILLERS, useTags = o.tags !== false;
  const history = [], fillers = [];
  let speech = "", api = "", chat = {}, system = "", voice = "female", inputRate = 16000, connected = false, seq = 0;
  let collecting = null, answering = null, carry = { frames: [], text: "" }, lastFiller = -1, fillerLastTurn = false, lastTimings = null;
  const say = text => events.emit("log", { text });
  const fail = (message, fatal = false) => events.emit("error", { message, fatal });

  // ---- the speech server
  async function transcribe(pcm, signal) {
    const body = { messages: [{ role: "system", content: ASR_PROMPT }, { role: "user", content: [{ type: "input_audio", input_audio: { data: bytesToBase64(encodeWav(pcm, inputRate)), format: "wav" } }] }], temperature: 0, max_tokens: 256, stream: false };
    const r = await f(speech + "/v1/chat/completions", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal });
    if (!r.ok) throw new Error(`The speech server refused the recognition request (${r.status}).`);
    const j = await r.json();
    return String(j?.choices?.[0]?.message?.content || "").replace(/\s+/g, " ").trim();
  }
  /** One sentence as a PCM stream. onChunk(floats, rate) for each piece; resolves with the seconds made. */
  async function synthesise(text, signal, onChunk) {
    const r = await f(speech + "/v1/audio/speech", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ input: text, voice, response_format: "pcm", stream: true }), signal });
    if (!r.ok) throw new Error(`The speech server refused the voice request (${r.status}).`);
    const rate = Number(/rate=(\d+)/.exec(r.headers.get("content-type") || "")?.[1]) || BRAIN.outputRate, reader = createPcmReader(), body = r.body.getReader();
    let seconds = 0;
    for (;;) {
      const { done, value } = await body.read();
      if (done) break;
      if (signal?.aborted) { try { await body.cancel(); } catch { /* gone */ } throw aborted(); }
      const pcm = reader.push(value);
      if (!pcm.length) continue;
      seconds += pcm.length / rate;
      onChunk(pcm, rate);
    }
    return seconds;
  }

  // ---- a turn
  const newTurn = () => {
    const turn = { id: `b${++seq}`, frames: [], ac: null, committed: false, cancelled: false, finished: false, pending: [], segments: [], userText: "", fullText: "", audioS: 0,
      audioStarted: false, filler: false, holdTimer: null, started: false, t: { asrMs: null, brainMs: null, ttsMs: null, speculativeMs: null, filler: false }, commitAt: null, startedAt: null, release: null, gate: null };
    turn.gate = new Promise(resolve => { turn.release = resolve; });
    return turn;
  };
  /** Emit now when the turn has been committed, else when it is. Nothing of a cancelled turn is emitted. */
  const out = (turn, fn) => { if (turn.cancelled) return; if (turn.committed) fn(); else turn.pending.push(fn); };
  const audioOut = (turn, segment, pcm, rate, boundary) => out(turn, () => {
    if (!turn.audioStarted) {
      turn.audioStarted = true; clearTimeout(turn.holdTimer);
      const t = turn.t; t.commitToAudioMs = Math.round(ms() - turn.commitAt);
      say(`recognition ${t.asrMs} ms, text model's first sentence ${t.brainMs} ms, voice's first audio ${t.ttsMs} ms; begun ${t.speculativeMs} ms before the turn was called over; her answer's first audio ${t.commitToAudioMs} ms after it${t.filler ? " (a holding line came first)" : ""}`);
    }
    segment.seconds += pcm.length / rate; turn.audioS += pcm.length / rate;
    events.emit("audio", { id: turn.id, pcm, sampleRate: rate, boundary });
  });
  /** A sentence's text, word by word: the captions pace what they are given, and after a cut show about what was said. */
  const textOut = (turn, text) => { for (const w of text.match(/\S+\s*/g) || []) events.emit("text", { id: turn.id, delta: w }); events.emit("text", { id: turn.id, delta: " " }); };
  const playFiller = turn => {
    if (turn.cancelled || turn.finished || turn.audioStarted || turn.filler || fillerLastTurn || !fillers.length) return;
    let i = Math.floor(Math.random() * fillers.length); if (i === lastFiller) i = (i + 1) % fillers.length;
    const line = fillers[i], segment = { kind: "filler", text: line.text, seconds: 0, complete: true };
    lastFiller = i; turn.filler = turn.t.filler = true;
    turn.segments.push(segment);
    textOut(turn, line.text);
    segment.seconds = line.pcm.length / line.rate; turn.audioS += segment.seconds;
    events.emit("audio", { id: turn.id, pcm: line.pcm, sampleRate: line.rate, boundary: true });
    say(`holding line: “${line.text}”`);
  };

  /** Recognise, think and speak one turn. Runs from prepare() or commit(); everything it emits waits for commit(). */
  async function run(turn) {
    const signal = turn.ac.signal;
    turn.started = true; turn.startedAt = ms();
    try {
      const t0 = ms(), heard = await transcribe(concat([...carry.frames, ...turn.frames]), signal);
      turn.t.asrMs = Math.round(ms() - t0);
      turn.userText = [carry.text, heard].filter(Boolean).join(" ");
      out(turn, () => { if (turn.userText) events.emit("heard", { id: turn.id, text: turn.userText }); });
      if (heard) {
        // sentences wait in a queue for the voice, which takes them one at a time
        const queue = []; let wake = null, ended = false;
        // "[smile] Nice." → the sentence without the tag, and the tag with where in the sentence it stood. A tag with no
        // words after it yet waits for the next sentence.
        let waiting = [], cues = 0;
        const speak = s => {
          if (turn.t.brainMs === null) turn.t.brainMs = Math.round(ms() - t1);
          const parsed = parseTags(canonTags(s)), text = tidySpoken(parsed.text);
          const tags = [...waiting, ...parsed.tags.map(t => ({ name: t.name, offsetS: Math.min(t.index, text.length) / BRAIN.charsPerS }))];
          if (!text) { waiting = tags; return; }
          waiting = [];
          queue.push({ text, tags: tags.slice(0, Math.max(0, MAX_CUES - cues)) }); cues += tags.length; wake?.();
        };
        const voiceLoop = (async () => {
          for (;;) {
            if (!queue.length) { if (ended) return; await new Promise(resolve => { wake = resolve; }); wake = null; continue; }
            const { text, tags } = queue.shift(), segment = { kind: "sentence", text, seconds: 0, complete: false };
            let first = true;
            turn.fullText += (turn.fullText ? " " : "") + text;
            out(turn, () => { turn.segments.push(segment); for (const tag of tags) events.emit("cue", { id: turn.id, name: tag.name, offsetS: tag.offsetS }); textOut(turn, text); });
            const t2 = ms();
            await synthesise(text, signal, (chunk, rate) => { if (turn.t.ttsMs === null) turn.t.ttsMs = Math.round(ms() - t2); audioOut(turn, segment, chunk, rate, first); first = false; });
            out(turn, () => { segment.complete = true; });
          }
        })();
        voiceLoop.catch(() => {});
        const t1 = ms(), sentences = createSentences();
        const messages = [{ role: "system", content: system }, ...capHistory(history).map(m => ({ ...m })), { role: "user", content: turn.userText }];
        try {
          for await (const delta of streamChat(f, api, { ...chat, messages, signal, maxTokens: BRAIN.maxTokens, temperature: BRAIN.temperature })) for (const s of sentences.push(delta)) speak(s);
          for (const s of sentences.flush()) speak(s);
        } finally { ended = true; wake?.(); }
        await voiceLoop;
      }
      await turn.gate;
      if (!turn.cancelled) finish(turn, "completed");
    } catch (error) {
      if (isAbort(error) || signal.aborted || turn.cancelled) return;
      console.error("[voice-to-voice] the turn failed", error);
      await turn.gate;
      if (turn.cancelled) return;
      fail(String(error?.message || error));
      finish(turn, "failed");
    }
  }
  const finish = (turn, status) => {
    if (turn.finished) return;
    turn.finished = true; clearTimeout(turn.holdTimer);
    events.emit("done", { id: turn.id, status, audioS: turn.audioS, text: turn.fullText });
  };
  const start = turn => { turn.ac = new AbortController(); run(turn); };
  const abort = turn => { try { turn.ac?.abort(); } catch { /* gone */ } };

  // The holding lines, one after the other (one slot), without making the user wait for them.
  const makeFillers = async () => {
    for (const text of lines) {
      if (!connected) return;
      try { const chunks = []; let rate = BRAIN.outputRate; await synthesise(text, undefined, (pcm, r) => { chunks.push(pcm); rate = r; }); if (chunks.length) fillers.push({ text, pcm: concat(chunks), rate }); } catch { /* no holding line then */ }
    }
    if (lines.length) say(`${fillers.length} holding lines are ready`);
  };

  /** A turn is over for good: what was heard of it goes into the history. */
  const settle = (turn, seconds, interrupted) => {
    const heard = heardOf(turn.segments, seconds, interrupted);
    if (heard.text) { recordTurn(history, turn.userText, heard.text); carry = { frames: [], text: "" }; }
    else if (turn.userText) carry = { frames: [], text: turn.userText };          // heard by her, not answered: it leads the next turn
    else { const frames = [...carry.frames, ...turn.frames], max = Math.ceil(BRAIN.carryS * inputRate / (frames[0]?.length || 512)); carry = { frames: frames.slice(-max), text: carry.text }; }   // not even recognised: its audio does
    fillerLastTurn = turn.filler;
    return heard;
  };

  const adapter = {
    id: "brain",
    get inputRate() { return inputRate; }, get outputRate() { return BRAIN.outputRate; },
    get connected() { return connected; },
    get responding() { return !!answering && !answering.finished && !answering.cancelled; },
    /** The text history (what the text model is sent): only what was heard. */
    get history() { return history.map(m => ({ ...m })); },
    get system() { return system; },
    /** Timings of the turn last answered (ms): recognition, the text model's first sentence, the voice's first audio, and how long before commit() the work began. */
    timings() { return lastTimings; },
    on: events.on,

    /**
     * @param {{ url: string, brainUrl: string, brainKey?: string, brainModel?: string, brainThinking?: boolean, instructions?: string, inputRate?: number, voice?: string }} c
     *   url: the speech server's http address; brainKey is held in this closure only: never stored, never logged
     */
    async connect(c) {
      speech = trimUrl(c.url); api = brainApi(c.brainUrl); inputRate = c.inputRate || 16000; voice = c.voice || "female";
      chat = { key: c.brainKey || "", model: c.brainModel || "", thinking: !!c.brainThinking };
      system = [String(c.instructions || "").trim(), SPOKEN_RULES, useTags ? FACE_RULES : ""].filter(Boolean).join("\n\n");
      // both servers must answer before the microphone opens
      const probe = async (url, what, headers) => {
        let r; try { r = await f(url, { headers, signal: AbortSignal.timeout(6000) }); } catch { throw new Error(`${what} did not answer at ${url}. Is it running, and was the page's server started with --proxy?`); }
        if (!r.ok) throw new Error(`${what} answered ${r.status} at ${url}.`);
      };
      await probe(speech + "/props", "The speech server");
      await probe(api + "/models", "The text model", chat.key ? { Authorization: `Bearer ${chat.key}` } : undefined);
      connected = true;
      // Warm the text model's prompt cache (the persona) so the first real turn is not the slow one. One token, thrown away.
      (async () => { try { for await (const _ of streamChat(f, api, { ...chat, messages: [{ role: "system", content: system }, { role: "user", content: "Hello." }], maxTokens: 1, temperature: 0 })) { /* discarded */ } } catch { /* the first turn pays instead */ } })();
      makeFillers();
      return { inputRate, outputRate: BRAIN.outputRate };
    },

    append(pcm) {
      if (!connected || !pcm || !pcm.length) return false;
      if (!collecting) collecting = newTurn();
      collecting.frames.push(Float32Array.from(pcm));
      return true;
    },
    /** The turn is probably over: start on it. */
    prepare() { const turn = collecting; if (!turn || turn.started || !turn.frames.length) return false; start(turn); return true; },
    /** It was not over: what was started is void, the audio is kept. */
    unprepare() {
      const turn = collecting; if (!turn || !turn.started) return false;
      turn.cancelled = true; abort(turn);
      collecting = newTurn(); collecting.frames = turn.frames;
      return true;
    },
    /** A burst that was not speech: forget it. */
    discard() { const turn = collecting; collecting = null; if (turn) { turn.cancelled = true; abort(turn); } },
    commit() {
      const turn = collecting;
      if (!connected || !turn || !turn.frames.length) return false;
      if (answering) { answering.cancelled = true; abort(answering); settle(answering, Infinity, false); }   // (the session tells played() first: a safeguard)
      collecting = null; answering = turn;
      turn.commitAt = ms(); turn.t.speculativeMs = turn.started ? Math.round(turn.commitAt - turn.startedAt) : 0;
      events.emit("response", { id: turn.id });
      if (!turn.started) start(turn);
      turn.committed = true; turn.release();
      for (const fn of turn.pending.splice(0)) fn();
      turn.holdTimer = setTimeout(() => { if (turn.t.brainMs === null) playFiller(turn); }, holdMs);   // a first sentence already on its way to the voice needs no holding line
      lastTimings = turn.t;                                           // (filled in as the turn goes on)
      return true;
    },
    cancel() {
      const turn = answering;
      if (!turn || turn.cancelled) return false;
      turn.cancelled = true; clearTimeout(turn.holdTimer); abort(turn);
      if (!turn.finished) { turn.finished = true; Promise.resolve().then(() => events.emit("done", { id: turn.id, status: "cancelled", audioS: turn.audioS, text: turn.fullText })); }
      return true;
    },
    /** The session's hook: the reply stopped being heard after `seconds` of its audio. */
    played(e) {
      const turn = answering;
      if (!turn || !e) return;
      if (!turn.finished && !turn.cancelled && !e.interrupted) return;   // (a reply still being made cannot have ended)
      if (e.interrupted && !turn.cancelled) adapter.cancel();
      answering = null;
      const heard = settle(turn, e.seconds ?? 0, !!e.interrupted);
      if (e.interrupted) say(turn.userText || heard.text ? `cut off: the history keeps “${heard.text || "(nothing of her answer)"}”` : "cut off before she had heard the turn: its audio leads the next one");
    },
    close() {
      connected = false;
      for (const turn of [collecting, answering]) if (turn) { turn.cancelled = true; clearTimeout(turn.holdTimer); abort(turn); }
      collecting = answering = null;
    },
  };
  return adapter;
}
