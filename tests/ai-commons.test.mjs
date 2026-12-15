// The AI Commons proxy against a stand-in for the gateway's OpenAI-compatible endpoint (no real gateway is called).
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { createProxy, gatewayRoot, DEFAULTS } from "../examples/ai-commons/proxy.mjs";

/** A stand-in gateway: records what it was sent, streams "Hello there." as an OpenAI-compatible endpoint would. */
async function fakeGateway() {
  const seen = [];
  const server = http.createServer(async (req, res) => {
    let raw = ""; for await (const p of req) raw += p;
    const body = raw ? JSON.parse(raw) : null; seen.push({ url: req.url, auth: req.headers.authorization, body });
    if (req.url === "/v1/models") { res.writeHead(200, { "content-type": "application/json" }); return res.end(JSON.stringify({ object: "list", data: [{ id: "claude-v5.5-haiku" }, { id: "claude-v5.5-sonnet" }] })); }
    if (req.headers.authorization !== "Bearer test-key") { res.writeHead(401, { "content-type": "application/json" }); return res.end(JSON.stringify({ error: { message: "bad key" } })); }
    if (!body.stream) { res.writeHead(200, { "content-type": "application/json" }); return res.end(JSON.stringify({ id: "chatcmpl_1", model: body.model, choices: [{ index: 0, message: { role: "assistant", content: "Hello there." }, finish_reason: "stop" }] })); }
    res.writeHead(200, { "content-type": "text/event-stream" });
    const chunk = delta => res.write(`data: ${JSON.stringify({ id: "chatcmpl_1", model: body.model, choices: [{ index: 0, delta, finish_reason: null }] })}\n\n`);
    chunk({ role: "assistant", content: "Hello " }); chunk({ content: "there." });
    res.write(`data: ${JSON.stringify({ id: "chatcmpl_1", model: body.model, choices: [{ index: 0, delta: {}, finish_reason: "stop" }] })}\n\n`);
    res.write("data: [DONE]\n\n"); res.end();
  });
  await new Promise(r => server.listen(0, "127.0.0.1", r));
  return { seen, url: `http://127.0.0.1:${server.address().port}`, close: () => new Promise(r => server.close(r)) };
}
async function withProxy(fn, proxyOptions = {}) {
  const gateway = await fakeGateway(), proxy = createProxy({ port: 0, baseUrl: gateway.url + "/v1", apiKey: "test-key", ...proxyOptions });
  const port = await proxy.listen();
  try { await fn(`http://127.0.0.1:${port}`, gateway); } finally { await proxy.close(); await gateway.close(); }
}

test("the gateway address is accepted with or without a trailing /v1", () => {
  for (const u of ["https://x.example/v1", "https://x.example/v1/", "https://x.example", "https://x.example/"]) assert.equal(gatewayRoot(u), "https://x.example");
});

test("a streamed chat request is passed through unchanged, the key is added, and a local model name is swapped for the default", async () => {
  await withProxy(async (proxy, gateway) => {
    const r = await fetch(proxy + "/v1/chat/completions", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ model: "qwen4", temperature: 0.6, stream: true, messages: [{ role: "system", content: "You are Iris." }, { role: "user", content: "Hi" }] }) });
    assert.equal(r.status, 200); const text = await r.text();
    const parts = text.split("\n\n").filter(l => l.startsWith("data: ") && !l.includes("[DONE]")).map(l => JSON.parse(l.slice(6)));
    assert.equal(parts.map(p => p.choices[0].delta.content || "").join(""), "Hello there.");
    assert.equal(parts.at(-1).choices[0].finish_reason, "stop"); assert.ok(text.trim().endsWith("data: [DONE]"));
    const call = gateway.seen.at(-1); assert.equal(call.url, "/v1/chat/completions"); assert.equal(call.auth, "Bearer test-key");
    assert.equal(call.body.model, DEFAULTS.model, "a local model's name falls back to the default"); assert.equal(call.body.temperature, 0.6, "fields the page sent are passed through unchanged");
    assert.deepEqual(call.body.messages, [{ role: "system", content: "You are Iris." }, { role: "user", content: "Hi" }]);
  });
});

test("a Claude model name is sent as is, not streamed, and the model list", async () => {
  await withProxy(async (proxy, gateway) => {
    const r = await fetch(proxy + "/v1/chat/completions", { method: "POST", body: JSON.stringify({ model: "claude-v5.5-sonnet", messages: [{ role: "user", content: "Hi" }] }) }), m = await r.json();
    assert.equal(m.choices[0].message.content, "Hello there."); assert.equal(gateway.seen.at(-1).body.model, "claude-v5.5-sonnet");
    const models = await (await fetch(proxy + "/v1/models")).json(); assert.deepEqual(models.data.map(x => x.id), ["claude-v5.5-haiku", "claude-v5.5-sonnet"]);
  });
});

test("refusals: another site's page, a wrong key, a malformed body, an unknown path", async () => {
  await withProxy(async proxy => {
    const post = (body, headers = {}) => fetch(proxy + "/v1/chat/completions", { method: "POST", headers, body: JSON.stringify(body) });
    assert.equal((await post({ messages: [] }, { origin: "https://elsewhere.example" })).status, 403);
    const local = await post({ messages: [] }, { origin: "http://127.0.0.1:8787" });
    assert.equal(local.status, 200); assert.equal(local.headers.get("access-control-allow-origin"), "http://127.0.0.1:8787");
    assert.equal((await fetch(proxy + "/v1/chat/completions", { method: "POST", body: "not json" })).status, 400);
    assert.equal((await fetch(proxy + "/v1/other")).status, 404);
  });
  await withProxy(async proxy => {
    const r = await fetch(proxy + "/v1/chat/completions", { method: "POST", body: JSON.stringify({ messages: [] }) });
    assert.equal(r.status, 401); assert.ok(!JSON.stringify(await r.json()).includes("wrong-key"));
  }, { apiKey: "wrong-key" });
  assert.throws(() => createProxy({ baseUrl: "", apiKey: "k" }), /AICOMMONS_BASE_URL/); assert.throws(() => createProxy({ baseUrl: "https://x", apiKey: "" }), /AICOMMONS_API_KEY/);
});
