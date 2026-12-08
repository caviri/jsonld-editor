// Shared by the browser tests: where Chrome is, the repository as a plain
// static site (as on GitHub Pages: no collaboration server), and small waits.
import { existsSync, readFileSync } from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const CHROME = [
    process.env.CHROME_PATH,
    "C:/Program Files/Google/Chrome/Application/chrome.exe",
    "C:/Program Files (x86)/Google/Chrome/Application/chrome.exe",
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/usr/bin/google-chrome",
    "/usr/bin/google-chrome-stable",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
].find(p => p && existsSync(p));

export const SKIP = CHROME ? false : "Chrome not found (set CHROME_PATH)";
export const ROOT = path.resolve(fileURLToPath(new URL("../../..", import.meta.url)));
export const sleep = ms => new Promise(r => setTimeout(r, ms));
/** Wait until `fn` (run in the page) returns something truthy. */
export const until = (page, fn, arg, ms = 15000) => page.waitForFunction(fn, { timeout: ms, polling: 50 }, arg);

export async function launch() {
    const puppeteer = (await import("puppeteer-core")).default;
    return puppeteer.launch({ executablePath: CHROME, headless: true, args: process.env.CI ? ["--no-sandbox"] : [] });
}

const TYPES = {
    ".html": "text/html", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css",
    ".json": "application/json", ".jsonld": "application/ld+json", ".wasm": "application/wasm",
    ".svg": "image/svg+xml", ".png": "image/png", ".gif": "image/gif", ".ttl": "text/turtle",
};

/** The repository served as static files on its own port. Returns { base, close }. */
export async function staticSite(host = "127.0.0.1") {
    const site = http.createServer((req, res) => {
        let p;
        try { p = decodeURIComponent(new URL(req.url, "http://x").pathname); } catch (_) { res.writeHead(400); res.end(); return; }
        if (p.endsWith("/")) p += "index.html";
        const file = path.join(ROOT, p);
        if (!file.startsWith(ROOT) || p.startsWith("/server/") || p.startsWith("/.git/") || !existsSync(file)) { res.writeHead(404); res.end(); return; }
        res.writeHead(200, { "Content-Type": TYPES[path.extname(file)] || "application/octet-stream", "Cache-Control": "no-cache" });
        res.end(readFileSync(file));
    });
    await new Promise(r => site.listen(0, "127.0.0.1", r));
    return { base: `http://${host}:${site.address().port}/`, close: () => new Promise(r => { site.closeAllConnections(); site.close(r); }) };
}

/** Where a node of the network graph is on the page (client pixels, rounded). */
export const onScreen = (page, id) => page.evaluate(i => {
    const a = jsonldEditor.graph.getNodeAttributes(i);
    const p = jsonldEditor.sigma.graphToViewport({ x: a.x, y: a.y });
    const r = document.getElementById("graph-container").getBoundingClientRect();
    return { x: Math.round(r.left + p.x), y: Math.round(r.top + p.y) };
}, id);

/** The layout has stopped moving the nodes. */
export const layoutDone = page => until(page, () => document.getElementById("stop-layout").style.display === "none", null, 20000);

/**
 * Open a page of the collaboration server and wait for its sign-in form.
 * The page asks its own server for api/collab/config and gives up after 3 s (js/collab-boot.js):
 * on a machine that is very busy it then starts alone, with no form and no message. That is
 * not what these tests are about, so the page is loaded again (a few times at most).
 */
export async function gotoSignIn(page, url, tries = 3) {
    for (let i = 1; ; i++) {
        await page.goto(url, { waitUntil: "domcontentloaded" });
        const state = await page.waitForFunction(() => {
            if (document.querySelector(".collab-login input[type=text]")) return "form";
            return window.jsonldEditor && jsonldEditor.state.model && !jsonldEditor.app.getCollab() ? "alone" : false;
        }, { polling: 50 });
        if ((await state.jsonValue()) === "form") return;
        if (i >= tries) throw new Error(`${url} started without its collaboration server ${tries} times: api/collab/config took more than 3 s each time`);
    }
}

/**
 * Type into a field of a dialog and check that the field has it. The dialogs of the page focus
 * one of their controls 30 ms after they open: `settled` (run in the page) says when that has
 * happened, so the focus does not move away in the middle of the typing.
 */
export async function fill(page, selector, text, settled) {
    if (settled) await until(page, settled);
    await page.$eval(selector, i => { i.value = ""; });
    await page.type(selector, text);
    const got = await page.$eval(selector, i => i.value);
    if (got !== text) throw new Error(`typed ${JSON.stringify(text)} into ${selector}, the field has ${JSON.stringify(got)}`);
}
