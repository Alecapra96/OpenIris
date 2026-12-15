#!/usr/bin/env node
// A small local proxy to the UCSB AI Commons gateway, so that every example here that wants an "OpenAI-compatible chat
// endpoint" can use a Claude model on the gateway instead of a local model.
//
//   AICOMMONS_BASE_URL=https://<stage>.execute-api.us-west-2.amazonaws.com/v1  AICOMMONS_API_KEY=<key> \
//   node examples/ai-commons/proxy.mjs [--port 8770] [--host 127.0.0.1] [--model claude-v5.5-sonnet]
//
// The gateway serves an OpenAI-compatible chat endpoint directly (POST <base>/v1/chat/completions, GET <base>/v1/models,
// header `Authorization: Bearer <key>`) alongside its Anthropic one, so no translation is needed: this program is a thin
// reverse proxy that adds the key (so a browser page never holds it) and allows the page to call it (CORS; a browser
// fetch straight to the gateway's own origin would otherwise be blocked, and a page served over https, such as the
// published site, cannot call a plain http address either).
//
// The key stays in this process: it is read from the environment, sent only to the gateway, and never printed. The
// server listens on this machine only unless --host says otherwise. Node 22, standard library only.
import http from "node:http";
import fs from "node:fs";
import { fileURLToPath } from "node:url";

export const DEFAULTS = { port: 8770, host: "127.0.0.1", model: "claude-v5.5-sonnet" };

/** The gateway address without a trailing `/v1`: people paste either form. */
export function gatewayRoot(url) {
  let u = String(url || "").trim().replace(/\/+$/, "");
  if (u.endsWith("/v1")) u = u.slice(0, -"/v1".length);
  return u;
}

const LOCAL = /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/;

export function createProxy(options = {}) {
  const o = { ...DEFAULTS, ...options }, root = gatewayRoot(o.baseUrl ?? process.env.AICOMMONS_BASE_URL), key = o.apiKey ?? process.env.AICOMMONS_API_KEY ?? "";
  if (!root) throw new Error("set AICOMMONS_BASE_URL to the gateway's address");
  if (!key) throw new Error("set AICOMMONS_API_KEY to your key");
  const json = (res, status, value, headers = {}) => { res.writeHead(status, { "content-type": "application/json", ...headers }); res.end(JSON.stringify(value)); };
  const server = http.createServer(async (req, res) => {
    // Pages on this machine may call through; any other site's page is refused, so a web page elsewhere cannot spend the key.
    const origin = req.headers.origin, cors = origin && LOCAL.test(origin) ? { "access-control-allow-origin": origin, vary: "Origin" } : {};
    if (origin && !LOCAL.test(origin)) return json(res, 403, { error: { message: "this proxy answers pages on this machine only" } });
    if (req.method === "OPTIONS") { res.writeHead(204, { ...cors, "access-control-allow-headers": "content-type, authorization", "access-control-allow-methods": "GET, POST" }); return res.end(); }
    const path = new URL(req.url, "http://x").pathname.replace(/\/+$/, "");
    const isChat = req.method === "POST" && /\/chat\/completions$/.test(path), isModels = req.method === "GET" && /\/models$/.test(path);
    if (!isChat && !isModels) return json(res, 404, { error: { message: "not found: this proxy offers POST /v1/chat/completions and GET /v1/models" } }, cors);
    try {
      let raw = ""; if (isChat) { for await (const part of req) { raw += part; if (raw.length > 4_000_000) return json(res, 413, { error: { message: "request too large" } }, cors); } }
      let body = raw;
      if (isChat) {
        // A page that does not know this model's name sends whatever local model it was set up with; the gateway would
        // not recognize that, so an unrecognized name is swapped for the default. A recognized Claude id is sent as is.
        let ask; try { ask = JSON.parse(raw || "{}"); } catch { return json(res, 400, { error: { message: "the request body is not JSON" } }, cors); }
        if (!/^claude/i.test(String(ask.model || ""))) ask.model = o.model;
        body = JSON.stringify(ask);
      }
      const abort = new AbortController(); res.on("close", () => abort.abort());   // the page hung up (an interruption): stop paying for the reply
      const upstream = await fetch(root + path, { method: req.method, signal: abort.signal, headers: { "content-type": "application/json", authorization: `Bearer ${key}` }, body: isChat ? body : undefined });
      if (!upstream.ok) { const detail = await upstream.text(); let parsed; try { parsed = JSON.parse(detail); } catch { parsed = { error: { message: detail.slice(0, 300) || `the gateway answered ${upstream.status}` } }; } return json(res, upstream.status, parsed, cors); }
      res.writeHead(200, { "content-type": upstream.headers.get("content-type") || "application/json", ...cors });
      if (upstream.body) for await (const chunk of upstream.body) { if (!res.write(chunk)) await new Promise(r => res.once("drain", r)); }
      res.end();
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
    if (!["port", "host", "model"].includes(name) || args[i + 1] === undefined) { console.error(`unexpected argument "${args[i]}": --port --host --model`); process.exit(2); }
    o[name] = name === "port" ? Number(args[i + 1]) : args[i + 1];
  }
  try {
    const proxy = createProxy(o), port = await proxy.listen();
    console.log(`AI Commons proxy: http://${proxy.options.host}:${port}/v1   (model ${proxy.options.model})`);
    for (const s of ["SIGINT", "SIGTERM"]) process.on(s, () => proxy.close().then(() => process.exit(0)));
  } catch (e) { console.error(e.message); process.exit(1); }
}
