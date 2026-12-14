// Shared by the browser tests: a static server on a free port and headless Chromium with software GL.
import { chromium } from "playwright";
import { startServer } from "../scripts/serve.mjs";

export const GL_ARGS = ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist", "--autoplay-policy=no-user-gesture-required"];

/** @returns {Promise<{ url: string, browser: import("playwright").Browser, close: () => Promise<void> }>} url ends with "/" and is the repository root. */
export async function start(extraArgs = []) {
  const server = await startServer({ port: 0, base: "/" });
  const browser = await chromium.launch({ args: [...GL_ARGS, ...extraArgs] });
  return { url: server.url, browser, close: async () => { await browser.close(); await server.close(); } };
}

/** A page that fails the test on an uncaught error; console errors are collected in page.errors. */
export async function openPage(browser, url, viewport = { width: 900, height: 700 }) {
  const page = await browser.newPage({ viewport });
  page.errors = [];
  page.on("pageerror", e => page.errors.push(String(e.message || e)));
  page.on("console", m => { if (m.type() === "error") page.errors.push(m.text()); });
  await page.goto(url);
  return page;
}
