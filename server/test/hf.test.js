// Version control on the Hugging Face Hub, against an in-memory Hub.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import WebSocket from "ws";
import * as Y from "yjs";
import { WebsocketProvider } from "y-websocket";
import { startServer } from "../index.js";
import { createModel, decompose } from "../../collab/model.js";

const M = createModel(Y);
const wait = ms => new Promise(r => setTimeout(r, ms));
async function until(fn, ms = 5000) {
    const t0 = Date.now();
    while (Date.now() - t0 < ms) { if (await fn()) return true; await wait(25); }
    throw new Error("timed out");
}

/** Just enough of @huggingface/hub: one dataset, files in a Map, a list of commits. */
function fakeHub() {
    const files = new Map();
    const commits = [];
    const state = { exists: false, created: null, failNext: 0 };
    return {
        files, commits, state,
        async repoExists() { return state.exists; },
        async createRepo({ repo, visibility }) { state.exists = true; state.created = { repo, visibility }; return { repoUrl: "", id: repo.name }; },
        async *listFiles({ path: prefix }) {
            for (const p of [...files.keys()]) if (!prefix || p.startsWith(`${prefix}/`)) yield { type: "file", path: p };
        },
        async downloadFile({ path: p }) { return files.has(p) ? new Blob([files.get(p)]) : null; },
        async commit({ title, description, operations }) {
            if (state.failNext > 0) { state.failNext -= 1; throw new Error("Hub unavailable"); }
            for (const op of operations) {
                if (op.operation === "delete") files.delete(op.path);
                else files.set(op.path, Buffer.from(await op.content.arrayBuffer()));
            }
            commits.push({ title, description, ops: operations.map(o => `${o.operation === "delete" ? "-" : "+"}${o.path}`) });
            return { commit: { oid: String(commits.length), url: `https://hub.test/commit/${commits.length}` } };
        },
    };
}

async function boot(hub, dataDir) {
    const env = { EDITOR_PASSWORD: "pw", DATA_DIR: dataDir, PORT: "0", HOST: "127.0.0.1", HF_TOKEN: "hf_test", HF_DATASET: "team/jsonld-docs", HF_SYNC_MINUTES: "60" };
    const app = await startServer({ env, quiet: true, hub });
    const base = `http://127.0.0.1:${app.port}`;
    const call = async (method, url, body, token) => {
        const res = await fetch(base + url, { method, headers: Object.assign({ "Content-Type": "application/json" }, token ? { Authorization: `Bearer ${token}` } : {}), body: body ? JSON.stringify(body) : undefined });
        return { status: res.status, body: await res.json().catch(() => null) };
    };
    const login = async name => (await call("POST", "/api/login", { password: "pw", name })).body;
    const connect = (id, token) => {
        const doc = new Y.Doc();
        const provider = new WebsocketProvider(base.replace("http", "ws") + "/ws", id, doc, { params: { token }, WebSocketPolyfill: WebSocket, disableBc: true });
        return { doc, provider, synced: new Promise(r => provider.once("sync", r)) };
    };
    return { app, call, login, connect };
}

function edit(c, user, fn, what) {
    const base = M.project(c.doc);
    const json = structuredClone(M.toJson(c.doc));
    fn(json);
    M.commitLocal(c.doc, base, decompose(json, base), { user, via: "source", what });
}

test("documents are committed to the dataset, one file per node, and restored from it", async () => {
    const hub = fakeHub();
    const dirA = mkdtempSync(path.join(tmpdir(), "jsonld-hf-a-"));
    const dirB = mkdtempSync(path.join(tmpdir(), "jsonld-hf-b-"));
    let a = await boot(hub, dirA);
    let b = null;
    try {
        // A private dataset with a card, created at start-up.
        assert.deepEqual(hub.state.created, { repo: { type: "dataset", name: "team/jsonld-docs" }, visibility: "private" });
        assert.ok(hub.files.has("README.md"));

        const alice = await a.login("Alice");
        const content = { "@context": { ex: "https://example.org/" }, "@graph": [
            { "@id": "ex:a", "ex:p": "1" },
            { "@id": "ex:b", "ex:p": "2" },
            { "@id": "ex:c", "ex:p": "3" },
        ] };
        const created = await a.call("POST", "/api/docs", { title: "Shared vocab", content }, alice.token);
        assert.equal(created.status, 201);
        const id = created.body.doc.id;

        const first = await a.call("POST", "/api/sync", null, alice.token);
        assert.equal(first.status, 200, JSON.stringify(first.body));
        assert.ok(first.body.commit);
        for (const f of ["document.jsonld", "meta.json", "state.bin", "history.jsonl", "nodes/_index.json"]) assert.ok(hub.files.has(`docs/${id}/${f}`), f);
        const index = JSON.parse(hub.files.get(`docs/${id}/nodes/_index.json`).toString());
        assert.deepEqual(Object.keys(index).sort(), ["ex:a", "ex:b", "ex:c"]);
        assert.deepEqual(JSON.parse(hub.files.get(`docs/${id}/nodes/${index["ex:b"]}`).toString()), { "@id": "ex:b", "ex:p": "2" });

        // Alice edits ex:a and removes ex:c: only those node files change.
        const c = a.connect(id, alice.token);
        await c.synced;
        edit(c, alice.user, j => {
            j["@graph"][0]["ex:p"] = "one";
            j["@graph"].splice(2, 1);
        }, "Rename a, drop c");
        await until(async () => (await a.call("GET", `/api/docs/${id}/history`, null, alice.token)).body.entries.some(e => e.what === "Rename a, drop c"));
        await a.call("POST", "/api/sync", null, alice.token);
        const second = hub.commits[hub.commits.length - 1];
        assert.match(second.title, /Shared vocab/);
        assert.match(second.title, /by Alice/);
        assert.ok(second.ops.includes(`+docs/${id}/nodes/${index["ex:a"]}`));
        assert.ok(second.ops.includes(`-docs/${id}/nodes/${index["ex:c"]}`));
        assert.ok(!second.ops.some(o => o.endsWith(index["ex:b"])), "an unchanged node is not re-uploaded");

        // A failed commit is retried with the same files.
        edit(c, alice.user, j => { j["@graph"][1]["ex:p"] = "two"; }, "Change b");
        await until(async () => (await a.call("GET", `/api/docs/${id}/history`, null, alice.token)).body.entries.some(e => e.what === "Change b"));
        hub.state.failNext = 1;
        const failed = await a.call("POST", "/api/sync", null, alice.token);
        assert.equal(failed.status, 502);
        assert.match((await a.call("GET", "/api/sync", null, alice.token)).body.hf.lastError, /Hub unavailable/);
        const retried = await a.call("POST", "/api/sync", null, alice.token);
        assert.equal(retried.status, 200);
        assert.ok(hub.commits[hub.commits.length - 1].ops.includes(`+docs/${id}/nodes/${index["ex:b"]}`));
        assert.equal(JSON.parse(hub.files.get(`docs/${id}/document.jsonld`).toString())["@graph"][1]["ex:p"], "two");

        // A named version is committed right away.
        const commitsBefore = hub.commits.length;
        await a.call("POST", `/api/docs/${id}/versions`, { label: "Reviewed" }, alice.token);
        await until(() => hub.commits.length > commitsBefore);
        assert.match(hub.commits[hub.commits.length - 1].title, /Version “Reviewed” of Shared vocab by Alice/);

        c.provider.destroy();
        c.doc.destroy();
        await a.app.stop();
        a = null;

        // A new machine with an empty disk (a restarted Space) gets everything back.
        b = await boot(hub, dirB);
        const bob = await b.login("Bob");
        const docs = (await b.call("GET", "/api/docs", null, bob.token)).body.docs;
        assert.ok(docs.some(d => d.id === id && d.title === "Shared vocab"));
        const doc = (await b.call("GET", `/api/docs/${id}/jsonld`, null, bob.token)).body;
        assert.deepEqual(doc["@graph"].map(n => [n["@id"], n["ex:p"]]), [["ex:a", "one"], ["ex:b", "two"]]);
        const history = (await b.call("GET", `/api/docs/${id}/history`, null, bob.token)).body.entries;
        assert.ok(history.some(e => e.what === "Rename a, drop c" && e.user.name === "Alice"));
        assert.equal((await b.call("GET", `/api/docs/${id}/versions`, null, bob.token)).body.versions[0].label, "Reviewed");
        const cb = b.connect(id, bob.token);
        await cb.synced;
        assert.equal(M.toJson(cb.doc)["@graph"].length, 2);
        cb.provider.destroy();
        cb.doc.destroy();
    } finally {
        if (a) await a.app.stop();
        if (b) await b.app.stop();
        rmSync(dirA, { recursive: true, force: true });
        rmSync(dirB, { recursive: true, force: true });
    }
});
