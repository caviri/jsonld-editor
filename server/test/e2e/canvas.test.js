// End-to-end: the canvas tools (js/canvas.js) with two people in real
// browsers: the same node places for everyone, drawings, each other's mouse,
// the right-click menu, "cast my view" and the selection pulse.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { startServer } from "../../index.js";

const CHROME = [
    process.env.CHROME_PATH,
    "C:/Program Files/Google/Chrome/Application/chrome.exe",
    "C:/Program Files (x86)/Google/Chrome/Application/chrome.exe",
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/usr/bin/google-chrome",
    "/usr/bin/google-chrome-stable",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
].find(p => p && existsSync(p));

const NS = "https://example.org/ontology#";
let app;
let browser;
let base;
let dataDir;
const errors = [];

before(async () => {
    if (!CHROME) return;
    const puppeteer = (await import("puppeteer-core")).default;
    dataDir = mkdtempSync(path.join(tmpdir(), "jsonld-canvas-"));
    app = await startServer({ env: { EDITOR_PASSWORD: "pw", DATA_DIR: dataDir, PORT: "0", HOST: "127.0.0.1", DEFAULT_DOC: "main" }, quiet: true });
    base = `http://127.0.0.1:${app.port}/`;
    browser = await puppeteer.launch({ executablePath: CHROME, headless: true, args: process.env.CI ? ["--no-sandbox"] : [] });
});

after(async () => {
    if (browser) await browser.close();
    if (app) await app.stop();
    if (dataDir) rmSync(dataDir, { recursive: true, force: true });
});

const until = (page, fn, arg, ms = 10000) => page.waitForFunction(fn, { timeout: ms, polling: 50 }, arg);
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function person(name) {
    const ctx = await browser.createBrowserContext();
    const page = await ctx.newPage();
    await page.setViewport({ width: 1400, height: 900 });
    page.on("pageerror", e => errors.push(`${name}: ${e.message}`));
    await page.goto(base, { waitUntil: "domcontentloaded" });
    await page.waitForSelector(".collab-login input[type=text]");
    await page.type(".collab-login input[type=text]", name);
    await page.type(".collab-login input[type=password]", "pw");
    await page.click(".collab-login button[type=submit]");
    await until(page, () => window.jsonldEditor && jsonldEditor.state.model && jsonldEditor.app.getCollab() && jsonldEditor.app.getCollab().ctrl.status() === "connected");
    return page;
}
const places = page => page.evaluate(() => {
    const g = jsonldEditor.graph;
    return Object.fromEntries(g.nodes().sort().map(id => [id, [Math.round(g.getNodeAttribute(id, "x") * 10) / 10, Math.round(g.getNodeAttribute(id, "y") * 10) / 10]]));
});
/** Where a node is on the page (client pixels). */
const onScreen = (page, id) => page.evaluate(i => {
    const a = jsonldEditor.graph.getNodeAttributes(i);
    const p = jsonldEditor.sigma.graphToViewport({ x: a.x, y: a.y });
    const r = document.getElementById("graph-container").getBoundingClientRect();
    return { x: r.left + p.x, y: r.top + p.y };
}, id);
const layoutDone = page => until(page, () => document.getElementById("stop-layout").style.display === "none", null, 20000);

test("the canvas: shared places, drawing, mice, the menu, casting a view", { skip: CHROME ? false : "Chrome not found (set CHROME_PATH)" }, async t => {
    const alice = await person("Alice");
    await layoutDone(alice);
    const bob = await person("Bob");
    await layoutDone(bob);

    await t.test("everyone has the nodes in the same places", async () => {
        await until(bob, () => jsonldEditor.graph.order > 0);
        await sleep(1200);
        assert.deepEqual(await places(bob), await places(alice));
    });

    await t.test("moving a node moves it for the other person", async () => {
        await alice.bringToFront();
        await alice.click("#toggle-drag");
        await until(alice, () => jsonldEditor.app.getCanvas().getTool() === "move");
        const from = await onScreen(alice, `${NS}ResearchProject`);
        await alice.mouse.move(from.x, from.y);
        await alice.mouse.down();
        await alice.mouse.move(from.x + 60, from.y + 40, { steps: 6 });
        await alice.mouse.up();
        const mine = (await places(alice))[`${NS}ResearchProject`];
        await until(bob, ([id, p]) => {
            const a = jsonldEditor.graph.getNodeAttributes(id);
            return Math.abs(a.x - p[0]) < 0.2 && Math.abs(a.y - p[1]) < 0.2;
        }, [`${NS}ResearchProject`, mine]);
        await alice.click("#toggle-drag");
        await until(alice, () => jsonldEditor.app.getCanvas().getTool() === "select");
    });

    await t.test("a drawing is shared, and erased for both", async () => {
        await alice.click("#toggle-draw");
        const box = await alice.$eval("#graph-container", e => { const r = e.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; });
        const x0 = box.x + box.w * 0.3;
        const y0 = box.y + box.h * 0.6;
        await alice.mouse.move(x0, y0);
        await alice.mouse.down();
        for (let i = 1; i <= 20; i++) await alice.mouse.move(x0 + i * 8, y0 + Math.sin(i / 3) * 30);
        await alice.mouse.up();
        assert.equal(await alice.evaluate(() => jsonldEditor.app.getCanvas().drawings()), 1);
        await until(bob, () => jsonldEditor.app.getCanvas().drawings() === 1);
        // Bob's layer really has ink on it.
        await bob.bringToFront();
        await sleep(200);
        const painted = await bob.evaluate(() => {
            const c = document.getElementById("ink-layer");
            const d = c.getContext("2d").getImageData(0, 0, c.width, c.height).data;
            let n = 0;
            for (let i = 3; i < d.length; i += 4) if (d[i] > 0) n += 1;
            return n;
        });
        assert.ok(painted > 200, `ink pixels on Bob's canvas: ${painted}`);

        // Alice erases it by dragging over it.
        await alice.bringToFront();
        await alice.evaluate(() => jsonldEditor.app.getCanvas().setTool("eraser"));
        await alice.mouse.move(x0 + 80, y0 - 60);
        await alice.mouse.down();
        await alice.mouse.move(x0 + 80, y0 + 60, { steps: 12 });
        await alice.mouse.up();
        assert.equal(await alice.evaluate(() => jsonldEditor.app.getCanvas().drawings()), 0);
        await until(bob, () => jsonldEditor.app.getCanvas().drawings() === 0);
        await alice.keyboard.press("Escape");
        assert.equal(await alice.evaluate(() => jsonldEditor.app.getCanvas().getTool()), "select");
    });

    await t.test("each sees the other's mouse, over the same thing", async () => {
        const at = await onScreen(alice, `${NS}ResearchProject`);
        await alice.mouse.move(at.x + 30, at.y + 30);
        await alice.mouse.move(at.x, at.y);
        await bob.bringToFront();
        await until(bob, () => document.querySelector(".remote-cursor .remote-cursor-name") && document.querySelector(".remote-cursor .remote-cursor-name").textContent === "Alice");
        await sleep(250);
        const seen = await bob.evaluate(() => { const r = document.querySelector(".remote-cursor").getBoundingClientRect(); return { x: r.left, y: r.top }; });
        const node = await onScreen(bob, `${NS}ResearchProject`);
        assert.ok(Math.abs(seen.x - node.x) < 6 && Math.abs(seen.y - node.y) < 6, `Alice's mouse on Bob's screen ${JSON.stringify(seen)} vs the node ${JSON.stringify(node)}`);
    });

    await t.test("right-click: tools, and a new class lands where the mouse was", async () => {
        await alice.bringToFront();
        const box = await alice.$eval("#graph-container", e => { const r = e.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; });
        const px = Math.round(box.x + box.w * 0.25);
        const py = Math.round(box.y + box.h * 0.3);
        await alice.mouse.click(px, py, { button: "right" });
        await alice.waitForSelector(".canvas-menu");
        const labels = await alice.$$eval(".canvas-menu-item .canvas-menu-label", els => els.map(e => e.textContent));
        for (const l of ["New class…", "New instance…", "New property…", "Select and pan", "Move nodes", "Draw", "Erase drawings", "Cast my view to everyone…"]) assert.ok(labels.includes(l), `${l} in ${labels}`);
        await alice.evaluate(() => [...document.querySelectorAll(".canvas-menu-item")].find(b => b.textContent.includes("Draw")).click());
        assert.equal(await alice.evaluate(() => jsonldEditor.app.getCanvas().getTool()), "pen");
        assert.equal(await alice.$(".canvas-menu"), null);

        // The menu also opens while the pen is held; "New class…" opens the workbench form.
        await alice.mouse.click(px, py, { button: "right" });
        await alice.waitForSelector(".canvas-menu");
        await alice.evaluate(() => [...document.querySelectorAll(".canvas-menu-item")].find(b => b.textContent.includes("Select and pan")).click());
        await alice.mouse.click(px, py, { button: "right" });
        await alice.waitForSelector(".canvas-menu");
        const want = await alice.evaluate(([x, y]) => { const r = document.getElementById("graph-container").getBoundingClientRect(); return jsonldEditor.sigma.viewportToGraph({ x: x - r.left, y: y - r.top }); }, [px, py]);
        await alice.evaluate(() => [...document.querySelectorAll(".canvas-menu-item")].find(b => b.textContent.includes("New class…")).click());
        await until(alice, () => !document.getElementById("workbench-wrapper").classList.contains("collapsed"));
        // Creating it (as the form's Create button does) puts it at that place, for Bob too.
        await alice.evaluate(ns => jsonldEditor.app.createTerm({ kind: "C", iri: `${ns}Placed`, label: "Placed", namespace: ns }), NS);
        await until(alice, iri => jsonldEditor.graph.hasNode(iri), `${NS}Placed`);
        const got = await alice.evaluate(iri => { const a = jsonldEditor.graph.getNodeAttributes(iri); return { x: a.x, y: a.y }; }, `${NS}Placed`);
        assert.ok(Math.abs(got.x - want.x) < 1 && Math.abs(got.y - want.y) < 1, `placed at ${JSON.stringify(got)}, wanted ${JSON.stringify(want)}`);
        await until(bob, ([iri, p]) => jsonldEditor.graph.hasNode(iri) && Math.abs(jsonldEditor.graph.getNodeAttribute(iri, "x") - p.x) < 0.2 && Math.abs(jsonldEditor.graph.getNodeAttribute(iri, "y") - p.y) < 0.2, [`${NS}Placed`, got]);
        await sleep(300);
        assert.deepEqual(await places(bob), await places(alice));
    });

    await t.test("cast my view: a pop-up first, then the other person's view follows, and can go back", async () => {
        await bob.evaluate(() => jsonldEditor.sigma.getCamera().setState({ x: 0.2, y: 0.8, ratio: 2 }));
        const bobBefore = await bob.evaluate(() => jsonldEditor.sigma.getCamera().getState());
        await alice.bringToFront();
        await alice.evaluate(() => jsonldEditor.sigma.getCamera().setState({ x: 0.6, y: 0.4, ratio: 0.5, angle: 0 }));
        await alice.evaluate(() => jsonldEditor.app.getCanvas().castView());
        await alice.waitForSelector(".canvas-cast-modal");
        assert.match(await alice.$eval(".canvas-cast-modal", e => e.textContent), /You are going to cast your view.*Bob will see the graph as you see it now/s);
        await sleep(300);
        assert.deepEqual(await bob.evaluate(() => jsonldEditor.sigma.getCamera().getState()), bobBefore, "nothing moves before the confirmation");
        await alice.click("#cast-confirm");
        await bob.bringToFront();
        await until(bob, () => { const s = jsonldEditor.sigma.getCamera().getState(); return Math.abs(s.x - 0.6) < 0.01 && Math.abs(s.y - 0.4) < 0.01 && Math.abs(s.ratio - 0.5) < 0.01; });
        assert.match(await bob.$eval("#cast-notice", e => e.textContent), /Alice cast their view to you/);
        await bob.evaluate(() => [...document.querySelectorAll("#cast-notice button")].find(b => b.textContent === "Back to my view").click());
        await until(bob, () => { const s = jsonldEditor.sigma.getCamera().getState(); return Math.abs(s.x - 0.2) < 0.01 && Math.abs(s.ratio - 2) < 0.01; });
    });

    await t.test("a selection pulses on both screens", async () => {
        const count = page => page.evaluate(() => {
            const c = document.getElementById("ink-layer");
            const d = c.getContext("2d").getImageData(0, 0, c.width, c.height).data;
            let n = 0;
            for (let i = 3; i < d.length; i += 4) if (d[i] > 0) n += 1;
            return n;
        });
        await bob.evaluate(() => jsonldEditor.sigma.getCamera().setState({ x: 0.5, y: 0.5, ratio: 1, angle: 0 }));
        await sleep(300);
        assert.equal(await count(bob), 0);
        await alice.evaluate(iri => jsonldEditor.app.selectNode(iri), `${NS}ResearchProject`);
        await bob.bringToFront();
        await until(bob, () => {
            const c = document.getElementById("ink-layer");
            const d = c.getContext("2d").getImageData(0, 0, c.width, c.height).data;
            for (let i = 3; i < d.length; i += 4) if (d[i] > 0) return true;
            return false;
        }, null, 5000);
        await sleep(900);
        assert.equal(await count(bob), 0, "the ring is gone after the pulse");
    });

    assert.deepEqual(errors, []);
});
