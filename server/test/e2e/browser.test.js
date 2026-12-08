// End-to-end: two people in real browsers (Chrome via puppeteer-core) on one
// shared document. Run with `npm run test:e2e`; set CHROME_PATH if Chrome is
// not found. Skipped when there is no Chrome.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
import path from "node:path";
import { startServer } from "../../index.js";
import { gotoSignIn, fill } from "./helpers.js";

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
const sleep = ms => new Promise(r => setTimeout(r, ms));
let app;
let browser;
let base;
let dataDir;
const errors = [];

before(async () => {
    if (!CHROME) return;
    const puppeteer = (await import("puppeteer-core")).default;
    dataDir = mkdtempSync(path.join(tmpdir(), "jsonld-e2e-"));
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
const graphIds = page => page.evaluate(() => (jsonldEditor.state.doc["@graph"] || []).map(n => n["@id"]));
const node = (page, id) => page.evaluate(i => (jsonldEditor.state.doc["@graph"] || []).find(n => n["@id"] === i) || null, id);
const ctrl = (page, fn, arg) => page.evaluate(fn, arg);

async function person(name, password = "pw") {
    const ctx = await browser.createBrowserContext();
    const page = await ctx.newPage();
    await page.setViewport({ width: 1400, height: 900 });
    page.on("pageerror", e => errors.push(`${name}: ${e.message}`));
    page.on("console", m => { if (m.type() === "error" && !/status of 401/.test(m.text())) errors.push(`${name}: ${m.text()}`); });
    await gotoSignIn(page, base);
    await page.type(".collab-login input[type=text]", name);
    await page.type(".collab-login input[type=password]", password);
    await page.click(".collab-login button[type=submit]");
    return { page, ctx };
}
const ready = page => until(page, () => window.jsonldEditor && jsonldEditor.state.model && jsonldEditor.app.getCollab()
    && jsonldEditor.app.getCollab().ctrl.status() === "connected");
const key = async (page, combo) => {
    await page.keyboard.down("Control");
    await page.keyboard.press(combo);
    await page.keyboard.up("Control");
};

test("two people edit one document live", { skip: CHROME ? false : "Chrome not found (set CHROME_PATH)" }, async t => {
    const eve = await person("Eve", "wrong");
    await until(eve.page, () => (document.querySelector(".collab-login .collab-error") || {}).textContent);
    assert.equal(await eve.page.$eval(".collab-login .collab-error", e => e.textContent), "Wrong password.");
    await eve.ctx.close();

    const { page: alice } = await person("Alice");
    await ready(alice);
    const { page: bob } = await person("Bob");
    await ready(bob);

    await t.test("presence: each sees the other", async () => {
        await until(alice, () => document.querySelectorAll(".collab-people .collab-avatar").length === 2);
        await bob.evaluate(iri => jsonldEditor.app.selectNode(iri), `${NS}ResearchProject`);
        await until(alice, iri => (jsonldEditor.graph.getNodeAttribute(iri, "collabMarks") || []).some(m => m.name === "Bob"), `${NS}ResearchProject`);
    });

    await t.test("a workbench edit reaches the other person, with who made it", async () => {
        await alice.evaluate(ns => jsonldEditor.app.createTerm({ kind: "C", iri: `${ns}Dataset`, label: "Dataset", namespace: ns }), NS);
        await until(bob, iri => jsonldEditor.state.model.nodes.has(iri), `${NS}Dataset`);
        const prov = await ctrl(bob, iri => { const c = jsonldEditor.app.getCollab().ctrl; return c.provenance(c.keyForIri(iri)); }, `${NS}Dataset`);
        assert.equal(prov.createdBy, "Alice");
    });

    await t.test("typing in the source (live) reaches the other person", async () => {
        await bob.click("#jsonld-editor-toggle");
        await sleep(400);
        await bob.evaluate(() => {
            const cm = document.querySelector("#jsonld-editor-main .CodeMirror").CodeMirror;
            const at = cm.getValue().indexOf('"Research project"');
            cm.replaceRange('"Research project (Bob)"', cm.posFromIndex(at), cm.posFromIndex(at + '"Research project"'.length), "+input");
        });
        await until(alice, () => ((jsonldEditor.state.doc["@graph"] || []).find(n => n["@id"] === "ex:ResearchProject") || {})["rdfs:label"] === "Research project (Bob)");
    });

    await t.test("simultaneous edits of one node keep both", async () => {
        const iri = `${NS}principalInvestigator`;
        await Promise.all([
            alice.evaluate(i => jsonldEditor.app.mutate(w => { w.findNode(i)["rdfs:comment"] = "Alice's comment"; return true; }, { message: "Alice comments" }), iri),
            bob.evaluate(i => jsonldEditor.app.mutate(w => { w.findNode(i)["schema:keywords"] = "Bob's keyword"; return true; }, { message: "Bob adds keywords" }), iri),
        ]);
        for (const p of [alice, bob]) {
            await until(p, () => {
                const n = (jsonldEditor.state.doc["@graph"] || []).find(x => x["@id"] === "ex:principalInvestigator");
                return n && n["rdfs:comment"] === "Alice's comment" && n["schema:keywords"] === "Bob's keyword";
            });
        }
        await sleep(200);
        assert.equal(await alice.evaluate(() => jsonldEditor.state.text), await bob.evaluate(() => jsonldEditor.state.text));
    });

    await t.test("Ctrl+Z undoes only my own change", async () => {
        await alice.click("#sigma-container");
        await key(alice, "z");
        await until(bob, () => {
            const n = (jsonldEditor.state.doc["@graph"] || []).find(x => x["@id"] === "ex:principalInvestigator");
            return n && n["rdfs:comment"] !== "Alice's comment" && n["schema:keywords"] === "Bob's keyword";
        });
        const top = await ctrl(alice, () => jsonldEditor.app.getCollab().ctrl.logEntries()[0]);
        assert.equal(top.via, "undo");
        assert.equal(top.what, "Undid: Alice comments");
    });

    await t.test("typing without Live: the graph follows the others, the text merges on Apply", async () => {
        await bob.click("#jsonld-autoapply-btn"); // Live off
        await bob.evaluate(() => {
            const cm = document.querySelector("#jsonld-editor-main .CodeMirror").CodeMirror;
            const at = cm.getValue().indexOf('"A project that produces research');
            cm.replaceRange('"BOB: A project that produces research', cm.posFromIndex(at), cm.posFromIndex(at + '"A project that produces research'.length), "+input");
        });
        await alice.evaluate(ns => jsonldEditor.app.createTerm({ kind: "C", iri: `${ns}Funder`, label: "Funder", namespace: ns }), NS);
        await until(bob, iri => jsonldEditor.state.model.nodes.has(iri), `${NS}Funder`);
        const text = await bob.evaluate(() => document.querySelector("#jsonld-editor-main .CodeMirror").CodeMirror.getValue());
        assert.ok(text.includes("BOB: A project") && !text.includes("ex:Funder"), "Bob's unapplied text is left alone");
        assert.equal(await bob.evaluate(() => !document.querySelector(".collab-pending").hidden), true);
        await bob.click("#jsonld-apply-btn");
        await until(bob, () => document.querySelector("#jsonld-editor-main .CodeMirror").CodeMirror.getValue().includes("ex:Funder"));
        await until(alice, () => JSON.stringify(jsonldEditor.state.doc).includes("BOB: A project"));
        await bob.click("#jsonld-autoapply-btn"); // Live back on
    });

    await t.test("revert someone's change from the log", async () => {
        const ok = await ctrl(alice, () => {
            const c = jsonldEditor.app.getCollab().ctrl;
            const e = c.logEntries().find(x => x.user && x.user.name === "Bob" && JSON.stringify(x).includes("BOB: A project"));
            return c.revertEntry(e);
        });
        assert.equal(ok, true);
        await until(bob, () => !JSON.stringify(jsonldEditor.state.doc).includes("BOB: A project"));
        assert.ok(await node(bob, "ex:Funder"));
    });

    await t.test("versions: save, change, restore, undo the restore", async () => {
        await ctrl(alice, () => jsonldEditor.app.getCollab().ctrl.saveVersion("Before cleanup"));
        await bob.evaluate(() => jsonldEditor.app.mutate(w => {
            const g = w.graph();
            g.splice(g.findIndex(x => x["@id"] === "ex:Funder"), 1);
            return true;
        }, { message: "Bob removes Funder" }));
        await until(alice, () => !(jsonldEditor.state.doc["@graph"] || []).some(x => x["@id"] === "ex:Funder"));
        const restored = await ctrl(alice, async () => {
            const c = jsonldEditor.app.getCollab().ctrl;
            const v = (await c.versions()).versions.find(x => x.label === "Before cleanup");
            return c.restoreVersion(v);
        });
        assert.equal(restored, true);
        await until(bob, () => (jsonldEditor.state.doc["@graph"] || []).some(x => x["@id"] === "ex:Funder"));
        await alice.click("#sigma-container");
        await key(alice, "z");
        await until(bob, () => !(jsonldEditor.state.doc["@graph"] || []).some(x => x["@id"] === "ex:Funder"));
        await key(alice, "y");
        await until(bob, () => (jsonldEditor.state.doc["@graph"] || []).some(x => x["@id"] === "ex:Funder"));
        const top = await ctrl(alice, () => jsonldEditor.app.getCollab().ctrl.logEntries().slice(0, 3).map(e => e.via));
        assert.deepEqual(top, ["redo", "undo", "restore"]);
    });

    await t.test("the server keeps the history under the signed-in names", async () => {
        await sleep(800);
        const h = await ctrl(alice, async () => (await jsonldEditor.app.getCollab().ctrl.history({ limit: 100 })).entries);
        assert.ok(!h.some(e => e.via === "unlogged"), "every change has its log entry");
        const people = new Set(h.map(e => e.server && e.server.user.name));
        assert.ok(people.has("Alice") && people.has("Bob"));
    });

    await t.test("documents are separate rooms; a reload keeps the session", async () => {
        await ctrl(alice, async () => {
            const c = jsonldEditor.app.getCollab().ctrl;
            const r = await c.createDoc({ title: "Thesaurus", template: "skos" });
            await c.openDoc(r.doc.id);
        });
        await until(alice, () => location.search.includes("doc=thesaurus") && jsonldEditor.app.getCollab().ctrl.status() === "connected");
        await until(alice, () => jsonldEditor.app.getCollab().ctrl.others().length === 1);
        await until(bob, () => jsonldEditor.app.getCollab().ctrl.others().length === 1);
        const before = await graphIds(bob);
        await bob.reload({ waitUntil: "domcontentloaded" });
        await ready(bob);
        assert.equal(await ctrl(bob, () => jsonldEditor.app.getCollab().ctrl.doc().id), "main");
        assert.deepEqual(await graphIds(bob), before);
    });

    await t.test("a file opens as a new shared document; New replaces it for everyone", async () => {
        const file = path.join(dataDir, "uploaded.jsonld");
        writeFileSync(file, JSON.stringify({ "@context": { ex: "https://example.org/" }, "@graph": [{ "@id": "ex:fromFile", "ex:p": "1" }] }));
        await bob.evaluate(() => [...document.querySelectorAll(".collab-icon-btn")].find(b => b.title === "Shared documents").click());
        await bob.waitForSelector(".collab-create select");
        await bob.select(".collab-create select", "__file");
        const [chooser] = await Promise.all([bob.waitForFileChooser(), bob.click(".collab-create button[type=submit]")]);
        await chooser.accept([file]);
        await until(bob, () => jsonldEditor.app.getCollab().ctrl.doc().id === "uploaded" && jsonldEditor.app.getCollab().ctrl.status() === "connected"
            && (jsonldEditor.state.doc["@graph"] || []).some(n => n["@id"] === "ex:fromFile"));

        // New → a template while in a shared document asks first; "replace" is a logged edit for everyone.
        await bob.evaluate(() => { void jsonldEditor.app.loadText(JSON.stringify({ "@context": { ex: "https://example.org/" }, "@graph": [{ "@id": "ex:replaced" }] }), "template.jsonld"); });
        await bob.waitForSelector(".collab-choice .danger");
        await bob.click(".collab-choice .danger");
        await until(bob, () => (jsonldEditor.state.doc["@graph"] || []).some(n => n["@id"] === "ex:replaced"));
        const top = await ctrl(bob, () => jsonldEditor.app.getCollab().ctrl.logEntries()[0]);
        assert.equal(top.via, "open");
        assert.deepEqual(top.nodes.map(n => `${n.op}${n.id}`).sort(), ["+ex:replaced", "-ex:fromFile"]);
    });

    await t.test("rooms: who is where, a new room, inviting someone online, a guest link", async () => {
        // Alice is in "thesaurus", Bob in "uploaded".
        await alice.bringToFront();
        await alice.evaluate(() => [...document.querySelectorAll(".collab-icon-btn")].find(b => b.title.startsWith("Rooms")).click());
        await until(alice, () => [...document.querySelectorAll(".team-room")].some(r => r.dataset.room === "uploaded" && r.querySelector(".team-chip") && r.querySelector(".team-chip").textContent.includes("Bob")));
        assert.match(await alice.$eval(".team-room.current", r => r.textContent), /Thesaurus.*you are here.*Alice \(you\)/s);

        await alice.evaluate(() => [...document.querySelectorAll(".team-rooms-head button")].find(b => b.textContent.includes("New room")).click());
        await alice.waitForSelector(".collab-create input");
        await alice.type(".collab-create input", "Workshop");
        await alice.click(".collab-create button[type=submit]");
        await until(alice, () => jsonldEditor.app.getCollab().ctrl.doc().id === "workshop" && jsonldEditor.app.getCollab().ctrl.status() === "connected");

        // The invite dialog opens for the new room and lists Bob, who is in another room.
        await until(alice, () => [...document.querySelectorAll(".collab-invite-dialog .team-person")].some(r => r.textContent.includes("Bob")));
        await alice.evaluate(() => [...document.querySelectorAll(".collab-invite-dialog .team-person")].find(r => r.textContent.includes("Bob")).querySelector("button").click());
        await until(alice, () => [...document.querySelectorAll(".collab-invite-dialog .team-person button")].some(b => b.textContent === "Invited ✓"));
        await bob.bringToFront();
        await bob.waitForSelector(".collab-invitation");
        assert.match(await bob.$eval(".collab-invitation-text", e => e.textContent), /Alice invites you to “Workshop”/);
        await bob.click(".collab-invitation .primary");
        await until(bob, () => jsonldEditor.app.getCollab().ctrl.doc().id === "workshop" && jsonldEditor.app.getCollab().ctrl.status() === "connected");

        // A guest link: Carol joins without the password, and only this room.
        await alice.bringToFront();
        const plain = await alice.$eval(".collab-invite-dialog .collab-link-row input", i => i.value);
        assert.equal(plain, `${base}?doc=workshop`);
        await alice.evaluate(() => [...document.querySelectorAll(".collab-invite-dialog button")].find(b => b.textContent === "Create guest link").click());
        await alice.waitForSelector(".collab-guest-out input");
        const link = await alice.$eval(".collab-guest-out input", i => i.value);
        assert.match(link, /\?doc=workshop&invite=/);
        await alice.evaluate(() => [...document.querySelectorAll(".collab-invite-dialog .wb-actions button")].find(b => b.textContent === "Done").click());

        const ctx = await browser.createBrowserContext();
        const carol = await ctx.newPage();
        await carol.setViewport({ width: 1400, height: 900 });
        carol.on("pageerror", e => errors.push(`Carol: ${e.message}`));
        await gotoSignIn(carol, link);
        assert.equal(await carol.$(".collab-login input[type=password]"), null, "a guest is not asked for the password");
        await carol.type(".collab-login input[type=text]", "Carol");
        await carol.click(".collab-login button[type=submit]");
        await ready(carol);
        assert.equal(await ctrl(carol, () => jsonldEditor.app.getCollab().ctrl.doc().id), "workshop");
        assert.equal(await ctrl(carol, () => jsonldEditor.app.getCollab().ctrl.isGuest()), true);
        assert.ok(!(await carol.evaluate(() => location.search)).includes("invite="), "the invitation leaves the address bar");
        // Another room is closed to her: she is put back.
        await carol.evaluate(() => { void jsonldEditor.app.getCollab().ctrl.openDoc("main"); });
        await until(carol, () => jsonldEditor.app.getCollab().ctrl.doc() && jsonldEditor.app.getCollab().ctrl.doc().id === "workshop" && jsonldEditor.app.getCollab().ctrl.status() === "connected");
        assert.deepEqual(await ctrl(carol, async () => (await jsonldEditor.app.getCollab().ctrl.listDocs()).docs.map(d => d.id)), ["workshop"]);

        await alice.bringToFront();
        await until(alice, () => document.querySelectorAll(".team-room.current .team-chip").length === 3, null, 15000);
        assert.match(await alice.$eval(".team-room.current", r => r.textContent), /Carol · guest/);
        await ctx.close();
    });

    assert.deepEqual(errors.filter(e => !/status of 403|4403/.test(e)), []);
});

test("the static editor (another site) connects to the server by its address", { skip: CHROME ? false : "Chrome not found (set CHROME_PATH)" }, async () => {
    // The repository as a plain static site, as on GitHub Pages: no collaboration meta tag.
    const root = path.resolve(fileURLToPath(new URL("../../..", import.meta.url)));
    const types = { ".html": "text/html", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css", ".json": "application/json" };
    const site = http.createServer((req, res) => {
        let p = decodeURIComponent(new URL(req.url, "http://x").pathname);
        if (p.endsWith("/")) p += "index.html";
        const file = path.join(root, p);
        if (!file.startsWith(root) || p.startsWith("/server/") || !existsSync(file)) { res.writeHead(404); res.end(); return; }
        res.writeHead(200, { "Content-Type": types[path.extname(file)] || "application/octet-stream" });
        res.end(readFileSync(file));
    });
    await new Promise(r => site.listen(0, "127.0.0.1", r));
    const staticBase = `http://localhost:${site.address().port}/`;   // another origin than the server's
    const ctx = await browser.createBrowserContext();
    try {
        const dana = await ctx.newPage();
        await dana.setViewport({ width: 1400, height: 900 });
        const errs = [];
        dana.on("pageerror", e => errs.push(e.message));
        dana.on("dialog", d => d.accept());
        await dana.goto(staticBase, { waitUntil: "domcontentloaded" });
        await until(dana, () => window.jsonldEditor && jsonldEditor.state.model);
        assert.equal(await dana.evaluate(() => jsonldEditor.app.getCollab()), null, "alone until a server is given");

        // The welcome page offers to connect; a wrong address is reported there.
        // (The page focuses its "Go to the editor" button 30 ms after it opens: type after that, or the
        // rest of the address goes to the button.)
        await dana.waitForSelector("#welcome-overlay .welcome-connect input");
        await fill(dana, ".welcome-connect input", "http://127.0.0.1:1/", () => document.activeElement && document.activeElement.closest("#welcome-overlay .welcome-head"));
        await dana.click(".welcome-connect button[type=submit]");
        // Whatever the form answers ends the wait; then it must be this answer. (An address is tried for up to 20 s.)
        await until(dana, () => document.querySelector("#welcome-overlay .collab-error").textContent, null, 30000);
        assert.match(await dana.$eval("#welcome-overlay .collab-error", e => e.textContent), /No collaboration server answered/);
        // The same from the 👥 Together button of the editor.
        await dana.click("#welcome-go-btn");
        await dana.click("#collab-connect-btn");
        await dana.waitForSelector(".collab-connect input[type=text]");
        // The dialog focuses its address field 30 ms after it opens. Typing the password before that
        // sent the rest of it to the address field (about one run in twenty): the server was then asked
        // at a wrong address, and the wait below ended only with its time limit.
        await fill(dana, ".collab-connect input[type=text]", base, () => document.activeElement === document.querySelector(".collab-connect input[type=text]"));
        // The password goes in with the address: a wrong one is refused here, before anything reloads.
        await fill(dana, ".collab-connect input[type=password]", "nope");
        assert.equal(await dana.$eval(".collab-connect input[type=text]", i => i.value), base);
        await dana.click(".collab-connect button[type=submit]");
        await until(dana, () => document.querySelector(".collab-connect .collab-error").textContent, null, 30000);
        assert.match(await dana.$eval(".collab-connect .collab-error", e => e.textContent), /Wrong password/);
        await fill(dana, ".collab-connect input[type=password]", "pw");
        assert.equal(await dana.$eval(".collab-connect input[type=text]", i => i.value), base);
        await Promise.all([dana.waitForNavigation({ waitUntil: "domcontentloaded" }), dana.click(".collab-connect button[type=submit]")]);

        await dana.waitForSelector(".collab-login input[type=text]");
        assert.match(await dana.$eval(".collab-server-line", e => e.textContent), new RegExp(`Server: 127\\.0\\.0\\.1:${app.port}`));
        // Only the name is asked now.
        assert.equal(await dana.$(".collab-login input[type=password]"), null);
        await dana.type(".collab-login input[type=text]", "Dana");
        await dana.click(".collab-login button[type=submit]");
        await ready(dana);
        assert.equal(await dana.evaluate(() => getComputedStyle(document.getElementById("collab-connect-btn")).display), "none");
        const search = new URLSearchParams(await dana.evaluate(() => location.search));
        assert.equal(search.get("server"), base);
        const room = search.get("doc");
        assert.equal(await ctrl(dana, () => jsonldEditor.app.getCollab().ctrl.inviteLink()), `${staticBase}?server=${encodeURIComponent(base)}&doc=${room}`);

        // An edit made on the static site reaches someone on the server's own page.
        const erin = await person("Erin");
        await ready(erin.page);
        await ctrl(erin.page, id => jsonldEditor.app.getCollab().ctrl.openDoc(id), room);
        await until(erin.page, id => jsonldEditor.app.getCollab().ctrl.doc().id === id && jsonldEditor.app.getCollab().ctrl.status() === "connected", room);
        await dana.bringToFront();
        await dana.evaluate(() => jsonldEditor.app.mutate(w => { w.graph().push({ "@id": "https://example.org/fromStatic" }); return true; }, { message: "Dana adds a node" }));
        await until(erin.page, () => (jsonldEditor.state.doc["@graph"] || []).some(n => n["@id"] === "https://example.org/fromStatic"));
        await erin.ctx.close();

        // The address is remembered; "Leave this server" goes back to editing alone.
        await dana.goto(staticBase, { waitUntil: "domcontentloaded" });
        await ready(dana);
        await Promise.all([dana.waitForNavigation({ waitUntil: "domcontentloaded" }), dana.evaluate(() => jsonldEditor.app.getCollab().ctrl.leaveServer())]);
        await until(dana, () => window.jsonldEditor && jsonldEditor.state.model);
        assert.equal(await dana.evaluate(() => jsonldEditor.app.getCollab()), null);
        assert.equal(await dana.evaluate(() => location.search), "");
        assert.deepEqual(errs, []);
    } finally {
        await ctx.close();
        await new Promise(r => site.close(r));
    }
});
