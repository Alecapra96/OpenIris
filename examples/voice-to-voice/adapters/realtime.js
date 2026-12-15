// Pure speech-to-speech: llama.cpp's OpenAI-Realtime-shaped WebSocket (`/v1/realtime`) with a model that answers in speech
// after the user's audio (LFM3-Audio). No speech recognition, no text model: the model hears the voice and speaks.
//
// The server has no turn detection (`turn_detection: null` in session.created): the PAGE ends the turn with
// input_audio_buffer.commit and response.create. Audio is appended while the user speaks, so the server prefills as it arrives.
// Wire format: JSON text frames. Audio both ways is base64 PCM16 mono; the rates are in session.created and the page's input
// rate is declared with session.update.
//
// The adapter interface (shared with brain.js):
//   connect({ url, instructions, inputRate, voice })  → Promise<{ inputRate, outputRate }>
//   append(pcm: Float32Array)       microphone audio at inputRate
//   commit()                        the user's turn is over: answer
//   cancel()                        stop the response being generated
//   played({ seconds, interrupted, text })   how much of the reply was heard
//   close()
//   on(type, fn)                    "response" { id }                      a response opened
//                                   "audio"    { id, pcm, sampleRate }     reply audio, in order
//                                   "text"     { id, delta }               reply text: no timestamps, ahead of the audio
//                                   "done"     { id, status, audioS, text }   "completed" | "cancelled" | …
//                                   "error"    { message, fatal }          "close" { code, reason }          "log" { text }
//
// Two things it does for the server, which keeps one growing context and has no way to edit it:
//   - After an interruption the next user turn opens with a text item, "(Your previous reply was cut off after: “…”. The user
//     did not hear the rest.)". The server takes user text items (conversation.item.create, input_text) into the open user turn
//     without answering them; assistant items, item deletion and truncation are not implemented there.
//   - The server refuses a conversation that no longer fits its context, and that session is lost. The adapter estimates the
//     fill (barge.js createContextGuard: the server's n_ctx from GET /props, `usage.output_tokens`, the audio it sent) and at
//     80 % opens a fresh session at the next idle moment, carrying over what she last said as a text note.
import { base64FromFloat, pcm16FromBase64, createEmitter } from "../pcm.js";
import { createContextGuard } from "../barge.js";

/** LFM3 needs to be told the mode as the last line of its instructions: without it the model repeats the question back. */
export const INTERLEAVED = "Respond with interleaved text and audio.";

/** "ws://host:port" or "http://host:port[/v1/realtime]" → the WebSocket URL of the realtime endpoint. */
export function realtimeUrl(input, path = "/v1/realtime") {
  let s = String(input || "").trim();
  if (!s) throw new Error("No server address.");
  if (!/^[a-z]+:\/\//i.test(s)) s = "ws://" + s;
  const u = new URL(s);
  if (u.protocol === "http:") u.protocol = "ws:"; else if (u.protocol === "https:") u.protocol = "wss:";
  if (u.protocol !== "ws:" && u.protocol !== "wss:") throw new Error("The address must start with ws:// or wss://.");
  if (u.pathname === "/" || u.pathname === "") u.pathname = path;
  return u.href;
}

/** The http(s) address of the server behind a realtime address: "wss://host:8900/v1/realtime" → "https://host:8900". */
export function httpBase(input) {
  const u = new URL(realtimeUrl(input));
  return `${u.protocol === "wss:" ? "https:" : "http:"}//${u.host}`;
}

const quote = (text, max = 240) => { const t = String(text || "").replace(/\s+/g, " ").replace(/\s*—$/, "").trim(); return t.length > max ? "…" + t.slice(-max) : t; };
/** The note that opens the user's turn after an interruption. `heard`: the reply text up to where she was cut. */
export function cutOffNote(heard) {
  const t = quote(heard);
  return t ? `(Your previous reply was cut off after: “${t}”. The user did not hear the rest.)` : "(Your previous reply was cut off before the user heard any of it.)";
}
/** The note that opens a fresh session: what she said last, oldest first. Null when she has said nothing. */
export function recapNote(said) {
  const last = (said || []).filter(x => x && x.text).slice(-3);
  if (!last.length) return null;
  return `(This conversation has been going on for a while. The last things you said to the user were: ${last.map(x => `“${quote(x.text, 200)}”${x.interrupted ? " (cut off there)" : ""}`).join(" ")})`;
}

/**
 * Why a page cannot open this address, in words (an https page reaching a plain http:// or ws:// address on another
 * machine), or null. Covers both a WebSocket address (ws://) and a plain fetch address (http://), so other adapters
 * (room.js's speech and text model addresses) can reuse it instead of writing the same check again.
 */
export function mixedContentProblem(url, page = globalThis.location) {
  try {
    const u = new URL(url);
    if (page?.protocol !== "https:" || /^(127\.0\.0\.1|localhost|\[::1\])$/.test(u.hostname)) return null;
    if (u.protocol === "ws:") return "This page is served over https, and browsers refuse an unencrypted ws:// connection from it to another machine. Use a wss:// address, or open the page on the machine that runs the server.";
    if (u.protocol === "http:") return "This page is served over https, and browsers refuse a plain http:// request from it to another machine. Use an https:// address, or open the page on the machine that runs the servers.";
  } catch { /* not a URL: connect() will say */ }
  return null;
}

/**
 * @param {{ WebSocket?: typeof WebSocket, connectTimeoutMs?: number, fetch?: typeof fetch, nCtx?: number, renewAt?: number }} [o]
 *   fetch: for GET /props (default: the global one); nCtx: the server's context when the caller knows it (no request is made)
 */
export function createRealtimeAdapter(o = {}) {
  const events = createEmitter(), WS = o.WebSocket || globalThis.WebSocket;
  let ws = null, session = null, inputRate = 16000, outputRate = 24000, response = null, closed = false, seq = 0;
  let asked = false, cancelAsked = false;                          // response.create sent and not yet answered; cancel() came in that gap
  // the context guard and the notes
  const guard = createContextGuard({ nCtx: o.nCtx, renewAt: o.renewAt }), said = [], queue = [];
  let conn = null, renewing = false, turnAudio = false, pendingNote = null, sessions = 0, settling = null;
  const say = text => events.emit("log", { text });
  const send = message => {
    // After a cancel, what follows waits for the server to close that response: a note or audio sent while it is still
    // generating lands in the conversation before the cut-off reply, not after it.
    if (renewing || settling) { queue.push(message); return true; }             // a fresh session is opening: sent, in order, when it is ready
    if (!ws || ws.readyState !== 1) return false;
    ws.send(JSON.stringify(message)); events.emit("wire", { dir: "out", type: message.type }); return true;
  };
  const openResponse = id => {
    response = { id: id || `r${++seq}`, audioS: 0, text: "", cancelled: cancelAsked };
    asked = false; cancelAsked = false;
    if (!response.cancelled) events.emit("response", { id: response.id });
    return response;
  };
  const settled = () => { if (!settling) return; clearTimeout(settling); settling = null; if (!renewing) for (const m of queue.splice(0)) send(m); };
  const cancelSent = () => { const ok = send({ type: "response.cancel" }); if (ok && !renewing && !settling) settling = setTimeout(settled, 2000); return ok; };
  const closeResponse = status => { asked = false; cancelAsked = false; settled(); if (!response) return; const r = response; response = null; events.emit("done", { id: r.id, status: r.cancelled ? "cancelled" : status || "completed", audioS: r.audioS, text: r.text }); };

  const onMessage = data => {
    let m; try { m = JSON.parse(data); } catch { return; }
    const type = m && m.type; if (!type) return;
    events.emit("wire", { dir: "in", type });
    if (type === "session.created" || type === "session.updated") {
      session = m.session || session;
      const out = session?.audio?.output?.format?.rate;
      if (Number.isFinite(out) && out > 0) outputRate = out;
    } else if (type === "response.created") {
      if (!response || response.cancelled) openResponse(m.response?.id);
    } else if (type === "response.output_audio.delta" || type === "response.audio.delta") {
      // A delta that arrives after response.cancel belongs to the response being cancelled: dropped (its response.done follows).
      if (!response) openResponse(m.response_id);
      if (response.cancelled || !m.delta) return;
      const pcm = pcm16FromBase64(m.delta);
      response.audioS += pcm.length / outputRate;
      events.emit("audio", { id: response.id, pcm, sampleRate: outputRate });
    } else if (type === "response.output_text.delta" || type === "response.output_audio_transcript.delta" || type === "response.text.delta") {
      if (!response) openResponse(m.response_id);
      if (response.cancelled || typeof m.delta !== "string") return;
      response.text += m.delta;
      events.emit("text", { id: response.id, delta: m.delta });
    } else if (type === "response.done") {
      if (response) {
        guard.response(m.response?.usage?.output_tokens, { audioS: response.audioS, chars: response.text.length });
        say(`context: about ${Math.round(guard.fill * 100)} % of the server's ${guard.nCtx} tokens are in use`);
      }
      closeResponse(m.response?.status);
    } else if (type === "error") {
      events.emit("error", { message: String(m.error?.message || m.message || "The server reported an error."), fatal: false, code: m.error?.code || m.error?.type });
    }
  };

  // The note waiting for the user's next turn goes in before its first audio: text and audio are one user turn to the server.
  const note = () => {
    if (!pendingNote) return;
    const text = pendingNote; pendingNote = null;
    guard.text(text);
    say(`note to the model: ${text}`);
    send({ type: "conversation.item.create", item: { type: "message", role: "user", content: [{ type: "input_text", text }] } });
  };

  const open = c => {
    const url = realtimeUrl(c.url);
    return new Promise((resolve, reject) => {
      let done = false, updated = false, sock = null;
      const raw = message => { sock.send(JSON.stringify(message)); events.emit("wire", { dir: "out", type: message.type }); };
      const fail = error => { if (done) return; done = true; clearTimeout(timer); try { sock?.close(); } catch { /* closed */ } reject(error); };
      const timer = setTimeout(() => fail(new Error("The speech server did not answer in time. Is it running, and is the address right?")), o.connectTimeoutMs ?? 10000);
      try { sock = ws = new WS(url); } catch (error) { return fail(new Error(mixedContentProblem(url) || `The address could not be opened: ${error.message}`)); }
      sessions++;
      sock.onmessage = e => {
        if (ws !== sock || typeof e.data !== "string") return;
        onMessage(e.data);
        if (done) return;
        let type = ""; try { type = JSON.parse(e.data).type; } catch { /* ignored */ }
        if (type === "session.created" && !updated) {
          updated = true;
          // What the page wants of the session: its own input rate (the server resamples), the persona as instructions, and
          // text interleaved with the speech (left out, LFM3 sometimes answers in text alone).
          const s = { audio: { input: { format: { type: "audio/pcm", rate: inputRate } }, ...(c.voice ? { output: { voice: c.voice } } : {}) }, output_modalities: ["text", "audio"] };
          if (c.instructions) s.instructions = c.instructions;
          raw({ type: "session.update", session: s });
        } else if (type === "session.updated") { done = true; clearTimeout(timer); resolve({ inputRate, outputRate }); }
        else if (type === "error") fail(new Error("The speech server refused the session settings."));
      };
      sock.onerror = () => { if (ws === sock) fail(new Error(mixedContentProblem(url) || "The connection failed. Is the speech server running at that address?")); };
      sock.onclose = e => {
        if (ws !== sock) return;                                   // a session this adapter replaced itself
        fail(new Error("The speech server closed the connection."));
        if (response) closeResponse("incomplete");
        if (!closed && !renewing) events.emit("close", { code: e.code, reason: e.reason });
      };
    });
  };

  const adapter = {
    id: "realtime",
    get inputRate() { return inputRate; }, get outputRate() { return outputRate; },
    get connected() { return !!ws && ws.readyState === 1; },
    get responding() { return !!response && !response.cancelled; },
    /** The context guard: `fill` 0..1, `used`, `nCtx`. */
    get context() { return guard; },
    /** How many sessions this adapter has opened (1 + the fresh ones). */
    get sessions() { return sessions; },
    on: events.on,

    connect(c) {
      conn = c; inputRate = c.inputRate || 16000; closed = false;
      guard.reset(); guard.text(c.instructions || "");
      if (!o.nCtx) {
        // The server's context size. Unknown (the request is blocked, an older server): the guard assumes a small one.
        const f = o.fetch || globalThis.fetch;
        Promise.resolve().then(() => f((c.httpUrl || httpBase(c.url)) + "/props", { signal: AbortSignal.timeout(4000) })).then(r => r.json()).then(j => {
          const n = j?.default_generation_settings?.n_ctx;
          if (Number.isFinite(n) && n > 0) { guard.nCtx = n; say(`the server's context is ${n} tokens: a fresh session starts when about ${Math.round((o.renewAt ?? 0.8) * 100)} % is used`); }
        }).catch(() => say(`the server's context size could not be read (GET /props): ${guard.nCtx} tokens are assumed`));
      }
      return open(c);
    },

    /** A reply stopped being heard. After an interruption the next user turn says where she was cut; when the context is nearly full and nobody is speaking, a fresh session is opened. */
    played(e) {
      if (!e) return;
      if (e.text || e.interrupted) { said.push({ text: e.text || "", interrupted: !!e.interrupted }); if (said.length > 6) said.shift(); }
      if (e.interrupted) pendingNote = cutOffNote(e.text);
      if (guard.shouldRenew && !turnAudio && !response && !asked) adapter.renew("the context is nearly full");
    },

    /** Close this session and open a fresh one with the same settings; what is sent meanwhile is kept and sent after. */
    async renew(reason = "asked") {
      if (renewing || !conn || closed) return false;
      const fill = Math.round(guard.fill * 100), old = ws;
      renewing = true; ws = null;
      if (response) closeResponse("incomplete");
      try { old?.close(1000); } catch { /* closed */ }
      guard.reset(); guard.text(conn.instructions || "");
      try { await open(conn); }
      catch (error) { renewing = false; queue.length = 0; if (!closed) events.emit("close", { code: 0, reason: `a fresh session could not be opened: ${error.message}` }); return false; }
      renewing = false;
      pendingNote = recapNote(said) || pendingNote;
      say(`a fresh session was started (${reason}: about ${fill} % used)${pendingNote ? "; her last words go with it as a note" : ""}`);
      if (turnAudio) note();
      for (const m of queue.splice(0)) send(m);
      return true;
    },

    append(pcm) {
      if (!pcm || !pcm.length) return false;
      const seconds = pcm.length / inputRate;
      if (!turnAudio) { turnAudio = true; note(); }
      if (guard.wouldOverflow(seconds) && !renewing) { turnAudio = false; adapter.renew("this turn would not fit"); turnAudio = true; }
      guard.audio(seconds);
      return send({ type: "input_audio_buffer.append", audio: base64FromFloat(pcm) });
    },
    commit() {
      if (!send({ type: "input_audio_buffer.commit" }) || !send({ type: "response.create" })) return false;
      asked = true; cancelAsked = false; turnAudio = false;
      return true;
    },
    cancel() {
      if (!response) { if (!asked || cancelAsked) return false; cancelAsked = true; return cancelSent(); }   // asked for, not yet opened: it opens cancelled
      if (response.cancelled) return false;
      response.cancelled = true;
      return cancelSent();
    },
    close() { closed = true; clearTimeout(settling); settling = null; if (response) closeResponse("incomplete"); try { ws?.close(1000); } catch { /* closed */ } ws = null; },
  };
  return adapter;
}
