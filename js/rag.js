/**
 * rag.js — the retrieval lab: try graph retrieval strategies (GraphRAG-style) on the open document.
 *
 * It talks to an OpenAI-compatible endpoint that the person gives (address + token):
 *   GET  <endpoint>/models, /embeddings/models, /rerank/models   the models to choose from
 *   POST <endpoint>/embeddings   { model, input: [texts] }       a vector per text
 *   POST <endpoint>/rerank       { model, query, documents }     a relevance score per text
 *
 * What is embedded is a TEXT made from each node (label, types, values, the links in and out),
 * as GraphRAG embeds an entity's description. A question is embedded the same way; the nearest
 * nodes are the seeds, and a strategy decides what else of the graph comes with them.
 *
 * The token stays in this browser (this tab, or this device when asked to remember it). It is
 * never put in the document, the room, the workspace file or an agent's answer. Node texts are
 * sent to the endpoint: that is the point of the lab, and the dialog says so.
 */
function createRag(app, deps) {
    const { graph, notify } = deps;
    const KEY = "jsonld-editor:rag";
    const TOKEN_KEY = "jsonld-editor:rag-token";
    const RDF_STATEMENT = "http://www.w3.org/1999/02/22-rdf-syntax-ns#Statement";
    const LABELS = ["http://www.w3.org/2000/01/rdf-schema#label", "http://schema.org/name", "http://www.w3.org/2004/02/skos/core#prefLabel", "http://purl.org/dc/terms/title", "http://xmlns.com/foaf/0.1/name"];

    const config = Object.assign({ endpoint: "", embedModel: "", rerankModel: "", k: 8, depth: 1, withLinks: true, withValues: true }, read());
    let models = { all: [], embedding: [], rerank: [] };
    let index = { model: "", vectors: new Map(), texts: new Map(), at: null };
    const stats = { embedCalls: 0, embedTexts: 0, rerankCalls: 0, cacheHits: 0 };

    function read() { try { return JSON.parse(localStorage.getItem(KEY) || "{}") || {}; } catch (_) { return {}; } }
    function save() { try { localStorage.setItem(KEY, JSON.stringify(config)); } catch (_) { /* storage blocked */ } }
    function token() {
        try { return sessionStorage.getItem(TOKEN_KEY) || localStorage.getItem(TOKEN_KEY) || ""; } catch (_) { return ""; }
    }
    function setToken(value, remember) {
        const v = String(value || "").trim();
        try {
            sessionStorage.removeItem(TOKEN_KEY);
            localStorage.removeItem(TOKEN_KEY);
            if (v) (remember ? localStorage : sessionStorage).setItem(TOKEN_KEY, v);
        } catch (_) { /* storage blocked */ }
    }
    function remembered() { try { return Boolean(localStorage.getItem(TOKEN_KEY)); } catch (_) { return false; } }

    function endpoint() {
        const e = String(config.endpoint || "").trim().replace(/\/+$/, "");
        if (!/^https:\/\/[^\s]+$/i.test(e) && !/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?(\/|$)/i.test(e)) return "";
        return e;
    }

    // ── The endpoint ─────────────────────────

    async function call(method, path, body) {
        const base = endpoint();
        if (!base) throw new Error("Give the endpoint's address first (https://…/v1).");
        const headers = { "Content-Type": "application/json" };
        const t = token();
        if (t) headers.Authorization = `Bearer ${t}`;
        let res;
        try {
            res = await fetch(base + path, { method, headers, body: body ? JSON.stringify(body) : undefined, cache: "no-store" });
        } catch (_) {
            throw new Error("The endpoint did not answer this page (wrong address, no network, or it does not accept calls from a browser).");
        }
        const text = await res.text();
        let json = null;
        try { json = JSON.parse(text); } catch (_) { json = null; }
        if (!res.ok) {
            const why = json && json.error ? (json.error.message || json.error) : text.slice(0, 160);
            const err = new Error(`${res.status === 401 || res.status === 403 ? "The endpoint refused the token" : `The endpoint answered ${res.status}`}: ${String(why).slice(0, 200)}`);
            err.status = res.status;
            throw err;
        }
        if (!json) throw new Error("The endpoint did not answer with JSON.");
        return json;
    }

    const idsOf = json => (Array.isArray(json && json.data) ? json.data : Array.isArray(json && json.models) ? json.models : []).map(m => String(m.id || m.name || "")).filter(Boolean).slice(0, 2000);

    /** The models to choose from. Some endpoints list embedding and rerank models apart; others mix all in one list. */
    async function listModels() {
        const all = idsOf(await call("GET", "/models"));
        const apart = async path => { try { return idsOf(await call("GET", path)); } catch (_) { return null; } };
        let embedding = await apart("/embeddings/models");
        let rerank = await apart("/rerank/models");
        // One list for everything: tell them apart by their names.
        if (!embedding || !embedding.length) embedding = all.filter(m => /embed|(^|[/-])(bge|e5|gte)([/-]|$)|minilm|mpnet|nomic|voyage/i.test(m) && !/rerank/i.test(m));
        if (!rerank || !rerank.length) rerank = all.filter(m => /rerank/i.test(m));
        models = { all, embedding, rerank };
        return models;
    }

    async function embedTexts(texts) {
        if (!config.embedModel) throw new Error("Choose an embedding model first.");
        const out = [];
        for (let i = 0; i < texts.length; i += 48) {
            const batch = texts.slice(i, i + 48);
            const json = await call("POST", "/embeddings", { model: config.embedModel, input: batch });
            stats.embedCalls += 1;
            stats.embedTexts += batch.length;
            const rows = Array.isArray(json.data) ? json.data.slice() : [];
            if (rows.length !== batch.length) throw new Error("The endpoint returned a different number of vectors than texts.");
            rows.sort((a, b) => (a.index || 0) - (b.index || 0));
            rows.forEach(r => {
                if (!Array.isArray(r.embedding) || !r.embedding.length || r.embedding.length > 16384) throw new Error("The endpoint returned something that is not a vector.");
                out.push(Float32Array.from(r.embedding, Number));
            });
        }
        return out;
    }

    /** Scores for the texts against the question, best first: [{ index, score }]. */
    async function rerankTexts(question, texts) {
        if (!config.rerankModel) throw new Error("Choose a rerank model first.");
        const json = await call("POST", "/rerank", { model: config.rerankModel, query: question, documents: texts, top_n: texts.length });
        stats.rerankCalls += 1;
        const rows = Array.isArray(json.results) ? json.results : Array.isArray(json.data) ? json.data : [];
        return rows.map(r => ({ index: Number(r.index), score: Number(r.relevance_score !== undefined ? r.relevance_score : r.score) }))
            .filter(r => Number.isInteger(r.index) && r.index >= 0 && r.index < texts.length && Number.isFinite(r.score))
            .sort((a, b) => b.score - a.score);
    }

    // ── Vectors kept in this browser, per model and text ──

    let dbPromise = null;
    function db() {
        if (dbPromise) return dbPromise;
        dbPromise = new Promise(resolve => {
            try {
                const req = indexedDB.open("jsonld-editor-rag", 1);
                req.onupgradeneeded = () => req.result.createObjectStore("vectors");
                req.onsuccess = () => resolve(req.result);
                req.onerror = () => resolve(null);
            } catch (_) { resolve(null); }
        });
        return dbPromise;
    }
    async function hash(text) {
        const bytes = new TextEncoder().encode(text);
        if (window.crypto && crypto.subtle) {
            const d = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
            return Array.from(d.slice(0, 16), b => b.toString(16).padStart(2, "0")).join("");
        }
        let h = 2166136261;
        for (let i = 0; i < bytes.length; i++) { h ^= bytes[i]; h = Math.imul(h, 16777619); }
        return `f${(h >>> 0).toString(16)}-${bytes.length}`;
    }
    async function cached(keys) {
        const d = await db();
        if (!d) return keys.map(() => null);
        return new Promise(resolve => {
            const out = new Array(keys.length).fill(null);
            const tx = d.transaction("vectors", "readonly");
            const store = tx.objectStore("vectors");
            keys.forEach((k, i) => { const r = store.get(k); r.onsuccess = () => { if (r.result instanceof Float32Array) out[i] = r.result; }; });
            tx.oncomplete = () => resolve(out);
            tx.onerror = () => resolve(out);
            tx.onabort = () => resolve(out);
        });
    }
    async function remember(keys, vectors) {
        const d = await db();
        if (!d) return;
        await new Promise(resolve => {
            const tx = d.transaction("vectors", "readwrite");
            const store = tx.objectStore("vectors");
            keys.forEach((k, i) => store.put(vectors[i], k));
            tx.oncomplete = resolve;
            tx.onerror = resolve;
            tx.onabort = resolve;
        });
    }
    /** Vectors for these texts with the chosen model: from this browser when it has them, else from the endpoint. */
    async function vectorsFor(texts, onProgress) {
        const keys = await Promise.all(texts.map(t => hash(`${endpoint()}\n${config.embedModel}\n${t}`)));
        const have = await cached(keys);
        const missing = [];
        have.forEach((v, i) => { if (!v) missing.push(i); else stats.cacheHits += 1; });
        for (let i = 0; i < missing.length; i += 48) {
            const part = missing.slice(i, i + 48);
            const vs = await embedTexts(part.map(j => texts[j]));
            part.forEach((j, n) => { have[j] = vs[n]; });
            await remember(part.map(j => keys[j]), vs);
            if (onProgress) onProgress(Math.min(missing.length, i + 48), missing.length);
        }
        return { vectors: have, fetched: missing.length };
    }

    // ── A node as text ───────────────────────

    function labelOf(m, id) {
        const node = m.nodes.get(id);
        if (node) {
            for (const p of LABELS) {
                const v = (node.props.get(p) || []).find(x => x.kind !== "iri" && x.value !== undefined && String(x.value).trim());
                if (v) return String(v.value).trim();
            }
        }
        if (graph.hasNode(id) && graph.getNodeAttribute(id, "label")) return String(graph.getNodeAttribute(id, "label"));
        return JsonLd.compactIri(m.context, id);
    }
    const short = (m, iri) => { const c = JsonLd.compactIri(m.context, iri); return c.includes(":") && !/^https?:/.test(c) ? c.split(":").pop().replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase() : c; };
    const described = m => [...m.nodes.values()].filter(n => n.definitions > 0 && !n.types.includes(RDF_STATEMENT));

    /** The text that stands for a node: what it is, what is said about it, and what it is linked to. */
    function nodeText(id, m = app.getModel()) {
        const node = m && m.nodes.get(id);
        if (!node) return "";
        const lines = [];
        const types = node.types.map(t => short(m, t)).join(", ");
        lines.push(`${labelOf(m, id)}${types ? ` (${types})` : ""}`);
        const values = [];
        const links = [];
        node.props.forEach((vals, pred) => {
            if (LABELS.includes(pred)) return;
            vals.forEach(v => {
                const target = v.kind === "iri" ? v.iri : v.linksTo;
                if (target) { if (config.withLinks) links.push(`${short(m, pred)} → ${labelOf(m, target)}`); } else if (config.withValues && v.value !== undefined && String(v.value).trim()) values.push(`${short(m, pred)}: ${String(v.value).trim().slice(0, 300)}`);
            });
        });
        if (values.length) lines.push(values.slice(0, 14).join("; "));
        if (links.length) lines.push(links.slice(0, 16).join("; "));
        if (config.withLinks) {
            const incoming = [];
            (inLinks(m).get(id) || []).slice(0, 10).forEach(([source, pred]) => incoming.push(`${labelOf(m, source)} ${short(m, pred)} → this`));
            if (incoming.length) lines.push(incoming.join("; "));
        }
        return lines.join("\n").slice(0, 2000);
    }

    let inCache = { model: null, map: null };
    function inLinks(m) {
        if (inCache.model === m) return inCache.map;
        const map = new Map();
        described(m).forEach(node => node.props.forEach((vals, pred) => vals.forEach(v => {
            const target = v.kind === "iri" ? v.iri : v.linksTo;
            if (!target || target === node.id) return;
            if (!map.has(target)) map.set(target, []);
            map.get(target).push([node.id, pred]);
        })));
        inCache = { model: m, map };
        return map;
    }
    function neighbours(m) {
        const adj = new Map();
        const add = (a, b, pred) => { if (!adj.has(a)) adj.set(a, []); adj.get(a).push([b, pred]); };
        const ok = new Set(described(m).map(n => n.id));
        described(m).forEach(node => node.props.forEach((vals, pred) => vals.forEach(v => {
            const target = v.kind === "iri" ? v.iri : v.linksTo;
            if (!target || target === node.id || !ok.has(target)) return;
            add(node.id, target, pred);
            add(target, node.id, pred);
        })));
        return adj;
    }

    // ── Index and search ─────────────────────

    /** Embed every described node (only the ones this browser has no vector for are sent). */
    async function buildIndex(onProgress) {
        const m = app.getModel();
        if (!m) throw new Error("No document is open.");
        const nodes = described(m);
        if (!nodes.length) throw new Error("The document describes no node yet.");
        if (nodes.length > 5000) throw new Error(`The lab embeds up to 5,000 nodes; this document describes ${nodes.length}.`);
        const texts = nodes.map(n => nodeText(n.id, m));
        const started = performance.now();
        const { vectors, fetched } = await vectorsFor(texts, onProgress);
        index = { model: config.embedModel, vectors: new Map(), texts: new Map(), at: new Date().toISOString() };
        nodes.forEach((n, i) => { index.vectors.set(n.id, vectors[i]); index.texts.set(n.id, texts[i]); });
        return { nodes: nodes.length, embedded: fetched, fromThisBrowser: nodes.length - fetched, dimensions: vectors[0] ? vectors[0].length : 0, ms: Math.round(performance.now() - started) };
    }

    /** Is the index made with the chosen model, and does it still match the document's texts? */
    function indexState() {
        const m = app.getModel();
        if (!index.vectors.size) return { ready: false, nodes: 0, stale: 0 };
        let stale = 0;
        const nodes = m ? described(m) : [];
        nodes.forEach(n => { if (index.texts.get(n.id) !== nodeText(n.id, m)) stale += 1; });
        return { ready: index.model === config.embedModel && stale === 0, nodes: index.vectors.size, stale, model: index.model, at: index.at };
    }

    function cosine(a, b) {
        let dot = 0; let na = 0; let nb = 0;
        const n = Math.min(a.length, b.length);
        for (let i = 0; i < n; i++) { dot += a[i] * b[i]; na += a[i] * a[i]; nb += b[i] * b[i]; }
        return na && nb ? dot / Math.sqrt(na * nb) : 0;
    }

    const STRATEGIES = {
        vector: "The nodes whose text is nearest to the question",
        neighbours: "The nearest nodes, plus what is linked to them (depth links away)",
        paths: "The nearest nodes, plus the nodes on the shortest paths between the best of them",
        semantic: "The nearest nodes, plus the nodes on the paths between the best of them that stay closest to the question (a longer way round is taken when it passes through more relevant nodes)",
    };

    // ── Paths by meaning ─────────────────────
    // A path is "short" when the nodes on it are close in meaning, not when it has few links:
    //   "smooth":   each step costs how unlike the two nodes it joins are (1 − cosine of their vectors);
    //   "question": each step costs how far the node it reaches is from a question.
    // A small fixed cost per link keeps a path from wandering for nothing.

    const HOP = 0.05;
    function cheapestPath(adj, from, to, cost) {
        const dist = new Map([[from, 0]]);
        const prev = new Map();
        const done = new Set();
        while (true) {
            let cur = null; let best = Infinity;
            dist.forEach((d, id) => { if (!done.has(id) && d < best) { best = d; cur = id; } });
            if (cur === null) return null;
            if (cur === to) break;
            done.add(cur);
            (adj.get(cur) || []).forEach(([other, pred]) => {
                if (done.has(other)) return;
                const d = best + HOP + cost(cur, other);
                if (d < (dist.has(other) ? dist.get(other) : Infinity)) { dist.set(other, d); prev.set(other, [cur, pred]); }
            });
        }
        const steps = [];
        for (let at = to; at !== from; at = prev.get(at)[0]) steps.unshift({ iri: at, pred: prev.get(at)[1] });
        return { steps, cost: dist.get(to) };
    }
    function fewestLinks(adj, from, to) {
        const prev = new Map([[from, null]]);
        const queue = [from];
        while (queue.length && !prev.has(to)) {
            const cur = queue.shift();
            (adj.get(cur) || []).forEach(([other, pred]) => { if (!prev.has(other)) { prev.set(other, [cur, pred]); queue.push(other); } });
        }
        if (!prev.has(to)) return null;
        const steps = [];
        for (let at = to; at !== from; at = prev.get(at)[0]) steps.unshift({ iri: at, pred: prev.get(at)[1] });
        return { steps };
    }

    /** A node named by its IRI, its id as written, or its label (when one node has it). */
    function findNode(m, name) {
        const s = String(name || "").trim();
        if (!s) return null;
        if (m.nodes.has(s) && m.nodes.get(s).definitions > 0) return s;
        if (m.rawIdIndex && m.rawIdIndex.has(s)) return m.rawIdIndex.get(s);
        const want = s.toLowerCase();
        const hits = described(m).filter(n => labelOf(m, n.id).toLowerCase() === want);
        return hits.length === 1 ? hits[0].id : null;
    }

    /**
     * The path between two nodes that is shortest in meaning, next to the one with the fewest links.
     * With a question, steps are weighed by how far each node is from the question; without, by how
     * unlike neighbouring nodes are.
     */
    async function semanticPath(fromName, toName, opts = {}) {
        const m = app.getModel();
        if (!m) throw new Error("No document is open.");
        const from = findNode(m, fromName); const to = findNode(m, toName);
        if (!from || !to) throw new Error(`${from ? "The second" : "The first"} node was not found (give its label or id).`);
        if (from === to) throw new Error("Give two different nodes.");
        if (!indexState().ready) await buildIndex();
        const q = String(opts.question || "").trim();
        const qv = q ? (await vectorsFor([q])).vectors[0] : null;
        const vec = id => index.vectors.get(id);
        const near = (a, b) => (a && b ? Math.max(0, cosine(a, b)) : 0);
        const cost = qv ? (u, v) => 1 - near(qv, vec(v)) : (u, v) => 1 - near(vec(u), vec(v));
        const adj = neighbours(m);
        const best = cheapestPath(adj, from, to, cost);
        if (!best) return { found: false, from: labelOf(m, from), to: labelOf(m, to), mode: qv ? "question" : "smooth" };
        const few = fewestLinks(adj, from, to);
        const describe = steps => {
            let prev = from; let total = 0;
            const out = [{ iri: from, label: labelOf(m, from), relevance: qv ? Math.round(near(qv, vec(from)) * 1000) / 1000 : undefined }];
            steps.forEach(s => {
                const c = cost(prev, s.iri);
                total += HOP + c;
                out.push({ iri: s.iri, label: labelOf(m, s.iri), by: short(m, s.pred), similarityToPrevious: Math.round(near(vec(prev), vec(s.iri)) * 1000) / 1000, relevance: qv ? Math.round(near(qv, vec(s.iri)) * 1000) / 1000 : undefined, cost: Math.round((HOP + c) * 1000) / 1000 });
                prev = s.iri;
            });
            return { nodes: out, links: steps.length, cost: Math.round(total * 1000) / 1000 };
        };
        const semantic = describe(best.steps);
        const shortest = describe(few.steps);
        return {
            found: true,
            mode: qv ? "question" : "smooth",
            question: q || undefined,
            semantic,
            fewestLinks: shortest,
            same: semantic.nodes.map(n => n.iri).join("|") === shortest.nodes.map(n => n.iri).join("|"),
        };
    }

    /**
     * Retrieve for a question. Returns { strategy, nodes: [{ iri, id, label, types, score, via }],
     * context, stats }. `rerank` re-orders the candidates with the rerank model.
     */
    async function search(question, opts = {}) {
        const q = String(question || "").trim();
        if (!q) throw new Error("Give a question.");
        const strategy = STRATEGIES[opts.strategy] ? opts.strategy : "vector";
        const k = Math.max(1, Math.min(50, Number(opts.k) || config.k || 8));
        const depth = Math.max(1, Math.min(3, Number(opts.depth) || config.depth || 1));
        const m = app.getModel();
        if (!m) throw new Error("No document is open.");
        const state = indexState();
        if (!state.ready) await buildIndex();
        const started = performance.now();
        const [qv] = (await vectorsFor([q])).vectors;
        const scored = [...index.vectors.entries()].map(([id, v]) => ({ iri: id, score: cosine(qv, v), via: "nearest to the question" })).sort((a, b) => b.score - a.score);
        const seeds = scored.slice(0, k);
        const picked = new Map(seeds.map(s => [s.iri, s]));
        const scoreOf = new Map(scored.map(s => [s.iri, s.score]));
        const adj = strategy === "vector" ? null : neighbours(m);
        if (strategy === "neighbours") {
            let frontier = seeds.map(s => s.iri);
            for (let d = 1; d <= depth && picked.size < 120; d++) {
                const next = [];
                frontier.forEach(id => (adj.get(id) || []).forEach(([other, pred]) => {
                    if (picked.has(other) || picked.size >= 120) return;
                    picked.set(other, { iri: other, score: scoreOf.get(other) || 0, via: `${d} link${d === 1 ? "" : "s"} from ${labelOf(m, id)} (${short(m, pred)})` });
                    next.push(other);
                }));
                frontier = next;
            }
        } else if (strategy === "semantic") {
            const best = seeds.slice(0, 4).map(s => s.iri);
            const near = v => (v ? Math.max(0, cosine(qv, v)) : 0);
            const cost = (u, v) => 1 - near(index.vectors.get(v));
            for (let i = 0; i < best.length; i++) {
                for (let j = i + 1; j < best.length; j++) {
                    const p = cheapestPath(adj, best[i], best[j], cost);
                    if (!p) continue;
                    p.steps.slice(0, -1).forEach(s => { if (!picked.has(s.iri)) picked.set(s.iri, { iri: s.iri, score: scoreOf.get(s.iri) || 0, via: `on the path by meaning between ${labelOf(m, best[i])} and ${labelOf(m, best[j])}` }); });
                }
            }
        } else if (strategy === "paths") {
            const best = seeds.slice(0, 4).map(s => s.iri);
            for (let i = 0; i < best.length; i++) {
                for (let j = i + 1; j < best.length; j++) {
                    // Breadth first from one to the other, ignoring the direction of links.
                    const prev = new Map([[best[i], null]]);
                    const queue = [best[i]];
                    while (queue.length && !prev.has(best[j])) {
                        const cur = queue.shift();
                        (adj.get(cur) || []).forEach(([other]) => { if (!prev.has(other)) { prev.set(other, cur); queue.push(other); } });
                    }
                    if (!prev.has(best[j])) continue;
                    for (let at = prev.get(best[j]); at && at !== best[i]; at = prev.get(at)) {
                        if (!picked.has(at)) picked.set(at, { iri: at, score: scoreOf.get(at) || 0, via: `on the path between ${labelOf(m, best[i])} and ${labelOf(m, best[j])}` });
                    }
                }
            }
        }
        let list = [...picked.values()];
        let reranked = false;
        if (opts.rerank && config.rerankModel && list.length > 1) {
            const order = await rerankTexts(q, list.map(n => index.texts.get(n.iri) || labelOf(m, n.iri)));
            const seen = new Set();
            const next = [];
            order.forEach(r => { const n = list[r.index]; if (n && !seen.has(n.iri)) { seen.add(n.iri); next.push(Object.assign({}, n, { vectorScore: n.score, score: r.score })); } });
            list.forEach(n => { if (!seen.has(n.iri)) next.push(n); });
            list = next;
            reranked = true;
        } else {
            list.sort((a, b) => b.score - a.score);
        }
        const keep = strategy === "vector" ? k : Math.min(list.length, Math.max(k, 40));
        list = list.slice(0, keep);
        // The context a model would get: each node's text, then the links among the retrieved nodes.
        const inSet = new Set(list.map(n => n.iri));
        const triples = [];
        list.forEach(n => {
            const node = m.nodes.get(n.iri);
            if (node) node.props.forEach((vals, pred) => vals.forEach(v => { const t = v.kind === "iri" ? v.iri : v.linksTo; if (t && inSet.has(t) && t !== n.iri) triples.push(`${labelOf(m, n.iri)} —${short(m, pred)}→ ${labelOf(m, t)}`); }));
        });
        const context = `${list.map((n, i) => `[${i + 1}] ${index.texts.get(n.iri) || labelOf(m, n.iri)}`).join("\n\n")}${triples.length ? `\n\nLinks among these:\n${[...new Set(triples)].slice(0, 200).join("\n")}` : ""}`;
        return {
            question: q,
            strategy,
            reranked,
            nodes: list.map(n => {
                const node = m.nodes.get(n.iri);
                return { iri: n.iri, id: node && node.rawId ? node.rawId : JsonLd.compactIri(m.context, n.iri), label: labelOf(m, n.iri), types: node ? node.types.map(t => JsonLd.compactIri(m.context, t)) : [], score: Math.round(n.score * 10000) / 10000, vectorScore: n.vectorScore === undefined ? undefined : Math.round(n.vectorScore * 10000) / 10000, via: n.via };
            }),
            context,
            stats: { seeds: seeds.length, retrieved: list.length, links: new Set(triples).size, contextCharacters: context.length, approxTokens: Math.round(context.length / 4), ms: Math.round(performance.now() - started) },
        };
    }

    function showOnGraph(result) {
        const ids = result.nodes.map(n => n.iri).filter(id => graph.hasNode(id));
        if (ids.length && app.showOnGraph) app.showOnGraph(ids, { quiet: true });
        return ids.length;
    }

    function status() {
        return {
            endpoint: endpoint() ? new URL(endpoint()).host : null,
            configured: Boolean(endpoint()),
            hasToken: Boolean(token()),
            embeddingModel: config.embedModel || null,
            rerankModel: config.rerankModel || null,
            index: indexState(),
            strategies: STRATEGIES,
            defaults: { k: config.k, depth: config.depth },
            usage: Object.assign({}, stats),
        };
    }

    // ── The dialog ───────────────────────────

    function el(tag, cls, text) {
        const e = document.createElement(tag);
        if (cls) e.className = cls;
        if (text !== undefined) e.textContent = text;
        return e;
    }
    let overlay = null;
    function close() { if (overlay) { overlay.remove(); overlay = null; } }

    function open() {
        close();
        overlay = el("div", "modal-overlay");
        overlay.id = "rag-overlay";
        const box = el("div", "modal rag-modal");
        box.setAttribute("role", "dialog");
        box.setAttribute("aria-label", "Retrieval lab");
        box.appendChild(el("h2", "", "Retrieval lab"));
        box.appendChild(el("p", "modal-subtitle", "Try graph retrieval (GraphRAG-style) on this document: each node becomes a text, the texts are embedded by a model you choose, and a question retrieves part of the graph. The node texts and your questions are sent to the endpoint below. The token stays in this browser."));

        // Endpoint and models
        const conn = el("div", "rag-grid");
        const ep = el("input", "wb-input"); ep.type = "url"; ep.id = "rag-endpoint"; ep.placeholder = "https://openrouter.ai/api/v1"; ep.value = config.endpoint || "";
        const tk = el("input", "wb-input"); tk.type = "password"; tk.id = "rag-token"; tk.placeholder = token() ? "Token (kept; type to replace)" : "Token"; tk.autocomplete = "off";
        const rememberBox = el("input"); rememberBox.type = "checkbox"; rememberBox.id = "rag-remember"; rememberBox.checked = remembered();
        const rememberLabel = el("label", "rag-check"); rememberLabel.append(rememberBox, document.createTextNode(" Remember the token on this device (otherwise it is forgotten when the tab closes)"));
        const load = el("button", "wb-btn", "Load models"); load.type = "button"; load.id = "rag-load";
        const embedSel = el("select", "wb-input"); embedSel.id = "rag-embed-model";
        const rerankSel = el("select", "wb-input"); rerankSel.id = "rag-rerank-model";
        const field = (label, node) => { const w = el("label", "rag-field"); w.appendChild(el("span", "", label)); w.appendChild(node); return w; };
        conn.append(field("Endpoint (OpenAI-compatible)", ep), field("Token", tk));
        box.append(conn, rememberLabel);
        const modelRow = el("div", "rag-grid");
        modelRow.append(field("Embedding model", embedSel), field("Rerank model (optional)", rerankSel));
        const status1 = el("p", "source-status"); status1.id = "rag-status";
        const actions1 = el("div", "wb-actions");
        const indexBtn = el("button", "wb-btn primary", "Embed the nodes"); indexBtn.type = "button"; indexBtn.id = "rag-index";
        actions1.append(load, indexBtn);
        box.append(modelRow, actions1, status1);

        const fill = (sel, list, chosen, none) => {
            sel.innerHTML = "";
            if (none) { const o = el("option", "", none); o.value = ""; sel.appendChild(o); }
            const items = list.includes(chosen) || !chosen ? list : [chosen].concat(list);
            items.forEach(id => { const o = el("option", "", id); o.value = id; sel.appendChild(o); });
            sel.value = chosen || (none ? "" : items[0] || "");
        };
        fill(embedSel, models.embedding, config.embedModel, models.embedding.length ? null : "Load the models first");
        fill(rerankSel, models.rerank, config.rerankModel, "None");
        const say = (text, bad) => { status1.className = `source-status${bad ? " error" : ""}`; status1.textContent = text; };
        const keep = () => {
            config.endpoint = ep.value.trim();
            if (tk.value.trim()) { setToken(tk.value, rememberBox.checked); tk.value = ""; tk.placeholder = "Token (kept; type to replace)"; } else if (token()) setToken(token(), rememberBox.checked);
            config.embedModel = embedSel.value;
            config.rerankModel = rerankSel.value;
            save();
        };
        const describe = () => {
            const s = indexState();
            if (!s.nodes) return "The nodes are not embedded yet.";
            return `${s.nodes} nodes embedded with ${s.model}${s.stale ? ` · ${s.stale} changed since` : ""}${s.model !== config.embedModel ? " · another model is chosen now" : ""}.`;
        };
        say(describe());
        load.addEventListener("click", async () => {
            keep();
            say("Asking the endpoint for its models…");
            try {
                const ms = await listModels();
                fill(embedSel, ms.embedding, config.embedModel, ms.embedding.length ? null : "No embedding model found");
                fill(rerankSel, ms.rerank, config.rerankModel, "None");
                keep();
                say(`${ms.all.length} models: ${ms.embedding.length} for embeddings, ${ms.rerank.length} for reranking.`);
            } catch (err) { say(err.message, true); }
        });
        [embedSel, rerankSel, rememberBox].forEach(c => c.addEventListener("change", () => { keep(); say(describe()); }));
        indexBtn.addEventListener("click", async () => {
            keep();
            indexBtn.disabled = true;
            say("Embedding the nodes…");
            try {
                const r = await buildIndex((done, total) => say(`Embedding the nodes… ${done} of ${total}`));
                say(`${r.nodes} nodes ready (${r.embedded} sent to the endpoint, ${r.fromThisBrowser} already in this browser) · ${r.dimensions} dimensions · ${r.ms} ms.`);
            } catch (err) { say(err.message, true); }
            indexBtn.disabled = false;
        });

        // What a node looks like as text
        const sample = el("details", "rag-details");
        sample.appendChild(el("summary", "", "What is embedded for a node"));
        const opt = (label, key) => { const b = el("input"); b.type = "checkbox"; b.checked = Boolean(config[key]); b.addEventListener("change", () => { config[key] = b.checked; save(); preview(); say(describe()); }); const l = el("label", "rag-check"); l.append(b, document.createTextNode(` ${label}`)); return l; };
        const pre = el("pre", "rag-pre"); pre.id = "rag-node-text";
        const preview = () => {
            const m = app.getModel();
            const chosen = app.getSelectedNodes ? app.getSelectedNodes()[0] : null;
            const id = chosen && m && m.nodes.get(chosen) && m.nodes.get(chosen).definitions > 0 ? chosen : (m && described(m)[0] ? described(m)[0].id : null);
            pre.textContent = id ? nodeText(id, m) : "The document describes no node yet.";
        };
        sample.append(opt("its values (literal properties)", "withValues"), opt("its links, in and out", "withLinks"), pre);
        sample.addEventListener("toggle", preview);
        box.appendChild(sample);

        // Question
        box.appendChild(el("h3", "rag-h3", "Ask"));
        const q = el("input", "wb-input"); q.type = "text"; q.id = "rag-question"; q.placeholder = "A question about this graph";
        const strat = el("select", "wb-input"); strat.id = "rag-strategy";
        Object.keys(STRATEGIES).forEach(s => { const o = el("option", "", { vector: "Nearest nodes", neighbours: "Nearest + neighbours", paths: "Nearest + paths between them", semantic: "Nearest + paths by meaning" }[s]); o.value = s; o.title = STRATEGIES[s]; strat.appendChild(o); });
        const kIn = el("input", "wb-input"); kIn.type = "number"; kIn.min = "1"; kIn.max = "50"; kIn.value = String(config.k); kIn.id = "rag-k";
        const dIn = el("select", "wb-input"); dIn.id = "rag-depth"; [1, 2, 3].forEach(d => { const o = el("option", "", String(d)); o.value = String(d); dIn.appendChild(o); }); dIn.value = String(config.depth);
        const rr = el("input"); rr.type = "checkbox"; rr.id = "rag-rerank";
        const rrLabel = el("label", "rag-check"); rrLabel.append(rr, document.createTextNode(" Rerank"));
        const askRow = el("div", "rag-ask");
        askRow.append(field("Strategy", strat), field("Nodes (k)", kIn), field("Links away", dIn), rrLabel);
        const actions2 = el("div", "wb-actions");
        const run = el("button", "wb-btn primary", "Retrieve"); run.type = "button"; run.id = "rag-run";
        const compare = el("button", "wb-btn", "Compare the strategies"); compare.type = "button"; compare.id = "rag-compare";
        const done = el("button", "wb-btn", "Close"); done.type = "button"; done.addEventListener("click", close);
        actions2.append(run, compare, done);
        const status2 = el("p", "source-status"); status2.id = "rag-result-status";
        const results = el("div", "rag-results"); results.id = "rag-results";
        box.append(q, askRow, actions2, status2, results);

        const options = () => { config.k = Math.max(1, Math.min(50, Number(kIn.value) || 8)); config.depth = Number(dIn.value) || 1; save(); return { k: config.k, depth: config.depth, rerank: rr.checked }; };
        const render = r => {
            results.innerHTML = "";
            const list = el("ol", "rag-list");
            r.nodes.forEach(n => {
                const li = el("li");
                const b = el("button", "rag-node", n.label); b.type = "button"; b.title = "Show this node on the graph";
                b.addEventListener("click", () => { if (graph.hasNode(n.iri)) app.showOnGraph([n.iri], { quiet: true }); });
                li.append(b, el("span", "rag-score", ` ${n.score}`), el("span", "rag-via", ` · ${n.types.slice(0, 2).join(", ")}${n.types.length ? " · " : ""}${n.via}`));
                list.appendChild(li);
            });
            const ctx = el("details", "rag-details");
            ctx.appendChild(el("summary", "", `The context a model would get (${r.stats.contextCharacters} characters, about ${r.stats.approxTokens} tokens)`));
            ctx.appendChild(el("pre", "rag-pre", r.context));
            results.append(list, ctx);
        };
        run.addEventListener("click", async () => {
            keep();
            status2.className = "source-status"; status2.textContent = "Retrieving…";
            try {
                const r = await search(q.value, Object.assign({ strategy: strat.value }, options()));
                const shown = showOnGraph(r);
                status2.textContent = `${r.nodes.length} nodes${r.reranked ? ", reranked" : ""} · ${r.stats.links} links among them · ${r.stats.ms} ms · ${shown} highlighted on the graph.`;
                render(r);
                say(describe());
            } catch (err) { status2.className = "source-status error"; status2.textContent = err.message; }
        });
        compare.addEventListener("click", async () => {
            keep();
            status2.className = "source-status"; status2.textContent = "Running every strategy…";
            try {
                const o = options();
                const rows = [];
                for (const s of Object.keys(STRATEGIES)) rows.push(await search(q.value, Object.assign({ strategy: s }, o)));
                results.innerHTML = "";
                const table = el("table", "rag-table");
                const head = el("tr");
                ["Strategy", "Nodes", "Links among them", "About tokens", "ms", "First nodes"].forEach(h => head.appendChild(el("th", "", h)));
                table.appendChild(head);
                rows.forEach(r => {
                    const tr = el("tr");
                    const name = el("button", "rag-node", r.strategy); name.type = "button"; name.title = "Show what this strategy retrieved";
                    name.addEventListener("click", () => { showOnGraph(r); render(r); });
                    const first = el("td"); first.appendChild(name);
                    tr.appendChild(first);
                    [r.nodes.length, r.stats.links, r.stats.approxTokens, r.stats.ms, r.nodes.slice(0, 4).map(n => n.label).join(", ")].forEach(v => tr.appendChild(el("td", "", String(v))));
                    table.appendChild(tr);
                });
                results.appendChild(table);
                status2.textContent = `The same question with ${rows.length} strategies${o.rerank && config.rerankModel ? ", reranked" : ""}. Click a strategy to see what it retrieved.`;
            } catch (err) { status2.className = "source-status error"; status2.textContent = err.message; }
        });
        q.addEventListener("keydown", e => { if (e.key === "Enter") { e.preventDefault(); run.click(); } });

        // A path between two nodes, by meaning
        box.appendChild(el("h3", "rag-h3", "Path by meaning between two nodes"));
        box.appendChild(el("p", "modal-subtitle", "The usual shortest path has the fewest links. This one prefers links between nodes that are alike in meaning; with a question above, it prefers nodes that are close to the question, even if the way is longer."));
        const chosen = (app.getSelectedNodes ? app.getSelectedNodes() : []).filter(id => app.getModel() && app.getModel().nodes.get(id));
        const pa = el("input", "wb-input"); pa.type = "text"; pa.id = "rag-path-from"; pa.placeholder = "From: a node's label or id"; if (chosen[0]) pa.value = labelOf(app.getModel(), chosen[0]);
        const pb = el("input", "wb-input"); pb.type = "text"; pb.id = "rag-path-to"; pb.placeholder = "To: a node's label or id"; if (chosen[1]) pb.value = labelOf(app.getModel(), chosen[1]);
        const useQ = el("input"); useQ.type = "checkbox"; useQ.id = "rag-path-question";
        const useQLabel = el("label", "rag-check"); useQLabel.append(useQ, document.createTextNode(" Weigh by the question above"));
        const pathRow = el("div", "rag-grid");
        pathRow.append(field("From", pa), field("To", pb));
        const pathGo = el("button", "wb-btn", "Find the path"); pathGo.type = "button"; pathGo.id = "rag-path-run";
        const pathActions = el("div", "wb-actions"); pathActions.append(pathGo, useQLabel);
        const pathStatus = el("p", "source-status"); pathStatus.id = "rag-path-status";
        const pathOut = el("div", "rag-results"); pathOut.id = "rag-path-results";
        box.append(pathRow, pathActions, pathStatus, pathOut);
        pathGo.addEventListener("click", async () => {
            keep();
            pathStatus.className = "source-status"; pathStatus.textContent = "Looking for the path…";
            pathOut.innerHTML = "";
            try {
                const r = await semanticPath(pa.value, pb.value, { question: useQ.checked ? q.value : "" });
                if (!r.found) { pathStatus.textContent = `No chain of links joins ${r.from} and ${r.to}.`; return; }
                const line = (title, p) => {
                    const w = el("div", "rag-path");
                    const head = el("button", "rag-node", `${title}: ${p.links} link${p.links === 1 ? "" : "s"}, cost ${p.cost}`); head.type = "button"; head.title = "Show this path on the graph";
                    head.addEventListener("click", () => app.showOnGraph(p.nodes.map(n => n.iri).filter(id => graph.hasNode(id)), { quiet: true }));
                    w.appendChild(head);
                    const ol = el("ol", "rag-list");
                    p.nodes.forEach(n => ol.appendChild(el("li", "", `${n.label}${n.by ? `  ← ${n.by}, likeness ${n.similarityToPrevious}` : ""}${n.relevance !== undefined ? `, to the question ${n.relevance}` : ""}`)));
                    w.appendChild(ol);
                    return w;
                };
                pathOut.append(line("By meaning", r.semantic), line("Fewest links", r.fewestLinks));
                pathStatus.textContent = r.same ? "The path by meaning is also the one with the fewest links." : `The path by meaning takes ${r.semantic.links} links where ${r.fewestLinks.links} would do, through nodes that are closer in meaning (cost ${r.semantic.cost} against ${r.fewestLinks.cost}).`;
                app.showOnGraph(r.semantic.nodes.map(n => n.iri).filter(id => graph.hasNode(id)), { quiet: true });
            } catch (err) { pathStatus.className = "source-status error"; pathStatus.textContent = err.message; }
        });

        overlay.appendChild(box);
        overlay.addEventListener("click", e => { if (e.target === overlay) close(); });
        overlay.addEventListener("keydown", e => { if (e.key === "Escape") { e.stopPropagation(); close(); } });
        document.body.appendChild(overlay);
        setTimeout(() => (endpoint() ? q : ep).focus(), 40);
    }

    // A button in the graph's column.
    const controls = document.getElementById("controls");
    if (controls) {
        const b = el("button", "control-btn", "🧪");
        b.type = "button";
        b.id = "rag-btn";
        b.title = "Retrieval lab: embed the nodes and try graph retrieval strategies (GraphRAG-style)";
        b.addEventListener("click", open);
        controls.insertBefore(b, document.getElementById("settings-btn") || document.getElementById("info-btn"));
    }

    return {
        open,
        close,
        status,
        config: () => Object.assign({}, config),
        setConfig(partial) { ["endpoint", "embedModel", "rerankModel", "k", "depth", "withLinks", "withValues"].forEach(key => { if (partial && partial[key] !== undefined) config[key] = partial[key]; }); save(); },
        setToken,
        listModels,
        buildIndex,
        search,
        semanticPath,
        showOnGraph,
        nodeText: id => nodeText(id),
        strategies: () => Object.assign({}, STRATEGIES),
    };
}
