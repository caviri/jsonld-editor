// Files on disk (DATA_DIR). One folder per shared document:
//
//   docs/<id>/meta.json          title, created/updated by and when, size
//   docs/<id>/state.bin          the Yjs state (exact, with log and provenance)
//   docs/<id>/document.jsonld    the JSON-LD document, readable
//   docs/<id>/history.jsonl      every change, one JSON object per line, as the
//                                server saw it (signed-in name, nodes, before/after)
//   docs/<id>/versions/<v>.json  named and automatic versions (full document)
//   trash/<id>-<time>/           deleted documents
//
// Every write is reported to onChange(relativePath) so the Hugging Face sync
// knows what to commit.
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";

export const DOC_ID_RE = /^[a-z0-9][a-z0-9-]{0,62}$/;

export function slugify(title) {
    const s = String(title || "")
        .normalize("NFKD")
        .replace(/[̀-ͯ]/g, "")
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "")
        .slice(0, 60)
        .replace(/-+$/g, "");
    return s || "document";
}

export function createStorage(dataDir) {
    const listeners = new Set();
    const docsDir = path.join(dataDir, "docs");
    fs.mkdirSync(docsDir, { recursive: true });

    const rel = p => path.relative(dataDir, p).split(path.sep).join("/");
    const changed = p => listeners.forEach(fn => { try { fn(rel(p)); } catch (_) { /* ignore */ } });
    const docDir = id => {
        if (!DOC_ID_RE.test(id)) throw new Error(`Invalid document id: ${id}`);
        return path.join(docsDir, id);
    };

    async function writeAtomic(file, data, notify = true) {
        await fsp.mkdir(path.dirname(file), { recursive: true });
        const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
        await fsp.writeFile(tmp, data);
        await fsp.rename(tmp, file);
        if (notify) changed(file);
    }

    async function readJson(file, dflt = null) {
        try { return JSON.parse(await fsp.readFile(file, "utf8")); } catch (_) { return dflt; }
    }

    function listDocIds() {
        try {
            return fs.readdirSync(docsDir, { withFileTypes: true })
                .filter(d => d.isDirectory() && DOC_ID_RE.test(d.name) && fs.existsSync(path.join(docsDir, d.name, "meta.json")))
                .map(d => d.name);
        } catch (_) {
            return [];
        }
    }

    const exists = id => DOC_ID_RE.test(id) && fs.existsSync(path.join(docDir(id), "meta.json"));
    const readMeta = id => readJson(path.join(docDir(id), "meta.json"));
    const writeMeta = (id, meta) => writeAtomic(path.join(docDir(id), "meta.json"), JSON.stringify(meta, null, 2) + "\n");

    async function readState(id) {
        try { return new Uint8Array(await fsp.readFile(path.join(docDir(id), "state.bin"))); } catch (_) { return null; }
    }
    const writeState = (id, bytes) => writeAtomic(path.join(docDir(id), "state.bin"), Buffer.from(bytes));
    const writeDocument = (id, text) => writeAtomic(path.join(docDir(id), "document.jsonld"), text);
    async function readDocument(id) {
        try { return await fsp.readFile(path.join(docDir(id), "document.jsonld"), "utf8"); } catch (_) { return null; }
    }

    async function appendHistory(id, entries) {
        if (!entries.length) return;
        const file = path.join(docDir(id), "history.jsonl");
        await fsp.mkdir(path.dirname(file), { recursive: true });
        await fsp.appendFile(file, entries.map(e => JSON.stringify(e)).join("\n") + "\n");
        changed(file);
    }

    /** History entries, newest first; a folded entry appears once (its last state). */
    async function readHistory(id, { limit = 200, before = null, node = null, user = null } = {}) {
        let text = "";
        try { text = await fsp.readFile(path.join(docDir(id), "history.jsonl"), "utf8"); } catch (_) { return { entries: [], total: 0 }; }
        const byId = new Map();
        text.split("\n").forEach(line => {
            if (!line.trim()) return;
            try {
                const e = JSON.parse(line);
                const key = e.id || `${e.at}-${byId.size}`;
                if (byId.has(key)) byId.delete(key);
                byId.set(key, e);
            } catch (_) { /* skip a torn line */ }
        });
        let all = [...byId.values()].reverse();
        const total = all.length;
        if (node) all = all.filter(e => (e.nodes || []).some(n => n.key === node || n.id === node));
        if (user) all = all.filter(e => e.user && (e.user.name === user || e.user.id === user));
        if (before) all = all.filter(e => e.at < before);
        return { entries: all.slice(0, Math.max(1, Math.min(2000, limit))), total };
    }

    async function listVersions(id) {
        const dir = path.join(docDir(id), "versions");
        let files = [];
        try { files = (await fsp.readdir(dir)).filter(f => f.endsWith(".json")); } catch (_) { return []; }
        const out = [];
        for (const f of files) {
            const v = await readJson(path.join(dir, f));
            if (v) { delete v.doc; out.push(v); }
        }
        return out.sort((a, b) => (a.at < b.at ? 1 : -1));
    }

    async function readVersion(id, vid) {
        if (!/^[a-z0-9-]{4,80}$/.test(vid)) return null;
        return readJson(path.join(docDir(id), "versions", `${vid}.json`));
    }

    const writeVersion = (id, version) => writeAtomic(path.join(docDir(id), "versions", `${version.id}.json`), JSON.stringify(version, null, 2) + "\n");

    async function deleteVersion(id, vid) {
        const file = path.join(docDir(id), "versions", `${vid}.json`);
        try { await fsp.unlink(file); changed(file); } catch (_) { /* gone */ }
    }

    async function trash(id) {
        const src = docDir(id);
        const dest = path.join(dataDir, "trash", `${id}-${new Date().toISOString().replace(/[:.]/g, "-")}`);
        await fsp.mkdir(path.dirname(dest), { recursive: true });
        const files = await listFilesUnder(src);
        await fsp.rename(src, dest);
        files.forEach(f => changed(f));
        return rel(dest);
    }

    async function listFilesUnder(dir) {
        const out = [];
        async function walk(d) {
            let items = [];
            try { items = await fsp.readdir(d, { withFileTypes: true }); } catch (_) { return; }
            for (const it of items) {
                const p = path.join(d, it.name);
                if (it.isDirectory()) await walk(p);
                else if (!it.name.endsWith(".tmp")) out.push(p);
            }
        }
        await walk(dir);
        return out;
    }

    return {
        dataDir,
        onChange: fn => { listeners.add(fn); return () => listeners.delete(fn); },
        abs: relPath => path.join(dataDir, ...relPath.split("/")),
        rel,
        listDocIds,
        exists,
        readMeta,
        writeMeta,
        readState,
        writeState,
        writeDocument,
        readDocument,
        appendHistory,
        readHistory,
        listVersions,
        readVersion,
        writeVersion,
        deleteVersion,
        trash,
        writeAtomic,
        readJson,
        listFilesUnder,
    };
}
