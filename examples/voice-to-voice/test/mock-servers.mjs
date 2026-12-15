#!/usr/bin/env node
// A stand-in for both model servers, for the test and for trying the page with no model and no GPU. Node only, no dependencies.
// It answers in the real servers' message shapes, with a fixed transcript, a fixed answer and a tone instead of a voice:
//
//   GET  /props, /v1/models                         what the page asks before it opens the microphone
//   POST /v1/chat/completions                       with an input_audio part: speech recognition (the fixed transcript);
//                                                   otherwise the text model: the fixed answer, streamed (SSE)
//   POST /v1/audio/speech                           24 kHz PCM16 of a tone as long as the sentence would take, streamed
//   WS   /v1/realtime                               the speech-to-speech conversation: session.created/updated, and after
//                                                   input_audio_buffer.commit + response.create a reply of text and audio deltas
//
// and the three servers that take the turns themselves (SERVERS.md). Each stays silent until the microphone audio has had
// sound and then 0.6 s of quiet, and then gives the fixed answer once, at the pace of speech:
//
//   WS   /duplex/v1/realtime                        llama.cpp's realtime socket in its full-duplex form: the first append opens
//                                                   a response, 80 ms out for every 80 ms in, commit / response.create are errors
//   WS   /v1/dialogue                               speech.cpp's dialogue socket (Haru): JSON `start`, then raw PCM16 both ways,
//                                                   one 133 ms frame out per frame in, each word one frame ahead of its sound
//   WS   /sophon                                    the Sophon-Realtime bridge: the same shape, audio only during a reply,
//                                                   engine events, and `stop` when the user speaks 0.3 s into a reply
//
//   node examples/voice-to-voice/test/mock-servers.mjs [--port 8900]
//   node scripts/serve.mjs --base / --proxy /lfm3=http://127.0.0.1:8900 --proxy /brain=http://127.0.0.1:8900
import fs from "node:fs";
import http from "node:http";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const RATE = 24000;
export const TRANSCRIPT = "What is the capital of France?";
export const ANSWER = "[smile] The capital of France is Paris. It is famous for the Eiffel Tower, for the Louvre and its paintings, for its cafes and for its long history, and people travel there from every part of the world.";

/** A tone that rises and falls like syllables (four a second), so that a mouth driven by loudness opens and shuts. */
export function tone(seconds) {
  const n = Math.round(seconds * RATE), pcm = new Int16Array(n);
  for (let i = 0; i < n; i++) {
    const t = i / RATE, syllable = Math.max(0, Math.sin(2 * Math.PI * 4 * t)) ** 0.7, edge = Math.min(1, t / 0.02, (seconds - t) / 0.02);
    pcm[i] = Math.round(9000 * edge * syllable * (Math.sin(2 * Math.PI * 140 * t) + 0.5 * Math.sin(2 * Math.PI * 280 * t) + 0.3 * Math.sin(2 * Math.PI * 700 * t)));
  }
  return Buffer.from(pcm.buffer);
}
const secondsFor = text => Math.max(0.6, text.length / 15);

// ---- a WebSocket by hand. Text frames are all the realtime protocol uses; the dialogue servers send raw PCM as binary frames too.
function acceptSocket(req, socket, onText, onBinary) {
  const key = crypto.createHash("sha1").update(req.headers["sec-websocket-key"] + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").digest("base64");
  socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${key}\r\n\r\n`);
  const frame = (opcode, payload) => {
    const n = payload.length, head = n < 126 ? Buffer.from([0x80 | opcode, n]) : n < 65536 ? Buffer.from([0x80 | opcode, 126, n >> 8, n & 255]) : Buffer.concat([Buffer.from([0x80 | opcode, 127]), (() => { const b = Buffer.alloc(8); b.writeBigUInt64BE(BigInt(n)); return b; })()]);
    if (!socket.destroyed) socket.write(Buffer.concat([head, payload]));
  };
  let buffer = Buffer.alloc(0), parts = [], binary = false;
  socket.on("data", chunk => {
    buffer = Buffer.concat([buffer, chunk]);
    for (;;) {
      if (buffer.length < 2) return;
      const fin = buffer[0] & 0x80, opcode = buffer[0] & 15, masked = buffer[1] & 0x80; let n = buffer[1] & 127, at = 2;
      if (n === 126) { if (buffer.length < 4) return; n = buffer.readUInt16BE(2); at = 4; } else if (n === 127) { if (buffer.length < 10) return; n = Number(buffer.readBigUInt64BE(2)); at = 10; }
      if (buffer.length < at + (masked ? 4 : 0) + n) return;
      const mask = masked ? buffer.subarray(at, at + 4) : null; at += masked ? 4 : 0;
      const payload = Buffer.from(buffer.subarray(at, at + n)); buffer = buffer.subarray(at + n);
      if (mask) for (let i = 0; i < n; i++) payload[i] ^= mask[i & 3];
      if (opcode === 8) { frame(8, Buffer.alloc(0)); socket.end(); return; }
      if (opcode === 9) { frame(10, payload); continue; }
      if (opcode === 1 || opcode === 2) binary = opcode === 2;         // a continuation frame (0) is of the kind its message began with
      if (binary && (opcode === 0 || opcode === 2)) { parts.push(payload); if (fin) { const whole = Buffer.concat(parts); parts = []; onBinary?.(whole); } continue; }
      if (opcode === 0 || opcode === 1) { parts.push(payload); if (fin) { const text = Buffer.concat(parts).toString("utf8"); parts = []; onText(text); } }
    }
  });
  socket.on("error", () => {});
  return { send: object => frame(1, Buffer.from(JSON.stringify(object), "utf8")), sendBinary: bytes => frame(2, bytes), close: () => socket.destroy() };
}

/**
 * @param {{ port?: number, transcript?: string, answer?: string, speed?: number, chatDelayMs?: number }} [o]   speed: how many times faster than speech
 *   the audio is sent (default 4); chatDelayMs: the text model waits this long before its first word
 * @returns {Promise<{ url: string, wsUrl: string, duplexUrl: string, haruUrl: string, sophonUrl: string, port: number, requests: Array<object>, close(): Promise<void> }>}
 */
export function startMock(o = {}) {
  const transcript = o.transcript ?? TRANSCRIPT, answer = o.answer ?? ANSWER, speed = o.speed ?? 4;
  const requests = [], sockets = new Set(), timers = new Set();
  const every = (ms, fn) => { const id = setInterval(() => { if (fn() === false) { clearInterval(id); timers.delete(id); } }, ms); timers.add(id); return id; };
  const cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "*", "Access-Control-Allow-Methods": "GET, POST, OPTIONS" };
  const json = (res, code, body) => { res.writeHead(code, { "Content-Type": "application/json", ...cors }); res.end(JSON.stringify(body)); };

  const server = http.createServer((req, res) => {
    const path = new URL(req.url, "http://x").pathname;
    if (req.method === "OPTIONS") { res.writeHead(204, cors); return res.end(); }
    if (req.method === "GET" && path === "/props") return json(res, 200, { default_generation_settings: { n_ctx: 8192 } });
    if (req.method === "GET" && path === "/v1/models") return json(res, 200, { object: "list", data: [{ id: "mock" }] });
    if (req.method !== "POST") return json(res, 404, { error: { message: "not found" } });
    const chunks = [];
    req.on("data", c => chunks.push(c));
    req.on("end", () => {
      let body; try { body = JSON.parse(Buffer.concat(chunks).toString("utf8")); } catch { return json(res, 400, { error: { message: "bad JSON" } }); }
      if (path === "/v1/chat/completions") {
        const audio = (body.messages || []).flatMap(m => (Array.isArray(m.content) ? m.content : [])).find(p => p.type === "input_audio");
        if (audio) {
          const wav = Buffer.from(audio.input_audio?.data || "", "base64");
          requests.push({ kind: "asr", system: body.messages?.[0]?.content, wavBytes: wav.length, riff: wav.subarray(0, 4).toString("latin1") });
          return json(res, 200, { choices: [{ message: { role: "assistant", content: transcript } }] });
        }
        requests.push({ kind: "chat", messages: body.messages, stream: body.stream, max_tokens: body.max_tokens, chat_template_kwargs: body.chat_template_kwargs, authorization: req.headers.authorization || null });
        res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache", ...cors });
        const warm = body.max_tokens === 1, pieces = (warm ? "Hi" : answer).match(/\S+\s*/g) || [], from = Date.now() + (warm ? 0 : o.chatDelayMs || 0); let i = 0;
        res.flushHeaders();
        every(15, () => {
          if (res.destroyed) return false;
          if (Date.now() < from) return true;                             // a slow text model: nothing yet
          if (i < pieces.length) { res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: pieces[i++] } }] })}\n\n`); return true; }
          res.write("data: [DONE]\n\n"); res.end(); return false;
        });
      } else if (path === "/v1/audio/speech") {
        requests.push({ kind: "speech", input: body.input, voice: body.voice, response_format: body.response_format, stream: body.stream, authorization: req.headers.authorization || null });
        res.writeHead(200, { "Content-Type": `audio/pcm;rate=${RATE}`, ...cors });
        const pcm = tone(secondsFor(String(body.input || ""))), step = Math.round(0.1 * RATE) * 2; let at = 0;
        every(100 / speed, () => {
          if (res.destroyed) return false;
          res.write(pcm.subarray(at, at + step)); at += step;
          if (at >= pcm.length) { res.end(); return false; }
          return true;
        });
      } else json(res, 404, { error: { message: "not found" } });
    });
  });

  // ---- the servers that take the turns themselves: /duplex/v1/realtime, /v1/dialogue, /sophon
  const said = answer.replace(/\[[a-z]+\]\s*/g, ""), words = said.match(/\S+\s*/g) || [], voice = tone(secondsFor(said));
  const rms16 = buf => { let s = 0; const n = buf.length >> 1; for (let i = 0; i < n; i++) { const v = buf.readInt16LE(2 * i) / 32768; s += v * v; } return Math.sqrt(s / Math.max(1, n)); };
  /** Cuts the incoming PCM16 into chunks of `seconds` and says, per chunk, whether the model's moment to speak has come:
   * sound was heard, then 0.6 s of quiet. `loud` of the chunk is given too. */
  const listener = (rate, seconds, onChunk) => {
    let pending = Buffer.alloc(0), heard = false, quiet = 0;
    return { reset() { heard = false; quiet = 0; }, push(bytes) {
      pending = Buffer.concat([pending, bytes]);
      const need = Math.round(rate() * seconds) * 2;
      while (pending.length >= need) {
        const chunk = pending.subarray(0, need); pending = pending.subarray(need);
        const loud = rms16(chunk) > 0.01; let due = false;
        if (loud) { heard = true; quiet = 0; } else if (heard) { quiet += seconds; if (quiet >= 0.6) { due = true; heard = false; quiet = 0; } }
        onChunk({ loud, due });
      }
    } };
  };
  /** The fixed answer as a stream of `bytes`-sized pieces of the tone, with the words spread over it, each a little ahead of its sound. */
  const speaker = (bytes, ahead) => {
    let pos = -1, w = 0;
    return { get speaking() { return pos >= 0; }, start() { pos = 0; w = 0; }, stop() { pos = -1; },
      next(onWord) {
        if (pos < 0) return null;
        const due = Math.ceil(Math.min(1, (pos + ahead * bytes) / voice.length) * words.length);
        while (w < due) onWord(words[w++]);
        const piece = voice.subarray(pos, Math.min(voice.length, pos + bytes)), out = Buffer.concat([piece, Buffer.alloc(bytes - piece.length)]);
        pos += bytes; if (pos >= voice.length) pos = -1;
        return out;
      } };
  };

  function duplexSocket(req, socket) {
    const session = { type: "realtime", instructions: "", audio: { input: { format: { type: "audio/pcm", rate: 16000 }, turn_detection: null }, output: { format: { type: "audio/pcm", rate: RATE }, voice: "female" } } };
    let rate = 16000, live = null, seq = 0;
    const talk = speaker(1920 * 2, 12), silence = Buffer.alloc(1920 * 2).toString("base64");
    const ears = listener(() => rate, 0.08, ({ due }) => {
      if (!live) return;
      if (due && !talk.speaking) { talk.start(); requests.push({ kind: "duplex-reply" }); }
      const out = talk.next(word => ws.send({ type: "response.output_text.delta", response_id: live, delta: word }));
      ws.send({ type: "response.output_audio.delta", response_id: live, delta: out ? out.toString("base64") : silence });
    });
    const ws = acceptSocket(req, socket, text => {
      let m; try { m = JSON.parse(text); } catch { return; }
      if (m.type !== "input_audio_buffer.append") requests.push({ kind: "duplex", type: m.type, ...(m.type === "session.update" ? { session: m.session } : {}) });
      if (m.type === "session.update") { rate = m.session?.audio?.input?.format?.rate || rate; ws.send({ type: "session.updated", session }); }
      else if (m.type === "input_audio_buffer.append") {
        const pcm = Buffer.from(m.audio || "", "base64");
        const count = requests.find(r => r.kind === "duplex-audio") || (requests.push({ kind: "duplex-audio", bytes: 0 }), requests.at(-1)); count.bytes += pcm.length;
        if (!live) { live = `resp_${++seq}`; ws.send({ type: "response.created", response: { id: live, status: "in_progress" } }); }
        ears.push(pcm);
      } else if (m.type === "response.cancel") { if (live) { const id = live; live = null; ears.reset(); talk.stop(); ws.send({ type: "response.done", response: { id, status: "cancelled" } }); } }
      else if (m.type === "input_audio_buffer.commit" || m.type === "response.create" || m.type === "conversation.item.create") ws.send({ type: "error", error: { type: "invalid_request_error", message: `${m.type} is not supported by a full duplex model` } });
    });
    ws.send({ type: "session.created", session });
  }

  let talking = false;                                              // the dialogue servers hold one conversation at a time
  function dialogueSocket(req, socket, haru) {
    const kind = haru ? "haru" : "sophon", OUT = haru ? 3200 * 2 : 2400 * 2;      // one piece of reply: 133 ms / 100 ms at 24 kHz
    let rate = 16000, begun = false, reply = null, loudS = 0;
    const count = { kind: `${kind}-audio`, bytes: 0, frames: 0 };
    const talk = speaker(OUT, haru ? 2 : 0);
    const ws = acceptSocket(req, socket, text => {
      let m; try { m = JSON.parse(text); } catch { return; }
      requests.push({ kind, type: m.type, ...(m.type === "start" ? { start: m } : {}) });
      if (m.type === "start" && !begun) {
        if (talking) { ws.send({ type: "error", error: { message: "conversation_in_progress" } }); return ws.close(); }
        talking = begun = true; rate = m.sample_rate || 16000; requests.push(count);
        ws.send({ type: "started", sample_rate: RATE, ...(haru ? { frame_samples: 3200 } : { input_rate: 16000 }) });
        if (haru) { ws.send({ type: "text", text: " " }); ws.sendBinary(Buffer.alloc(OUT)); }      // the frame that answers the prompt
      } else if (m.type === "hang_up") { ws.send({ type: "end" }); setTimeout(() => ws.close(), 50); }
    }, bytes => { if (begun) { count.bytes += bytes.length; count.frames++; ears.push(bytes); } });
    socket.on("close", () => { if (begun) talking = false; if (reply) reply.stop(); });
    // Haru: one frame out for every frame in, silence while it listens. The bridge: nothing until its engine decides to reply.
    const ears = listener(() => rate, haru ? 3200 / RATE : 0.1, ({ loud, due }) => {
      if (haru) {
        if (due && !talk.speaking) { talk.start(); requests.push({ kind: "haru-reply" }); }
        ws.sendBinary(talk.next(word => ws.send({ type: "text", text: word })) || Buffer.alloc(OUT));
      } else if (reply) {
        loudS = loud ? loudS + 0.1 : 0;
        if (loudS >= 0.3) { const sent = reply.sent; reply.stop(); loudS = 0; requests.push({ kind: "sophon-stop" });
          ws.send({ type: "stop" }); ws.send({ type: "event", event: { ev: "barge_in", played_s: sent } }); ws.send({ type: "event", event: { ev: "reply_done", text: said, cancelled: true } }); }
      } else if (due) sophonReply();
    });
    const sophonReply = () => {
      const mine = (reply = { sent: 0, stop() { clearInterval(id); timers.delete(id); clearTimeout(t1); clearTimeout(t2); if (reply === mine) reply = null; } });
      requests.push({ kind: "sophon-reply" }); talk.start();
      ws.send({ type: "event", event: { ev: "turn_check", p_finished: 0.99, decision: "reply" } }); ws.send({ type: "event", event: { ev: "reply_start", user_s: 2 } });
      // The reply's text comes clause by clause with no space between the clauses, as the bridge sends it.
      const cut = said.indexOf(". ") + 1 || Math.ceil(said.length / 2);
      const t1 = setTimeout(() => ws.send({ type: "text", text: said.slice(0, cut) }), 150), t2 = setTimeout(() => { if (said.slice(cut).trim()) ws.send({ type: "text", text: said.slice(cut).trim() }); }, 900);
      const id = every(100 / 1.5, () => {                             // 0.1 s pieces, 1.5 times faster than speech
        if (reply !== mine || socket.destroyed) return false;
        const piece = talk.next(() => {});
        if (piece) { if (!mine.sent) ws.send({ type: "event", event: { ev: "first_audio" } }); ws.sendBinary(piece); mine.sent += 0.1; return true; }
        reply = null; ears.reset();
        ws.send({ type: "event", event: { ev: "reply_done", text: said, cancelled: false } }); return false;
      });
    };
  }

  // ---- /v1/realtime
  server.on("upgrade", (req, socket) => {
    const route = new URL(req.url, "http://x").pathname;
    if (route === "/duplex/v1/realtime" || route === "/v1/dialogue" || route === "/sophon") {
      sockets.add(socket); socket.on("close", () => sockets.delete(socket));
      return route === "/duplex/v1/realtime" ? duplexSocket(req, socket) : dialogueSocket(req, socket, route === "/v1/dialogue");
    }
    if (route !== "/v1/realtime") return socket.destroy();
    sockets.add(socket); socket.on("close", () => sockets.delete(socket));
    const session = { type: "realtime", instructions: "", audio: { input: { format: { type: "audio/pcm", rate: 16000 }, turn_detection: null }, output: { format: { type: "audio/pcm", rate: RATE }, voice: "female" } } };
    let appended = 0, seq = 0, live = null;
    const done = (id, status) => { live = null; ws.send({ type: "response.done", response: { id, status, usage: { output_tokens: 120 } } }); };
    const ws = acceptSocket(req, socket, text => {
      let m; try { m = JSON.parse(text); } catch { return; }
      requests.push({ kind: "ws", type: m.type, ...(m.type === "session.update" ? { session: m.session } : {}), ...(m.type === "conversation.item.create" ? { item: m.item } : {}) });
      if (m.type === "session.update") { Object.assign(session, { instructions: m.session?.instructions ?? session.instructions }); ws.send({ type: "session.updated", session }); }
      else if (m.type === "input_audio_buffer.append") appended += Buffer.from(m.audio || "", "base64").length;
      else if (m.type === "response.cancel") { if (live) done(live, "cancelled"); }
      else if (m.type === "response.create") {
        const id = `resp_${++seq}`, said = answer.replace(/\[[a-z]+\]\s*/g, ""), words = said.match(/\S+\s*/g) || [], pcm = tone(secondsFor(said)), step = 1920 * 2;
        requests.push({ kind: "ws-turn", audioBytes: appended }); appended = 0; live = id;
        ws.send({ type: "response.created", response: { id, status: "in_progress" } });
        let at = 0, w = 0, n = 0;
        every(80 / speed, () => {
          if (live !== id || socket.destroyed) return false;
          // the text runs ahead of its audio, in groups of six words before every twelve audio deltas, as the real server sends it
          if (n % 12 === 0) for (let k = 0; k < 6 && w < words.length; k++) ws.send({ type: "response.output_text.delta", response_id: id, delta: words[w++] });
          ws.send({ type: "response.output_audio.delta", response_id: id, delta: pcm.subarray(at, at + step).toString("base64") }); at += step; n++;
          if (at < pcm.length) return true;
          while (w < words.length) ws.send({ type: "response.output_text.delta", response_id: id, delta: words[w++] });
          done(id, "completed"); return false;
        });
      }
    });
    ws.send({ type: "session.created", session });
  });

  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(o.port ?? 0, "127.0.0.1", () => {
      const port = server.address().port;
      resolve({ url: `http://127.0.0.1:${port}`, wsUrl: `ws://127.0.0.1:${port}/v1/realtime`, port, requests,
        duplexUrl: `ws://127.0.0.1:${port}/duplex/v1/realtime`, haruUrl: `ws://127.0.0.1:${port}/v1/dialogue`, sophonUrl: `ws://127.0.0.1:${port}/sophon`,
        close: () => new Promise(r => { for (const id of timers) clearInterval(id); for (const s of sockets) s.destroy(); server.closeAllConnections?.(); server.close(() => r()); }) });
    });
  });
}

// Compared as real paths, so that starting the script through a symbolic link still runs it.
if (process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url))) {
  const i = process.argv.indexOf("--port"), mock = await startMock({ port: i > 0 ? Number(process.argv[i + 1]) : 8900 });
  console.log(`mock model servers at ${mock.url} (speech recognition, text model, voice) and ${mock.wsUrl}`);
  console.log(`full duplex: ${mock.duplexUrl} (llama.cpp form), ${mock.haruUrl} (Haru), ${mock.sophonUrl} (Sophon bridge)`);
}
