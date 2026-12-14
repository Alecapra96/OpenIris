// Shared by tests/agent-server.test.mjs and tests/fillers.test.mjs: start the example server as its own process,
// follow its event stream, run the small command-line helpers.
import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const sleep = ms => new Promise(r => setTimeout(r, ms));

/** Start examples/agent-server/server.mjs on a free port. Resolves to { url, pid, stop }. stop() kills exactly that process. */
export function startServerProcess(args = [], env = {}) {
  const child = spawn(process.execPath, [path.join(REPO, "examples/agent-server/server.mjs"), "--port", "0", ...args], { env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "pipe"] });
  return new Promise((resolve, reject) => {
    let out = "", err = "";
    child.stderr.on("data", d => { err += d; });
    child.on("exit", code => reject(new Error(`the server exited with ${code}: ${err}`)));
    child.stdout.on("data", d => {
      out += d;
      const m = /avatar page: (http:\/\/\S+)/.exec(out);
      if (m && out.includes("listening")) resolve({ url: m[1], pid: child.pid, stop: () => new Promise(r => { child.removeAllListeners("exit"); child.once("exit", r); process.kill(child.pid, "SIGTERM"); }) });
    });
  });
}

/** Follow GET /v1/events. events: everything received so far; wait(pred, ms) resolves to the first match (also among those already received after `from`). */
export function followEvents(url) {
  const events = [], waiters = [], ctl = new AbortController();
  (async () => {
    const res = await fetch(url + "v1/events", { signal: ctl.signal }), dec = new TextDecoder(); let buf = "";
    for await (const chunk of res.body) {
      buf += dec.decode(chunk, { stream: true });
      for (let nl; (nl = buf.indexOf("\n")) >= 0;) {
        const line = buf.slice(0, nl); buf = buf.slice(nl + 1);
        if (!line.startsWith("data: ")) continue;
        const e = JSON.parse(line.slice(6)); events.push(e);
        for (const w of [...waiters]) if (w.pred(e)) { waiters.splice(waiters.indexOf(w), 1); w.resolve(e); }
      }
    }
  })().catch(() => {});
  return {
    events, close: () => ctl.abort(),
    wait(pred, ms = 20000, from = 0) {
      const had = events.slice(from).find(pred); if (had) return Promise.resolve(had);
      return new Promise((resolve, reject) => { const w = { pred, resolve }; waiters.push(w); setTimeout(() => { const i = waiters.indexOf(w); if (i >= 0) { waiters.splice(i, 1); reject(new Error("no such event within " + ms + " ms; got: " + JSON.stringify(events.slice(from).map(e => e.type)))); } }, ms); });
    },
  };
}

export const api = (url, route, body, method = body === undefined ? "GET" : "POST") =>
  fetch(url + route, { method, ...(body !== undefined ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {}) })
    .then(async r => ({ status: r.status, body: await r.json().catch(() => null) }));

/** Run a command to its end. Resolves to { code, out, err }. */
export function run(cmd, args, { env = {}, input, cwd = REPO, timeoutMs = 20000 } = {}) {
  return new Promise(resolve => {
    const c = spawn(cmd, args, { cwd, env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1", ...env }, stdio: ["pipe", "pipe", "pipe"] });   // no __pycache__ left in the examples
    let out = "", err = ""; c.stdout.on("data", d => { out += d; }); c.stderr.on("data", d => { err += d; });
    const t = setTimeout(() => c.kill(), timeoutMs);
    c.on("exit", code => { clearTimeout(t); resolve({ code, out, err }); });
    c.stdin.end(input ?? "");
  });
}

/** Open the avatar page with the tiny model and press Start. */
export async function openAvatarPage(browser, openPage, url, extra = "") {
  const page = await openPage(browser, `${url}examples/agent-server/?quality=tiny${extra}`, { width: 480, height: 760 });
  await page.waitForFunction(() => !document.getElementById("start").disabled, null, { timeout: 120000 });
  await page.click("#start");
  await page.waitForFunction(() => document.getElementById("status").textContent === "Ready", null, { timeout: 20000 });
  return page;
}

/** The largest mouth opening seen while `ms` pass (the speech controls of the viewer, 0..1). */
export const mouthPeak = (page, ms) => page.evaluate(async ms => {
  const v = window.avatar.viewer, names = ["ah", "wide", "oo", "ee", "mid"]; let peak = 0; const t0 = performance.now();
  while (performance.now() - t0 < ms) { for (const c of v.controls) if (names.includes(c.name)) peak = Math.max(peak, c.value); await new Promise(r => requestAnimationFrame(r)); }
  return peak;
}, ms);
