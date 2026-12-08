// End-to-end: undo and redo of the canvas (js/canvas-undo.js) through the real
// page in Chrome: alone (the repository as a static site), with an agent's
// tools, and with two people in a room. The document's own undo is checked
// not to be touched, and not to touch the canvas.
// Run with `npm run test:e2e`; set CHROME_PATH if Chrome is not found.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { startServer } from "../../index.js";
import { SKIP, launch, staticSite, until, sleep, onScreen, layoutDone, gotoSignIn } from "./helpers.js";

const NS = "https://example.org/ontology#";
// One pixel, as a picture on the canvas.
const PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

let browser;
let site;
let server;
let dataDir;

before(async () => {
    if (SKIP) return;
    site = await staticSite();
    dataDir = mkdtempSync(path.join(tmpdir(), "jsonld-undo-"));
    server = await startServer({ env: { EDITOR_PASSWORD: "pw", DATA_DIR: dataDir, PORT: "0", HOST: "127.0.0.1", DEFAULT_DOC: "main" }, quiet: true });
    browser = await launch();
});

after(async () => {
    if (browser) await browser.close();
    if (site) await site.close();
    if (server) await server.stop();
    if (dataDir) rmSync(dataDir, { recursive: true, force: true });
});

// ── Helpers ──

async function settled(page) {
    await layoutDone(page);
    await sleep(450);                      // the camera's own animation after a layout
}

/** A tab with the editor alone: the sample drawn and still, the welcome page closed. */
async function editor(t) {
    const ctx = await browser.createBrowserContext();
    const page = await ctx.newPage();
    await page.setViewport({ width: 1400, height: 900 });
    page.errors = [];
    page.on("pageerror", e => page.errors.push(e.message));
    t.after(() => ctx.close());
    await page.goto(site.base, { waitUntil: "domcontentloaded" });
    await until(page, () => window.jsonldEditor && jsonldEditor.state.model && jsonldEditor.graph.order > 0, null, 30000);
    await page.evaluate(() => jsonldEditor.agents.setSetting("follow", false));
    await until(page, () => document.getElementById("welcome-overlay"));
    await page.evaluate(() => jsonldEditor.app.welcome.close());
    await until(page, () => !document.getElementById("welcome-overlay"));
    await settled(page);
    return page;
}

/** Someone signed in to the room of the collaboration server. */
async function person(t, name, errors) {
    const ctx = await browser.createBrowserContext();
    const page = await ctx.newPage();
    await page.setViewport({ width: 1400, height: 900 });
    page.on("pageerror", e => errors.push(`${name}: ${e.message}`));
    t.after(() => ctx.close());
    await gotoSignIn(page, `http://127.0.0.1:${server.port}/`);
    await page.type(".collab-login input[type=text]", name);
    await page.type(".collab-login input[type=password]", "pw");
    await page.click(".collab-login button[type=submit]");
    await until(page, () => window.jsonldEditor && jsonldEditor.state.model && jsonldEditor.app.getCollab() && jsonldEditor.app.getCollab().ctrl.status() === "connected");
    await page.evaluate(() => jsonldEditor.agents.setSetting("follow", false));
    return page;
}

/** Everything on the canvas of this view, as stored, in order. */
const items = page => page.evaluate(() => JSON.stringify(jsonldEditor.app.getCanvas().items()));
/** Where every node is, exactly. */
const places = page => page.evaluate(() => {
    const g = jsonldEditor.graph;
    return JSON.stringify(g.nodes().sort().map(id => [id, g.getNodeAttribute(id, "x"), g.getNodeAttribute(id, "y")]));
});
const history = page => page.evaluate(() => jsonldEditor.app.getCanvas().history());
const undo = page => page.evaluate(() => jsonldEditor.app.getCanvas().undo());
const redo = page => page.evaluate(() => jsonldEditor.app.getCanvas().redo());
const call = (page, name, input = {}) => page.evaluate((n, i) => jsonldEditor.agents.call(n, i), name, input);
const graphBox = page => page.$eval("#graph-container", e => { const r = e.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; });
const key = async (page, k, shift) => {
    await page.keyboard.down("Control");
    if (shift) await page.keyboard.down("Shift");
    await page.keyboard.press(k);
    if (shift) await page.keyboard.up("Shift");
    await page.keyboard.up("Control");
};
/** A place of the graph area with no node, text or control near it (page pixels). */
async function emptySpot(page) {
    return page.evaluate(() => {
        const r = document.getElementById("graph-container").getBoundingClientRect();
        const g = jsonldEditor.graph;
        const pts = g.nodes().map(id => jsonldEditor.sigma.graphToViewport({ x: g.getNodeAttribute(id, "x"), y: g.getNodeAttribute(id, "y") }));
        let best = null;
        for (let x = 120; x < r.width - 320; x += 20) for (let y = 120; y < r.height - 260; y += 20) {
            const d = Math.min(...pts.map(p => Math.hypot(p.x - x, p.y - y)));
            if (!best || d > best.d) best = { x: Math.round(r.left + x), y: Math.round(r.top + y), d };
        }
        return best;
    });
}
async function drawLine(page, x0, y0) {
    await page.evaluate(() => jsonldEditor.app.getCanvas().setTool("pen"));
    await page.mouse.move(x0, y0);
    await page.mouse.down();
    for (let i = 1; i <= 12; i++) await page.mouse.move(x0 + i * 8, y0 + Math.sin(i / 3) * 20);
    await page.mouse.up();
    await page.evaluate(() => jsonldEditor.app.getCanvas().setTool("select"));
}
async function dragNode(page, id, dx, dy) {
    await page.evaluate(() => jsonldEditor.app.getCanvas().setTool("move"));
    const from = await onScreen(page, id);
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(from.x + dx, from.y + dy, { steps: 6 });
    await page.mouse.up();
    await page.evaluate(() => jsonldEditor.app.getCanvas().setTool("select"));
}
/** Undo every state back to the first, then redo to the last: each must be exactly what it was. */
async function backAndForth(page, states, read, what) {
    for (let i = states.length - 2; i >= 0; i--) {
        const label = await undo(page);
        assert.ok(label, `undo ${i}: a step was undone`);
        assert.equal(await read(page), states[i], `${what}: after undoing “${label}” the state is the one before it`);
    }
    for (let i = 1; i < states.length; i++) {
        const label = await redo(page);
        assert.ok(label, `redo ${i}: a step was redone`);
        assert.equal(await read(page), states[i], `${what}: after redoing “${label}” the state is the one after it`);
    }
}

// ── Alone ──

test("alone: every item action is undone to the exact state before, and redone", { skip: SKIP }, async t => {
    const page = await editor(t);
    const canvas = fn => page.evaluate(fn);
    const spot = await emptySpot(page);
    const states = [await items(page)];
    const labels = [];
    const step = async () => { states.push(await items(page)); labels.push((await history(page)).undo[0]); };
    assert.equal(states[0], "[]");
    assert.deepEqual(await history(page), { undo: [], redo: [] });
    assert.deepEqual(await page.$$eval(".canvas-undo-btn", bs => bs.map(b => b.disabled)), [true, true], "both buttons are disabled with nothing to undo");

    await drawLine(page, spot.x - 60, spot.y - 40);                                   // 1 draw
    await step();
    await page.evaluate(() => jsonldEditor.app.getCanvas().setTool("text"));          // 2 write
    await page.mouse.click(spot.x - 40, spot.y + 30);
    await page.waitForSelector(".canvas-text-input");
    await until(page, () => document.activeElement && document.activeElement.classList.contains("canvas-text-input"));
    await page.keyboard.type("a note");
    await page.keyboard.press("Enter");
    await page.evaluate(() => jsonldEditor.app.getCanvas().setTool("select"));
    await step();
    const ids = await page.evaluate(() => jsonldEditor.graph.nodes().slice(0, 3));
    await page.evaluate(i => { jsonldEditor.app.getCanvas().addRegion({ label: "Group", ids: i }); }, ids);   // 3 region
    await step();
    const media = await page.evaluate(([src, x, y]) => {                               // 4 picture
        const r = document.getElementById("graph-container").getBoundingClientRect();
        return jsonldEditor.app.getCanvas().addMedia({ src, x: x - r.left + 60, y: y - r.top - 20, width: 60 });
    }, [PNG, spot.x, spot.y]);
    assert.ok(media.id, media.why);
    await step();
    await drawLine(page, spot.x - 60, spot.y + 80);                                   // 5 a second line
    await step();
    await page.evaluate(() => jsonldEditor.app.getCanvas().setTool("eraser"));        // 6 erase the first line, one drag
    await page.mouse.move(spot.x - 20, spot.y - 90);
    await page.mouse.down();
    await page.mouse.move(spot.x - 20, spot.y + 5, { steps: 12 });
    await page.mouse.up();
    await page.evaluate(() => jsonldEditor.app.getCanvas().setTool("select"));
    await step();
    assert.equal(JSON.parse(states[6]).length, 4, "the eraser took one line");
    const at = await page.evaluate(() => {                                              // 7 drag the text
        const s = jsonldEditor.app.getCanvas().items().find(x => x.t === "text");
        const p = jsonldEditor.sigma.graphToViewport({ x: s.x, y: s.y });
        const r = document.getElementById("graph-container").getBoundingClientRect();
        return { x: r.left + p.x + 12, y: r.top + p.y + 8 };
    });
    await page.mouse.move(at.x, at.y);
    await page.mouse.down();
    await page.mouse.move(at.x + 70, at.y + 50, { steps: 6 });
    await page.mouse.up();
    await step();
    assert.notEqual(states[7], states[6], "the text moved");
    assert.equal(await canvas(() => jsonldEditor.app.getCanvas().clearDrawings()), 2);  // 8 clear (a line and the text)
    await step();
    assert.deepEqual(JSON.parse(states[8]).map(s => s.t), ["region", "media"]);

    console.log("  steps recorded (alone, items):", JSON.stringify(labels));
    assert.equal(labels.length, 8);
    assert.match(labels[0], /^draw a drawing$/);
    assert.match(labels[1], /^write text “a note”$/);
    assert.match(labels[2], /^add region “Group”$/);
    assert.match(labels[3], /^add a picture$/);
    assert.match(labels[5], /^remove a drawing$/);
    assert.match(labels[6], /^move a text$/);
    assert.match(labels[7], /^clear drawings and text \(2\)$/);
    assert.equal(new Set(states).size, states.length, "every action changed the canvas");

    await backAndForth(page, states, items, "items");
    console.log("  alone, items: 8 undos and 8 redos gave back the exact item lists");

    // The buttons say what the step is, and that the document is something else.
    await undo(page);
    const tips = await page.$$eval(".canvas-undo-btn", bs => bs.map(b => ({ off: b.disabled, tip: b.title })));
    console.log("  tooltips:", JSON.stringify(tips.map(x => x.tip)));
    assert.equal(tips[0].off, false);
    assert.equal(tips[1].off, false);
    assert.match(tips[0].tip, /^Undo: move a text .*document has its own undo/);
    assert.match(tips[1].tip, /^Redo: clear drawings and text \(2\) .*document has its own undo/);

    // A new action clears redo.
    assert.equal((await history(page)).redo.length, 1);
    await drawLine(page, spot.x - 60, spot.y + 110);
    assert.deepEqual((await history(page)).redo, [], "a new action empties redo");
    assert.equal(await redo(page), null);
    // The buttons work.
    const before = await items(page);
    await page.click("#canvas-undo");
    assert.equal(await items(page), states[7], "the ↶ button undid the new line");
    await page.click("#canvas-redo");
    assert.equal(await items(page), before, "the ↷ button drew it again");

    // The stack is capped.
    await page.evaluate(() => { for (let i = 0; i < 130; i++) jsonldEditor.app.getCanvas().drawShape({ type: "path", points: [i, 0, i + 5, 5] }); });
    assert.equal((await history(page)).undo.length, 100);

    assert.deepEqual(page.errors, []);
});

test("alone: node drag, layout, shape, gathered region and saved view are one step each", { skip: SKIP }, async t => {
    const page = await editor(t);
    const node = await page.evaluate(() => jsonldEditor.graph.nodes()[0]);
    const states = [await places(page)];
    const labels = [];
    const step = async () => { states.push(await places(page)); labels.push((await history(page)).undo[0]); };

    await dragNode(page, node, 70, 45);                                                // 1 drag
    await step();
    await page.click("#layout-toggle");                                               // 2 a layout from the menu
    await page.waitForSelector("#layout-menu.visible .layout-menu-item[data-layout=grid]");
    await page.click("#layout-menu .layout-menu-item[data-layout=grid]");
    await settled(page);
    await step();
    const some = await page.evaluate(() => jsonldEditor.graph.nodes().slice(0, 5));    // 3 arrange in a polygon
    assert.equal(await page.evaluate(i => jsonldEditor.app.getCanvas().arrangeInPolygon(i, [0, 0, 300, 0, 300, 300, 0, 300]), some), 5);
    await step();
    await page.evaluate(() => jsonldEditor.app.getCanvas().saveView("squares"));        // (saving is not a step)
    assert.equal((await history(page)).undo.length, 3);
    await page.click("#layout-toggle");                                               // 4 another layout
    await page.waitForSelector("#layout-menu.visible .layout-menu-item[data-layout=circular]");
    await page.click("#layout-menu .layout-menu-item[data-layout=circular]");
    await settled(page);
    await step();
    await page.evaluate(() => jsonldEditor.app.getCanvas().applyView("squares"));       // 5 the saved view
    await until(page, n => jsonldEditor.app.getCanvas().history().undo.length === n, 5);
    await sleep(450);
    await step();
    // A saved view holds the places rounded to a tenth.
    const tenth = s => JSON.stringify(JSON.parse(s).map(([id, x, y]) => [id, Math.round(x * 10) / 10, Math.round(y * 10) / 10]));
    assert.equal(tenth(states[5]), tenth(states[3]), "the saved view put the nodes back where they were saved");
    const regionId = await page.evaluate(i => jsonldEditor.app.getCanvas().addRegion({ label: "Close", ids: i, gather: true }), some.slice(0, 4));   // 6 gather
    assert.ok(regionId);
    await step();
    assert.equal(JSON.parse(await items(page)).length, 1);
    await call(page, "arrange_graph", { layout: "grid" });                              // 7 an agent's layout
    await settled(page);
    await step();
    await page.click("#layout-toggle");                                               // 8 a force layout, to its end
    await page.waitForSelector("#layout-menu.visible .layout-menu-item[data-layout=force]");
    await page.click("#layout-menu .layout-menu-item[data-layout=force]");
    await settled(page);
    await step();

    console.log("  steps recorded (alone, places):", JSON.stringify(labels));
    assert.equal((await history(page)).undo.length, 8, "eight steps, one for each action");
    assert.match(labels[0], /^move node “/);
    assert.match(labels[1], /^layout “grid” \(\d+ nodes\)$/);
    assert.match(labels[2], /^arrange 5 nodes in a shape$/);
    assert.match(labels[3], /^layout “circular”/);
    assert.match(labels[4], /^saved view “squares”$/);
    assert.match(labels[5], /^gather 4 nodes into region “Close”$/);
    assert.match(labels[6], /^layout “grid”/);
    assert.match(labels[7], /^layout “force”/);
    assert.equal(new Set(states.slice(0, 5)).size, 5);

    // Undoing "gather" takes the region away too, and redoing brings both back.
    for (let i = states.length - 2; i >= 0; i--) {
        const label = await undo(page);
        assert.equal(await places(page), states[i], `places: after undoing “${label}”`);
        assert.equal(JSON.parse(await items(page)).length, i >= 6 ? 1 : 0, `the region is ${i >= 6 ? "there" : "gone"} after undoing “${label}”`);
    }
    for (let i = 1; i < states.length; i++) {
        const label = await redo(page);
        assert.equal(await places(page), states[i], `places: after redoing “${label}”`);
        assert.equal(JSON.parse(await items(page)).length, i >= 6 ? 1 : 0);
    }
    console.log("  alone, places: 8 undos and 8 redos gave back the exact node places");

    // A change of the document that draws the graph again is not a step, and what is kept alone follows the undo.
    await undo(page);
    await sleep(700);
    const kept = await page.evaluate(() => JSON.parse(localStorage.getItem(`jsonld-editor:workspace:${jsonldEditor.app.getFileName()}`)));
    const now = JSON.parse(states[7]);
    assert.ok(now.every(([id, x, y]) => Math.abs(kept.pos.instances[id][0] - x) < 0.06 && Math.abs(kept.pos.instances[id][1] - y) < 0.06), "the places kept in this browser are those after the undo");
    const n = (await history(page)).undo.length;
    assert.equal((await call(page, "quick_add", { classes: ["Undo test class"] })).ok, true);
    await settled(page);
    assert.equal((await history(page)).undo.length, n, "an edit of the document adds no canvas step");
    assert.deepEqual(page.errors, []);
});

test("alone: Ctrl+Z belongs to the source editor there and to the canvas on the graph", { skip: SKIP }, async t => {
    const page = await editor(t);
    const spot = await emptySpot(page);
    const docText = () => page.evaluate(() => JSON.stringify(jsonldEditor.state.doc));
    const doc0 = await docText();
    assert.equal((await call(page, "quick_add", { classes: ["Keyboard class"] })).ok, true);
    await settled(page);
    const doc1 = await docText();
    assert.notEqual(doc1, doc0);
    await drawLine(page, spot.x - 60, spot.y);
    await drawLine(page, spot.x - 60, spot.y + 40);
    assert.equal(JSON.parse(await items(page)).length, 2);

    // On the graph: the canvas, not the document.
    await key(page, "z");
    assert.equal(JSON.parse(await items(page)).length, 1, "Ctrl+Z on the graph undid the last line");
    assert.equal(await docText(), doc1, "…and left the document alone");
    await key(page, "z", true);
    assert.equal(JSON.parse(await items(page)).length, 2, "Ctrl+Shift+Z drew it again");
    await key(page, "z");
    await key(page, "y");
    assert.equal(JSON.parse(await items(page)).length, 2, "Ctrl+Y too");
    assert.equal(await docText(), doc1);

    // In the source editor: the document, not the canvas.
    await page.evaluate(() => { if (document.getElementById("jsonld-editor-wrapper").classList.contains("collapsed")) document.getElementById("jsonld-editor-toggle").click(); });
    await page.waitForSelector("#jsonld-editor-main .CodeMirror");
    await sleep(400);
    await page.evaluate(() => document.querySelector("#jsonld-editor-main .CodeMirror").CodeMirror.focus());
    await until(page, () => document.activeElement && document.activeElement.closest(".CodeMirror"));
    const stack = await history(page);
    await key(page, "z");
    await until(page, d => JSON.stringify(jsonldEditor.state.doc) === d, doc0);
    assert.equal(JSON.parse(await items(page)).length, 2, "Ctrl+Z in the source editor undid the document and left the canvas alone");
    assert.deepEqual(await history(page), stack);
    await key(page, "y");
    await until(page, d => JSON.stringify(jsonldEditor.state.doc) === d, doc1);
    assert.equal(JSON.parse(await items(page)).length, 2);
    console.log("  keyboard: Ctrl+Z on the graph changed only the canvas; in the source editor only the document");

    // The focus is in the source editor and the person draws: the graph has the keys from then on.
    await page.evaluate(() => document.querySelector("#jsonld-editor-main .CodeMirror").CodeMirror.focus());
    await until(page, () => document.activeElement && document.activeElement.closest(".CodeMirror"));
    const free = await emptySpot(page);
    await drawLine(page, free.x - 60, free.y + 70);
    assert.equal(JSON.parse(await items(page)).length, 3);
    await key(page, "z");
    assert.equal(JSON.parse(await items(page)).length, 2, "drawing took the focus from the source editor: Ctrl+Z undid the line");
    assert.equal(await docText(), doc1, "…and not the document");

    // In a text field nothing of the canvas is undone either.
    await page.evaluate(() => jsonldEditor.app.getCanvas().setTool("text"));
    const free2 = await emptySpot(page);
    await page.mouse.click(free2.x, free2.y + 90);
    await page.waitForSelector(".canvas-text-input");
    await until(page, () => document.activeElement && document.activeElement.classList.contains("canvas-text-input"));
    await page.keyboard.type("abc");
    await key(page, "z");
    assert.equal(JSON.parse(await items(page)).length, 2, "Ctrl+Z while typing a text on the canvas is the field's own");
    await page.keyboard.press("Escape");
    await page.evaluate(() => jsonldEditor.app.getCanvas().setTool("select"));

    // The right-click menu has both, with the step's name.
    await page.mouse.click(free2.x + 150, free2.y - 60, { button: "right" });
    await page.waitForSelector(".canvas-menu");
    const menu = await page.$$eval(".canvas-menu-item[data-canvas-undo]", bs => bs.map(b => ({ text: b.querySelector(".canvas-menu-label").textContent, off: b.disabled, tip: b.title })));
    console.log("  menu:", JSON.stringify(menu));
    assert.deepEqual(menu.map(m => m.text), ["Undo: draw a drawing", "Redo: draw a drawing"]);
    assert.deepEqual(menu.map(m => m.off), [false, false]);
    assert.match(menu[0].tip, /document has its own undo/);
    await page.evaluate(() => document.querySelector(".canvas-menu-item[data-canvas-undo=undo]").click());
    assert.equal(JSON.parse(await items(page)).length, 1, "the menu's Undo took the last line away");
    assert.deepEqual(page.errors, []);
});

test("alone: what an agent drew and arranged is undone by the person", { skip: SKIP }, async t => {
    const page = await editor(t);
    const names = await page.evaluate(() => jsonldEditor.graph.nodes().slice(0, 4));
    const p0 = await places(page);
    const i0 = await items(page);
    const drawn = await call(page, "draw_on_canvas", { shapes: [{ type: "circle", around: names.slice(0, 2) }, { type: "arrow", from: names[0], to: names[1] }] });
    assert.equal(drawn.ok, true, JSON.stringify(drawn));
    const i1 = await items(page);
    assert.equal(JSON.parse(i1).length, 2);
    const arranged = await call(page, "arrange_in_polygon", { nodes: names, polygon: [[0, 0], [400, 0], [400, 400], [0, 400]] });
    assert.equal(arranged.ok, true, JSON.stringify(arranged));
    await sleep(500);
    const p1 = await places(page);
    assert.notEqual(p1, p0);
    assert.equal(JSON.parse(await items(page)).length, 3, "the outline of the shape");
    const note = await call(page, "add_canvas_note", { near: names[0], text: "from the agent" });
    assert.equal(note.ok, true);
    const region = await call(page, "draw_region", { label: "Agents", nodes: names.slice(0, 2) });
    assert.equal(region.ok, true, JSON.stringify(region));
    const h = await history(page);
    console.log("  steps recorded (agent):", JSON.stringify(h.undo));
    assert.equal(h.undo.length, 6);

    // The person presses Ctrl+Z on the graph, six times.
    const spot = await emptySpot(page);
    await page.mouse.click(spot.x, spot.y);
    for (let i = 0; i < 3; i++) await key(page, "z");            // the region, the note, the outline
    assert.equal(JSON.parse(await items(page)).length, 2);
    assert.equal(await places(page), p1);
    await key(page, "z");                                         // the nodes moved into the shape
    assert.equal(await places(page), p0, "the nodes are back where they were before arrange_in_polygon");
    assert.equal(await items(page), i1);
    await key(page, "z");
    await key(page, "z");
    assert.equal(await items(page), i0, "what draw_on_canvas drew is gone");
    assert.deepEqual((await history(page)).undo, []);
    console.log("  agent: draw_on_canvas, arrange_in_polygon, add_canvas_note and draw_region were undone with Ctrl+Z");
    assert.deepEqual(page.errors, []);
});

// ── Two people in a room ──

test("in a room: only my own steps, and what someone else changed since stays", { skip: SKIP }, async t => {
    const errors = [];
    const alice = await person(t, "Alice", errors);
    const bob = await person(t, "Bob", errors);
    await layoutDone(alice);
    await layoutDone(bob);
    await sleep(1200);
    const count = page => page.evaluate(() => jsonldEditor.app.getCanvas().items().length);
    const where = (page, id) => page.evaluate(i => { const a = jsonldEditor.graph.getNodeAttributes(i); return [Math.round(a.x * 10) / 10, Math.round(a.y * 10) / 10]; }, id);
    const node = `${NS}ResearchProject`;

    await t.test("A draws, A undoes: the stroke goes for B too; redo brings it back as it was", async () => {
        await alice.bringToFront();
        const spot = await emptySpot(alice);
        await drawLine(alice, spot.x - 60, spot.y);
        await until(bob, () => jsonldEditor.app.getCanvas().items().length === 1);
        const drawn = await items(alice);
        assert.equal(JSON.parse(drawn)[0].by, "Alice");
        assert.deepEqual(await history(bob), { undo: [], redo: [] }, "Bob has nothing to undo: the step is Alice's");
        await key(alice, "z");
        assert.equal(await count(alice), 0);
        await until(bob, () => jsonldEditor.app.getCanvas().items().length === 0);
        console.log("  room: Alice's undo removed her stroke on Bob's screen");
        await key(alice, "z", true);
        await until(bob, () => jsonldEditor.app.getCanvas().items().length === 1);
        assert.equal(await items(alice), drawn);
        assert.equal(await items(bob), drawn, "the same stroke, with her name, for both");
    });

    await t.test("A draws, B erases it, A undoes: the step is skipped and nothing breaks", async () => {
        assert.equal(await bob.evaluate(() => jsonldEditor.app.getCanvas().clearDrawings()), 1);
        await until(alice, () => jsonldEditor.app.getCanvas().items().length === 0);
        assert.deepEqual((await history(alice)).undo, ["draw a drawing"]);
        assert.equal(await undo(alice), null, "nothing was undone");
        assert.deepEqual(await history(alice), { undo: [], redo: [] }, "the step is gone, not moved to redo");
        assert.equal(await count(alice), 0);
        assert.equal(await count(bob), 0);
        // Bob can undo his own erasing: the stroke comes back for both, still Alice's.
        assert.equal(await undo(bob), "clear drawings and text (1)");
        await until(alice, () => jsonldEditor.app.getCanvas().items().length === 1);
        assert.equal(JSON.parse(await items(alice))[0].by, "Alice", "put back with the name of who drew it");
        assert.equal(await redo(bob), "clear drawings and text (1)");
        await until(alice, () => jsonldEditor.app.getCanvas().items().length === 0);
        console.log("  room: the stroke Bob erased made Alice's undo a no-op; Bob's own undo put it back");
    });

    await t.test("A moves a node, B moves it again, A undoes: B's place stays", async () => {
        await alice.bringToFront();
        const start = await where(alice, node);
        await dragNode(alice, node, 60, 40);
        const mine = await where(alice, node);
        assert.notDeepEqual(mine, start);
        await until(bob, ([id, p]) => { const a = jsonldEditor.graph.getNodeAttributes(id); return Math.abs(a.x - p[0]) < 0.2 && Math.abs(a.y - p[1]) < 0.2; }, [node, mine]);
        await bob.bringToFront();
        await dragNode(bob, node, -90, 30);
        const his = await where(bob, node);
        await until(alice, ([id, p]) => { const a = jsonldEditor.graph.getNodeAttributes(id); return Math.abs(a.x - p[0]) < 0.2 && Math.abs(a.y - p[1]) < 0.2; }, [node, his]);
        await alice.bringToFront();
        assert.equal((await history(alice)).undo.length, 1);
        assert.equal(await undo(alice), null, "Alice's move is not undone over Bob's");
        await sleep(400);
        assert.deepEqual(await where(alice, node), his);
        assert.deepEqual(await where(bob, node), his);
        console.log("  room: after Bob moved the node again, Alice's undo left it where Bob put it", JSON.stringify({ start, mine, his }));
        // Bob undoes his own move: the node is back where Alice had put it, for both.
        assert.match(await undo(bob), /^move node “/);
        await until(alice, ([id, p]) => { const a = jsonldEditor.graph.getNodeAttributes(id); return Math.abs(a.x - p[0]) < 0.2 && Math.abs(a.y - p[1]) < 0.2; }, [node, mine]);
        assert.deepEqual(await where(bob, node), mine);
    });

    await t.test("A moves a node and undoes it with nobody in between: it is back for both", async () => {
        await alice.bringToFront();
        const start = await where(alice, node);
        await dragNode(alice, node, 50, -40);
        const mine = await where(alice, node);
        await until(bob, ([id, p]) => { const a = jsonldEditor.graph.getNodeAttributes(id); return Math.abs(a.x - p[0]) < 0.2 && Math.abs(a.y - p[1]) < 0.2; }, [node, mine]);
        await key(alice, "z");
        assert.deepEqual(await where(alice, node), start);
        await until(bob, ([id, p]) => { const a = jsonldEditor.graph.getNodeAttributes(id); return Math.abs(a.x - p[0]) < 0.2 && Math.abs(a.y - p[1]) < 0.2; }, [node, start]);
        // Ctrl+Z on the graph did not undo anything of the document.
        assert.equal(await alice.evaluate(() => jsonldEditor.app.getCollab().ctrl.status()), "connected");
    });

    await t.test("Ctrl+Z on the graph leaves the room's document alone", async () => {
        const docOf = page => page.evaluate(() => JSON.stringify(jsonldEditor.state.doc));
        const doc0 = await docOf(alice);
        assert.equal((await call(alice, "quick_add", { classes: ["Room undo class"] })).ok, true);
        await until(bob, () => JSON.stringify(jsonldEditor.state.doc).includes("Room undo class"));
        await layoutDone(alice);
        await sleep(600);
        const doc1 = await docOf(alice);
        assert.notEqual(doc1, doc0);
        const spot = await emptySpot(alice);
        await drawLine(alice, spot.x - 60, spot.y);
        await until(bob, () => jsonldEditor.app.getCanvas().items().length === 1);
        await key(alice, "z");
        await until(bob, () => jsonldEditor.app.getCanvas().items().length === 0);
        await sleep(300);
        assert.equal(await docOf(alice), doc1, "the canvas step was undone, the document was not");
        assert.equal(await docOf(bob), doc1);
        // With no canvas step left, the same keys are the room's undo of my document changes, as before.
        assert.deepEqual((await history(alice)).undo, []);
        await key(alice, "z");
        await until(bob, d => JSON.stringify(jsonldEditor.state.doc) === d, doc0);
        assert.equal(await docOf(alice), doc0, "nothing on the canvas to undo: Ctrl+Z undid my document change");
        console.log("  room: Ctrl+Z on the graph undid Alice's stroke and not her document edit");
    });

    assert.deepEqual(errors, []);
});
