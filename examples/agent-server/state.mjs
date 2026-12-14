#!/usr/bin/env node
// Tell the avatar whether the agent is working:  node state.mjs thinking | idle
// Made for hooks: it prints nothing, never fails (exit 0 even when the server is down) and gives up after 2 seconds.
const mode = process.argv[2];
if (mode !== "thinking" && mode !== "idle") { console.error("usage: node state.mjs thinking|idle"); process.exit(2); }
const base = (process.env.AVATAR_URL || "http://127.0.0.1:8766").replace(/\/+$/, ""), token = process.env.AVATAR_TOKEN;
try {
  await fetch(base + "/v1/state", {
    method: "POST", signal: AbortSignal.timeout(2000),
    headers: { "Content-Type": "application/json", ...(token ? { Authorization: "Bearer " + token } : {}) },
    body: JSON.stringify({ thinking: mode === "thinking" }),
  });
} catch { /* no server: a status light must never break the agent */ }
