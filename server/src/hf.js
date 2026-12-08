// Version control on the Hugging Face Hub. With HF_TOKEN and HF_DATASET set,
// the data folder is mirrored to a dataset repository:
//
//   - at start-up, files missing on this machine are downloaded (a Space's disk
//     is wiped on restart; the dataset is where the documents live);
//   - every HF_SYNC_MINUTES, and when someone saves a version, the changed
//     files are committed. The commit message says which documents changed and
//     who changed them;
//   - with HF_NODE_FILES (default on), every node of the graph is also written
//     to docs/<id>/nodes/<node>.json, so the Hub keeps a history per node
//     ("History" on any node file), not only for the whole document.
import * as hubApi from "@huggingface/hub";
import { createHash } from "node:crypto";
import fsp from "node:fs/promises";
import { decompose, displayIdOfKey, ROOT } from "../../collab/model.js";

const PULL_PATTERNS = [/^docs\/[a-z0-9-]+\/(meta\.json|state\.bin|history\.jsonl|document\.jsonld)$/, /^docs\/[a-z0-9-]+\/versions\/[a-z0-9-]+\.json$/];

function nodeFileName(key) {
    const base = (displayIdOfKey(key) || (key === ROOT ? "_document" : "_blank"))
        .replace(/^[a-z][a-z0-9+.-]*:\/\//i, "")
        .replace(/[^A-Za-z0-9._-]+/g, "_")
        .replace(/^[_.]+|_+$/g, "")
        .slice(0, 80) || "node";
    return `${base}-${createHash("sha1").update(key).digest("hex").slice(0, 8)}.json`;
}

const sha = text => createHash("sha1").update(text).digest("hex");

export function createHfSync(config, storage, rooms, deps = {}) {
    const hub = deps.hub || hubApi; // tests pass a fake Hub
    const hf = config.hf;
    const repo = { type: "dataset", name: hf.repo };
    const creds = { accessToken: hf.token, hubUrl: hf.hubUrl };
    const dirty = new Set();
    const activity = new Map(); // docId -> { names: Set, changes, titles }
    let timer = null;
    let committing = null;
    let again = false;
    const status = {
        enabled: true,
        repo: hf.repo,
        url: `${(hf.hubUrl || "https://huggingface.co").replace(/\/$/, "")}/datasets/${hf.repo}`,
        state: "starting",
        lastCommitAt: null,
        lastCommitUrl: null,
        lastError: null,
        commits: 0,
        restoredFiles: 0,
    };

    storage.onChange(rel => {
        if (rel.startsWith("docs/") || rel.startsWith("trash/")) dirty.add(rel);
    });

    function noteActivity(docId, name, title) {
        const a = activity.get(docId) || { names: new Set(), changes: 0, title: title || docId };
        if (name) a.names.add(name);
        a.changes += 1;
        if (title) a.title = title;
        activity.set(docId, a);
    }

    async function ensureRepo() {
        const exists = await hub.repoExists({ repo, ...creds });
        if (exists) return false;
        await hub.createRepo({ repo, ...creds, visibility: hf.private ? "private" : "public" });
        const card = [
            "---",
            "pretty_name: JSON-LD Explorer — shared documents",
            "tags: [json-ld, linked-data, ontology]",
            "---",
            "",
            "# Shared JSON-LD documents",
            "",
            "Written by a [JSON-LD Explorer](https://github.com/caviri/jsonld-editor) collaboration server. Each commit says who changed what.",
            "",
            "| Path | What it is |",
            "|---|---|",
            "| `docs/<id>/document.jsonld` | the document |",
            "| `docs/<id>/nodes/*.json` | one file per node of the graph — open a file's **History** to see how that node changed |",
            "| `docs/<id>/history.jsonl` | every change: who, when, which nodes, before and after |",
            "| `docs/<id>/versions/*.json` | named and automatic versions |",
            "| `docs/<id>/state.bin` | the live collaboration state (Yjs), used to restore the server |",
            "| `docs/<id>/meta.json` | title, created/updated by |",
            "",
        ].join("\n");
        await hub.commit({ repo, ...creds, title: "Create the document store", operations: [{ operation: "addOrUpdate", path: "README.md", content: new Blob([card]) }] });
        return true;
    }

    /** Download the files this machine does not have (start-up). */
    async function pull() {
        let n = 0;
        const nodeFiles = new Map(); // docId -> [paths]
        for await (const f of hub.listFiles({ repo, ...creds, recursive: true, path: "docs" })) {
            if (f.type !== "file") continue;
            const m = /^docs\/([a-z0-9-]+)\/nodes\/(.+\.json)$/.exec(f.path);
            if (m) {
                if (!nodeFiles.has(m[1])) nodeFiles.set(m[1], []);
                nodeFiles.get(m[1]).push(m[2]);
                continue;
            }
            if (!PULL_PATTERNS.some(re => re.test(f.path))) continue;
            const local = storage.abs(f.path);
            try { await fsp.access(local); continue; } catch (_) { /* missing: download */ }
            const blob = await hub.downloadFile({ repo, ...creds, path: f.path });
            if (!blob) continue;
            await storage.writeAtomic(local, Buffer.from(await blob.arrayBuffer()), false);
            n += 1;
        }
        // Remember which node files the Hub has, to delete the ones that go away.
        for (const [docId, files] of nodeFiles) {
            const cacheFile = storage.abs(`docs/${docId}/.nodes-committed.json`);
            try { await fsp.access(cacheFile); } catch (_) {
                await storage.writeAtomic(cacheFile, JSON.stringify(Object.fromEntries(files.map(f => [f, null]))), false);
            }
        }
        status.restoredFiles = n;
        return n;
    }

    async function init() {
        try {
            status.state = "connecting";
            const created = await ensureRepo();
            status.state = "restoring";
            const n = created ? 0 : await pull();
            status.state = "ready";
            console.log(`[hf] ${created ? "created" : "using"} dataset ${hf.repo}${n ? `, restored ${n} files` : ""}`);
        } catch (err) {
            status.state = "error";
            status.lastError = `start-up: ${err.message}`;
            console.error(`[hf] could not reach ${hf.repo}: ${err.message}. Documents are kept on this machine only until it works.`);
        }
        timer = setInterval(() => { commit().catch(() => {}); }, hf.minutes * 60000);
        timer.unref();
    }

    /** Node files of one document: { path -> text } and the operations against the last commit. */
    async function nodeOperations(docId) {
        const ops = [];
        const text = await storage.readDocument(docId);
        if (!text) return null;
        let json;
        try { json = JSON.parse(text); } catch (_) { return null; }
        const d = decompose(json);
        const files = new Map();
        const index = {};
        const add = (key, obj) => {
            const name = nodeFileName(key);
            files.set(name, JSON.stringify(obj, null, 2) + "\n");
            index[displayIdOfKey(key) || key.replace(/\u0001/g, "")] = name;
        };
        if (d.kind === "graph" || d.kind === "array") d.entries.forEach(e => add(e.key, e.obj));
        const rootProps = Object.fromEntries(Object.entries(d.root || {}).filter(([, v]) => v !== "\u0001pseudo"));
        if (Object.keys(rootProps).length) add(ROOT, rootProps);
        const cacheFile = storage.abs(`docs/${docId}/.nodes-committed.json`);
        const committed = (await storage.readJson(cacheFile)) || {};
        const next = {};
        files.forEach((content, name) => {
            const h = sha(content);
            next[name] = h;
            if (committed[name] !== h) ops.push({ operation: "addOrUpdate", path: `docs/${docId}/nodes/${name}`, content: new Blob([content]) });
        });
        Object.keys(committed).forEach(name => {
            if (!(name in next)) ops.push({ operation: "delete", path: `docs/${docId}/nodes/${name}` });
        });
        const indexText = JSON.stringify(index, null, 2) + "\n";
        if (committed["_index"] !== sha(indexText)) ops.push({ operation: "addOrUpdate", path: `docs/${docId}/nodes/_index.json`, content: new Blob([indexText]) });
        next._index = sha(indexText);
        return { ops, cacheFile, next };
    }

    async function doCommit(reason) {
        await rooms.flushAll();
        const paths = [...dirty];
        if (!paths.length) return null;
        dirty.clear();
        const operations = [];
        const docIds = new Set();
        for (const rel of paths) {
            if (rel.endsWith(".tmp") || rel.includes("/.nodes-committed")) continue;
            const m = /^(docs|trash)\/([a-z0-9-]+)/.exec(rel);
            if (rel.startsWith("trash/")) continue;
            if (m) docIds.add(m[2]);
            try {
                const data = await fsp.readFile(storage.abs(rel));
                operations.push({ operation: "addOrUpdate", path: rel, content: new Blob([data]) });
            } catch (_) {
                operations.push({ operation: "delete", path: rel });
            }
        }
        const caches = [];
        if (hf.nodeFiles) {
            for (const id of docIds) {
                if (!storage.exists(id)) continue;
                const r = await nodeOperations(id);
                if (r && r.ops) { operations.push(...r.ops); caches.push(r); }
            }
        }
        if (!operations.length) return null;
        const acts = [...docIds].map(id => [id, activity.get(id)]).filter(([, a]) => a);
        const names = [...new Set(acts.flatMap(([, a]) => [...a.names]))];
        const changes = acts.reduce((s, [, a]) => s + a.changes, 0);
        const titles = [...docIds].map(id => (activity.get(id) || {}).title || id);
        const title = reason
            || `Update ${titles.slice(0, 3).join(", ")}${titles.length > 3 ? ` +${titles.length - 3}` : ""}${changes ? ` — ${changes} change${changes === 1 ? "" : "s"}` : ""}${names.length ? ` by ${names.slice(0, 4).join(", ")}${names.length > 4 ? "…" : ""}` : ""}`;
        const description = acts.map(([id, a]) => `- ${a.title} (${id}): ${a.changes} change${a.changes === 1 ? "" : "s"} by ${[...a.names].join(", ") || "unknown"}`).join("\n");
        try {
            const out = await hub.commit({ repo, ...creds, title: title.slice(0, 250), description, operations });
            for (const c of caches) await storage.writeAtomic(c.cacheFile, JSON.stringify(c.next), false);
            docIds.forEach(id => activity.delete(id));
            status.lastCommitAt = new Date().toISOString();
            status.lastCommitUrl = out && out.commit ? out.commit.url : null;
            status.lastError = null;
            status.state = "ready";
            status.commits += 1;
            console.log(`[hf] committed ${operations.length} file(s): ${title}`);
            return status.lastCommitUrl;
        } catch (err) {
            paths.forEach(p => dirty.add(p));
            status.lastError = err.message;
            status.state = "error";
            console.error(`[hf] commit failed (will retry): ${err.message}`);
            throw err;
        }
    }

    /** Commit now (serialised: one commit at a time). */
    async function commit(reason) {
        if (committing) { again = true; return committing; }
        committing = doCommit(reason).finally(() => {
            committing = null;
            if (again) { again = false; setTimeout(() => { commit().catch(() => {}); }, 2000); }
        });
        return committing;
    }

    async function stop() {
        clearInterval(timer);
        try { await commit(); } catch (_) { /* reported */ }
    }

    return {
        init,
        commit,
        stop,
        noteActivity,
        status: () => Object.assign({ pending: dirty.size }, status),
    };
}
