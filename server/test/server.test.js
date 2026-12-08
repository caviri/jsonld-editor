import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import WebSocket from "ws";
import * as Y from "yjs";
import { WebsocketProvider } from "y-websocket";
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
