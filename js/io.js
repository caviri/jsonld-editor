/* ==============================================
   JSON-LD Graph Visualization — Files (new / open / export)
   ============================================== */

const DOCUMENT_TEMPLATES = {
    ontology: {
        name: "ontology.jsonld",
        title: "Ontology starter",
        description: "owl:Ontology header, one class and one property that reuse schema.org",
        doc: {
            "@context": {
                "ex": "https://example.org/ontology#",
                "owl": "http://www.w3.org/2002/07/owl#",
                "rdfs": "http://www.w3.org/2000/01/rdf-schema#",
                "xsd": "http://www.w3.org/2001/XMLSchema#",
                "dcterms": "http://purl.org/dc/terms/",
                "vann": "http://purl.org/vocab/vann/",
                "schema": "http://schema.org/",
            },
            "@graph": [
                {
                    "@id": "https://example.org/ontology",
                    "@type": "owl:Ontology",
                    "dcterms:title": "Example ontology",
                    "dcterms:description": "Describe what this ontology is for.",
                    "owl:versionInfo": "0.1.0",
                    "dcterms:license": { "@id": "https://creativecommons.org/licenses/by/4.0/" },
                    "vann:preferredNamespacePrefix": "ex",
                    "vann:preferredNamespaceUri": "https://example.org/ontology#",
                },
                {
                    "@id": "ex:ResearchProject",
                    "@type": "owl:Class",
                    "rdfs:label": "Research project",
                    "rdfs:comment": "A project that produces research outputs.",
                    "rdfs:subClassOf": { "@id": "schema:Project" },
                },
                {
                    "@id": "ex:principalInvestigator",
                    "@type": "owl:ObjectProperty",
                    "rdfs:label": "principal investigator",
                    "rdfs:comment": "The person who leads a research project.",
                    "rdfs:domain": { "@id": "ex:ResearchProject" },
                    "rdfs:range": { "@id": "schema:Person" },
                    "rdfs:subPropertyOf": { "@id": "schema:member" },
                },
            ],
        },
    },
    skos: {
        name: "concept-scheme.jsonld",
        title: "SKOS concept scheme",
        description: "A small taxonomy: a scheme with broader/narrower concepts",
        doc: {
            "@context": {
                "skos": "http://www.w3.org/2004/02/skos/core#",
                "dcterms": "http://purl.org/dc/terms/",
                "ex": "https://example.org/concepts/",
            },
            "@graph": [
                { "@id": "ex:scheme", "@type": "skos:ConceptScheme", "skos:prefLabel": { "@value": "Research fields", "@language": "en" }, "dcterms:description": "Fields used to classify projects." },
                { "@id": "ex:natural-sciences", "@type": "skos:Concept", "skos:prefLabel": { "@value": "Natural sciences", "@language": "en" }, "skos:topConceptOf": { "@id": "ex:scheme" }, "skos:inScheme": { "@id": "ex:scheme" } },
                { "@id": "ex:physics", "@type": "skos:Concept", "skos:prefLabel": { "@value": "Physics", "@language": "en" }, "skos:broader": { "@id": "ex:natural-sciences" }, "skos:inScheme": { "@id": "ex:scheme" }, "skos:exactMatch": { "@id": "http://www.wikidata.org/entity/Q413" } },
            ],
        },
    },
    dataset: {
        name: "data.jsonld",
        title: "Empty dataset",
        description: "schema.org context, ready for instances",
        doc: {
            "@context": {
                "@base": "https://example.org/data/",
                "schema": "http://schema.org/",
                "xsd": "http://www.w3.org/2001/XMLSchema#",
            },
            "@graph": [],
        },
    },
};

function createIO(app) {
    const fileInput = document.getElementById("file-open-input");
    const menus = document.querySelectorAll("[data-menu]");

    // ── Menus ─────────────────────────────────

    function closeMenus() { document.querySelectorAll(".file-menu.open").forEach(m => m.classList.remove("open")); }
    menus.forEach(btn => {
        btn.addEventListener("click", e => {
            e.stopPropagation();
            const menu = document.getElementById(btn.dataset.menu);
            const wasOpen = menu.classList.contains("open");
            closeMenus();
            if (!wasOpen) menu.classList.add("open");
        });
    });
    document.addEventListener("click", closeMenus);
    document.addEventListener("keydown", e => { if (e.key === "Escape") closeMenus(); });

    document.querySelectorAll("[data-action]").forEach(item => {
        item.addEventListener("click", e => {
            e.stopPropagation();
            closeMenus();
            const action = item.dataset.action;
            const arg = item.dataset.arg;
            if (action === "new") newDocument(arg);
            else if (action === "open-file") fileInput.click();
            else if (action === "open-workspace") workspaceInput.click();
            else if (action === "open-url") openUrlDialog();
            else if (action === "enrich") { if (source) sourceDialog("add"); else sourceInput.click(); }
            else if (action === "export") exportAs(arg);
        });
    });

    // ── New ───────────────────────────────────

    async function newDocument(kind) {
        if (kind === "sample") {
            try {
                const res = await fetch("data/sample.jsonld.json");
                const text = await res.text();
                app.loadText(text, "sample.jsonld", { origin: "sample" });
            } catch (err) {
                app.notify(`Could not load the sample: ${err.message}`, "error");
            }
            return;
        }
        const tpl = DOCUMENT_TEMPLATES[kind];
        if (!tpl) return;
        app.loadText(JSON.stringify(tpl.doc, null, 2) + "\n", tpl.name, { origin: "template" });
        if (kind === "ontology") app.setView("schema");
        app.notify(`New ${tpl.title.toLowerCase()}. Your previous document is in the editor's undo history (Ctrl+Z).`, "success");
    }

    // ── Open ──────────────────────────────────

    async function openFile(file) {
        if (!file) return;
        const format = Rete.formatFromName(file.name);
        try {
            if (!format || format === "jsonld") {
                const text = await file.text();
                // A workspace file (saved views, drawings, node places) is merged into what is open, not opened as a document.
                if (looksLikeWorkspace(text)) { importWorkspace(text, file.name); return; }
                app.loadText(text, file.name, { origin: "file" });
                return;
            }
            // A .rete graph can be large: choose what to bring with a CONSTRUCT query.
            if (format === "rete") { await setSource(new Uint8Array(await file.arrayBuffer()), file.name); sourceDialog("open"); return; }
            await importRdf(await file.text(), format, file.name);
        } catch (err) {
            app.notify(`Could not open ${file.name}: ${err.message}`, "error");
        }
    }

    // ── Workspace files: what was made around a document (js/canvas-views.js reads, checks and merges them) ──

    const WORKSPACE_MARK = /"format"\s*:\s*"jsonld-editor-workspace"/;
    /**
     * Is this text a workspace file? Its own "format" at the top says so: a document that only mentions
     * the name somewhere inside is not one. A file that names the format but is broken JSON is treated
     * as one too, so that it is refused with a reason instead of replacing the open document.
     */
    function looksLikeWorkspace(text) {
        if (!WORKSPACE_MARK.test(text)) return false;
        const canvas = app.getCanvas && app.getCanvas();
        if (!canvas) return false;
        try { return canvas.isWorkspace(JSON.parse(text)); } catch (_) { return true; }
    }

    function importWorkspace(text, name) {
        const canvas = app.getCanvas && app.getCanvas();
        if (!canvas) { app.notify("The canvas is not ready yet: try again in a moment.", "warning"); return null; }
        return canvas.importWorkspace(text, name);
    }

    function exportWorkspace() {
        const canvas = app.getCanvas && app.getCanvas();
        if (!canvas) { app.notify("The canvas is not ready yet: try again in a moment.", "warning"); return; }
        canvas.exportWorkspace();
    }

    const workspaceInput = document.createElement("input");
    workspaceInput.type = "file";
    workspaceInput.accept = ".json,application/json";
    workspaceInput.hidden = true;
    document.body.appendChild(workspaceInput);
    workspaceInput.addEventListener("change", async () => {
        const file = workspaceInput.files[0];
        workspaceInput.value = "";
        if (!file) return;
        // The canvas says what is wrong with a file that is not a workspace.
        try { importWorkspace(await file.text(), file.name); } catch (err) { app.notify(`Could not read ${file.name}: ${err.message}`, "error"); }
    });

    async function importRdf(input, format, name) {
        app.notify(Rete.getState() === "ready" ? `Converting ${name} to JSON-LD…` : `Loading the rete engine to read ${name}…`, "info");
        const result = await Rete.importRdf(input, format, {});
        const text = JSON.stringify(result.doc, null, 2) + "\n";
        const base = name.replace(/\.(rete|ttl|nt|nq|trig|turtle)$/i, "");
        app.loadText(text, `${base}.jsonld`, { origin: "import" });
        let msg = `Imported ${result.triples} triples from ${name}`;
        if (result.truncated) msg += ` (first ${result.triples} of ${result.total}; the file is larger than the editor's ${RETE_CONFIG.maxImportTriples}-triple import limit)`;
        if (result.namedGraphs) msg += `, in ${result.namedGraphs} named graph${result.namedGraphs === 1 ? "" : "s"} (kept: see Named graphs in the sidebar)`;
        if (result.card && result.card.title) msg += `. Dataset Card: “${result.card.title}”`;
        app.notify(msg + ".", result.truncated ? "warning" : "success");
    }

    async function openUrl(url) {
        const format = Rete.formatFromName(new URL(url, location.href).pathname);
        app.notify(`Fetching ${url}…`, "info");
        const res = await fetch(url, { headers: { Accept: "application/ld+json, application/json;q=0.9, text/turtle;q=0.8, */*;q=0.5" } });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const type = (res.headers.get("content-type") || "").toLowerCase();
        const name = decodeURIComponent(url.split(/[?#]/)[0].split("/").pop() || "document.jsonld");
        if (format === "rete") { await setSource(new Uint8Array(await res.arrayBuffer()), name); sourceDialog("open"); return; }
        const text = await res.text();
        const looksJson = /^\s*[\[{]/.test(text);
        if (looksJson || type.includes("json")) { app.loadText(text, name.endsWith(".json") || name.endsWith(".jsonld") ? name : `${name}.jsonld`, { origin: "url", url }); return; }
        const rdfFormat = format && format !== "jsonld" ? format : type.includes("n-triples") ? "nt" : type.includes("n-quads") ? "nq" : type.includes("trig") ? "trig" : "ttl";
        await importRdf(text, rdfFormat, name);
    }

    // ── A graph kept at hand: open part of it with a CONSTRUCT, add more of it at any moment ──

    let source = null;                 // { bytes, name, total, classes: [[iri, count]] }
    const ALL = "CONSTRUCT { ?s ?p ?o }\nWHERE { ?s ?p ?o }";
    // "Everything" (as written above, with or without a LIMIT) brings the whole graph and keeps
    // its named graphs. Any other CONSTRUCT returns triples: they go to the default graph.
    const EVERYTHING = /^\s*CONSTRUCT\s*\{\s*\?s\s+\?p\s+\?o\s*\.?\s*\}\s*WHERE\s*\{\s*\?s\s+\?p\s+\?o\s*\.?\s*\}\s*(?:LIMIT\s+(\d+))?\s*$/i;
    const sourceInput = document.createElement("input");
    sourceInput.type = "file";
    sourceInput.accept = ".rete,.ttl,.nt,.nq,.trig,.jsonld,.json";
    sourceInput.hidden = true;
    document.body.appendChild(sourceInput);
    sourceInput.addEventListener("change", async () => {
        const file = sourceInput.files[0];
        sourceInput.value = "";
        if (!file) return;
        try {
            const format = Rete.formatFromName(file.name) || "jsonld";
            app.notify(Rete.getState() === "ready" ? `Reading ${file.name}…` : `Loading the rete engine to read ${file.name}…`, "info");
            const bytes = format === "rete" ? new Uint8Array(await file.arrayBuffer()) : await Rete.buildBytes(await file.text(), format);
            await setSource(bytes, file.name);
            sourceDialog("add");
        } catch (err) { app.notify(`Could not read ${file.name}: ${err.message}`, "error"); }
    });

    async function setSource(bytes, name) {
        const graph = await Rete.openBytes(bytes);
        const info = graph.info();
        let classes = [];
        try {
            const env = await Rete.queryBytes(bytes, "SELECT ?c (COUNT(?s) AS ?n) WHERE { ?s a ?c } GROUP BY ?c ORDER BY DESC(?n) LIMIT 14");
            classes = (env.rows || []).map(r => [Rete.parseTerm(r.c).value, Number(Rete.parseTerm(r.n).value) || 0]).filter(c => c[0]);
        } catch (_) { classes = []; }
        source = { bytes, name, total: info.quads, classes, namedGraphs: info.namedGraphs || 0 };
        return source;
    }

    function mk(tag, cls, text) {
        const e = document.createElement(tag);
        if (cls) e.className = cls;
        if (text !== undefined) e.textContent = text;
        return e;
    }

    /** mode "open": a .rete file was opened. mode "add": bring more into the document. */
    function sourceDialog(mode) {
        const old = document.getElementById("source-overlay");
        if (old) old.remove();
        const overlay = mk("div", "modal-overlay");
        overlay.id = "source-overlay";
        const box = mk("form", "modal source-modal");
        box.appendChild(mk("h2", "", mode === "open" ? `Open ${source.name}` : "Add from a graph"));
        box.appendChild(mk("p", "modal-subtitle", `${source.name}: ${source.total.toLocaleString()} triples. Bring all of it, or only what a CONSTRUCT query returns. The graph stays at hand: Open ▾ → Add from a graph brings more later.`));
        if (source.namedGraphs) box.appendChild(mk("p", "modal-subtitle", `It has ${source.namedGraphs} named graph${source.namedGraphs === 1 ? "" : "s"}. “Everything” keeps them. Another query reads the default graph unless it says GRAPH ?g { … }, and what it returns goes to the document's default graph.`));
        const query = mk("textarea", "wb-input source-query");
        query.spellcheck = false;
        query.rows = 7;
        query.value = source.total > 2000 ? `${ALL}\nLIMIT 2000` : ALL;
        const chips = mk("div", "source-chips");
        const chip = (label, title, text) => { const b = mk("button", "wb-mini-btn", label); b.type = "button"; b.title = title; b.addEventListener("click", () => { query.value = text; query.focus(); }); chips.appendChild(b); };
        chip("Everything", "The whole graph", ALL);
        { const f = mk("button", "wb-mini-btn", "Format"); f.type = "button"; f.title = "Lay the query out over several lines"; f.addEventListener("click", () => { query.value = prettySparql(query.value); }); chips.appendChild(f); }
        chip("Classes and properties", "Only the ontology: classes, properties and what is said about them", "PREFIX rdfs: <http://www.w3.org/2000/01/rdf-schema#>\nPREFIX owl: <http://www.w3.org/2002/07/owl#>\nPREFIX rdf: <http://www.w3.org/1999/02/22-rdf-syntax-ns#>\nCONSTRUCT { ?s ?p ?o }\nWHERE {\n  VALUES ?t { owl:Class rdfs:Class owl:ObjectProperty owl:DatatypeProperty rdf:Property owl:Ontology }\n  ?s a ?t ; ?p ?o\n}");
        source.classes.forEach(([iri, n]) => chip(`${iri.split(/[#/]/).pop() || iri} · ${n}`, `Everything about the ${n} things of type ${iri}`, `CONSTRUCT { ?s ?p ?o }\nWHERE { ?s a <${iri}> ; ?p ?o }${n > 500 ? "\nLIMIT 2000" : ""}`));
        chip("Around what is here", "What the source says about the things already in the document (edit the IRI)", "CONSTRUCT { ?s ?p ?o }\nWHERE {\n  VALUES ?s { <https://example.org/thing> }\n  ?s ?p ?o\n}");
        box.appendChild(chips);
        box.appendChild(query);
        const status = mk("p", "source-status", "");
        box.appendChild(status);
        const actions = mk("div", "wb-actions");
        const run = async how => {
            status.className = "source-status";
            status.textContent = "Running the query…";
            try {
                const limit = RETE_CONFIG.maxImportTriples;
                // Triples as [s, p, o], or quads [s, p, o, graph] when the whole graph is asked for.
                let triples;
                const whole = source.namedGraphs ? EVERYTHING.exec(query.value) : null;
                if (whole) {
                    triples = await Rete.allQuads(source.bytes, Math.min(Number(whole[1]) || limit + 1, limit + 1));
                } else {
                    const env = await Rete.queryBytes(source.bytes, query.value);
                    if (env.kind !== "construct") throw new Error("write a CONSTRUCT query: it returns the triples to bring");
                    triples = env.triples || [];
                }
                if (!triples.length) { status.textContent = "The query returned no triples."; return; }
                const cut = triples.length > limit;
                if (cut) triples = triples.slice(0, limit);
                const kept = new Set(triples.map(t => t[3]).filter(Boolean)).size;
                const inGraphs = kept ? ` in ${kept} named graph${kept === 1 ? "" : "s"}` : "";
                const base = source.name.replace(/\.(rete|ttl|nt|nq|trig|turtle|jsonld|json)$/i, "");
                if (how === "open") {
                    app.loadText(JSON.stringify(Rete.quadsToJsonld(triples, {}), null, 2) + "\n", `${base}.jsonld`, { origin: "import" });
                    app.notify(`Opened ${triples.length} of ${source.total} triples${inGraphs} from ${source.name}${cut ? ` (the editor's limit is ${limit})` : ""}. Open ▾ → Add from a graph brings more.`, cut ? "warning" : "success");
                } else {
                    // What the document already says (in each of its graphs), plus what is new.
                    const mine = await Rete.documentQuads(app.getTextForEngine());
                    const seen = new Set();
                    const all = [];
                    const key = t => (Array.isArray(t) ? [t[0], t[1], t[2], t[3] || ""].join(" ") : JSON.stringify(t));
                    mine.forEach(t => { const k = key(t); if (!seen.has(k)) { seen.add(k); all.push(t); } });
                    const before = all.length;
                    triples.forEach(t => { const k = key(t); if (!seen.has(k)) { seen.add(k); all.push(t); } });
                    const added = all.length - before;
                    if (!added) { status.textContent = `Nothing new: the document already has these ${triples.length} triples.`; return; }
                    if (!app.replaceText(JSON.stringify(Rete.quadsToJsonld(all, app.getPrefixes()), null, 2) + "\n", `Added ${added} triples from ${source.name}`)) throw new Error("the result could not be applied");
                    app.notify(`Added ${added} new triple${added === 1 ? "" : "s"} from ${source.name}${triples.length - added ? ` (${triples.length - added} were already here)` : ""}. Ctrl+Z returns.`, "success");
                }
                overlay.remove();
            } catch (err) {
                status.className = "source-status error";
                status.textContent = `Could not run it: ${err.message}`;
            }
        };
        const button = (label, cls, fn, title) => { const b = mk("button", cls, label); b.type = "button"; if (title) b.title = title; b.addEventListener("click", fn); actions.appendChild(b); return b; };
        if (mode === "open") {
            button("Open the result", "wb-btn primary", () => run("open"), "Replace the document with what the query returns").id = "source-open";
            button("Add to the document", "wb-btn", () => run("add"), "Keep the document and add what the query returns").id = "source-add";
        } else {
            button("Add to the document", "wb-btn primary", () => run("add"), "Keep the document and add what the query returns").id = "source-add";
            button("Another file…", "wb-btn", () => { overlay.remove(); sourceInput.click(); }, "Take the triples from another .rete or RDF file");
        }
        button("Cancel", "wb-btn", () => overlay.remove());
        box.appendChild(actions);
        box.addEventListener("submit", e => e.preventDefault());
        overlay.appendChild(box);
        overlay.addEventListener("click", e => { if (e.target === overlay) overlay.remove(); });
        document.body.appendChild(overlay);
        setTimeout(() => query.focus(), 40);
    }

    function openUrlDialog() {
        const overlay = document.getElementById("url-modal-overlay");
        const input = document.getElementById("url-modal-input");
        overlay.classList.remove("hidden");
        setTimeout(() => input.focus(), 50);
    }
    (function wireUrlModal() {
        const overlay = document.getElementById("url-modal-overlay");
        const input = document.getElementById("url-modal-input");
        const close = () => overlay.classList.add("hidden");
        document.getElementById("url-modal-cancel").addEventListener("click", close);
        overlay.addEventListener("click", e => { if (e.target === overlay) close(); });
        document.getElementById("url-modal-form").addEventListener("submit", async e => {
            e.preventDefault();
            const url = input.value.trim();
            if (!/^https?:\/\//.test(url)) { app.notify("Enter an http(s) URL.", "warning"); return; }
            close();
            try { await openUrl(url); } catch (err) { app.notify(`Could not open ${url}: ${err.message}. The server must allow cross-origin requests (CORS).`, "error"); }
        });
        document.addEventListener("keydown", e => { if (e.key === "Escape" && !overlay.classList.contains("hidden")) close(); });
    })();

    fileInput.addEventListener("change", () => {
        openFile(fileInput.files && fileInput.files[0]);
        fileInput.value = "";
    });

    // Drag & drop anywhere.
    const dropZone = document.getElementById("drop-overlay");
    let dragDepth = 0;
    window.addEventListener("dragenter", e => {
        if (!e.dataTransfer || ![...e.dataTransfer.types].includes("Files")) return;
        dragDepth += 1;
        dropZone.classList.add("visible");
    });
    window.addEventListener("dragleave", () => { dragDepth = Math.max(0, dragDepth - 1); if (!dragDepth) dropZone.classList.remove("visible"); });
    window.addEventListener("dragover", e => { if (e.dataTransfer && [...e.dataTransfer.types].includes("Files")) e.preventDefault(); });
    window.addEventListener("drop", e => {
        if (!e.dataTransfer || !e.dataTransfer.files.length) return;
        e.preventDefault();
        dragDepth = 0;
        dropZone.classList.remove("visible");
        openFile(e.dataTransfer.files[0]);
    });

    // ── Export ────────────────────────────────

    function baseName() {
        return (app.getFileName() || "document.jsonld").replace(/\.(jsonld|json|ttl|nt|nq|rete)$/i, "");
    }

    async function exportAs(kind) {
        // The workspace is not the document: it can be saved whatever state the source is in.
        if (kind === "workspace") { exportWorkspace(); return; }
        const text = app.getText();
        try { JSON.parse(text); } catch (err) { app.notify("Fix the JSON syntax errors before exporting.", "error"); return; }
        if (kind === "jsonld") { app.download(text, `${baseName()}.jsonld`, "application/ld+json"); return; }
        if (kind === "ontology") { exportOntologyModule(); return; }
        if (kind === "mermaid") { app.exportMermaid("mmd"); return; }
        if (kind === "mermaid-md") { app.exportMermaid("md"); return; }
        if (kind === "rete") { openReteDialog(); return; }
        try {
            app.notify(Rete.getState() === "ready" ? "Converting…" : "Loading the rete engine…", "info");
            const out = await Rete.exportDocument(app.getTextForEngine(), kind, { prefixes: app.getPrefixes() });
            app.download(out.data, `${baseName()}.${out.ext}`, out.mime);
            app.notify(`Exported ${baseName()}.${out.ext}.`, "success");
        } catch (err) {
            app.notify(`Export failed: ${err.message}`, "error");
        }
    }

    /**
     * Only the ontology: owl:Ontology, classes, properties, datatypes and
     * individuals declared as such. Returns { text, count } or null.
     */
    function ontologyModuleText() {
        let doc;
        try { doc = JSON.parse(app.getText()); } catch (_) { return null; }
        const model = app.getModel();
        const TERM_TYPES = new Set(Object.entries(ONTOLOGY_TYPE_STYLE).filter(([, s]) => s.kind !== "shape").map(([iri]) => iri));
        const keep = new Set();
        model.nodes.forEach(node => { if (node.types.some(t => TERM_TYPES.has(t))) keep.add(node.id); });
        if (!keep.size) return null;
        const { graph } = JsonLd.ensureGraphArray(JsonLd.clone(doc));
        const ctx = model.context;
        const out = graph.filter(item => item && typeof item === "object" && typeof item["@id"] === "string" && keep.has(JsonLd.expandIri(ctx, item["@id"], { documentRelative: true })));
        const result = {};
        if (!Array.isArray(doc) && doc["@context"] !== undefined) result["@context"] = doc["@context"];
        result["@graph"] = out;
        return { text: JSON.stringify(result, null, 2) + "\n", count: out.length };
    }

    function exportOntologyModule() {
        const out = ontologyModuleText();
        if (!out) { app.notify("No ontology terms (owl:Class, owl:ObjectProperty, …) in this document.", "warning"); return; }
        app.download(out.text, `${baseName()}-ontology.jsonld`, "application/ld+json");
        app.notify(`Exported ${out.count} ontology terms — share this file so others can load it as a vocabulary.`, "success");
    }

    // ── .rete dialog with Dataset Card ────────

    const reteOverlay = document.getElementById("rete-modal-overlay");
    const reteForm = document.getElementById("rete-modal-form");
    const reteResult = document.getElementById("rete-modal-result");

    function literal(node, ...preds) {
        if (!node) return "";
        for (const p of preds) {
            const v = (node.props.get(p) || [])[0];
            if (v) return v.kind === "iri" ? v.iri : v.value;
        }
        return "";
    }

    function openReteDialog() {
        // Pre-fill the card from an ontology / dataset description in the document.
        const model = app.getModel();
        let meta = null;
        const META_TYPES = ["http://www.w3.org/2002/07/owl#Ontology", "http://www.w3.org/ns/dcat#Dataset", "http://schema.org/Dataset", "http://www.w3.org/2004/02/skos/core#ConceptScheme"];
        model.nodes.forEach(node => { if (!meta && node.types.some(t => META_TYPES.includes(t))) meta = node; });
        const DCT = "http://purl.org/dc/terms/";
        const SCHEMA = "http://schema.org/";
        const set = (id, value) => { const input = document.getElementById(id); if (!input.dataset.touched) input.value = value || ""; };
        set("card-title", literal(meta, DCT + "title", SCHEMA + "name", SCHEMA_PREDICATES.label, "http://www.w3.org/2004/02/skos/core#prefLabel") || baseName());
        set("card-description", literal(meta, DCT + "description", SCHEMA + "description", SCHEMA_PREDICATES.comment));
        set("card-license", literal(meta, DCT + "license", SCHEMA + "license"));
        set("card-version", literal(meta, "http://www.w3.org/2002/07/owl#versionInfo", SCHEMA + "version"));
        set("card-source", meta && !meta.blank ? meta.id : "");
        reteResult.innerHTML = "";
        reteOverlay.classList.remove("hidden");
    }

    reteForm.querySelectorAll("input, textarea").forEach(i => i.addEventListener("input", () => { i.dataset.touched = "1"; }));
    document.getElementById("rete-modal-cancel").addEventListener("click", () => reteOverlay.classList.add("hidden"));
    reteOverlay.addEventListener("click", e => { if (e.target === reteOverlay) reteOverlay.classList.add("hidden"); });
    document.addEventListener("keydown", e => { if (e.key === "Escape" && !reteOverlay.classList.contains("hidden")) reteOverlay.classList.add("hidden"); });

    reteForm.addEventListener("submit", async e => {
        e.preventDefault();
        const submit = document.getElementById("rete-modal-build");
        const withCard = document.getElementById("card-include").checked;
        const card = {};
        if (withCard) {
            const v = id => document.getElementById(id).value.trim();
            if (v("card-title")) card.title = v("card-title");
            if (v("card-description")) card.description = v("card-description");
            if (v("card-license")) card.license = v("card-license");
            if (v("card-version")) card.version = v("card-version");
            if (v("card-source")) card.source = v("card-source");
            const keywords = v("card-keywords").split(",").map(s => s.trim()).filter(Boolean);
            if (keywords.length) card.keywords = keywords;
            const creator = v("card-creator");
            const orcid = v("card-orcid");
            if (creator) card.creators = [orcid ? { name: creator, orcid: /^https?:/.test(orcid) ? orcid : `https://orcid.org/${orcid}` } : { name: creator }];
            card.created = new Date().toISOString().slice(0, 10);
        }
        submit.disabled = true;
        submit.textContent = Rete.getState() === "ready" ? "Building…" : "Loading engine…";
        reteResult.innerHTML = "";
        try {
            const out = await Rete.exportDocument(app.getTextForEngine(), "rete", { card: withCard ? card : null });
            const fileName = `${baseName()}.rete`;
            app.download(new Blob([out.data], { type: out.mime }), fileName, out.mime);
            const g = await Rete.openBytes(out.data);
            const info = g.info();
            reteResult.innerHTML = "";
            const p = document.createElement("p");
            p.className = "rdf-check ok";
            p.textContent = `Built ${fileName}: ${info.quads} triples, ${info.terms} terms, ${(out.data.length / 1024).toFixed(1)} KB${withCard ? ", with a Dataset Card" : ""}.`;
            reteResult.appendChild(p);
            const hint = document.createElement("p");
            hint.className = "wb-note";
            hint.innerHTML = `Put it on any static host that serves HTTP range requests and query it with SPARQL from the <a href="${RETE_CONFIG.playground}" target="_blank" rel="noopener noreferrer">rete playground</a>, <code>rete query ${escapeHtml(fileName)}</code>, Python or JavaScript — no database server. <a href="${RETE_CONFIG.docs}" target="_blank" rel="noopener noreferrer">rete docs</a>`;
            reteResult.appendChild(hint);
        } catch (err) {
            reteResult.innerHTML = "";
            const p = document.createElement("p");
            p.className = "rdf-check fail";
            p.textContent = `Build failed: ${err.message}`;
            reteResult.appendChild(p);
        } finally {
            submit.disabled = false;
            submit.textContent = "Build & download";
        }
    });

    return { openFile, openUrl, newDocument, importRdf, ontologyModuleText, baseName, setSource, sourceDialog, hasSource: () => Boolean(source) };
}
