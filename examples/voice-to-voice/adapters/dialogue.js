// Two full-duplex servers that share one wire shape (SERVERS.md): a JSON `start`, then raw PCM16 both ways on a WebSocket.
//
//   dialogue-haru     Haru-4B on speech.cpp, ws://127.0.0.1:8901/v1/dialogue. True full duplex: one 133 ms frame of its audio
//                     comes back for every 133 ms of microphone audio, silence included; text tokens come one frame ahead of
//                     their sound. The persona is a character card (name, persona, situation), not instructions. There is no
//                     cancel message: cancel() mutes it here until it next falls silent.
//   dialogue-sophon   Sophon-Realtime behind the bridge in ../servers/sophon_bridge.py, ws://127.0.0.1:8904/. The server's
//                     engine does the turn-taking and the barge-in: it sends reply audio only while it speaks, `stop` when the
//                     user cut in (the queue is flushed here), and events (reply_start, reply_done …). Instructions are a
//                     system prompt. cancel() mutes the reply locally.
//
// Both want the microphone continuously and in real time, silence included: it is their clock. The interface is the one in
// realtime.js, with `turnDetection: "model"` (duplex-session.js runs these) and one more event: "flush" { reason }: the
// SERVER decided the avatar was interrupted, stop playing now.
//
// The lab this was ported from ran both against the real servers. This port has only been run against the mock
// (../test/mock-servers.mjs).
import { createResampler } from "../resample.js";
import { createEmitter, rmsOf as rms } from "../pcm.js";

const toPcm16 = pcm => { const out = new Int16Array(pcm.length); for (let i = 0; i < pcm.length; i++) out[i] = Math.round(Math.max(-1, Math.min(1, pcm[i])) * 32767); return out; };
const fromPcm16 = buffer => { const a = new Int16Array(buffer, 0, buffer.byteLength >> 1), out = new Float32Array(a.length); for (let i = 0; i < a.length; i++) out[i] = a[i] / 32768; return out; };

/** "host:port" / "http://…" → the WebSocket URL; `path` is used when the address has none (a local address that is not the
 * relay of SERVERS.md on port 8911, which takes any path). */
export function dialogueUrl(input, path = "/") {
  let s = String(input || "").trim();
  if (!s) throw new Error("No server address.");
  if (!/^[a-z]+:\/\//i.test(s)) s = "ws://" + s;
  const u = new URL(s);
  if (u.protocol === "http:") u.protocol = "ws:"; else if (u.protocol === "https:") u.protocol = "wss:";
  if (u.protocol !== "ws:" && u.protocol !== "wss:") throw new Error("The address must start with ws:// or wss://.");
  if ((u.pathname === "/" || u.pathname === "") && path !== "/" && /^(127\.0\.0\.1|localhost|\[::1\])$/.test(u.hostname) && u.port !== "8911") u.pathname = path;
  return u.href;
}

/**
 * A character card for Haru from a persona prompt ("You are Iris, a fictional character: …"): its first paragraph, turned from
 * "you" to "they" (which keeps every verb right, whoever the character is). The card is a prior for the model, not an instruction.
 */
export function characterCard(name, instructions) {
  const who = name || "Iris", first = String(instructions || "").split(/\n{2,}/)[0].replace(/\s+/g, " ").trim();
  const persona = first.replace(/^You are [^,:.]+[,:]?\s*(a fictional character:?\s*)?/i, "").replace(/\byour\b/gi, "their").replace(/\byou\b/gi, "they")
    .replace(/([.!?]\s+)([a-z])/g, (_, a, b) => a + b.toUpperCase()).slice(0, 300) || "A friendly, knowledgeable assistant who answers questions clearly and briefly.";
  return { name: who, persona: persona.charAt(0).toUpperCase() + persona.slice(1), situation: `A person asks ${who} questions and ${who} answers them briefly.` };
}

/** @param {{ flavour: "haru"|"sophon", WebSocket?: typeof WebSocket, connectTimeoutMs?: number }} o
 *  connect({ url, instructions, inputRate, name, voice }): `name` is the character's name (Haru's card). */
export function createDialogueAdapter(o) {
  const haru = o.flavour === "haru", events = createEmitter(), WS = o.WebSocket || globalThis.WebSocket;
  let ws = null, inputRate = 16000, wireRate = 16000, outputRate = 24000, resampler = null, response = null, seq = 0, closed = false, started = false, sentSamples = 0;
  let muted = false, quietS = 0;                                   // after cancel(): the audio is dropped until the model pauses (haru) or the reply ends (sophon)
  const note = (dir, type) => events.emit("wire", { dir, type });
  const open = () => { response = { id: `d${++seq}`, audioS: 0, text: "" }; events.emit("response", { id: response.id }); return response; };
  const close = status => { if (!response) return; const r = response; response = null; events.emit("done", { id: r.id, status, audioS: r.audioS, text: r.text }); };

  const onBinary = buffer => {
    const pcm = fromPcm16(buffer);
    if (muted) {
      if (!haru) return;                                           // sophon: until reply_done
      quietS = rms(pcm) < 0.004 ? quietS + pcm.length / outputRate : 0;
      if (quietS < 0.4) return;
      muted = false; quietS = 0; open();                           // a pause: play the stream again
    }
    if (!response) open();
    response.audioS += pcm.length / outputRate;
    events.emit("audio", { id: response.id, pcm, sampleRate: outputRate });
  };
  const onJson = m => {
    const type = m.type; note("in", type === "event" ? `event:${m.event?.ev}` : type);
    if (type === "text") { if (muted || typeof m.text !== "string") return; if (!response) open();
      // The bridge sends whole clauses with no space between them; Haru sends tokens that carry their own.
      const delta = !haru && response.text && !/\s$/.test(response.text) && !/^\s/.test(m.text) ? " " + m.text : m.text;
      response.text += delta; events.emit("text", { id: response.id, delta }); }
    else if (type === "stop") { muted = false; events.emit("flush", { reason: "server" }); close("cancelled"); }
    else if (type === "event") {
      const ev = m.event || {};
      if (ev.ev === "reply_start") { muted = false; if (response) close("completed"); open(); }
      else if (ev.ev === "reply_done") { muted = false; close(ev.cancelled ? "cancelled" : "completed"); }
      else if (ev.ev === "error") events.emit("error", { message: String(ev.message || ev.error || "The engine reported an error."), fatal: false });
      events.emit("engine", ev);
    } else if (type === "error") events.emit("error", { message: String(m.error?.message || m.message || "The server reported an error."), fatal: !started, code: m.error?.code });
    else if (type === "end") close("completed");
  };

  const adapter = {
    id: haru ? "dialogue-haru" : "dialogue-sophon",
    duplex: true, turnDetection: "model",
    /** Haru's stream never pauses (silence is audio too); Sophon sends audio only during a reply. */
    continuous: haru,
    get inputRate() { return inputRate; }, get outputRate() { return outputRate; },
    get connected() { return !!ws && ws.readyState === 1 && started; },
    get responding() { return !!response && !muted; },
    get appendedS() { return sentSamples / wireRate; },
    on: events.on,
    resolveUrl: input => dialogueUrl(input, haru ? "/v1/dialogue" : "/"),

    connect(c) {
      const url = adapter.resolveUrl(c.url);
      inputRate = c.inputRate || 16000; closed = false; started = false; muted = false;
      wireRate = haru ? 24000 : inputRate;                         // Haru was run at 24 kHz in the lab; the bridge's native rate is 16 kHz
      resampler = wireRate === inputRate ? null : createResampler(inputRate, wireRate);
      const card = haru ? characterCard(c.name, c.instructions) : null;
      const start = haru ? { type: "start", sample_rate: wireRate, language: "en", ...card, ...(c.voice ? { voice: c.voice } : {}) }
        : { type: "start", sample_rate: wireRate, lang: "en", ...(c.instructions ? { instructions: c.instructions } : {}) };
      return new Promise((resolve, reject) => {
        let settled = false;
        const fail = error => { if (settled) return; settled = true; clearTimeout(timer); try { ws?.close(); } catch { /* closed */ } reject(error); };
        const timer = setTimeout(() => fail(new Error("The server did not answer in time. Is it running, and is the address right?")), o.connectTimeoutMs ?? 20000);
        try { ws = new WS(url); } catch (error) { return fail(new Error(`The address could not be opened: ${error.message}`)); }
        ws.binaryType = "arraybuffer";
        ws.onopen = () => { ws.send(JSON.stringify(start)); note("out", "start"); };
        ws.onmessage = e => {
          if (typeof e.data !== "string") { if (started) onBinary(e.data); return; }
          let m; try { m = JSON.parse(e.data); } catch { return; }
          if (!settled && m.type === "started") {
            if (Number.isFinite(m.sample_rate) && m.sample_rate > 0) outputRate = m.sample_rate;
            started = true; settled = true; clearTimeout(timer); note("in", "started");
            if (haru) open();
            resolve({ inputRate, outputRate, session: m, start });
            return;
          }
          if (!settled && m.type === "error") { const msg = String(m.error?.message || "The server refused the conversation."); return fail(new Error(/conversation_in_progress/.test(msg) ? "The server is already in a conversation (it serves one at a time). Close the other page or restart the server." : msg)); }
          onJson(m);
        };
        ws.onerror = () => fail(new Error("The connection failed. Is the server running at that address? (Haru answers only to 127.0.0.1 / localhost: from another machine use the relay, see SERVERS.md.)"));
        ws.onclose = e => { fail(new Error("The server closed the connection.")); close("incomplete"); if (!closed) events.emit("close", { code: e.code, reason: e.reason, clean: e.wasClean }); };
      });
    },
    append(pcm) {
      if (!ws || ws.readyState !== 1 || !started || !pcm || !pcm.length) return false;
      const wire = resampler ? resampler.push(pcm) : pcm;
      if (!wire.length) return true;
      const ints = toPcm16(wire); ws.send(ints.buffer); sentSamples += ints.length;
      return true;
    },
    commit() { return false; },                                    // the model takes the turns
    /** Neither server can be told to stop: the reply is muted here (Haru: until the model pauses; Sophon: until this reply is over). */
    cancel() { if (!response || muted) return false; muted = true; quietS = 0; close("cancelled"); return true; },
    close() { closed = true; try { if (ws && ws.readyState === 1) { ws.send(JSON.stringify({ type: "hang_up" })); note("out", "hang_up"); } } catch { /* closed */ } close("incomplete"); const w = ws; ws = null; started = false; setTimeout(() => { try { w?.close(1000); } catch { /* closed */ } }, 150); },
  };
  return adapter;
}
export const createDialogueHaru = o => createDialogueAdapter({ ...o, flavour: "haru" });
export const createDialogueSophon = o => createDialogueAdapter({ ...o, flavour: "sophon" });
