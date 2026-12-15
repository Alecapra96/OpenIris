// llama.cpp's `/v1/realtime` WebSocket in its full-duplex form: a model that speaks while it listens. There are no turns. The
// first input_audio_buffer.append opens a response, every 80 ms of microphone audio gives 80 ms of reply audio (silence while
// the model listens), response.cancel ends the response and the next audio opens another. input_audio_buffer.commit and
// response.create are rejected by the server and are never sent.
//
// ONLY EVER RUN AGAINST A MOCK. The lab this was ported from had no model for this form, and neither has this port: the code
// follows llama.cpp's description of the protocol and has met only ../test/mock-servers.mjs.
//
// The wire format is realtime.js's (JSON text frames, base64 PCM16 mono, rates from session.created) and so is the interface,
// with `turnDetection: "model"`: duplex-session.js runs this adapter, and every microphone frame is sent, silence included.
import { base64FromFloat, pcm16FromBase64, createEmitter } from "../pcm.js";
import { realtimeUrl, mixedContentProblem } from "./realtime.js";

/** @param {{ WebSocket?: typeof WebSocket, connectTimeoutMs?: number }} [o] */
export function createDuplexAdapter(o = {}) {
  const events = createEmitter(), WS = o.WebSocket || globalThis.WebSocket;
  let ws = null, inputRate = 16000, outputRate = 24000, response = null, appended = 0, closed = false, seq = 0;
  // After a cancel, what follows waits (at most 2 s) for the server to close that response, so that the audio sent next
  // opens a new response and is not counted into the old one.
  let settling = null; const queue = [];
  const send = message => {
    if (settling) { queue.push(message); return true; }
    if (!ws || ws.readyState !== 1) return false;
    ws.send(JSON.stringify(message)); events.emit("wire", { dir: "out", type: message.type }); return true;
  };
  const settled = () => { if (!settling) return; clearTimeout(settling); settling = null; for (const m of queue.splice(0)) send(m); };
  const openResponse = id => { response = { id: id || `r${++seq}`, audioS: 0, text: "", cancelled: false }; events.emit("response", { id: response.id }); return response; };
  const closeResponse = status => { settled(); if (!response) return; const r = response; response = null; events.emit("done", { id: r.id, status: r.cancelled ? "cancelled" : status || "completed", audioS: r.audioS, text: r.text }); };

  const onMessage = data => {
    let m; try { m = JSON.parse(data); } catch { return; }
    const type = m && m.type; if (!type) return;
    events.emit("wire", { dir: "in", type });
    if (type === "session.created" || type === "session.updated") {
      const out = m.session?.audio?.output?.format?.rate;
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
    } else if (type === "response.done") closeResponse(m.response?.status);
    else if (type === "error") events.emit("error", { message: String(m.error?.message || m.message || "The server reported an error."), fatal: false, code: m.error?.code || m.error?.type });
  };

  const adapter = {
    id: "realtime-duplex",
    duplex: true, turnDetection: "model",
    /** One response runs for as long as nobody cancels it: silence is audio too. */
    continuous: true,
    get inputRate() { return inputRate; }, get outputRate() { return outputRate; },
    get connected() { return !!ws && ws.readyState === 1; },
    get responding() { return !!response && !response.cancelled; },
    /** Seconds of microphone audio sent since connect. */
    get appendedS() { return appended / inputRate; },
    on: events.on,
    resolveUrl: input => realtimeUrl(input),

    connect(c) {
      const url = realtimeUrl(c.url);
      inputRate = c.inputRate || 16000; closed = false;
      return new Promise((resolve, reject) => {
        let done = false, updated = false, sock = null;
        const fail = error => { if (done) return; done = true; clearTimeout(timer); try { sock?.close(); } catch { /* closed */ } reject(error); };
        const timer = setTimeout(() => fail(new Error("The speech server did not answer in time. Is it running, and is the address right?")), o.connectTimeoutMs ?? 10000);
        try { sock = ws = new WS(url); } catch (error) { return fail(new Error(mixedContentProblem(url) || `The address could not be opened: ${error.message}`)); }
        sock.onmessage = e => {
          if (ws !== sock || typeof e.data !== "string") return;
          onMessage(e.data);
          if (done) return;
          let type = ""; try { type = JSON.parse(e.data).type; } catch { /* ignored */ }
          if (type === "session.created" && !updated) {
            updated = true;
            // The page's own input rate (the server resamples), the voice and the persona. No output_modalities: that is a turn setting.
            const s = { audio: { input: { format: { type: "audio/pcm", rate: inputRate } }, ...(c.voice ? { output: { voice: c.voice } } : {}) } };
            if (c.instructions) s.instructions = c.instructions;
            sock.send(JSON.stringify({ type: "session.update", session: s })); events.emit("wire", { dir: "out", type: "session.update" });
          } else if (type === "session.updated") { done = true; clearTimeout(timer); resolve({ inputRate, outputRate }); }
          else if (type === "error") fail(new Error("The speech server refused the session settings."));
        };
        sock.onerror = () => { if (ws === sock) fail(new Error(mixedContentProblem(url) || "The connection failed. Is the speech server running at that address?")); };
        sock.onclose = e => {
          if (ws !== sock) return;
          fail(new Error("The speech server closed the connection."));
          if (response) closeResponse("incomplete");
          if (!closed) events.emit("close", { code: e.code, reason: e.reason });
        };
      });
    },
    append(pcm) {
      if (!pcm || !pcm.length) return false;
      if (!send({ type: "input_audio_buffer.append", audio: base64FromFloat(pcm) })) return false;
      appended += pcm.length;
      return true;
    },
    commit() { return false; },                                     // the model takes the turns; the server rejects a commit
    /** End the response being spoken. The microphone audio that follows opens the next one. */
    cancel() {
      if (!response || response.cancelled) return false;
      response.cancelled = true;
      const ok = send({ type: "response.cancel" });
      if (ok && !settling) settling = setTimeout(settled, 2000);
      return ok;
    },
    close() { closed = true; clearTimeout(settling); settling = null; queue.length = 0; if (response) closeResponse("incomplete"); try { ws?.close(1000); } catch { /* closed */ } ws = null; },
  };
  return adapter;
}
