// The AI Commons bridge against a stand-in for the gateway (no real gateway is called).
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { createProxy, toMessagesBody, gatewayRoot, DEFAULTS } from "../examples/ai-commons/proxy.mjs";

/** A stand-in gateway: records what it was sent, streams "Hello there." as the Messages API does. */
async function fakeGateway({ rejectOptions = false } = {}) {
  const seen = [];
  const server = http.createServer(async (req, res) => {
    let raw = ""; for await (const p of req) raw += p;
    const body = raw ? JSON.parse(raw) : null; seen.push({ url: req.url, key: req.headers["x-api-key"], version: req.headers["anthropic-version"], body });
    if (req.url === "/v1/models") { res.writeHead(200, { "content-type": "application/json" }); return res.end(JSON.stringify({ data: [{ id: "claude-v5.5-haiku" }, { id: "claude-v5.5-sonnet" }] })); }
    if (req.headers["x-api-key"] !== "test-key") { res.writeHead(401, { "content-type": "application/json" }); return res.end(JSON.stringify({ error: { message: "bad key" } })); }
    if (rejectOptions && (body.output_config || body.thinking)) { res.writeHead(400, { "content-type": "application/json" }); return res.end(JSON.stringify({ error: { message: "unknown field" } })); }
    if (!body.stream) { res.writeHead(200, { "content-type": "application/json" }); return res.end(JSON.stringify({ id: "msg_1", model: body.model, stop_reason: "end_turn", content: [{ type: "thinking", thinking: "" }, { type: "text", text: "Hello there." }], usage: { input_tokens: 5, output_tokens: 3 } })); }
    res.writeHead(200, { "content-type": "text/event-stream" });
    const ev = (type, data) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
    ev("message_start", { message: { id: "msg_1" } });
    ev("content_block_delta", { index: 0, delta: { type: "thinking_delta", thinking: "private" } });
    ev("content_block_delta", { index: 1, delta: { type: "text_delta", text: "Hello " } });
    ev("content_block_delta", { index: 1, delta: { type: "text_delta", text: "there." } });
    ev("message_delta", { delta: { stop_reason: "end_turn" } }); ev("message_stop", {}); res.end();
  });
  await new Promise(r => server.listen(0, "127.0.0.1", r));
  return { seen, url: `http://127.0.0.1:${server.address().port}`, close: () => new Promise(r => server.close(r)) };
}
async function withBridge(gatewayOptions, fn, bridgeOptions = {}) {
  const gateway = await fakeGateway(gatewayOptions), proxy = createProxy({ port: 0, baseUrl: gateway.url + "/v1", apiKey: "test-key", ...bridgeOptions });
  const port = await proxy.listen();
  try { await fn(`http://127.0.0.1:${port}`, gateway); } finally { await proxy.close(); await gateway.close(); }
}

test("the gateway address is accepted with or without /v1 or /v1/messages", () => {
  for (const u of ["https://x.example/v1", "https://x.example/v1/", "https://x.example/v1/messages", "https://x.example"]) assert.equal(gatewayRoot(u), "https://x.example");
});

test("an OpenAI request becomes a Messages request: system lifted out, turns repaired, sampling dropped", () => {
  const b = toMessagesBody({ model: "qwen", temperature: 0.6, chat_template_kwargs: { enable_thinking: false }, max_tokens: 300, stream: true,
    messages: [{ role: "system", content: "You are Iris." }, { role: "assistant", content: "Hi." }, { role: "user", content: "" }, { role: "user", content: [{ type: "text", text: "One" }] }, { role: "user", content: "Two" }] });
  assert.equal(b.model, DEFAULTS.model, "a local model's name falls back to the default");
  assert.equal(b.system, "You are Iris."); assert.equal(b.max_tokens, 300); assert.equal(b.stream, true);
  assert.deepEqual(b.messages, [{ role: "user", content: "(The conversation begins.)" }, { role: "assistant", content: "Hi." }, { role: "user", content: "One\n\nTwo" }]);
  assert.deepEqual(b.output_config, { effort: "low" }); assert.equal(b.thinking, undefined);
  assert.ok(!("temperature" in b) && !("chat_template_kwargs" in b));
  assert.equal(toMessagesBody({ model: "claude-v5.5-sonnet", messages: [{ role: "user", content: "x" }] }).model, "claude-v5.5-sonnet");
  assert.deepEqual(toMessagesBody({ messages: [{ role: "user", content: "x" }] }, { ...DEFAULTS, thinking: "off" }).thinking, { type: "disabled" });
});

test("a streamed chat request: text arrives as OpenAI chunks, thinking is not passed on, the key goes to the gateway only", async () => {
  await withBridge({}, async (bridge, gateway) => {
    const r = await fetch(bridge + "/v1/chat/completions", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ stream: true, messages: [{ role: "user", content: "Hi" }] }) });
    assert.equal(r.status, 200); const text = await r.text();
    const parts = text.split("\n\n").filter(l => l.startsWith("data: ") && !l.includes("[DONE]")).map(l => JSON.parse(l.slice(6)));
    assert.equal(parts.map(p => p.choices[0].delta.content || "").join(""), "Hello there.");
    assert.equal(parts.at(-1).choices[0].finish_reason, "stop"); assert.ok(text.trim().endsWith("data: [DONE]")); assert.ok(!text.includes("private"));
    const call = gateway.seen.at(-1); assert.equal(call.url, "/v1/messages"); assert.equal(call.key, "test-key"); assert.equal(call.version, "2023-06-01");
  });
});

test("not streamed, the model list, and a model that refuses the effort setting is asked again without it", async () => {
  await withBridge({ rejectOptions: true }, async (bridge, gateway) => {
    const r = await fetch(bridge + "/v1/chat/completions", { method: "POST", body: JSON.stringify({ messages: [{ role: "user", content: "Hi" }] }) }), m = await r.json();
    assert.equal(m.choices[0].message.content, "Hello there."); assert.equal(gateway.seen.filter(s => s.url === "/v1/messages").length, 2);
    const models = await (await fetch(bridge + "/v1/models")).json(); assert.deepEqual(models.data.map(x => x.id), ["claude-v5.5-haiku", "claude-v5.5-sonnet"]);
  });
});

test("refusals: another site's page, tools, a wrong key, an unknown path", async () => {
  await withBridge({}, async bridge => {
    const post = (body, headers = {}) => fetch(bridge + "/v1/chat/completions", { method: "POST", headers, body: JSON.stringify(body) });
    assert.equal((await post({ messages: [{ role: "user", content: "x" }] }, { origin: "https://elsewhere.example" })).status, 403);
    const local = await post({ messages: [{ role: "user", content: "x" }] }, { origin: "http://127.0.0.1:8787" });
    assert.equal(local.status, 200); assert.equal(local.headers.get("access-control-allow-origin"), "http://127.0.0.1:8787");
    assert.equal((await post({ tools: [{}], messages: [] })).status, 400);
    assert.equal((await fetch(bridge + "/v1/other")).status, 404);
  });
  await withBridge({}, async bridge => {
    const r = await fetch(bridge + "/v1/chat/completions", { method: "POST", body: JSON.stringify({ messages: [{ role: "user", content: "x" }] }) });
    assert.equal(r.status, 401); assert.ok(!JSON.stringify(await r.json()).includes("wrong-key"));
  }, { apiKey: "wrong-key" });
  assert.throws(() => createProxy({ baseUrl: "", apiKey: "k" }), /AICOMMONS_BASE_URL/); assert.throws(() => createProxy({ baseUrl: "https://x", apiKey: "" }), /AICOMMONS_API_KEY/);
});
