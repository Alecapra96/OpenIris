#!/usr/bin/env node
// A minimal MCP server (stdio, JSON-RPC 2.0, one JSON message per line) that gives an agent three tools for the
// avatar: say, interrupt and wait_for_speech. An alternative to the say.mjs and listen.mjs commands.
// Node 22, standard library only. The agent-server is AVATAR_URL (default http://127.0.0.1:8766); AVATAR_TOKEN if it has a token.
import readline from "node:readline";

const base = (process.env.AVATAR_URL || "http://127.0.0.1:8766").replace(/\/+$/, ""), token = process.env.AVATAR_TOKEN;
const auth = token ? { Authorization: "Bearer " + token } : {};
const call = (path, body) => fetch(base + path, { ...(body ? { method: "POST", body: JSON.stringify(body) } : {}), headers: { "Content-Type": "application/json", ...auth }, signal: AbortSignal.timeout(10000) });

const TOOLS = [
  { name: "say", description: "Speak text aloud through the avatar. Lines are queued and never overlap. Plain spoken sentences, no markdown; expression tags such as [smile] or [nod] may stand before a word.",
    inputSchema: { type: "object", properties: { text: { type: "string", description: "The words to speak." }, interrupt: { type: "boolean", description: "Replace what is being said and what is queued. Default false." } }, required: ["text"] } },
  { name: "interrupt", description: "Stop the avatar speaking now and drop what is queued.", inputSchema: { type: "object", properties: {} } },
  { name: "wait_for_speech", description: "Wait until the person says or types something to the avatar (or talks over it), then return those events, one JSON object per line. Returns an empty result after the timeout: call it again to keep listening.",
    inputSchema: { type: "object", properties: { timeout_s: { type: "number", description: "How long to wait, in seconds (default 25, at most 50)." } } } },
];

let boot = null, seq = 0;                                          // where this agent is in the conversation
async function recent() {
  const r = await (await call(`/v1/recent?since=${seq}&boot=${boot ?? ""}`)).json();
  const fresh = boot === null ? [] : r.events;                     // the first look only notes the present: old lines are not news
  boot = r.boot; seq = r.seq;
  return fresh.filter(e => e.type === "utterance" || e.type === "interrupted");
}

async function run(name, a = {}) {
  if (name === "say") {
    if (typeof a.text !== "string" || !a.text.trim()) throw new Error("'text' is required: the words to speak.");
    const res = await call("/v1/say", { text: a.text, ...(a.interrupt ? { interrupt: true } : {}) }), reply = await res.json();
    if (!res.ok) throw new Error(`say failed: ${res.status} ${reply.error || ""}`);
    return "Queued to speak." + (reply.waiting ? ` ${reply.waiting} lines are ahead of it in the queue.` : "") + (reply.after_filler ? ` A filler clip already played ("${reply.after_filler}"): no on-it line needed.` : "");
  }
  if (name === "interrupt") { const res = await call("/v1/interrupt", {}); if (!res.ok) throw new Error(`interrupt failed: ${res.status}`); return "Stopped."; }
  if (name === "wait_for_speech") {
    const until = Date.now() + Math.min(50, Math.max(0, Number(a.timeout_s ?? 25))) * 1000;
    for (;;) {
      const events = await recent();
      if (events.length) return events.map(e => JSON.stringify(e)).join("\n");
      if (Date.now() >= until) return "";
      await new Promise(r => setTimeout(r, 400));
    }
  }
  throw new Error(`unknown tool "${name}"`);
}

const send = msg => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...msg }) + "\n");
async function handle(m) {
  if (m.id === undefined) return;                                  // a notification (notifications/initialized, ...): nothing to answer
  try {
    if (m.method === "initialize") { recent().catch(() => {}); return send({ id: m.id, result: { protocolVersion: m.params?.protocolVersion || "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "openiris-voice", version: "0.1.0" } } }); }
    if (m.method === "ping") return send({ id: m.id, result: {} });
    if (m.method === "tools/list") return send({ id: m.id, result: { tools: TOOLS } });
    if (m.method === "tools/call") {
      // A tool that fails is a result with isError, so the model reads why; it is not a protocol error.
      let text, isError = false;
      try { text = await run(m.params?.name, m.params?.arguments); } catch (e) { text = e.cause?.code ? `the avatar server cannot be reached at ${base}` : e.message; isError = true; }
      return send({ id: m.id, result: { content: [{ type: "text", text }], isError } });
    }
    send({ id: m.id, error: { code: -32601, message: `method not found: ${m.method}` } });
  } catch (e) { send({ id: m.id, error: { code: -32603, message: e.message } }); }
}
readline.createInterface({ input: process.stdin }).on("line", line => {
  if (!line.trim()) return;
  let m; try { m = JSON.parse(line); } catch { return send({ id: null, error: { code: -32700, message: "parse error" } }); }
  handle(m);                                                       // not awaited: a long wait_for_speech must not block say
}).on("close", () => process.exit(0));                             // the client has gone
