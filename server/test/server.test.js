import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import WebSocket from "ws";
import * as Y from "yjs";
import { WebsocketProvider } from "y-websocket";
import * as syncProtocol from "y-protocols/sync";
import * as awarenessProtocol from "y-protocols/awareness";
import * as encoding from "lib0/encoding";
import * as decoding from "lib0/decoding";
import { startServer } from "../index.js";
import { createModel, decompose } from "../../collab/model.js";

const M = createModel(Y);
const dataDir = mkdtempSync(path.join(tmpdir(), "jsonld-collab-"));
const env = { EDITOR_PASSWORD: "s3cret", DATA_DIR: dataDir, PORT: "0", HOST: "127.0.0.1", DEFAULT_DOC: "main" };
let app;
let base;

const wait = (ms) => new Promise(r => setTimeout(r, ms));
async function until(fn, ms = 4000) {
    const t0 = Date.now();
    while (Date.now() - t0 < ms) { if (await fn()) return true; await wait(25); }
    throw new Error("timed out");
}
async function call(method, url, body, token) {
    const res = await fetch(base + url, { method, headers: Object.assign({ "Content-Type": "application/json" }, token ? { Authorization: `Bearer ${token}` } : {}), body: body ? JSON.stringify(body) : undefined });
    return { status: res.status, body: await res.json().catch(() => null) };
}
async function login(name) {
    const r = await call("POST", "/api/login", { password: "s3cret", name });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    return r.body;
}
function connect(id, token) {
    const doc = new Y.Doc();
    const provider = new WebsocketProvider(base.replace("http", "ws") + "/ws", id, doc, { params: { token }, WebSocketPolyfill: WebSocket, disableBc: true });
    return { doc, provider, synced: new Promise(r => provider.once("sync", r)) };
}

before(async () => {
    app = await startServer({ env, quiet: true });
    base = `http://127.0.0.1:${app.port}`;
});
after(async () => {
    await app.stop();
    rmSync(dataDir, { recursive: true, force: true });
});

test("config is public, everything else needs a token", async () => {
    const c = await call("GET", "/api/collab/config");
    assert.equal(c.body.collab, true);
    assert.equal(c.body.auth, true);
    assert.equal((await call("GET", "/api/docs")).status, 401);
    assert.equal((await call("POST", "/api/login", { password: "nope", name: "Eve" })).status, 401);
    assert.equal((await call("POST", "/api/login", { password: "s3cret", name: "  " })).status, 400);
    const ok = await login("Alice");
    assert.equal(ok.user.name, "Alice");
    const docs = await call("GET", "/api/docs", null, ok.token);
    assert.deepEqual(docs.body.docs.map(d => d.id), ["main"]);
    assert.ok(docs.body.templates.some(t => t.id === "ontology"));
});

test("static files are served, private files are not", async () => {
    const page = await fetch(base + "/");
    assert.equal(page.status, 200);
    assert.match(await page.text(), /<head>\s*<meta name="jsonld-editor-collab" content="api\/collab\/config">/);
    assert.equal((await fetch(base + "/collab/model.js")).status, 200);
    assert.equal((await fetch(base + "/server/index.js")).status, 404);
    assert.equal((await fetch(base + "/collab/package.json")).status, 404);
    assert.equal((await fetch(base + "/.git/config")).status, 404);
    assert.equal((await fetch(base + "/js/../server/index.js")).status, 404);
    const v = await fetch(base + "/vendor/collab-deps.mjs");
    assert.equal(v.status, 200);
    assert.match(await v.text(), /yjs@13/);
});

test("a WebSocket without a valid token is closed with 4401", async () => {
    const ws = new WebSocket(base.replace("http", "ws") + "/ws/main?token=forged.token");
    const code = await new Promise(r => ws.on("close", c => r(c)));
    assert.equal(code, 4401);
});

test("two people edit together; the server attributes every change", async () => {
    const a = await login("Alice");
    const b = await login("Bob");
    const created = await call("POST", "/api/docs", { title: "Team ontology", template: "ontology" }, a.token);
    assert.equal(created.status, 201);
    const id = created.body.doc.id;
    assert.equal(id, "team-ontology");

    const ca = connect(id, a.token);
    const cb = connect(id, b.token);
    await Promise.all([ca.synced, cb.synced]);
    assert.equal(M.toJson(ca.doc)["@graph"].length, 3);

    let baseA = M.project(ca.doc);
    const json = structuredClone(M.toJson(ca.doc));
    json["@graph"].push({ "@id": "ex:Dataset", "@type": "owl:Class", "rdfs:label": "Dataset" });
    M.commitLocal(ca.doc, baseA, decompose(json, baseA), { user: Object.assign({}, a.user, { name: "Alice" }), via: "workbench", what: "Created ex:Dataset" });
    await until(() => M.toJson(cb.doc)["@graph"].some(n => n["@id"] === "ex:Dataset"));

    // Bob claims to be someone else: the server records his signed-in name.
    let baseB = M.project(cb.doc);
    const jb = structuredClone(M.toJson(cb.doc));
    jb["@graph"][1]["rdfs:label"] = "Research project!";
    M.commitLocal(cb.doc, baseB, decompose(jb, baseB), { user: { id: "x", name: "Mallory" }, via: "source", what: "edit" });
    await until(() => M.toJson(ca.doc)["@graph"][1]["rdfs:label"] === "Research project!");

    await until(async () => (await call("GET", `/api/docs/${id}/history`, null, a.token)).body.entries.length >= 3);
    const h = (await call("GET", `/api/docs/${id}/history`, null, a.token)).body.entries;
    assert.equal(h[0].user.name, "Bob");
    assert.equal(h[0].user.claimed, "Mallory");
    assert.equal(h[1].user.name, "Alice");
    assert.equal(h[1].nodes[0].id, "ex:Dataset");
    const nodeHistory = (await call("GET", `/api/docs/${id}/history?node=ex:ResearchProject`, null, a.token)).body.entries;
    assert.ok(nodeHistory.length >= 1 && nodeHistory.every(e => e.nodes.some(n => n.key === "ex:ResearchProject")));

    // Presence: both are online in the document list.
    await until(async () => (await call("GET", "/api/docs", null, a.token)).body.docs.find(d => d.id === id).online.length === 2);

    // A named version, then the readable file on disk.
    const v = await call("POST", `/api/docs/${id}/versions`, { label: "First draft" }, b.token);
    assert.equal(v.status, 201);
    assert.equal(v.body.version.by.name, "Bob");
    const list = await call("GET", `/api/docs/${id}/versions`, null, a.token);
    assert.equal(list.body.versions[0].label, "First draft");
    const full = await call("GET", `/api/docs/${id}/versions/${list.body.versions[0].id}`, null, a.token);
    assert.equal(full.body.version.doc["@graph"].length, 4);
    const onDisk = JSON.parse(readFileSync(path.join(dataDir, "docs", id, "document.jsonld"), "utf8"));
    assert.equal(onDisk["@graph"][1]["rdfs:label"], "Research project!");

    [ca, cb].forEach(c => { c.provider.destroy(); c.doc.destroy(); });
});

test("documents survive a restart (state.bin), and a lost document can be restored from a client", async () => {
    const a = await login("Alice");
    const c = connect("team-ontology", a.token);
    await c.synced;
    const before = JSON.stringify(M.toJson(c.doc));
    const logLength = M.parts(c.doc).log.length;
    c.provider.destroy();
    c.doc.destroy();
    await app.stop();
    app = await startServer({ env, quiet: true });
    base = `http://127.0.0.1:${app.port}`;
    const a2 = await login("Alice");
    const c2 = connect("team-ontology", a2.token);
    await c2.synced;
    assert.equal(JSON.stringify(M.toJson(c2.doc)), before);
    assert.equal(M.parts(c2.doc).log.length, logLength, "the log came back too");

    // Restore under a new id from the client's state (e.g. an ephemeral server lost it).
    const state = Buffer.from(Y.encodeStateAsUpdate(c2.doc)).toString("base64");
    const r = await call("POST", "/api/docs", { title: "Restored", id: "restored-copy", state }, a2.token);
    assert.equal(r.status, 201);
    const c3 = connect("restored-copy", a2.token);
    await c3.synced;
    assert.equal(JSON.stringify(M.toJson(c3.doc)), before);
    [c2, c3].forEach(c => { c.provider.destroy(); c.doc.destroy(); });
});

test("rename and delete", async () => {
    const a = await login("Alice");
    const created = await call("POST", "/api/docs", { title: "Scratch", content: { "@graph": [] } }, a.token);
    const id = created.body.doc.id;
    const r = await call("PATCH", `/api/docs/${id}`, { title: "Scratch pad" }, a.token);
    assert.equal(r.body.doc.title, "Scratch pad");
    assert.equal((await call("DELETE", `/api/docs/${id}`, null, a.token)).status, 200);
    assert.equal((await call("GET", `/api/docs/${id}`, null, a.token)).status, 404);
    const ws = new WebSocket(`${base.replace("http", "ws")}/ws/${id}?token=${encodeURIComponent(a.token)}`);
    assert.equal(await new Promise(res => ws.on("close", c => res(c))), 4404);
});

test("a guest link opens one room, without the password, until it expires", async () => {
    const a = await login("Alice");
    const room = (await call("POST", "/api/docs", { title: "Guest room", template: "empty" }, a.token)).body.doc.id;
    const inv = await call("POST", `/api/docs/${room}/invites`, { hours: 1 }, a.token);
    assert.equal(inv.status, 201);
    assert.ok(Date.parse(inv.body.expiresAt) - Date.now() <= 3600 * 1000 + 1000);

    // An invitation is not a session, and a forged one is refused.
    assert.equal((await call("GET", "/api/docs", null, inv.body.invite)).status, 401);
    assert.equal((await call("POST", "/api/login", { name: "Mallory", invite: `${inv.body.invite}x` })).status, 401);

    const g = await call("POST", "/api/login", { name: "Gina", invite: inv.body.invite });
    assert.equal(g.status, 200);
    assert.equal(g.body.user.scope, room);
    assert.ok(g.body.user.exp <= Date.parse(inv.body.expiresAt), "the guest's access ends with the invitation");
    const t = g.body.token;
    assert.deepEqual((await call("GET", "/api/docs", null, t)).body.docs.map(d => d.id), [room]);
    assert.equal((await call("GET", `/api/docs/${room}/history`, null, t)).status, 200);
    assert.equal((await call("POST", `/api/docs/${room}/versions`, { label: "By a guest" }, t)).status, 201);
    for (const [method, url, body] of [
        ["GET", "/api/docs/main"], ["GET", "/api/docs/main/jsonld"], ["POST", "/api/docs", { title: "Mine" }],
        ["PATCH", `/api/docs/${room}`, { title: "Renamed" }], ["DELETE", `/api/docs/${room}`],
        ["POST", `/api/docs/${room}/invites`, { hours: 1 }], ["POST", "/api/docs/main/invite", { to: ["x"] }], ["GET", "/api/sync"],
    ]) assert.equal((await call(method, url, body, t)).status, 403, `${method} ${url}`);

    const other = new WebSocket(`${base.replace("http", "ws")}/ws/main?token=${encodeURIComponent(t)}`);
    assert.equal(await new Promise(res => other.on("close", c => res(c))), 4403);
    const c = connect(room, t);
    await c.synced;
    await until(async () => (await call("GET", "/api/docs", null, a.token)).body.docs.find(d => d.id === room).online.some(u => u.name === "Gina" && u.guest));
    c.provider.destroy();
    c.doc.destroy();
});

/**
 * A bare y-websocket client: it sends exactly the messages it is told to, whatever its role
 * (a page that ignores what the editor's own code would refuse to do).
 */
async function rawClient(id, token) {
    const ws = new WebSocket(`${base.replace("http", "ws")}/ws/${id}?token=${encodeURIComponent(token)}`);
    ws.binaryType = "arraybuffer";
    const doc = new Y.Doc();
    const awareness = new awarenessProtocol.Awareness(doc);
    const got = { step1: 0, step2: 0, update: 0, awareness: 0 };
    ws.on("message", data => {
        const decoder = decoding.createDecoder(new Uint8Array(data));
        const type = decoding.readVarUint(decoder);
        if (type === 0) {
            const sub = decoder.arr[decoder.pos];
            got[["step1", "step2", "update"][sub]] += 1;
            const enc = encoding.createEncoder();
            encoding.writeVarUint(enc, 0);
            // Answers the server's step 1 with a step 2, as every client does.
            syncProtocol.readSyncMessage(decoder, enc, doc, "server");
            if (encoding.length(enc) > 1) ws.send(encoding.toUint8Array(enc));
        } else if (type === 1) {
            got.awareness += 1;
            awarenessProtocol.applyAwarenessUpdate(awareness, decoding.readVarUint8Array(decoder), "server");
        }
    });
    await new Promise((res, rej) => { ws.on("open", res); ws.on("error", rej); });
    const sync = write => { const enc = encoding.createEncoder(); encoding.writeVarUint(enc, 0); write(enc); ws.send(encoding.toUint8Array(enc)); };
    return {
        ws, doc, awareness, got,
        sendStep1: () => sync(enc => syncProtocol.writeSyncStep1(enc, doc)),
        sendStep2: () => sync(enc => syncProtocol.writeSyncStep2(enc, doc)),
        sendUpdate: update => sync(enc => syncProtocol.writeUpdate(enc, update)),
        sendAwareness: (ids, from = awareness) => {
            const enc = encoding.createEncoder();
            encoding.writeVarUint(enc, 1);
            encoding.writeVarUint8Array(enc, awarenessProtocol.encodeAwarenessUpdate(from, ids));
            ws.send(encoding.toUint8Array(enc));
        },
        close: () => { ws.close(); awareness.destroy(); doc.destroy(); },
    };
}

test("a read-only guest link: the role is in the signed invitation and the token, never taken from the browser", async () => {
    const a = await login("Alice");
    const room = (await call("POST", "/api/docs", { title: "Reading room", template: "ontology" }, a.token)).body.doc.id;
    assert.equal((await call("POST", `/api/docs/${room}/invites`, { hours: 1, role: "admin" }, a.token)).status, 400);
    const inv = await call("POST", `/api/docs/${room}/invites`, { hours: 1, role: "read" }, a.token);
    assert.equal(inv.status, 201);
    assert.equal(inv.body.role, "read");
    assert.equal(app.auth.verifyInvite(inv.body.invite).role, "read");
    // Without a role, and with "edit": an editor, as before.
    const plain = await call("POST", `/api/docs/${room}/invites`, { hours: 1 }, a.token);
    assert.equal(plain.body.role, "edit");
    assert.equal(app.auth.verifyInvite(plain.body.invite).role, "edit");
    assert.equal((await call("POST", `/api/docs/${room}/invites`, { hours: 1, role: "edit" }, a.token)).body.role, "edit");

    // The browser asks to be an editor: the invitation decides.
    const g = await call("POST", "/api/login", { name: "Rita", invite: inv.body.invite, role: "edit", scope: "main", user: { role: "edit" } });
    assert.equal(g.status, 200);
    assert.equal(g.body.user.role, "read");
    assert.equal(g.body.user.scope, room);
    const me = await call("GET", "/api/me", null, g.body.token);
    assert.equal(me.body.user.role, "read");
    assert.equal(me.body.user.scope, room);
    // A token with the role edited out is not the signed one.
    const [body, mac] = g.body.token.split(".");
    const payload = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
    assert.equal(payload.role, "read");
    delete payload.role;
    const forged = `${Buffer.from(JSON.stringify(payload)).toString("base64url")}.${mac}`;
    assert.equal((await call("GET", "/api/me", null, forged)).status, 401);
    // A role this server does not know gives no more than looking.
    assert.equal(app.auth.verify(app.auth.sign({ id: "abcdef", name: "Odd", exp: Date.now() + 60000, scope: room, role: "owner" })).role, "read");

    // An editor guest, and the people who signed in with the password, have no role to limit them.
    const e = await call("POST", "/api/login", { name: "Eddie", invite: plain.body.invite });
    assert.equal(e.body.user.role, undefined);
    assert.equal(a.user.role, undefined);
});

test("a read-only guest is refused on every route that changes something", async () => {
    const a = await login("Alice");
    const room = "reading-room";
    const inv = await call("POST", `/api/docs/${room}/invites`, { hours: 1, role: "read" }, a.token);
    const t = (await call("POST", "/api/login", { name: "Rita", invite: inv.body.invite })).body.token;
    const versionsBefore = (await call("GET", `/api/docs/${room}/versions`, null, a.token)).body.versions.length;
    for (const [method, url, body] of [
        ["POST", "/api/docs", { title: "Mine" }],
        ["POST", "/api/docs", { title: "Mine", id: "mine", state: Buffer.from(Y.encodeStateAsUpdate(new Y.Doc())).toString("base64") }],
        ["PATCH", `/api/docs/${room}`, { title: "Renamed" }],
        ["DELETE", `/api/docs/${room}`],
        ["POST", `/api/docs/${room}/invites`, { hours: 1 }],
        ["POST", `/api/docs/${room}/invites`, { hours: 1, role: "edit" }],
        ["POST", `/api/docs/${room}/invite`, { to: ["x"] }],
        ["POST", `/api/docs/${room}/versions`, { label: "By a reader" }],
        ["POST", "/api/sync"],
        ["PUT", `/api/docs/${room}`, { title: "x" }],
        ["PATCH", "/api/docs/main", { title: "Renamed" }],
        ["DELETE", "/api/docs/main"],
    ]) {
        const r = await call(method, url, body, t);
        assert.equal(r.status, 403, `${method} ${url}`);
        assert.equal(r.body.ok, false);
    }
    // Nothing happened.
    const docs = (await call("GET", "/api/docs", null, a.token)).body.docs;
    assert.equal(docs.find(d => d.id === room).title, "Reading room");
    assert.ok(!docs.some(d => d.id === "mine" || d.title === "Mine"));
    assert.equal((await call("GET", `/api/docs/${room}/versions`, null, a.token)).body.versions.length, versionsBefore);
    // Looking is allowed, in this room only.
    for (const url of ["/api/docs", `/api/docs/${room}`, `/api/docs/${room}/jsonld`, `/api/docs/${room}/history`, `/api/docs/${room}/versions`]) {
        assert.equal((await fetch(base + url, { headers: { Authorization: `Bearer ${t}` } })).status, 200, url);
    }
    assert.equal((await call("GET", "/api/docs/main", null, t)).status, 403);
    // The same routes still work for a guest who can edit (as before roles existed).
    const plain = await call("POST", `/api/docs/${room}/invites`, { hours: 1 }, a.token);
    const et = (await call("POST", "/api/login", { name: "Eddie", invite: plain.body.invite })).body.token;
    assert.equal((await call("POST", `/api/docs/${room}/versions`, { label: "By an editor guest" }, et)).status, 201);
});

test("the server drops document updates from a read-only connection; state, updates and presence still flow", async () => {
    const a = await login("Alice");
    const room = "reading-room";
    const inv = await call("POST", `/api/docs/${room}/invites`, { hours: 1, role: "read" }, a.token);
    const g = (await call("POST", "/api/login", { name: "Rita", invite: inv.body.invite })).body;
    const ca = connect(room, a.token);
    await ca.synced;
    const serverDoc = (await app.rooms.get(room)).doc;
    const text = d => JSON.stringify(M.toJson(d));
    const state = d => Buffer.from(Y.encodeStateAsUpdate(d)).toString("base64");
    const before = text(serverDoc);
    const stateBefore = state(serverDoc);

    const r = await rawClient(room, g.token);
    // The room's state reaches the reader: the server answers sync step 1 with step 2.
    r.sendStep1();
    await until(() => r.got.step2 >= 1 && text(r.doc) === before);
    assert.equal(M.toJson(r.doc)["@graph"].length, 3);

    // The reader writes: the document, the log and the shared canvas, as an update message…
    const updates = [];
    r.doc.on("update", (u, origin) => { if (origin !== "server") updates.push(u); });
    const baseR = M.project(r.doc);
    const json = structuredClone(M.toJson(r.doc));
    json["@graph"].push({ "@id": "ex:Smuggled", "@type": "owl:Class" });
    M.commitLocal(r.doc, baseR, decompose(json, baseR), { user: g.user, via: "source", what: "should never arrive" });
    r.doc.getArray("canvas-ink").push([{ id: "s1", pts: [[0, 0], [1, 1]] }]);
    r.doc.getMap("canvas-pos").set("instances\nex:Project", [5, 5]);
    r.doc.getMap("canvas-views").set("mine", { name: "Mine" });
    assert.ok(updates.length >= 2);
    updates.forEach(u => r.sendUpdate(u));
    r.sendUpdate(Y.encodeStateAsUpdate(r.doc));
    // …and as sync step 2 (what a client sends when it connects with changes of its own).
    r.sendStep2();
    // An editor's change made after them arrives everywhere: the dropped ones are not just late.
    const baseA = M.project(ca.doc);
    const ja = structuredClone(M.toJson(ca.doc));
    ja["@graph"].push({ "@id": "ex:FromAlice", "@type": "owl:Class" });
    M.commitLocal(ca.doc, baseA, decompose(ja, baseA), { user: a.user, via: "workbench", what: "Created ex:FromAlice" });
    await until(() => M.toJson(serverDoc)["@graph"].some(n => n["@id"] === "ex:FromAlice"));
    await until(() => M.toJson(r.doc)["@graph"].some(n => n["@id"] === "ex:FromAlice"), 4000);
    await wait(300);
    for (const [who, d] of [["server", serverDoc], ["Alice", ca.doc]]) {
        assert.ok(!text(d).includes("Smuggled"), `${who}: the reader's node is not in the document`);
        assert.equal(d.getArray("canvas-ink").length, 0, `${who}: no drawing`);
        assert.equal(d.getMap("canvas-pos").size, 0, `${who}: no node place`);
        assert.equal(d.getMap("canvas-views").size, 0, `${who}: no saved view`);
        assert.ok(!M.parts(d).log.toArray().some(e => e.what === "should never arrive"), `${who}: no log entry`);
    }
    assert.equal(text(ca.doc), text(serverDoc));
    assert.notEqual(state(serverDoc), stateBefore, "the editor's change is there");
    const history = (await call("GET", `/api/docs/${room}/history`, null, a.token)).body.entries;
    assert.ok(!history.some(e => e.user && e.user.name === "Rita"), "nothing is filed under the reader's name");
    assert.ok(r.got.update >= 1, "the reader received the editor's update");

    // Presence passes: the editor sees the reader's name and selection.
    r.awareness.setLocalState({ user: { id: g.user.id, name: "Rita", color: "#123456" }, sel: ["ex:Project"] });
    r.sendAwareness([r.doc.clientID]);
    await until(() => { const s = ca.provider.awareness.getStates().get(r.doc.clientID); return s && s.user.name === "Rita" && s.sel[0] === "ex:Project"; });
    // The reader is listed as read-only.
    const online = (await call("GET", "/api/docs", null, a.token)).body.docs.find(d => d.id === room).online;
    assert.equal(online.find(u => u.name === "Rita").readOnly, true);
    assert.equal(online.find(u => u.name === "Alice").readOnly, false);
    // …but only their own presence: a message about the editor's is dropped.
    ca.provider.awareness.setLocalStateField("user", { id: a.user.id, name: "Alice", color: "#2563eb" });
    await until(() => { const s = r.awareness.getStates().get(ca.doc.clientID); return s && s.user && s.user.name === "Alice"; });
    const fake = new awarenessProtocol.Awareness(new Y.Doc());
    fake.clientID = ca.doc.clientID;
    fake.states.set(ca.doc.clientID, { user: { id: "x", name: "Not Alice", color: "#000000" } });
    fake.meta.set(ca.doc.clientID, { clock: 1e6, lastUpdated: Date.now() });
    r.sendAwareness([ca.doc.clientID], fake);
    await wait(300);
    assert.equal(ca.provider.awareness.getLocalState().user.name, "Alice");
    assert.equal((await app.rooms.get(room)).awareness.getStates().get(ca.doc.clientID).user.name, "Alice");
    fake.destroy();

    // The editor's own page code (y-websocket's provider), signed in read-only: the same.
    const cr = connect(room, g.token);
    await cr.synced;
    assert.equal(text(cr.doc), text(serverDoc));
    cr.doc.getArray("canvas-ink").push([{ id: "s2", pts: [[0, 0]] }]);
    const baseA2 = M.project(ca.doc);
    const ja2 = structuredClone(M.toJson(ca.doc));
    ja2["@graph"].push({ "@id": "ex:Second", "@type": "owl:Class" });
    M.commitLocal(ca.doc, baseA2, decompose(ja2, baseA2), { user: a.user, via: "workbench", what: "Created ex:Second" });
    await until(() => M.toJson(cr.doc)["@graph"].some(n => n["@id"] === "ex:Second"));
    await wait(200);
    assert.equal(serverDoc.getArray("canvas-ink").length, 0);
    assert.equal(ca.doc.getArray("canvas-ink").length, 0);

    // A guest who can edit, with a token from before roles (no role in it): still an editor.
    const old = app.auth.sign({ exp: Date.now() + 60000, id: "oldguest1", name: "Olga", color: "#059669", scope: room });
    assert.equal(app.auth.verify(old).role, undefined);
    const oldInvite = app.auth.sign({ k: "inv", doc: room, exp: Date.now() + 60000, by: "Alice" });
    const og = await call("POST", "/api/login", { name: "Olga", invite: oldInvite });
    assert.equal(og.status, 200);
    assert.equal(og.body.user.role, undefined);
    for (const token of [old, og.body.token]) {
        const o = await rawClient(room, token);
        o.sendStep1();
        await until(() => o.got.step2 >= 1);
        const n = serverDoc.getArray("canvas-ink").length;
        const ups = [];
        o.doc.on("update", (u, origin) => { if (origin !== "server") ups.push(u); });
        o.doc.getArray("canvas-ink").push([{ id: `old${n}`, pts: [[0, 0]] }]);
        ups.forEach(u => o.sendUpdate(u));
        await until(() => serverDoc.getArray("canvas-ink").length === n + 1 && ca.doc.getArray("canvas-ink").length === n + 1);
        o.close();
    }

    r.close();
    [ca, cr].forEach(c => { c.provider.destroy(); c.doc.destroy(); });
});

test("people online in another room get an invitation", async () => {
    const a = await login("Alice");
    const b = await login("Bob");
    const room = (await call("POST", "/api/docs", { title: "Side room", template: "empty" }, a.token)).body.doc.id;
    const ca = connect(room, a.token);
    const cb = connect("main", b.token);
    const notices = [];
    cb.provider.messageHandlers[100] = (_enc, decoder) => {
        let len = 0; let shift = 0; let x;
        do { x = decoder.arr[decoder.pos++]; len += (x & 127) * 2 ** shift; shift += 7; } while (x > 127);
        notices.push(JSON.parse(new TextDecoder().decode(decoder.arr.subarray(decoder.pos, decoder.pos + len))));
    };
    await Promise.all([ca.synced, cb.synced]);
    const online = (await call("GET", "/api/docs", null, a.token)).body.docs.find(d => d.id === "main").online;
    assert.equal(online.find(u => u.name === "Bob").id, b.user.id);
    const r = await call("POST", `/api/docs/${room}/invite`, { to: [b.user.id, "nobody"] }, a.token);
    assert.equal(r.body.sent, 1);
    await until(() => notices.length === 1);
    assert.equal(notices[0].type, "invite");
    assert.deepEqual(notices[0].doc, { id: room, title: "Side room" });
    assert.equal(notices[0].from.name, "Alice");
    assert.equal((await call("POST", `/api/docs/${room}/invite`, { to: [] }, a.token)).status, 400);
    [ca, cb].forEach(c => { c.provider.destroy(); c.doc.destroy(); });
});

test("the static editor on another site can use the server (CORS), with the same Yjs build", async () => {
    const origin = "https://someone.github.io";
    const pre = await fetch(`${base}/api/login`, { method: "OPTIONS", headers: { Origin: origin, "Access-Control-Request-Method": "POST", "Access-Control-Request-Headers": "authorization,content-type" } });
    assert.equal(pre.status, 204);
    assert.equal(pre.headers.get("access-control-allow-origin"), "*");
    assert.match(pre.headers.get("access-control-allow-headers"), /Authorization/);
    const cfg = await fetch(`${base}/api/collab/config`, { headers: { Origin: origin } });
    assert.equal(cfg.headers.get("access-control-allow-origin"), "*");
    // The bundle in the repository (for static hosts) is the one this server builds.
    const built = Buffer.from(await (await fetch(`${base}/collab/vendor/collab-deps.mjs`)).arrayBuffer());
    const committed = readFileSync(new URL("../../collab/vendor/collab-deps.mjs", import.meta.url));
    assert.ok(built.equals(committed), "collab/vendor/collab-deps.mjs is out of date: run `npm run build:vendor`");
});

test("ALLOW_ORIGINS limits the sites; SERVE_APP=false is a relay only", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "jsonld-relay-"));
    const relay = await startServer({ env: Object.assign({}, env, { DATA_DIR: dir, ALLOW_ORIGINS: "https://caviri.github.io", SERVE_APP: "false", EDITOR_URL: "https://caviri.github.io/jsonld-editor/" }), quiet: true });
    const rb = `http://127.0.0.1:${relay.port}`;
    try {
        const home = await fetch(`${rb}/`);
        assert.equal(home.status, 200);
        const html = await home.text();
        assert.match(html, /collaboration relay/);
        assert.match(html, /h4ck1ng.science/);
        assert.ok(html.includes(`https://caviri.github.io/jsonld-editor/?server=${encodeURIComponent(`${rb}/`)}`), html);
        assert.equal((await fetch(`${rb}/js/app.js`)).status, 404);
        assert.equal((await fetch(`${rb}/api/collab/config`, { headers: { Origin: "https://evil.example" } })).status, 403);
        const ok = await fetch(`${rb}/api/collab/config`, { headers: { Origin: "https://caviri.github.io" } });
        assert.equal(ok.status, 200);
        assert.equal(ok.headers.get("access-control-allow-origin"), "https://caviri.github.io");
        assert.equal((await fetch(`${rb}/api/collab/config`)).status, 200, "no Origin: not a page on another site");
        const login2 = await fetch(`${rb}/api/login`, { method: "POST", headers: { "Content-Type": "application/json", Origin: "https://caviri.github.io" }, body: JSON.stringify({ password: "s3cret", name: "Alice" }) });
        const tok = (await login2.json()).token;
        const bad = new WebSocket(`${rb.replace("http", "ws")}/ws/main?token=${encodeURIComponent(tok)}`, { origin: "https://evil.example" });
        await new Promise(res => bad.on("error", res));
        const good = new WebSocket(`${rb.replace("http", "ws")}/ws/main?token=${encodeURIComponent(tok)}`, { origin: "https://caviri.github.io" });
        await new Promise((res, rej) => { good.on("open", res); good.on("error", rej); });
        // The relay's page says, as counts, who uses it: no names of rooms or people.
        const info = await (await fetch(`${rb}/api/relay`)).json();
        assert.equal(info.password, true);
        assert.equal(info.rooms, 1);
        assert.deepEqual(info.allowedSites, ["https://caviri.github.io"]);
        assert.deepEqual(info.services, [{ site: "caviri.github.io", connections: 1 }]);
        assert.equal(info.people, 1);
        assert.ok(!JSON.stringify(info).includes("Alice") && !JSON.stringify(info).includes("main"));
        good.close();
    } finally {
        await relay.stop();
        rmSync(dir, { recursive: true, force: true });
    }
});
