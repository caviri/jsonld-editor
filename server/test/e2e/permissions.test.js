// End-to-end: permissions in real browsers. A guest who "can only look" (a
// read-only guest link) next to an editor in the same room, and "Agents
// propose, I approve" (an agent's edit waits for the person's answer).
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { startServer } from "../../index.js";
import { CHROME, SKIP, launch, until, sleep, gotoSignIn, layoutDone } from "./helpers.js";

let app;
let browser;
let base;
let dataDir;
const errors = [];

before(async () => {
    if (!CHROME) return;
    dataDir = mkdtempSync(path.join(tmpdir(), "jsonld-permissions-"));
    app = await startServer({ env: { EDITOR_PASSWORD: "pw", DATA_DIR: dataDir, PORT: "0", HOST: "127.0.0.1", DEFAULT_DOC: "main" }, quiet: true });
    base = `http://127.0.0.1:${app.port}/`;
    browser = await launch();
});

after(async () => {
    if (browser) await browser.close();
    if (app) await app.stop();
    if (dataDir) rmSync(dataDir, { recursive: true, force: true });
});

const connected = page => until(page, () => window.jsonldEditor && jsonldEditor.state.model && jsonldEditor.app.getCollab() && jsonldEditor.app.getCollab().ctrl.status() === "connected");

async function newPage(name) {
    const ctx = await browser.createBrowserContext();
    const page = await ctx.newPage();
    await page.setViewport({ width: 1400, height: 900 });
    page.on("pageerror", e => errors.push(`${name}: ${e.message}`));
    return page;
}

async function person(name) {
    const page = await newPage(name);
    await gotoSignIn(page, base);
    await page.type(".collab-login input[type=text]", name);
    await page.type(".collab-login input[type=password]", "pw");
    await page.click(".collab-login button[type=submit]");
    await connected(page);
    return page;
}

const docText = page => page.evaluate(() => jsonldEditor.state.text);
const editorText = page => page.evaluate(() => document.getElementById("jsonld-editor-textarea").nextElementSibling.CodeMirror.getValue());
const ids = page => page.evaluate(() => JSON.parse(jsonldEditor.state.text)["@graph"].map(n => n["@id"]).sort());
const clickText = (page, selector, text) => page.evaluate((s, t) => {
    const b = [...document.querySelectorAll(s)].find(x => x.textContent.includes(t));
    if (!b) throw new Error(`no ${s} with “${t}”`);
    b.click();
}, selector, text);

test("a guest who can only look: the badge, no edits that stick, the editor's changes live, the same text at the end", { skip: SKIP }, async t => {
    const alice = await person("Alice");
    await layoutDone(alice);
    let link;
    let rita;

    await t.test("the invite dialog offers “Can only look” and says what it means", async () => {
        await alice.click("#collab-bar .collab-menu-wrap > button");
        await clickText(alice, "#collab-bar .collab-menu button", "Invite people");
        await until(alice, () => document.querySelector(".collab-invite-dialog .collab-invite-role"));
        assert.equal(await alice.$eval(".collab-invite-role", s => s.value), "edit", "editing is the default, as before");
        assert.deepEqual(await alice.$$eval(".collab-invite-role option", o => o.map(x => x.textContent)), ["Can edit", "Can only look"]);
        await alice.select(".collab-invite-role", "read");
        const note = await alice.$eval(".collab-invite-role-note", n => n.textContent);
        assert.match(note, /cannot change anything in the room/);
        assert.match(note, /drawings and notes/);
        await clickText(alice, ".collab-invite-dialog button", "Create guest link");
        await until(alice, () => document.querySelector(".collab-guest-out input"));
        link = await alice.$eval(".collab-guest-out input", i => i.value);
        assert.equal(await alice.$eval(".collab-guest-out", o => o.dataset.role), "read");
        assert.match(await alice.$eval(".collab-guest-out", o => o.textContent), /Can only look · expires/);
        assert.match(link, /[?&]invite=/);
        // The role is inside the signed invitation, not a parameter of the link.
        assert.ok(!/role/i.test(new URL(link).search.replace(/invite=[^&]+/, "")));
        const payload = JSON.parse(Buffer.from(new URL(link).searchParams.get("invite").split(".")[0], "base64url").toString("utf8"));
        assert.equal(payload.role, "read");
        await clickText(alice, ".collab-invite-dialog button", "Done");
    });

    await t.test("the guest signs in with a name only and sees the badge", async () => {
        rita = await newPage("Rita");
        await gotoSignIn(rita, link);
        assert.equal(await rita.$(".collab-login input[type=password]"), null, "no password is asked");
        assert.match(await rita.$eval(".collab-login .modal-subtitle", p => p.textContent), /invited to look at a room/);
        await rita.type(".collab-login input[type=text]", "Rita");
        await rita.click(".collab-login button[type=submit]");
        await connected(rita);
        await layoutDone(rita);
        const badge = await rita.$eval("#collab-role-badge", b => ({ hidden: b.hidden, text: b.textContent, shown: b.offsetParent !== null, title: b.title }));
        assert.equal(badge.hidden, false);
        assert.equal(badge.shown, true);
        assert.match(badge.text, /You can look, not edit/);
        assert.match(badge.title, /drawings and notes/);
        assert.equal(await rita.evaluate(() => jsonldEditor.app.canEdit()), false);
        assert.equal(await rita.evaluate(() => jsonldEditor.app.getCollab().ctrl.user().role), "read");
        // The editor has no badge and can edit.
        assert.equal(await alice.$eval("#collab-role-badge", b => b.hidden), true);
        assert.equal(await alice.evaluate(() => jsonldEditor.app.canEdit()), true);
        assert.equal(await docText(rita), await docText(alice));
    });

    await t.test("the people list says who can only look", async () => {
        await until(alice, () => jsonldEditor.app.getCollab().ctrl.others().length === 2);
        await alice.click("#collab-bar .collab-status");
        await until(alice, () => document.querySelector('.team-person[data-role="read"]'));
        const rows = await alice.$$eval(".team-person", r => r.map(x => ({ text: x.textContent, role: x.dataset.role || "" })));
        assert.equal(rows.length, 2);
        assert.match(rows.find(r => r.role === "read").text, /Rita.*can only look/);
        assert.ok(!/can only look/.test(rows.find(r => r.role !== "read").text));
        // The rooms list, from the server: the same.
        await clickText(alice, ".team-tabs button", "Rooms");
        await until(alice, () => [...document.querySelectorAll(".team-room.current .team-chip")].some(c => /Rita.*guest.*can only look/.test(c.textContent)));
    });

    await t.test("the guest cannot add a node: the page, the workbench path and the agent tools refuse", async () => {
        const before = await docText(rita);
        const r = await rita.evaluate(async () => {
            const notices = [];
            const seen = new MutationObserver(list => list.forEach(m => m.addedNodes.forEach(n => { if (n.textContent && /look, not edit/.test(n.textContent)) notices.push(n.textContent); })));
            seen.observe(document.body, { childList: true, subtree: true });
            const mutate = jsonldEditor.app.mutate(w => { w.graph().push({ "@id": "ex:Smuggled", "@type": "owl:Class" }); }, { reason: "should not happen" });
            const mutate2 = jsonldEditor.app.mutate(w => { w.graph().push({ "@id": "ex:Smuggled2", "@type": "owl:Class" }); });
            const replace = jsonldEditor.app.replaceText(JSON.stringify({ "@graph": [] }), "should not happen");
            const quick = await jsonldEditor.agents.call("quick_add", { classes: ["Smuggled By Agent"] });
            const note = await jsonldEditor.agents.call("add_canvas_note", { near: jsonldEditor.graph.nodes()[0], text: "smuggled note" });
            const read = await jsonldEditor.agents.call("get_document_overview", {});
            const started = await jsonldEditor.agents.call("get_started", {});
            await new Promise(res => setTimeout(res, 300));
            seen.disconnect();
            return { mutate, mutate2, replace, quick, note, readOk: read.ok, now: started.now, notices: notices.length };
        });
        assert.equal(r.mutate, false);
        assert.equal(r.mutate2, false);
        assert.equal(r.replace, false);
        assert.equal(r.quick.ok, false);
        assert.match(r.quick.error, /can look, not edit/);
        assert.equal(r.note.ok, false);
        assert.match(r.note.error, /can look, not edit/);
        assert.equal(r.readOk, true, "tools that only read still work");
        assert.equal(r.now.editsAllowed, false);
        assert.equal(r.now.readOnlyRoom, true);
        assert.ok(r.notices >= 1, "the person is told");
        assert.equal(await docText(rita), before);
        assert.equal(await editorText(rita), before);
    });

    await t.test("typing in the source does not stick, nor does text put in by a script", async () => {
        const before = await docText(rita);
        await rita.bringToFront();
        const lines = "#jsonld-editor-textarea + .CodeMirror .CodeMirror-lines";
        const open = () => rita.$eval(lines, e => { const r = e.getBoundingClientRect(); return r.width > 50 && r.height > 50 && r.right > 0 && r.left < innerWidth; });
        if (!(await open())) await rita.click("#jsonld-editor-toggle");
        await until(rita, s => { const r = document.querySelector(s).getBoundingClientRect(); return r.width > 50 && r.height > 50 && r.right > 0 && r.left < innerWidth; }, lines);
        await sleep(400); // the panel slides in
        assert.equal(await rita.evaluate(() => Boolean(document.getElementById("jsonld-editor-textarea").nextElementSibling.CodeMirror.getOption("readOnly"))), true);
        await rita.click(lines);
        await rita.keyboard.type("typed by a reader ");
        await rita.keyboard.press("Backspace");
        await rita.keyboard.press("Enter");
        await sleep(300);
        assert.equal(await editorText(rita), before, "the keys change nothing");
        // Text that gets in without the keyboard (a script, an extension): valid JSON with one more node.
        await rita.evaluate(() => {
            const cm = document.getElementById("jsonld-editor-textarea").nextElementSibling.CodeMirror;
            const doc = JSON.parse(cm.getValue());
            doc["@graph"].push({ "@id": "ex:Pasted", "@type": "owl:Class" });
            cm.setValue(JSON.stringify(doc, null, 2) + "\n");
        });
        await until(rita, t0 => document.getElementById("jsonld-editor-textarea").nextElementSibling.CodeMirror.getValue() === t0, before);
        // …and text that is not valid JSON, which the page would otherwise keep until it is.
        await rita.evaluate(() => document.getElementById("jsonld-editor-textarea").nextElementSibling.CodeMirror.replaceRange("{{{ not json", { line: 0, ch: 0 }));
        await until(rita, t0 => document.getElementById("jsonld-editor-textarea").nextElementSibling.CodeMirror.getValue() === t0, before);
        await sleep(1200); // longer than the page's own apply-while-typing delay
        assert.equal(await docText(rita), before);
        assert.equal(await editorText(rita), before);
        assert.ok(!(await ids(alice)).some(i => /Pasted|Smuggled/.test(i)), "nothing reached the editor's page");
    });

    await t.test("the shared canvas takes nothing from the guest", async () => {
        const r = await rita.evaluate(() => {
            const c = jsonldEditor.app.getCollab().ctrl.doc();
            const ink = c.ydoc.getArray("canvas-ink");
            const canvas = jsonldEditor.app.getCanvas();
            const before = { ink: ink.length, pos: c.ydoc.getMap("canvas-pos").size, views: c.ydoc.getMap("canvas-views").size, items: canvas.items().length };
            // How every part of the page writes to the shared state (collab/client.js): nothing is written.
            c.ydoc.transact(() => ink.push([{ id: "x1", pts: [[0, 0], [1, 1]] }]), { canvas: true });
            c.ydoc.transact(() => c.ydoc.getMap("canvas-views").set("mine", { name: "Mine" }));
            // A layout of the guest's own screen: the nodes move here, their places are not sent.
            jsonldEditor.app.applyLayout("circular");
            return { before, after: { ink: ink.length, pos: c.ydoc.getMap("canvas-pos").size, views: c.ydoc.getMap("canvas-views").size, items: canvas.items().length } };
        });
        assert.deepEqual(r.after, r.before);
        // The pen: the guest draws a line, and no drawing is made, here or for the editor.
        await rita.bringToFront();
        await rita.click("#toggle-draw");
        const box = await rita.$eval("#graph-container", e => { const r = e.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; });
        const x0 = box.x + box.w * 0.55;
        const y0 = box.y + box.h * 0.7;
        await rita.mouse.move(x0, y0);
        await rita.mouse.down();
        for (let i = 1; i <= 20; i++) await rita.mouse.move(x0 + i * 6, y0 + Math.sin(i / 3) * 30);
        await rita.mouse.up();
        await sleep(300);
        assert.equal(await rita.evaluate(() => jsonldEditor.app.getCanvas().drawings()), 0, "the guest's stroke is not kept");
        assert.equal(await alice.evaluate(() => jsonldEditor.app.getCanvas().drawings()), 0, "and never reaches the editor");
        await rita.evaluate(() => jsonldEditor.app.getCanvas().setTool("select"));
        assert.deepEqual(await alice.evaluate(() => { const d = jsonldEditor.app.getCollab().ctrl.doc().ydoc; return { ink: d.getArray("canvas-ink").length, views: d.getMap("canvas-views").size }; }), { ink: 0, views: 0 });
        const views = await rita.evaluate(() => jsonldEditor.agents.call("saved_views", { action: "save", name: "Reader's view" }));
        assert.equal(views.ok, false);
        assert.match(views.error, /can look, not edit/);
        assert.equal((await rita.evaluate(() => jsonldEditor.agents.call("saved_views", { action: "list" }))).ok, true);
    });

    await t.test("the editor's changes reach the guest live: the document and the canvas", async () => {
        const made = await alice.evaluate(() => jsonldEditor.agents.call("quick_add", { classes: ["Seen By All"] }));
        assert.equal(made.ok, true, JSON.stringify(made));
        await until(rita, () => /SeenByAll/.test(jsonldEditor.state.text));
        const note = await alice.evaluate(() => jsonldEditor.agents.call("add_canvas_note", { near: jsonldEditor.graph.nodes()[0], text: "a note from the editor" }));
        assert.equal(note.ok, true, JSON.stringify(note));
        await until(rita, () => jsonldEditor.app.getCanvas().items().some(i => i.text === "a note from the editor"));
        // Typing in the editor's source arrives too.
        await alice.evaluate(() => {
            const cm = document.getElementById("jsonld-editor-textarea").nextElementSibling.CodeMirror;
            const doc = JSON.parse(cm.getValue());
            doc["@graph"].push({ "@id": "ex:TypedByAlice", "@type": "owl:Class" });
            cm.setValue(JSON.stringify(doc, null, 2) + "\n");
        });
        await until(rita, () => /TypedByAlice/.test(jsonldEditor.state.text));
        await until(rita, () => document.getElementById("jsonld-editor-textarea").nextElementSibling.CodeMirror.getValue().includes("TypedByAlice"));
    });

    await t.test("the guest's presence is shown to the editor", async () => {
        const id = await rita.evaluate(() => { const i = jsonldEditor.graph.nodes()[0]; jsonldEditor.app.selectNode(i); return i; });
        await until(alice, i => jsonldEditor.app.getCollab().ctrl.others().some(o => !o.self && o.user.name === "Rita" && o.sel.includes(i)), id);
    });

    await t.test("at the end both have the same document, and the server has it too", async () => {
        await sleep(600);
        const a = await docText(alice);
        const r = await docText(rita);
        assert.deepEqual(JSON.parse(r), JSON.parse(a));
        assert.deepEqual(await ids(rita), await ids(alice));
        assert.equal(await editorText(rita), r, "the guest's editor shows the room's text");
        const token = await alice.evaluate(() => JSON.parse(localStorage.getItem("jsonld-editor:collab-session")).token);
        const server = await (await fetch(`${base}api/docs/main/jsonld`, { headers: { Authorization: `Bearer ${token}` } })).json();
        const onServer = server["@graph"].map(n => n["@id"]).sort();
        assert.deepEqual(onServer, await ids(alice));
        assert.ok(onServer.includes("ex:TypedByAlice") && !onServer.some(i => /Smuggled|Pasted/.test(i)));
        // The two copies of the shared state are the same (nothing of the guest's stayed in theirs).
        const stateOf = page => page.evaluate(() => {
            const d = jsonldEditor.app.getCollab().ctrl.doc().ydoc;
            return { ink: d.getArray("canvas-ink").length, pos: d.getMap("canvas-pos").size, views: d.getMap("canvas-views").size };
        });
        assert.deepEqual(await stateOf(rita), await stateOf(alice));
        assert.deepEqual(errors, []);
    });
});

test("agents propose, I approve: an edit waits for Accept or Reject", { skip: SKIP }, async t => {
    const page = await newPage("Solo");
    await page.goto(`${base}?solo`, { waitUntil: "domcontentloaded" });
    await until(page, () => window.jsonldEditor && jsonldEditor.state.model && jsonldEditor.agents);
    await page.evaluate(() => { jsonldEditor.agents.setSetting("follow", false); if (jsonldEditor.app.welcome && jsonldEditor.app.welcome.isOpen()) jsonldEditor.app.welcome.close(); });
    const has = label => page.evaluate(l => jsonldEditor.state.text.includes(l), label);
    const card = () => page.evaluate(() => { const c = document.getElementById("agent-proposal"); return c ? { text: c.textContent, tool: c.dataset.tool, inGraph: Boolean(c.closest("#graph-container")), shown: c.offsetParent !== null } : null; });
    const answer = value => page.evaluate(v => document.querySelector(`#agent-proposal button[data-answer="${v}"]`).click(), value);
    /** Start a call and leave it running; settled() says whether it has answered. */
    const start = (key, name, input) => page.evaluate((k, n, i) => {
        window.__calls = window.__calls || {};
        window.__calls[k] = { done: false, result: null };
        jsonldEditor.agents.call(n, i).then(r => { window.__calls[k] = { done: true, result: r }; });
    }, key, name, input);
    const settled = key => page.evaluate(k => window.__calls[k], key);
    const resultOf = async key => { await until(page, k => window.__calls[k].done, key); return (await settled(key)).result; };

    await t.test("off by default: an edit is made at once, as before", async () => {
        assert.equal(await page.evaluate(() => jsonldEditor.agents.getStatus().settings.propose), false);
        const r = await page.evaluate(() => jsonldEditor.agents.call("quick_add", { classes: ["Made Without Asking"] }));
        assert.equal(r.ok, true);
        assert.equal(await card(), null);
        assert.ok(await has("MadeWithoutAsking"));
    });

    await t.test("the switch is in Settings, under Agents", async () => {
        await page.evaluate(() => jsonldEditor.app.welcome.openSettings());
        await until(page, () => [...document.querySelectorAll("#settings-overlay .welcome-setting")].some(r => r.textContent.includes("Agents propose, I approve")));
        await page.evaluate(() => {
            const row = [...document.querySelectorAll("#settings-overlay .welcome-setting")].find(r => r.textContent.includes("Agents propose, I approve"));
            (row.querySelector("input[type=checkbox]") || row.querySelector("button") || row).click();
        });
        await until(page, () => jsonldEditor.agents.getStatus().settings.propose === true);
        await page.evaluate(() => jsonldEditor.app.welcome.closeSettings());
        assert.equal((await page.evaluate(() => jsonldEditor.agents.call("get_started", {}))).now.editsNeedApproval, true);
    });

    await t.test("on: the call waits, the card says what the agent wants, Accept applies it", async () => {
        await start("a", "quick_add", { classes: ["Waits For Me", "And This One"], instances: [{ label: "An Instance", type: "Waits For Me" }] });
        await until(page, () => document.getElementById("agent-proposal"));
        const c = await card();
        assert.equal(c.inGraph, true, "the card is on the graph");
        assert.equal(c.shown, true);
        assert.equal(c.tool, "quick_add");
        assert.match(c.text, /🤖 Agent wants to:/);
        assert.match(c.text, /Waits For Me/);
        assert.match(c.text, /An Instance/);
        assert.match(c.text, /Accept.*Reject.*Accept all for this session/);
        await sleep(500);
        assert.equal((await settled("a")).done, false, "still waiting");
        assert.equal(await has("WaitsForMe"), false, "nothing changed yet");
        await answer("accept");
        const r = await resultOf("a");
        assert.equal(r.ok, true, JSON.stringify(r));
        assert.ok(await has("WaitsForMe"));
        assert.equal(await card(), null);
    });

    await t.test("Reject: the agent is told, nothing changes", async () => {
        const before = await docText(page);
        await start("b", "quick_add", { classes: ["Not Wanted"] });
        await until(page, () => document.getElementById("agent-proposal"));
        await answer("reject");
        assert.deepEqual(await resultOf("b"), { ok: false, error: "The user rejected this change." });
        assert.equal(await docText(page), before);
        assert.equal(await card(), null);
        const log = await page.evaluate(() => jsonldEditor.agents.getLog()[0]);
        assert.equal(log.name, "quick_add");
        assert.equal(log.ok, false);
    });

    await t.test("tools that only read, the canvas tools and a dry run are not held", async () => {
        await start("held", "quick_add", { classes: ["Held Meanwhile"] });
        await until(page, () => document.getElementById("agent-proposal"));
        const r = await page.evaluate(async () => {
            const overview = await jsonldEditor.agents.call("get_document_overview", {});
            const note = await jsonldEditor.agents.call("add_canvas_note", { near: jsonldEditor.graph.nodes()[0], text: "not held" });
            const dry = await jsonldEditor.agents.call("apply_sketch", { sketch: { classes: [{ id: "c1", label: "Dry Box" }] }, dry_run: true });
            return { overview: overview.ok, note: note.ok, dry: dry.ok && dry.dryRun, cardStill: Boolean(document.getElementById("agent-proposal")) };
        });
        assert.deepEqual(r, { overview: true, note: true, dry: true, cardStill: true });
        assert.equal((await settled("held")).done, false);
        await answer("reject");
        await resultOf("held");
    });

    await t.test("several calls: one card at a time, in the order they came", async () => {
        await start("q1", "quick_add", { classes: ["Queue One"] });
        await start("q2", "quick_add", { classes: ["Queue Two"] });
        await start("q3", "quick_add", { classes: ["Queue Three"] });
        await until(page, () => document.getElementById("agent-proposal") && /2 more waiting/.test(document.getElementById("agent-proposal").textContent));
        assert.equal(await page.evaluate(() => document.querySelectorAll(".agent-proposal").length), 1);
        assert.match((await card()).text, /Queue One/);
        assert.equal(await page.evaluate(() => jsonldEditor.agents.proposals.waiting()), 3);
        await answer("accept");
        assert.equal((await resultOf("q1")).ok, true);
        await until(page, () => document.getElementById("agent-proposal") && /Queue Two/.test(document.getElementById("agent-proposal").textContent));
        assert.match((await card()).text, /1 more waiting/);
        assert.equal((await settled("q3")).done, false);
        await answer("reject");
        assert.equal((await resultOf("q2")).ok, false);
        await until(page, () => document.getElementById("agent-proposal") && /Queue Three/.test(document.getElementById("agent-proposal").textContent));
        await answer("accept");
        assert.equal((await resultOf("q3")).ok, true);
        assert.deepEqual([await has("QueueOne"), await has("QueueTwo"), await has("QueueThree")], [true, false, true]);
        assert.equal(await page.evaluate(() => jsonldEditor.agents.proposals.waiting()), 0);
    });

    await t.test("what the agent sends is shown as text, and cut to a length", async () => {
        const evil = '<img src=x onerror="window.__xss=1"><script>window.__xss=2</script>';
        await start("x", "quick_add", { classes: [evil, "L".repeat(500)], note: "<b>bold</b>" });
        await until(page, () => document.getElementById("agent-proposal"));
        const r = await page.evaluate(() => {
            const c = document.getElementById("agent-proposal");
            return {
                tags: [...c.querySelectorAll("img, script, b, iframe, a")].length,
                text: c.textContent,
                longest: Math.max(...[...c.querySelectorAll(".agent-proposal-name")].map(n => n.textContent.length)),
                pre: c.querySelector(".agent-proposal-input pre").textContent.length,
                xss: window.__xss,
            };
        });
        assert.equal(r.tags, 0, "no element was made from the agent's text");
        assert.ok(r.text.includes("<img src=x"), "it is shown as text");
        assert.ok(r.longest <= 60, `a name is at most 60 characters (${r.longest})`);
        assert.ok(r.pre <= 600);
        assert.equal(r.xss, undefined);
        await answer("reject");
        await resultOf("x");
    });

    await t.test("a tool that can preview shows what it would add", async () => {
        await start("s", "apply_sketch", { sketch: { classes: [{ id: "c1", label: "Sketch Box", attributes: [{ name: "height", type: "number" }] }, { id: "c2", label: "Other Box" }] } });
        await until(page, () => document.getElementById("agent-proposal"));
        const r = await page.evaluate(() => {
            const c = document.getElementById("agent-proposal");
            const added = c.querySelector(".agent-proposal-list.added");
            return { label: added ? added.querySelector(".agent-proposal-label").textContent : null, names: added ? [...added.querySelectorAll(".agent-proposal-name")].map(n => n.textContent) : [], text: c.textContent };
        });
        assert.match(r.label || "", /^Added \(\d+\)$/, r.text);
        assert.ok(r.names.some(n => /SketchBox/.test(n)) && r.names.some(n => /OtherBox/.test(n)), JSON.stringify(r.names));
        assert.equal(await has("SketchBox"), false, "the preview changed nothing");
        await answer("accept");
        const done = await resultOf("s");
        assert.equal(done.ok, true, JSON.stringify(done));
        assert.ok(await has("SketchBox"));
    });

    await t.test("no answer in time counts as a rejection", async () => {
        const before = await docText(page);
        await page.evaluate(() => jsonldEditor.agents.proposals.setTimeout(700));
        await start("t", "quick_add", { classes: ["Too Late"] });
        await until(page, () => document.getElementById("agent-proposal"));
        assert.match((await card()).text, /No answer in 0:0\d counts as Reject/);
        const r = await resultOf("t");
        assert.deepEqual(r, { ok: false, error: "The user rejected this change.", timedOut: true });
        assert.equal(await card(), null);
        assert.equal(await docText(page), before);
        await page.evaluate(() => jsonldEditor.agents.proposals.setTimeout(120000));
    });

    await t.test("“Accept all for this session” stops asking, also for the calls already waiting", async () => {
        await start("all1", "quick_add", { classes: ["All One"] });
        await start("all2", "quick_add", { classes: ["All Two"] });
        await until(page, () => document.getElementById("agent-proposal"));
        await answer("all");
        assert.equal((await resultOf("all1")).ok, true);
        assert.equal((await resultOf("all2")).ok, true);
        assert.equal(await card(), null);
        const r = await page.evaluate(() => jsonldEditor.agents.call("quick_add", { classes: ["All Three"] }));
        assert.equal(r.ok, true);
        assert.equal(await card(), null);
        assert.deepEqual([await has("AllOne"), await has("AllTwo"), await has("AllThree")], [true, true, true]);
        assert.equal((await page.evaluate(() => jsonldEditor.agents.call("get_started", {}))).now.editsNeedApproval, undefined, "said only while it is true");
        // Switching the setting on again asks again.
        await page.evaluate(() => jsonldEditor.agents.setSetting("propose", true));
        await start("again", "quick_add", { classes: ["Asked Again"] });
        await until(page, () => document.getElementById("agent-proposal"));
        await answer("reject");
        await resultOf("again");
    });

    await t.test("with “Let agents edit” off nothing is proposed: the call fails at once", async () => {
        await page.evaluate(() => jsonldEditor.agents.setSetting("allowEdits", false));
        const r = await page.evaluate(() => jsonldEditor.agents.call("quick_add", { classes: ["Never"] }));
        assert.equal(r.ok, false);
        assert.match(r.error, /not allowed agents to edit/);
        assert.equal(await card(), null);
        await page.evaluate(() => jsonldEditor.agents.setSetting("allowEdits", true));
    });

    await t.test("with Follow the agent on, a held edit does not hold the tools that read", async () => {
        await page.evaluate(() => { jsonldEditor.agents.setSetting("follow", true); jsonldEditor.agents.setSetting("quick", true); });
        await start("f", "quick_add", { classes: ["Followed"] });
        await until(page, () => document.getElementById("agent-proposal"));
        const read = await page.evaluate(() => jsonldEditor.agents.call("get_document_overview", {}));
        assert.equal(read.ok, true);
        assert.equal((await settled("f")).done, false);
        await answer("accept");
        assert.equal((await resultOf("f")).ok, true);
        assert.ok(await has("Followed"));
    });

    await t.test("switched off again: exactly as before", async () => {
        await page.evaluate(() => { jsonldEditor.agents.setSetting("propose", false); jsonldEditor.agents.setSetting("follow", false); });
        const r = await page.evaluate(() => jsonldEditor.agents.call("quick_add", { classes: ["Plain Again"] }));
        assert.equal(r.ok, true);
        assert.equal(await card(), null);
        assert.ok(await has("PlainAgain"));
        assert.deepEqual(errors, []);
    });
});
