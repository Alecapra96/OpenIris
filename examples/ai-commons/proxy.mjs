#!/usr/bin/env node
// A small local bridge to the UCSB AI Commons gateway, so that every example here that wants an "OpenAI-compatible chat
// endpoint" can use a Claude model on the gateway instead of a local model.
//
//   AICOMMONS_BASE_URL=https://<stage>.execute-api.us-west-2.amazonaws.com/v1  AICOMMONS_API_KEY=<key> \
//   node examples/ai-commons/proxy.mjs [--port 8770] [--host 127.0.0.1] [--model claude-v5.5-haiku] [--effort low] [--thinking auto|off]
//
// The gateway speaks the Anthropic Messages API (POST <base>/v1/messages, header x-api-key). The examples speak the OpenAI
// chat format (POST /v1/chat/completions, streamed). This program translates between the two:
//
//   POST /v1/chat/completions   { model?, messages, stream?, max_tokens? }   ->   the gateway's /v1/messages, text only
//   GET  /v1/models                                                            ->   the gateway's model list
//
// The key stays in this process: it is read from the environment, sent only to the gateway, and never printed. The server
// listens on this machine only unless --host says otherwise. Node 22, standard library only (plain fetch: the examples in
// this repository carry no dependencies).
import http from "node:http";
import fs from "node:fs";
import { fileURLToPath } from "node:url";

export const DEFAULTS = { port: 8770, host: "127.0.0.1", model: "claude-v5.5-haiku", effort: "low", thinking: "auto", maxTokens: 512 };

/** The gateway address without a trailing `/v1` or `/v1/messages`: people paste either form. */
export function gatewayRoot(url) {
  let u = String(url || "").trim().replace(/\/+$/, "");
  for (const tail of ["/v1/messages", "/v1"]) if (u.endsWith(tail)) u = u.slice(0, -tail.length);
  return u;
}

const textOf = content => typeof content === "string" ? content
  : Array.isArray(content) ? content.filter(p => p && p.type === "text").map(p => p.text).join("") : "";

/**
 * An OpenAI chat request as a Messages request body. System messages become the `system` field; the conversation must
 * start with the user and may not hold empty turns, so those are repaired. Sampling settings (temperature and the like)
 * are left out: current Claude models reject them.
 */
export function toMessagesBody(req, o = DEFAULTS) {
  const system = [], messages = [];
  for (const m of req.messages || []) {
    const text = textOf(m.content).trim();
    if (!text) continue;
    if (m.role === "system" || m.role === "developer") { system.push(text); continue; }
    const role = m.role === "assistant" ? "assistant" : "user";
    const last = messages[messages.length - 1];
    if (last && last.role === role) last.content += "\n\n" + text; else messages.push({ role, content: text });
  }
  if (!messages.length || messages[0].role !== "user") messages.unshift({ role: "user", content: "(The conversation begins.)" });
  const asked = String(req.model || ""), model = /^claude/i.test(asked) ? asked : o.model;       // a page that names a local model gets the default
  const body = { model, max_tokens: Math.max(1, Math.min(Number(req.max_tokens ?? req.max_completion_tokens) || o.maxTokens, 8192)), messages, stream: !!req.stream };
  if (system.length) body.system = system.join("\n\n");
  if (o.effort && o.effort !== "none") body.output_config = { effort: o.effort };                  // "low": spoken replies want speed
  if (o.thinking === "off") body.thinking = { type: "disabled" };                                  // "auto": the model's own default
  return body;
}

const FINISH = { end_turn: "stop", stop_sequence: "stop", max_tokens: "length", tool_use: "tool_calls", refusal: "content_filter" };
const chunk = (id, model, delta, finish = null) => `data: ${JSON.stringify({ id, object: "chat.completion.chunk", model, choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;

/** Reads the gateway's event stream and writes OpenAI chunks. Thinking is not passed on: only what is to be said. */
export async function relayStream(upstream, write, model) {
  const id = "chatcmpl-" + Date.now().toString(36), decoder = new TextDecoder();
  let buffer = "", finish = "stop", sentRole = false;
  const handle = data => {
    let e; try { e = JSON.parse(data); } catch { return; }
    if (e.type === "content_block_delta" && e.delta?.type === "text_delta" && e.delta.text) {
      write(chunk(id, model, sentRole ? { content: e.delta.text } : { role: "assistant", content: e.delta.text })); sentRole = true;
    } else if (e.type === "message_delta" && e.delta?.stop_reason) finish = FINISH[e.delta.stop_reason] || "stop";
    else if (e.type === "error") throw new Error(e.error?.message || "the gateway reported an error");
  };
  for await (const part of upstream) {
    buffer += decoder.decode(part, { stream: true });
    let i; while ((i = buffer.indexOf("\n")) >= 0) { const line = buffer.slice(0, i).replace(/\r$/, ""); buffer = buffer.slice(i + 1); if (line.startsWith("data:")) handle(line.slice(5).trim()); }
  }
  write(chunk(id, model, {}, finish)); write("data: [DONE]\n\n");
}

/** One call to the gateway. A model that does not take `output_config` or `thinking` answers 400: asked again without them. */
async function askGateway(root, key, body, signal) {
  const post = b => fetch(root + "/v1/messages", { method: "POST", signal, headers: { "content-type": "application/json", "x-api-key": key, "anthropic-version": "2023-06-01" }, body: JSON.stringify(b) });
  let r = await post(body);
  if (r.status === 400 && (body.output_config || body.thinking)) { const { output_config, thinking, ...plain } = body; r = await post(plain); }
  return r;
}

const LOCAL = /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/;

export function createProxy(options = {}) {
  const o = { ...DEFAULTS, ...options }, root = gatewayRoot(o.baseUrl ?? process.env.AICOMMONS_BASE_URL), key = o.apiKey ?? process.env.AICOMMONS_API_KEY ?? "";
  if (!root) throw new Error("set AICOMMONS_BASE_URL to the gateway's address");
  if (!key) throw new Error("set AICOMMONS_API_KEY to your key");
  const json = (res, status, value, headers = {}) => { res.writeHead(status, { "content-type": "application/json", ...headers }); res.end(JSON.stringify(value)); };
  const server = http.createServer(async (req, res) => {
    // Pages on this machine may call directly; any other site's page is refused, so a web page elsewhere cannot spend the key.
    const origin = req.headers.origin, cors = origin && LOCAL.test(origin) ? { "access-control-allow-origin": origin, vary: "Origin" } : {};
    if (origin && !LOCAL.test(origin)) return json(res, 403, { error: { message: "this bridge answers pages on this machine only" } });
    if (req.method === "OPTIONS") { res.writeHead(204, { ...cors, "access-control-allow-headers": "content-type, authorization", "access-control-allow-methods": "GET, POST" }); return res.end(); }
    const path = new URL(req.url, "http://x").pathname.replace(/\/+$/, "");
    try {
      if (req.method === "GET" && /\/models$/.test(path)) {
        const r = await fetch(root + "/v1/models", { headers: { "x-api-key": key, "anthropic-version": "2023-06-01" } }), list = await r.json().catch(() => ({}));
        return json(res, r.ok ? 200 : r.status, r.ok ? { object: "list", data: (list.data || []).map(m => ({ id: m.id, object: "model" })) } : { error: { message: "the gateway answered " + r.status } }, cors);
      }
      if (req.method === "POST" && /\/chat\/completions$/.test(path)) {
        let raw = ""; for await (const part of req) { raw += part; if (raw.length > 4_000_000) return json(res, 413, { error: { message: "request too large" } }, cors); }
        const ask = JSON.parse(raw || "{}");
        if (ask.tools?.length) return json(res, 400, { error: { message: "this bridge passes text only: tools are not translated" } }, cors);
        const body = toMessagesBody(ask, o), abort = new AbortController(); res.on("close", () => abort.abort());   // the page hung up (an interruption): stop paying for the reply
        const r = await askGateway(root, key, body, abort.signal);
        if (!r.ok) { const detail = await r.json().catch(() => ({})); return json(res, r.status, { error: { message: detail.error?.message || detail.message || "the gateway answered " + r.status } }, cors); }
        if (!body.stream) {
          const m = await r.json(), text = (m.content || []).filter(b => b.type === "text").map(b => b.text).join("");
          return json(res, 200, { id: m.id, object: "chat.completion", model: m.model, choices: [{ index: 0, message: { role: "assistant", content: text }, finish_reason: FINISH[m.stop_reason] || "stop" }],
            usage: { prompt_tokens: m.usage?.input_tokens ?? 0, completion_tokens: m.usage?.output_tokens ?? 0 } }, cors);
        }
        res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", ...cors });
        try { await relayStream(r.body, s => res.write(s), body.model); } catch (e) { if (!abort.signal.aborted) res.write(`data: ${JSON.stringify({ error: { message: e.message } })}\n\n`); }
        return res.end();
      }
      json(res, 404, { error: { message: "not found: this bridge offers POST /v1/chat/completions and GET /v1/models" } }, cors);
    } catch (e) {
      if (res.headersSent) res.end(); else json(res, 502, { error: { message: "could not reach the gateway: " + (e.cause?.code || e.message) } }, cors);
    }
  });
  return { server, options: o, listen: () => new Promise((ok, fail) => { server.once("error", fail); server.listen(o.port, o.host, () => ok(server.address().port)); }), close: () => new Promise(r => server.close(r)) };
}

// Compared as real paths, so that starting the script through a symbolic link still runs it.
if (process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url))) {
  const args = process.argv.slice(2), o = {};
  for (let i = 0; i < args.length; i += 2) {
    const name = args[i].replace(/^--/, "");
    if (!["port", "host", "model", "effort", "thinking"].includes(name) || args[i + 1] === undefined) { console.error(`unexpected argument "${args[i]}": --port --host --model --effort --thinking`); process.exit(2); }
    o[name] = name === "port" ? Number(args[i + 1]) : args[i + 1];
  }
  try {
    const proxy = createProxy(o), port = await proxy.listen();
    console.log(`AI Commons bridge: http://${proxy.options.host}:${port}/v1   (model ${proxy.options.model}, effort ${proxy.options.effort})`);
    for (const s of ["SIGINT", "SIGTERM"]) process.on(s, () => proxy.close().then(() => process.exit(0)));
  } catch (e) { console.error(e.message); process.exit(1); }
}
