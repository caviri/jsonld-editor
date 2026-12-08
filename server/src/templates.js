// Document templates for new shared documents. They are defined once, for the
// browser, in js/io.js (DOCUMENT_TEMPLATES): read them from there. A relay
// without the editor's files (deploy-space.mjs --relay) has them in
// server/src/templates.json, written from js/io.js when it was deployed.
import { readFileSync, existsSync } from "node:fs";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import path from "node:path";

const FALLBACK = {
    empty: { name: "document.jsonld", title: "Empty document", doc: { "@context": {}, "@graph": [] } },
};

export function loadTemplates(staticRoot) {
    const root = typeof staticRoot === "string" ? staticRoot : fileURLToPath(staticRoot);
    const out = Object.assign({}, FALLBACK);
    const bundled = path.join(path.dirname(fileURLToPath(import.meta.url)), "templates.json");
    if (!existsSync(path.join(root, "js", "io.js")) && existsSync(bundled)) {
        try { return Object.assign(out, JSON.parse(readFileSync(bundled, "utf8"))); } catch (err) { console.warn(`[templates] could not read templates.json: ${err.message}`); }
    }
    try {
        const code = readFileSync(path.join(root, "js", "io.js"), "utf8");
        // io.js only declares DOCUMENT_TEMPLATES and createIO at the top level.
        const templates = vm.runInNewContext(`${code}\n;DOCUMENT_TEMPLATES`, {}, { timeout: 1000 });
        Object.entries(templates).forEach(([k, t]) => {
            if (t && t.doc) out[k] = { name: t.name, title: t.title, description: t.description, doc: JSON.parse(JSON.stringify(t.doc)) };
        });
    } catch (err) {
        console.warn(`[templates] could not read js/io.js: ${err.message}`);
    }
    const samplePath = path.join(root, "data", "sample.jsonld.json");
    if (existsSync(samplePath)) {
        try {
            out.sample = { name: "sample.jsonld", title: "Open Pulse sample", description: "the bundled example graph", doc: JSON.parse(readFileSync(samplePath, "utf8")) };
        } catch (_) { /* ignore a broken sample */ }
    }
    return out;
}
