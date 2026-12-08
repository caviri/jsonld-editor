import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as Y from "yjs";
import { createModel, decompose, compose, ROOT } from "../../collab/model.js";
import { loadTemplates } from "../src/templates.js";

const M = createModel(Y);
const sample = JSON.parse(readFileSync(new URL("../../data/sample.jsonld.json", import.meta.url), "utf8"));
const templates = loadTemplates(new URL("../../", import.meta.url));
const alice = { id: "a1", name: "Alice", color: "#e11d48" };
const bob = { id: "b2", name: "Bob", color: "#2563eb" };

const DOCS = {
    sample,
    ...Object.fromEntries(Object.entries(templates).map(([k, t]) => [k, t.doc])),
    single: { "@context": { "schema": "http://schema.org/" }, "@id": "ex:me", "@type": "schema:Person", "schema:name": "Me" },
    array: [{ "@context": { "s": "http://schema.org/" }, "@id": "a", "s:name": "A" }, { "@id": "b", "s:name": ["B", "Bee"] }],
    ctxArray: { "@context": ["https://schema.org/", { "ex": "https://example.org/" }], "@graph": [{ "@id": "ex:x", "name": "x" }], "@id": "ex:dataset" },
    ctxString: { "@context": "https://schema.org/", "@graph": [{ "@type": "Person", "name": "Anon" }, { "@type": "Person", "name": "Anon 2" }] },
    graphFirst: { "@graph": [{ "@id": "x", "p": 1 }], "@context": { "@vocab": "http://e/" }, "after": true },
    dup: { "@graph": [{ "@id": "x", "a": 1 }, { "@id": "x", "b": 2 }] },
    raw: "just a string",
    emptyArray: { "@context": {}, "@graph": [], "x": [] },
};

function connect(...docs) {
    // Exchange all updates between the docs, as a server would.
    docs.forEach(d => d.on("update", (u, origin) => {
        if (origin === "sync") return;
        docs.forEach(o => { if (o !== d) Y.applyUpdate(o, u, "sync"); });
    }));
}

function pair(json) {
    const a = new Y.Doc();
    M.seed(a, json, { user: alice, title: "t" });
    const b = new Y.Doc();
    Y.applyUpdate(b, Y.encodeStateAsUpdate(a));
    return [a, b];
}

/** A client: keeps its base, applies local JSON edits. */
function client(ydoc, user) {
    let base = M.project(ydoc);
    return {
        get json() { return M.toJson(ydoc); },
        pull() { base = M.project(ydoc); return compose(base); },
        edit(fn, via = "workbench") {
            const json = structuredClone(compose(base));
            fn(json);
            const next = decompose(json, base);
            const r = M.commitLocal(ydoc, base, next, { user, via, what: "test" });
            base = M.project(ydoc);
            return r;
        },
    };
}

test("decompose → compose round-trips every kind of document", () => {
    Object.entries(DOCS).forEach(([name, json]) => {
        assert.deepEqual(compose(decompose(json)), json, name);
        assert.equal(JSON.stringify(compose(decompose(json))), JSON.stringify(json), `${name} keeps key order`);
    });
});

test("seed → toJson gives the document back, keys in order", () => {
    Object.entries(DOCS).forEach(([name, json]) => {
        const d = new Y.Doc();
        M.seed(d, json, { user: alice });
        assert.equal(JSON.stringify(M.toJson(d)), JSON.stringify(json), name);
        const copy = new Y.Doc();
        Y.applyUpdate(copy, Y.encodeStateAsUpdate(d));
        assert.equal(JSON.stringify(M.toJson(copy)), JSON.stringify(json), `${name} after transfer`);
    });
});

test("concurrent edits to different properties of the same node both survive", () => {
    const [da, db] = pair(templates.ontology.doc);
    const a = client(da, alice);
    const b = client(db, bob);
    a.edit(j => { j["@graph"][1]["rdfs:label"] = "Research project (en)"; });
    b.edit(j => { j["@graph"][1]["schema:keywords"] = "research"; });
    connect(da, db);
    Y.applyUpdate(da, Y.encodeStateAsUpdate(db), "sync");
    Y.applyUpdate(db, Y.encodeStateAsUpdate(da), "sync");
    const ja = M.toJson(da);
    assert.equal(JSON.stringify(ja), JSON.stringify(M.toJson(db)));
    const cls = ja["@graph"].find(n => n["@id"] === "ex:ResearchProject");
    assert.equal(cls["rdfs:label"], "Research project (en)");
    assert.equal(cls["schema:keywords"], "research");
});

test("concurrent values added to one property merge as a set", () => {
    const [da, db] = pair(templates.ontology.doc);
    const a = client(da, alice);
    const b = client(db, bob);
    a.edit(j => { j["@graph"][1]["@type"] = ["owl:Class", "rdfs:Class"]; });
    b.edit(j => { j["@graph"][1]["@type"] = ["owl:Class", "skos:Concept"]; });
    Y.applyUpdate(da, Y.encodeStateAsUpdate(db));
    Y.applyUpdate(db, Y.encodeStateAsUpdate(da));
    const t = M.toJson(da)["@graph"][1]["@type"];
    assert.deepEqual([...t].sort(), ["owl:Class", "rdfs:Class", "skos:Concept"]);
    assert.equal(JSON.stringify(M.toJson(da)), JSON.stringify(M.toJson(db)));
});

test("concurrent prefixes and new nodes both survive, order is the same everywhere", () => {
    const [da, db] = pair(templates.ontology.doc);
    const a = client(da, alice);
    const b = client(db, bob);
    a.edit(j => { j["@context"].foaf = "http://xmlns.com/foaf/0.1/"; j["@graph"].push({ "@id": "ex:A", "@type": "owl:Class" }); });
    b.edit(j => { j["@context"].prov = "http://www.w3.org/ns/prov#"; j["@graph"].push({ "@id": "ex:B", "@type": "owl:Class" }); });
    Y.applyUpdate(da, Y.encodeStateAsUpdate(db));
    Y.applyUpdate(db, Y.encodeStateAsUpdate(da));
    const j = M.toJson(da);
    assert.equal(JSON.stringify(j), JSON.stringify(M.toJson(db)));
    assert.ok(j["@context"].foaf && j["@context"].prov);
    assert.deepEqual(j["@graph"].map(n => n["@id"]).slice(-2).sort(), ["ex:A", "ex:B"]);
    assert.equal(Object.keys(j["@context"])[0], "ex", "existing keys keep their place");
});

test("a stale client merges its edit three-way without undoing others' work", () => {
    const [da, db] = pair(templates.ontology.doc);
    const a = client(da, alice);
    const b = client(db, bob);
    connect(da, db);
    a.edit(j => { j["@graph"][2]["rdfs:comment"] = "Changed by Alice"; });
    // Bob has not pulled: his base still has the old comment.
    b.edit(j => { j["@graph"][1]["rdfs:comment"] = "Changed by Bob"; });
    const g = M.toJson(db)["@graph"];
    assert.equal(g[2]["rdfs:comment"], "Changed by Alice");
    assert.equal(g[1]["rdfs:comment"], "Changed by Bob");
});

test("deleting nodes, reordering and blank nodes", () => {
    const [da] = pair(DOCS.ctxString);
    const a = client(da, alice);
    const before = M.project(da).entries.map(e => e.key);
    a.edit(j => { j["@graph"][0].name = "Renamed"; });
    const after = M.project(da).entries.map(e => e.key);
    assert.deepEqual(after, before, "editing a blank node keeps its key");
    a.edit(j => { j["@graph"].reverse(); });
    assert.equal(M.toJson(da)["@graph"][0].name, "Anon 2");
    a.edit(j => { j["@graph"].splice(0, 1); });
    assert.equal(M.toJson(da)["@graph"].length, 1);
    a.edit(j => { j["@graph"][0].knows = [{ "@id": "x" }, { "@id": "y" }]; j["@graph"][0]["@type"] = "Thing"; });
    const n = M.toJson(da)["@graph"][0];
    assert.equal(JSON.stringify(Object.keys(n)), JSON.stringify(["@type", "name", "knows"]));
    assert.deepEqual(n.knows, [{ "@id": "x" }, { "@id": "y" }]);
});

test("the log records who changed which node, with before/after; provenance follows", () => {
    const [da] = pair(templates.ontology.doc);
    const a = client(da, alice);
    const r = a.edit(j => { j["@graph"].push({ "@id": "ex:New", "@type": "owl:Class" }); j["@graph"][1]["rdfs:label"] = "RP"; });
    assert.equal(r.entry.user.name, "Alice");
    const ops = Object.fromEntries(r.entry.nodes.map(n => [n.id, n.op]));
    assert.deepEqual(ops, { "ex:New": "+", "ex:ResearchProject": "~" });
    const changed = r.entry.nodes.find(n => n.op === "~");
    assert.deepEqual(changed.props, ["rdfs:label"]);
    assert.equal(changed.before["rdfs:label"], "Research project");
    const prov = M.parts(da).prov;
    assert.equal(prov.get("ex:New").createdBy, "Alice");
    assert.equal(prov.get("ex:ResearchProject").updatedBy, "Alice");
    assert.equal(prov.get("ex:ResearchProject").createdBy, "Alice", "seeded by Alice");
});

test("source edits of one node by one person fold into one log entry", () => {
    const [da] = pair(templates.ontology.doc);
    const a = client(da, alice);
    const n0 = M.parts(da).log.length;
    a.edit(j => { j["@graph"][1]["rdfs:label"] = "R"; }, "source");
    a.edit(j => { j["@graph"][1]["rdfs:label"] = "Re"; }, "source");
    a.edit(j => { j["@graph"][1]["rdfs:label"] = "Res"; }, "source");
    const log = M.parts(da).log.toArray();
    assert.equal(log.length, n0 + 1);
    assert.equal(log[log.length - 1].edits, 3);
    assert.equal(log[log.length - 1].nodes[0].before["rdfs:label"], "Research project");
    assert.equal(log[log.length - 1].nodes[0].after["rdfs:label"], "Res");
});

test("undo reverts only my own change", () => {
    const [da, db] = pair(templates.ontology.doc);
    connect(da, db);
    const LOCAL = { local: true };
    const um = new Y.UndoManager(M.undoScope(da), { trackedOrigins: new Set([LOCAL]), captureTimeout: 0 });
    let base = M.project(da);
    const editA = fn => { const j = structuredClone(compose(base)); fn(j); M.commitLocal(da, base, decompose(j, base), { user: alice, origin: LOCAL }); base = M.project(da); };
    const b = client(db, bob);
    editA(j => { j["@graph"][1]["rdfs:label"] = "Alice's label"; });
    b.edit(j => { j["@graph"][2]["rdfs:label"] = "Bob's label"; });
    um.undo();
    const g = M.toJson(da)["@graph"];
    assert.equal(g[1]["rdfs:label"], "Research project");
    assert.equal(g[2]["rdfs:label"], "Bob's label");
    assert.equal(JSON.stringify(M.toJson(db)), JSON.stringify(M.toJson(da)));
});

test("an @id change is a removal and an addition; raw documents switch cleanly", () => {
    const [da] = pair(templates.skos.doc);
    const a = client(da, alice);
    const r = a.edit(j => { j["@graph"][2]["@id"] = "ex:physics2"; });
    assert.deepEqual(r.entry.nodes.map(n => n.op).sort(), ["+", "-"]);
    a.edit(j => { Object.keys(j).forEach(k => delete j[k]); j["@id"] = "ex:only"; j.name = "single"; });
    assert.deepEqual(M.toJson(da), { "@id": "ex:only", name: "single" });
    assert.ok(M.parts(da).entries.has(ROOT));
});

test("compare lists node differences between two versions", () => {
    const a = decompose(templates.ontology.doc);
    const json = structuredClone(templates.ontology.doc);
    json["@graph"].pop();
    json["@graph"][0]["owl:versionInfo"] = "0.2.0";
    json["@context"].foaf = "http://xmlns.com/foaf/0.1/";
    const c = M.compare(a, decompose(json, a));
    assert.deepEqual(c.nodes.map(n => `${n.op}${n.key}`).sort(), ["-ex:principalInvestigator", "~https://example.org/ontology"]);
    assert.deepEqual(c.context.map(x => x.key), ["foaf"]);
});
