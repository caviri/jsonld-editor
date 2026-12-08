/* ==============================================
   Live collaboration — the shared document model
   ==============================================

   One module for the browser (collab/client.js) and the server
   (server/src/rooms.js). It has no imports: pass the Yjs module to
   createModel(Y), so both sides use their own copy of Yjs.

   The JSON-LD document is not shared as text. It is split into the parts of
   the graph, so that people editing at the same time merge node by node and
   value by value instead of character by character:

     meta     Y.Map    kind ("graph" | "node" | "array" | "raw"), ctxShape, raw
     ctx      Y.Map    the @context object: prefix/term -> definition (plain JSON)
     entries  Y.Map    one Y.Map per node of @graph (key: its @id), plus ROOT for
                       the other top-level keys. Inside a node map every property
                       holds a Y.Array of its values, so two people adding a value
                       to the same property both keep theirs.
     order    Y.Array  node keys in document order
     log      Y.Array  who changed what, when (with before/after of each node)
     prov     Y.Map    per node: created by/at, last edited by/at, contributors
     info     Y.Map    title and other document settings (not undoable)

   Key order inside maps is kept with a rank stored next to each key
   (META + key -> { r: rank, f: form }), so every client prints the same JSON.

   Merging is three-way: a client keeps the decomposition it last synced
   ("base"); a local edit applies only base -> next differences to the shared
   state, which may already hold other people's changes.
*/

export const MODEL_VERSION = 1;
export const ROOT = "\u0001root";
const META = "\u0001m:";
const ANON = "\u0001a:";
const DUP = "\u0001";
const PSEUDO = "\u0001pseudo";
const LOG_VALUE_LIMIT = 4000;     // before/after of a node kept in the log up to this size (characters)
const LOG_NODES_LIMIT = 60;       // nodes listed per log entry

const isObj = v => v !== null && typeof v === "object" && !Array.isArray(v);
const canon = v => JSON.stringify(v === undefined ? null : v);
const toList = v => (Array.isArray(v) ? v : [v]);
const formOf = v => (Array.isArray(v) ? "a" : "s");

function randomId(n = 10) {
    let s = "";
    const chars = "abcdefghijklmnopqrstuvwxyz0123456789";
    const c = globalThis.crypto;
    if (c && c.getRandomValues) {
        const bytes = new Uint8Array(n);
        c.getRandomValues(bytes);
        bytes.forEach(b => { s += chars[b % chars.length]; });
        return s;
    }
    for (let i = 0; i < n; i += 1) s += chars[Math.floor(Math.random() * chars.length)];
    return s;
}

/** The @id written for an entry key, or null for a node without one. */
export function displayIdOfKey(key) {
    if (key === ROOT) return null;
    if (key.startsWith(ANON)) return null;
    const i = key.indexOf(DUP);
    return i > 0 ? key.slice(0, i) : key;
}

/** A short human name for an entry: its @id, or a label for blank nodes. */
export function labelOfEntry(key, obj) {
    const id = displayIdOfKey(key);
    if (id) return id;
    if (key === ROOT) {
        if (obj && typeof obj["@id"] === "string") return obj["@id"];
        return "(document)";
    }
    if (obj) {
        for (const k of Object.keys(obj)) {
            if (/(^|[:#/])(name|label|prefLabel|title)$/i.test(k)) {
                const v = toList(obj[k])[0];
                if (typeof v === "string") return `“${v.slice(0, 40)}”`;
                if (isObj(v) && typeof v["@value"] === "string") return `“${v["@value"].slice(0, 40)}”`;
            }
        }
    }
    return "(blank node)";
}

export const EMPTY = Object.freeze({ kind: null, ctxShape: { k: "none" }, ctx: [], root: {}, entries: [] });

/** Longest increasing subsequence: the positions (in seq) to keep. */
function lisPositions(seq) {
    const tails = [];
    const prev = new Array(seq.length).fill(-1);
    const tailIdx = [];
    seq.forEach((v, i) => {
        let lo = 0;
        let hi = tails.length;
        while (lo < hi) {
            const mid = (lo + hi) >> 1;
            if (tails[mid] < v) lo = mid + 1; else hi = mid;
        }
        tails[lo] = v;
        tailIdx[lo] = i;
        prev[i] = lo > 0 ? tailIdx[lo - 1] : -1;
    });
    const keep = new Set();
    let k = tailIdx[tails.length - 1];
    while (k !== undefined && k >= 0) { keep.add(k); k = prev[k]; }
    return keep;
}

// ── Decompose / compose (plain JSON) ─────────

function idKeysOf(ctxPairs) {
    const keys = ["@id"];
    ctxPairs.forEach(([k, v]) => { if (v === "@id") keys.push(k); });
    return keys;
}

function idOf(obj, idKeys) {
    for (const k of idKeys) if (typeof obj[k] === "string" && obj[k]) return obj[k];
    return null;
}

/**
 * Give every node of a list a stable key: its @id (duplicates get a suffix);
 * nodes without an @id are matched to the base's blank entries by content,
 * then by position, else they get a new random key.
 */
function assignKeys(list, base, idKeys) {
    const counts = new Map();
    const out = list.map(obj => {
        const id = idOf(obj, idKeys);
        if (!id) return { key: null, obj };
        const n = (counts.get(id) || 0) + 1;
        counts.set(id, n);
        return { key: n === 1 ? id : `${id}${DUP}${n}`, obj };
    });
    const baseAnon = base && base.entries ? base.entries.filter(e => e.key.startsWith(ANON)) : [];
    const used = new Set();
    const anon = out.filter(e => e.key === null);
    if (anon.length && baseAnon.length) {
        const baseCanon = baseAnon.map(e => canon(e.obj));
        anon.forEach(e => {
            const c = canon(e.obj);
            const i = baseCanon.findIndex((bc, j) => !used.has(j) && bc === c);
            if (i >= 0) { used.add(i); e.key = baseAnon[i].key; }
        });
        const freeBase = baseAnon.map((e, j) => j).filter(j => !used.has(j));
        anon.filter(e => e.key === null).forEach(e => {
            const j = freeBase.shift();
            if (j !== undefined) e.key = baseAnon[j].key;
        });
    }
    anon.forEach(e => { if (e.key === null) e.key = ANON + randomId(); });
    return out;
}

/**
 * Split a JSON-LD document into its shared parts. `base` (the previous
 * decomposition) keeps the keys of blank nodes stable between edits.
 */
export function decompose(json, base) {
    if (Array.isArray(json)) {
        if (!json.every(isObj)) return { kind: "raw", raw: json, ctxShape: { k: "none" }, ctx: [], root: {}, entries: [] };
        return { kind: "array", ctxShape: { k: "none" }, ctx: [], root: {}, entries: assignKeys(json, base, ["@id"]) };
    }
    if (!isObj(json)) return { kind: "raw", raw: json, ctxShape: { k: "none" }, ctx: [], root: {}, entries: [] };

    const graph = json["@graph"];
    const kind = Array.isArray(graph) && graph.every(isObj) ? "graph" : "node";
    let ctxShape = { k: "none" };
    let ctx = [];
    const c = json["@context"];
    if (c === undefined) ctxShape = { k: "none" };
    else if (isObj(c)) { ctxShape = { k: "obj" }; ctx = Object.entries(c); }
    else if (Array.isArray(c)) {
        const objs = c.map((v, i) => (isObj(v) ? i : -1)).filter(i => i >= 0);
        if (objs.length === 1) {
            ctxShape = { k: "arr", items: c.filter(v => !isObj(v)), at: objs[0] };
            ctx = Object.entries(c[objs[0]]);
        } else if (objs.length === 0) ctxShape = { k: "arr", items: c, at: -1 };
        else ctxShape = { k: "val", v: c };
    } else ctxShape = { k: "val", v: c };

    const root = {};
    Object.keys(json).forEach(k => {
        if (k === "@context" || (k === "@graph" && kind === "graph")) root[k] = PSEUDO;
        else root[k] = json[k];
    });
    const entries = kind === "graph" ? assignKeys(graph, base, idKeysOf(ctx)) : [];
    return { kind, ctxShape, ctx, root, entries };
}

/** Rebuild the JSON-LD document from its parts. */
export function compose(d) {
    if (!d || !d.kind) return null;
    if (d.kind === "raw") return d.raw === undefined ? null : d.raw;
    const nodes = d.entries.map(e => e.obj);
    if (d.kind === "array") return nodes;
    const ctxObj = {};
    d.ctx.forEach(([k, v]) => { ctxObj[k] = v; });
    let ctxValue;
    const s = d.ctxShape || { k: "none" };
    if (s.k === "obj") ctxValue = ctxObj;
    else if (s.k === "arr") {
        ctxValue = (s.items || []).slice();
        if (s.at >= 0) ctxValue.splice(Math.min(s.at, ctxValue.length), 0, ctxObj);
        else if (d.ctx.length) ctxValue.push(ctxObj);
    } else if (s.k === "val") ctxValue = s.v;
    else if (d.ctx.length) ctxValue = ctxObj;

    let out = {};
    Object.keys(d.root).forEach(k => {
        const v = d.root[k];
        if (v === PSEUDO) {
            if (k === "@context" && ctxValue !== undefined) out[k] = ctxValue;
            else if (k === "@graph" && d.kind === "graph") out[k] = nodes;
        } else out[k] = v;
    });
    if (ctxValue !== undefined && !("@context" in out)) out = Object.assign({ "@context": ctxValue }, out);
    if ((d.kind === "graph" || nodes.length) && !("@graph" in out)) out["@graph"] = nodes;
    return out;
}

/** Same content (order included)? */
export function sameJson(a, b) {
    return canon(a) === canon(b);
}

// ── The Yjs side ─────────────────────────────

export function createModel(Y) {
    function parts(ydoc) {
        return {
            meta: ydoc.getMap("meta"),
            info: ydoc.getMap("info"),
            ctx: ydoc.getMap("ctx"),
            entries: ydoc.getMap("entries"),
            order: ydoc.getArray("order"),
            log: ydoc.getArray("log"),
            prov: ydoc.getMap("prov"),
        };
    }

    /** The types an undo manager should track (not the log, provenance or info). */
    function undoScope(ydoc) {
        const p = parts(ydoc);
        return [p.meta, p.ctx, p.entries, p.order];
    }

    function rankOf(ymap, k) {
        const m = ymap.get(META + k);
        return m && typeof m.r === "number" ? m.r : undefined;
    }

    function setMeta(ymap, k, patch) {
        const cur = ymap.get(META + k);
        const next = Object.assign({}, isObj(cur) ? cur : {}, patch);
        if (canon(cur) !== canon(next)) ymap.set(META + k, next);
    }

    /** Keys of an ordered map (values only), sorted by rank then name. */
    function orderedKeys(ymap) {
        const keys = [];
        ymap.forEach((_, k) => { if (!k.startsWith("\u0001")) keys.push(k); });
        keys.sort((a, b) => {
            const ra = rankOf(ymap, a);
            const rb = rankOf(ymap, b);
            const x = ra === undefined ? Infinity : ra;
            const y = rb === undefined ? Infinity : rb;
            if (x !== y) return x < y ? -1 : 1;
            return a < b ? -1 : a > b ? 1 : 0;
        });
        return keys;
    }

    /**
     * Give ranks to keys that have none, between their neighbours; when the
     * existing ranks disagree with the wanted order, renumber them all.
     */
    function assignRanks(ymap, keys) {
        const ranks = keys.map(k => rankOf(ymap, k));
        let monotonic = true;
        let last = -Infinity;
        ranks.forEach(r => {
            if (r === undefined) return;
            if (r <= last) monotonic = false;
            last = r;
        });
        const renumber = () => keys.forEach((k, i) => setMeta(ymap, k, { r: i }));
        if (!monotonic) { renumber(); return; }
        for (let i = 0; i < keys.length; i += 1) {
            if (ranks[i] !== undefined) continue;
            let prev;
            for (let j = i - 1; j >= 0; j -= 1) if (ranks[j] !== undefined) { prev = ranks[j]; break; }
            let next;
            for (let j = i + 1; j < keys.length; j += 1) if (ranks[j] !== undefined) { next = ranks[j]; break; }
            let r;
            if (prev === undefined && next === undefined) r = i;
            else if (prev === undefined) r = next - 1;
            else if (next === undefined) r = prev + 1;
            else {
                if (next - prev < 1e-9) { renumber(); return; }
                r = (prev + next) / 2;
            }
            ranks[i] = r;
            setMeta(ymap, keys[i], { r });
        }
    }

    function relativeOrderChanged(baseKeys, nextKeys) {
        const nextSet = new Set(nextKeys);
        const a = baseKeys.filter(k => nextSet.has(k));
        const baseSet = new Set(baseKeys);
        const b = nextKeys.filter(k => baseSet.has(k));
        return a.length !== b.length || a.some((k, i) => k !== b[i]);
    }

    // ── Reading ──

    function readEntry(ymap) {
        const obj = {};
        orderedKeys(ymap).forEach(k => {
            const v = ymap.get(k);
            const m = ymap.get(META + k) || {};
            if (v instanceof Y.Array) {
                const items = v.toArray();
                if (m.f === "a") obj[k] = items;
                else if (items.length === 1) obj[k] = items[0];
                else if (items.length > 1) obj[k] = items;
            } else if (v !== undefined) obj[k] = v;
        });
        return obj;
    }

    function readCtx(ymap) {
        return orderedKeys(ymap).map(k => [k, ymap.get(k)]);
    }

    function orderKeys(p) {
        const seen = new Set();
        const out = [];
        p.order.toArray().forEach(k => {
            if (typeof k !== "string" || seen.has(k) || k === ROOT || !p.entries.has(k)) return;
            seen.add(k);
            out.push(k);
        });
        const missing = [];
        p.entries.forEach((_, k) => { if (k !== ROOT && !seen.has(k)) missing.push(k); });
        missing.sort();
        return out.concat(missing);
    }

    /** The current shared state as a decomposition (see decompose). */
    function project(ydoc) {
        const p = parts(ydoc);
        const kind = p.meta.get("kind") || null;
        if (!kind) return { kind: null, ctxShape: { k: "none" }, ctx: [], root: {}, entries: [] };
        if (kind === "raw") return { kind, raw: p.meta.get("raw"), ctxShape: { k: "none" }, ctx: [], root: {}, entries: [] };
        const rootMap = p.entries.get(ROOT);
        return {
            kind,
            ctxShape: p.meta.get("ctxShape") || { k: "none" },
            ctx: readCtx(p.ctx),
            root: rootMap instanceof Y.Map ? readEntry(rootMap) : {},
            entries: orderKeys(p).map(key => ({ key, obj: readEntry(p.entries.get(key)) })),
        };
    }

    function toJson(ydoc) {
        return compose(project(ydoc));
    }

    // ── Writing ──

    function fillEntry(ymap, obj) {
        const keys = Object.keys(obj);
        keys.forEach((k, i) => {
            const ya = new Y.Array();
            ymap.set(k, ya);
            ya.push(toList(obj[k]));
            ymap.set(META + k, { r: i, f: formOf(obj[k]) });
        });
    }

    /** Apply the base -> next change of one list of values to a Y.Array. */
    function applyListDelta(ya, baseList, nextList) {
        const bc = baseList.map(canon);
        const nc = nextList.map(canon);
        const pool = new Map();
        bc.forEach(c => pool.set(c, (pool.get(c) || 0) + 1));
        const addedIdx = [];
        nc.forEach((c, i) => {
            const n = pool.get(c) || 0;
            if (n > 0) pool.set(c, n - 1); else addedIdx.push(i);
        });
        const removed = [];
        pool.forEach((n, c) => { for (let i = 0; i < n; i += 1) removed.push(c); });
        const cur = ya.toArray().map(canon);
        removed.forEach(c => {
            const idx = cur.indexOf(c);
            if (idx >= 0) { ya.delete(idx, 1); cur.splice(idx, 1); }
        });
        addedIdx.forEach(i => {
            if (cur.includes(nc[i]) && !bc.includes(nc[i])) return; // someone else added the same value
            let pos = 0;
            for (let j = i - 1; j >= 0; j -= 1) {
                const at = cur.lastIndexOf(nc[j]);
                if (at >= 0) { pos = at + 1; break; }
            }
            ya.insert(pos, [nextList[i]]);
            cur.splice(pos, 0, nc[i]);
        });
        if (!removed.length && !addedIdx.length && bc.join("\n") !== nc.join("\n") && cur.join("\n") === bc.join("\n")) {
            ya.delete(0, ya.length);
            ya.insert(0, nextList);
        }
    }

    /** Three-way change of one node: base -> next applied to the shared map. */
    function diffEntry(ymap, baseObj, nextObj) {
        const changed = [];
        const bk = baseObj ? Object.keys(baseObj) : [];
        const nk = Object.keys(nextObj);
        const added = [];
        bk.forEach(k => {
            if (k in nextObj) return;
            changed.push(k);
            if (ymap.has(k)) ymap.delete(k);
            if (ymap.has(META + k)) ymap.delete(META + k);
        });
        nk.forEach(k => {
            const nv = nextObj[k];
            const bv = baseObj ? baseObj[k] : undefined;
            if (bv !== undefined && canon(bv) === canon(nv)) return;
            changed.push(k);
            const cur = ymap.get(k);
            if (bv === undefined || !(cur instanceof Y.Array)) {
                if (cur instanceof Y.Array) {
                    // Someone else added this property too: keep their values, add ours.
                    const have = new Set(cur.toArray().map(canon));
                    toList(nv).forEach(x => { if (!have.has(canon(x))) { cur.push([x]); have.add(canon(x)); } });
                } else {
                    const ya = new Y.Array();
                    ymap.set(k, ya);
                    ya.push(toList(nv));
                    added.push(k);
                }
                if (formOf(nv) === "a" || !(cur instanceof Y.Array)) setMeta(ymap, k, { f: formOf(nv) });
            } else {
                applyListDelta(cur, toList(bv), toList(nv));
                if (formOf(bv) !== formOf(nv)) setMeta(ymap, k, { f: formOf(nv) });
            }
        });
        if (added.length || relativeOrderChanged(bk, nk) || nk.some(k => rankOf(ymap, k) === undefined)) assignRanks(ymap, nk);
        return changed;
    }

    function diffCtx(ymap, basePairs, nextPairs) {
        const base = new Map(basePairs);
        const next = new Map(nextPairs);
        const changes = [];
        base.forEach((v, k) => {
            if (next.has(k)) return;
            changes.push({ key: k, op: "-", before: v });
            if (ymap.has(k)) ymap.delete(k);
            if (ymap.has(META + k)) ymap.delete(META + k);
        });
        let added = false;
        next.forEach((v, k) => {
            const had = base.has(k);
            if (had && canon(base.get(k)) === canon(v)) return;
            changes.push({ key: k, op: had ? "~" : "+", before: had ? base.get(k) : undefined, after: v });
            if (!ymap.has(k)) added = true;
            ymap.set(k, v);
        });
        const nk = [...next.keys()];
        if (added || relativeOrderChanged([...base.keys()], nk)) assignRanks(ymap, nk);
        return changes;
    }

    function updateOrder(yorder, baseKeys, nextKeys) {
        const nextSet = new Set(nextKeys);
        const baseSet = new Set(baseKeys);
        const cur = yorder.toArray();
        const removeAll = k => {
            for (let i = cur.length - 1; i >= 0; i -= 1) {
                if (cur[i] === k) { yorder.delete(i, 1); cur.splice(i, 1); }
            }
        };
        baseKeys.forEach(k => { if (!nextSet.has(k)) removeAll(k); });
        const common = nextKeys.filter(k => baseSet.has(k));
        const baseIdx = new Map(baseKeys.map((k, i) => [k, i]));
        const keep = lisPositions(common.map(k => baseIdx.get(k)));
        const moved = common.filter((_, i) => !keep.has(i));
        moved.forEach(removeAll);
        const toInsert = new Set(nextKeys.filter(k => !baseSet.has(k)).concat(moved));
        nextKeys.forEach((k, i) => {
            if (!toInsert.has(k) || cur.includes(k)) return;
            let pos = 0;
            for (let j = i - 1; j >= 0; j -= 1) {
                const at = cur.lastIndexOf(nextKeys[j]);
                if (at >= 0) { pos = at + 1; break; }
            }
            yorder.insert(pos, [k]);
            cur.splice(pos, 0, k);
        });
    }

    function clearStructures(p) {
        [...p.entries.keys()].forEach(k => p.entries.delete(k));
        [...p.ctx.keys()].forEach(k => p.ctx.delete(k));
        if (p.order.length) p.order.delete(0, p.order.length);
    }

    /**
     * Apply a local edit (base -> next) to the shared document, inside the
     * caller's transaction. Returns what changed, by node.
     */
    function applyDiff(ydoc, base, next) {
        const p = parts(ydoc);
        const result = { nodes: [], context: [], root: [], structure: false };
        base = base || EMPTY;

        if (next.kind === "raw" || base.kind === "raw") {
            if (next.kind === "raw") {
                if (base.kind === "raw" && canon(base.raw) === canon(next.raw)) return result;
                if (base.kind !== "raw") clearStructures(p);
                p.meta.set("kind", "raw");
                p.meta.set("raw", next.raw);
                result.structure = true;
                return result;
            }
            p.meta.delete("raw");
            base = EMPTY;
        }

        if (base.kind !== next.kind) { p.meta.set("kind", next.kind); result.structure = true; }
        if (canon(base.ctxShape) !== canon(next.ctxShape)) { p.meta.set("ctxShape", next.ctxShape); result.structure = true; }

        result.context = diffCtx(p.ctx, base.ctx || [], next.ctx || []);

        // Top-level keys other than @context / @graph.
        if (canon(base.root || {}) !== canon(next.root || {}) || (Object.keys(next.root || {}).length && !p.entries.has(ROOT))) {
            let rootMap = p.entries.get(ROOT);
            if (!(rootMap instanceof Y.Map)) {
                rootMap = new Y.Map();
                p.entries.set(ROOT, rootMap);
                result.root = diffEntry(rootMap, null, next.root || {});
            } else result.root = diffEntry(rootMap, base.root || {}, next.root || {});
        }

        const baseMap = new Map(base.entries.map(e => [e.key, e.obj]));
        const nextMap = new Map(next.entries.map(e => [e.key, e.obj]));
        baseMap.forEach((obj, key) => {
            if (nextMap.has(key)) return;
            if (p.entries.has(key)) p.entries.delete(key);
            result.nodes.push({ key, op: "-", before: obj });
        });
        nextMap.forEach((obj, key) => {
            const before = baseMap.get(key);
            const cur = p.entries.get(key);
            if (before === undefined) {
                if (cur instanceof Y.Map) {
                    const was = readEntry(cur);
                    const props = diffEntry(cur, was, obj);
                    if (props.length) result.nodes.push({ key, op: "~", before: was, after: obj, props });
                } else {
                    const ym = new Y.Map();
                    p.entries.set(key, ym);
                    fillEntry(ym, obj);
                    result.nodes.push({ key, op: "+", after: obj });
                }
                return;
            }
            if (canon(before) === canon(obj)) return;
            if (!(cur instanceof Y.Map)) {
                // Deleted by someone else while edited here: the edit brings it back.
                const ym = new Y.Map();
                p.entries.set(key, ym);
                fillEntry(ym, obj);
                result.nodes.push({ key, op: "+", after: obj, restored: true });
                return;
            }
            const props = diffEntry(cur, before, obj);
            result.nodes.push({ key, op: "~", before, after: obj, props });
        });
        const baseKeys = base.entries.map(e => e.key);
        const nextKeys = next.entries.map(e => e.key);
        if (baseKeys.join("\n") !== nextKeys.join("\n")) updateOrder(p.order, baseKeys, nextKeys);
        return result;
    }

    /** Fill an empty shared document from JSON (server side, or a new document). */
    function seed(ydoc, json, info = {}) {
        let result = null;
        ydoc.transact(() => {
            const p = parts(ydoc);
            result = applyDiff(ydoc, EMPTY, decompose(json));
            if (info.title && !p.info.get("title")) p.info.set("title", info.title);
            p.meta.set("version", MODEL_VERSION);
            const now = info.at || new Date().toISOString();
            if (info.user) {
                const entry = logEntry(result, Object.assign({ via: "create", what: info.what || "Created the document" }, info), now);
                if (entry) p.log.push([entry]);
                recordProvenance(p, result, info.user, now);
            }
        }, info.origin || null);
        return result;
    }

    // ── Attribution ──

    function compactValue(v) {
        if (v === undefined) return undefined;
        const s = JSON.stringify(v);
        return s.length > LOG_VALUE_LIMIT ? { truncated: true, size: s.length } : v;
    }

    /** A log entry for a change, or null when nothing changed. */
    function logEntry(change, info, now) {
        const nodes = change.nodes.slice(0, LOG_NODES_LIMIT).map(n => ({
            key: n.key,
            id: labelOfEntry(n.key, n.after || n.before),
            op: n.op,
            props: n.props ? n.props.slice(0, 30) : undefined,
            before: compactValue(n.before),
            after: compactValue(n.after),
            restored: n.restored || undefined,
        }));
        const context = change.context.map(c => ({ key: c.key, op: c.op, before: c.before, after: c.after }));
        if (!nodes.length && !context.length && !change.root.length && !change.structure) return null;
        const u = info.user || {};
        return {
            id: randomId(12),
            at: now,
            user: { id: u.id || "", name: u.name || "Someone", color: u.color || "#64748b" },
            via: info.via || "edit",
            what: info.what || "",
            tool: info.tool || undefined,
            nodes,
            more: change.nodes.length > LOG_NODES_LIMIT ? change.nodes.length - LOG_NODES_LIMIT : undefined,
            context,
            root: change.root.length ? change.root.slice(0, 30) : undefined,
            structure: change.structure || undefined,
            edits: 1,
        };
    }

    function recordProvenance(p, change, user, now) {
        const name = (user && user.name) || "Someone";
        change.nodes.forEach(n => {
            const cur = p.prov.get(n.key) || {};
            const contributors = (cur.contributors || []).filter(x => x !== name).concat([name]).slice(-12);
            if (n.op === "+") {
                const fresh = cur.createdBy && !cur.deletedAt ? cur : { createdBy: name, createdAt: now };
                p.prov.set(n.key, Object.assign({}, fresh, { updatedBy: name, updatedAt: now, edits: (cur.edits || 0) + 1, contributors, deletedBy: undefined, deletedAt: undefined }));
            } else if (n.op === "~") {
                p.prov.set(n.key, Object.assign({}, cur, { updatedBy: name, updatedAt: now, edits: (cur.edits || 0) + 1, contributors }));
            } else {
                p.prov.set(n.key, Object.assign({}, cur, { deletedBy: name, deletedAt: now, contributors }));
            }
        });
        if (change.root.length) {
            const cur = p.prov.get(ROOT) || {};
            p.prov.set(ROOT, Object.assign({}, cur, { updatedBy: name, updatedAt: now, edits: (cur.edits || 0) + 1 }));
        }
    }

    /**
     * Append a log entry; consecutive source edits of the same node by the
     * same person within two minutes are folded into one entry.
     */
    function appendLog(p, entry) {
        const last = p.log.length ? p.log.get(p.log.length - 1) : null;
        const sameNodes = (a, b) => a.length === 1 && b.length === 1 && a[0].key === b[0].key;
        if (last && entry.via === "source" && last.via === "source" && last.user && last.user.id === entry.user.id
            && sameNodes(last.nodes || [], entry.nodes) && !(last.context || []).length && !entry.context.length
            && Date.parse(entry.at) - Date.parse(last.at) < 120000) {
            const n = Object.assign({}, entry.nodes[0], {
                op: last.nodes[0].op === "+" ? "+" : entry.nodes[0].op,
                before: last.nodes[0].before,
                props: [...new Set([...(last.nodes[0].props || []), ...(entry.nodes[0].props || [])])].slice(0, 30),
            });
            const merged = Object.assign({}, last, { at: entry.at, nodes: [n], edits: (last.edits || 1) + 1 });
            p.log.delete(p.log.length - 1, 1);
            p.log.push([merged]);
            return merged;
        }
        p.log.push([entry]);
        return entry;
    }

    /**
     * A local edit, applied in one transaction: the change, a log entry and
     * provenance. Returns { change, entry }.
     */
    function commitLocal(ydoc, base, next, info) {
        let change = null;
        let entry = null;
        ydoc.transact(() => {
            const p = parts(ydoc);
            change = applyDiff(ydoc, base, next);
            const now = new Date().toISOString();
            const e = logEntry(change, info, now);
            if (e) {
                entry = appendLog(p, e);
                recordProvenance(p, change, info.user, now);
            }
        }, info.origin || null);
        return { change, entry };
    }

    /** Record an edit that already happened in the shared state (undo / redo). */
    function recordOnly(ydoc, change, info) {
        let entry = null;
        ydoc.transact(() => {
            const p = parts(ydoc);
            const now = new Date().toISOString();
            const e = logEntry(change, info, now);
            if (e) {
                entry = appendLog(p, e);
                recordProvenance(p, change, info.user, now);
            }
        }, info.origin || null);
        return entry;
    }

    /** What differs between two decompositions, by node (no writes). */
    function compare(a, b) {
        a = a || EMPTY;
        b = b || EMPTY;
        const result = { nodes: [], context: [], root: [], structure: a.kind !== b.kind || canon(a.ctxShape) !== canon(b.ctxShape) };
        const am = new Map(a.entries.map(e => [e.key, e.obj]));
        const bm = new Map(b.entries.map(e => [e.key, e.obj]));
        am.forEach((obj, key) => { if (!bm.has(key)) result.nodes.push({ key, op: "-", before: obj }); });
        bm.forEach((obj, key) => {
            const before = am.get(key);
            if (before === undefined) result.nodes.push({ key, op: "+", after: obj });
            else if (canon(before) !== canon(obj)) {
                const props = [...new Set(Object.keys(before).concat(Object.keys(obj)))].filter(k => canon(before[k]) !== canon(obj[k]));
                result.nodes.push({ key, op: "~", before, after: obj, props });
            }
        });
        const ac = new Map(a.ctx);
        const bc = new Map(b.ctx);
        ac.forEach((v, k) => { if (!bc.has(k)) result.context.push({ key: k, op: "-", before: v }); });
        bc.forEach((v, k) => {
            if (!ac.has(k)) result.context.push({ key: k, op: "+", after: v });
            else if (canon(ac.get(k)) !== canon(v)) result.context.push({ key: k, op: "~", before: ac.get(k), after: v });
        });
        const ar = a.root || {};
        const br = b.root || {};
        result.root = [...new Set(Object.keys(ar).concat(Object.keys(br)))].filter(k => canon(ar[k]) !== canon(br[k]));
        if (a.kind === "raw" || b.kind === "raw") result.structure = result.structure || canon(a.raw) !== canon(b.raw);
        return result;
    }

    /** The keys of the entries touched by a transaction (server-side audit). */
    function touchedKeys(ydoc, transaction) {
        const p = parts(ydoc);
        const keys = new Set();
        let context = false;
        transaction.changed.forEach((subs, type) => {
            if (type === p.entries) subs.forEach(k => { if (k) keys.add(k); });
            else if (type === p.ctx) context = true;
            else {
                let t = type;
                while (t && t._item && t._item.parent && t._item.parent !== p.entries) t = t._item.parent;
                if (t && t._item && t._item.parent === p.entries && t._item.parentSub) keys.add(t._item.parentSub);
            }
        });
        return { keys: [...keys], context };
    }

    return {
        parts,
        undoScope,
        project,
        toJson,
        applyDiff,
        commitLocal,
        recordOnly,
        compare,
        seed,
        logEntry,
        touchedKeys,
        readEntry,
    };
}
