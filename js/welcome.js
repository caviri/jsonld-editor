/* ==============================================
   JSON-LD Graph Visualization — Welcome page and the statistics banner
   ==============================================

   The welcome page is where a visit starts (and comes back to with 🏠):

     examples      the bundled graphs (templates and the sample)
     your graphs   documents this browser has kept (a small local library,
                   filled as you work; nothing leaves the browser)
     together      connect to a collaboration server, or, in a shared
                   session, the rooms and who is in each
     tools         everything the editor can do, one click each

   The banner at the top of the page runs the numbers of the open document
   as one continuous line: triples, graphs, nodes, objects by type, …

   Names of documents, rooms and people are only inserted with textContent.
*/

function createWelcome(app, deps) {
    const { io, state, notify } = deps;
    const LIBRARY_KEY = "jsonld-editor:library";
    const TEXT_PREFIX = "jsonld-editor:lib:";
    const START_KEY = "jsonld-editor:welcome-at-start";
    const MAX_DOCS = 12;
    const MAX_DOC_CHARS = 1_500_000;
    let overlay = null;

    function el(tag, className, text) {
        const e = document.createElement(tag);
        if (className) e.className = className;
        if (text !== undefined) e.textContent = text;
        return e;
    }
    function button(label, className, onClick, title) {
        const b = el("button", className, label);
        b.type = "button";
        if (title) b.title = title;
        b.addEventListener("click", onClick);
        return b;
    }
    function ago(iso) {
        const s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000);
        if (s < 90) return "just now";
        if (s < 3600) return `${Math.round(s / 60)} min ago`;
        if (s < 86400) return `${Math.round(s / 3600)} h ago`;
        if (s < 86400 * 14) return `${Math.round(s / 86400)} d ago`;
        return new Date(iso).toLocaleDateString();
    }
    function size(chars) {
        return chars < 1024 ? `${chars} B` : chars < 1048576 ? `${(chars / 1024).toFixed(0)} kB` : `${(chars / 1048576).toFixed(1)} MB`;
    }

    // ── The local library: graphs kept in this browser ──

    function readIndex() {
        try { const v = JSON.parse(localStorage.getItem(LIBRARY_KEY) || "[]"); return Array.isArray(v) ? v : []; } catch (_) { return []; }
    }
    function writeIndex(list) {
        try { localStorage.setItem(LIBRARY_KEY, JSON.stringify(list)); return true; } catch (_) { return false; }
    }
    function nodeCount(text) {
        try { const d = JSON.parse(text); return Array.isArray(d["@graph"]) ? d["@graph"].length : Array.isArray(d) ? d.length : 1; } catch (_) { return null; }
    }

    /** Keep the document under its name (called as the person works; the newest version of a name replaces the older). */
    function remember(text, name) {
        if (!text || !text.trim() || text.length > MAX_DOC_CHARS || !name) return false;
        let list = readIndex();
        const old = list.find(d => d.name === name);
        const id = old ? old.id : Math.random().toString(36).slice(2, 10);
        try { localStorage.setItem(TEXT_PREFIX + id, text); } catch (_) {
            // Full: let go of the oldest and try once more.
            const last = list.filter(d => d.id !== id).pop();
            if (!last) return false;
            forget(last.id);
            list = readIndex();
            try { localStorage.setItem(TEXT_PREFIX + id, text); } catch (__) { return false; }
        }
        // With its picture: the graph as it is on screen now (this is the open document).
        const entry = { id, name, savedAt: new Date().toISOString(), chars: text.length, nodes: nodeCount(text), thumb: name === state.fileName ? thumbOfScreen() : (old && old.thumb) || null };
        list = [entry].concat(list.filter(d => d.id !== id));
        list.slice(MAX_DOCS).forEach(d => { try { localStorage.removeItem(TEXT_PREFIX + d.id); } catch (_) { /* ignore */ } });
        return writeIndex(list.slice(0, MAX_DOCS));
    }
    function forget(id) {
        try { localStorage.removeItem(TEXT_PREFIX + id); } catch (_) { /* ignore */ }
        writeIndex(readIndex().filter(d => d.id !== id));
    }
    function textOf(id) {
        try { return localStorage.getItem(TEXT_PREFIX + id); } catch (_) { return null; }
    }

    // ── The welcome page ──

    function close() {
        if (!overlay) return;
        overlay.remove();
        overlay = null;
        document.removeEventListener("keydown", onKey, true);
    }
    function onKey(e) {
        if (e.key === "Escape" && overlay && !document.getElementById("settings-overlay")) { e.stopPropagation(); close(); }
    }

    // ── A small picture of a graph: its nodes in their colours, grouped by class, and its links ──

    const THUMB_W = 220;
    const THUMB_H = 110;

    /** Draw nodes [{ x, y, color }] and links [[i, j]] to fit a small canvas; returns a data URL. */
    function drawThumb(nodes, links) {
        const cv = document.createElement("canvas");
        cv.width = THUMB_W * 2;
        cv.height = THUMB_H * 2;
        const c = cv.getContext("2d");
        c.scale(2, 2);
        if (!nodes.length) return cv.toDataURL("image/png");
        let x0 = Infinity; let y0 = Infinity; let x1 = -Infinity; let y1 = -Infinity;
        nodes.forEach(n => { x0 = Math.min(x0, n.x); x1 = Math.max(x1, n.x); y0 = Math.min(y0, n.y); y1 = Math.max(y1, n.y); });
        const pad = 12;
        const k = Math.min((THUMB_W - pad * 2) / Math.max(1, x1 - x0), (THUMB_H - pad * 2) / Math.max(1, y1 - y0));
        const px = n => (THUMB_W - (x1 - x0) * k) / 2 + (n.x - x0) * k;
        const py = n => (THUMB_H - (y1 - y0) * k) / 2 + (y1 - n.y) * k;      // y grows upwards in the graph
        c.strokeStyle = "rgba(100, 116, 139, 0.35)";
        c.lineWidth = 0.6;
        c.beginPath();
        links.slice(0, 1500).forEach(([i, j]) => { if (nodes[i] && nodes[j]) { c.moveTo(px(nodes[i]), py(nodes[i])); c.lineTo(px(nodes[j]), py(nodes[j])); } });
        c.stroke();
        const rad = Math.max(1.6, Math.min(4.5, 26 / Math.sqrt(nodes.length)));
        nodes.slice(0, 2500).forEach(n => { c.fillStyle = n.color || "#94a3b8"; c.beginPath(); c.arc(px(n), py(n), rad, 0, Math.PI * 2); c.fill(); });
        return cv.toDataURL("image/png");
    }

    /** The picture of the graph on screen, as it is laid out now. */
    function thumbOfScreen() {
        try {
            const index = new Map();
            const nodes = [];
            app.nodePositions().forEach(n => { if (n.hidden || !Number.isFinite(n.x)) return; index.set(n.id, nodes.length); nodes.push({ x: n.x, y: n.y, color: n.color }); });
            const links = app.linkPairs().map(([s, t]) => [index.get(s), index.get(t)]).filter(p => p[0] !== undefined && p[1] !== undefined);
            return nodes.length ? drawThumb(nodes, links) : null;
        } catch (_) { return null; }
    }

    const docThumbs = new Map();
    /** The picture of a document that is not open: its nodes grouped by class, each group a small sunflower. */
    function thumbOfDoc(key, doc) {
        if (docThumbs.has(key)) return docThumbs.get(key);
        let url = null;
        try {
            const data = buildGraphDataFromModel(JsonLd.buildModel(doc), {}, { showExternal: false, showTypeLinks: false, describeIri: () => null });
            const groups = new Map();
            data.nodes.forEach((n, i) => { if (!groups.has(n.nodeType)) groups.set(n.nodeType, []); groups.get(n.nodeType).push(i); });
            const list = [...groups.values()].sort((a, b) => b.length - a.length);
            const ring = list.reduce((s, g) => s + 10 * Math.sqrt(g.length) + 10, 0) / Math.PI;
            const nodes = new Array(data.nodes.length);
            list.forEach((g, gi) => {
                const a = (2 * Math.PI * gi) / list.length - Math.PI / 2;
                const cx = list.length === 1 ? 0 : ring * Math.cos(a) * 1.7; const cy = list.length === 1 ? 0 : ring * Math.sin(a);
                g.forEach((i, k) => { const rr = 7 * Math.sqrt(k + 0.5); nodes[i] = { x: cx + rr * Math.cos(k * 2.399963), y: cy + rr * Math.sin(k * 2.399963), color: data.nodes[i].color }; });
            });
            const at = new Map(data.nodes.map((n, i) => [n.id, i]));
            url = drawThumb(nodes, data.edges.map(e => [at.get(e.source), at.get(e.target)]).filter(p => p[0] !== undefined && p[1] !== undefined));
        } catch (_) { url = null; }
        docThumbs.set(key, url);
        return url;
    }

    function card(title, sub, meta, onOpen, thumb) {
        const c = el("div", "welcome-card");
        const b = button("", "welcome-card-main", onOpen);
        const pic = el("span", "welcome-thumb");
        const show = url => { if (!url) return; const img = document.createElement("img"); img.alt = ""; img.src = url; pic.innerHTML = ""; pic.appendChild(img); };
        if (thumb && typeof thumb.then === "function") thumb.then(show, () => {}); else show(thumb);
        b.appendChild(pic);
        b.appendChild(el("strong", "", title));
        if (sub) b.appendChild(el("span", "welcome-card-sub", sub));
        if (meta) b.appendChild(el("span", "welcome-card-meta", meta));
        c.appendChild(b);
        return c;
    }

    function examplesSection() {
        const sec = el("section", "welcome-section");
        sec.appendChild(el("h3", "", "Examples"));
        sec.appendChild(el("p", "welcome-note", "Graphs that come with the editor. Opening one replaces the document on screen (Ctrl+Z in the editor returns)."));
        const grid = el("div", "welcome-grid");
        const count = doc => (doc && Array.isArray(doc["@graph"]) ? `${doc["@graph"].length} node${doc["@graph"].length === 1 ? "" : "s"}` : "");
        Object.entries(typeof DOCUMENT_TEMPLATES === "undefined" ? {} : DOCUMENT_TEMPLATES).forEach(([kind, t]) => {
            grid.appendChild(card(t.title, t.description, count(t.doc), () => { close(); io.newDocument(kind); }, thumbOfDoc(`template:${kind}`, t.doc)));
        });
        const sample = docThumbs.has("sample") ? docThumbs.get("sample") : fetch("data/sample.jsonld.json").then(res => res.json()).then(doc => thumbOfDoc("sample", doc));
        grid.appendChild(card("Open Pulse sample", "A research software graph: people, organisations, repositories and their links", "data/sample.jsonld.json", () => { close(); io.newDocument("sample"); }, sample));
        sec.appendChild(grid);
        return sec;
    }

    function librarySection() {
        const sec = el("section", "welcome-section");
        sec.appendChild(el("h3", "", "Your graphs"));
        const list = readIndex();
        const shared = app.isCollab && app.isCollab();
        sec.appendChild(el("p", "welcome-note", shared
            ? "Kept in this browser from when you worked alone. In a shared session a graph opens as a new room, or replaces the current one: you are asked."
            : "Kept in this browser as you work (the last version of each name, up to 12). Nothing is uploaded."));
        if (!list.length) {
            sec.appendChild(el("p", "welcome-empty", "Nothing yet: open or edit a graph and it appears here."));
        } else {
            const grid = el("div", "welcome-grid");
            list.forEach(d => {
                const c = card(d.name, `${d.nodes === null || d.nodes === undefined ? "" : `${d.nodes} node${d.nodes === 1 ? "" : "s"} · `}${size(d.chars)}`, `saved ${ago(d.savedAt)}`, () => {
                    const text = textOf(d.id);
                    if (!text) { notify("This graph is no longer in the browser's storage.", "warning"); forget(d.id); render(); return; }
                    close();
                    app.loadText(text, d.name);
                }, d.thumb || null);
                if (d.name === state.fileName && !shared) c.classList.add("current");
                const del = button("✕", "welcome-card-del", ev => {
                    ev.stopPropagation();
                    if (!del.classList.contains("confirm")) { del.classList.add("confirm"); del.textContent = "Remove?"; setTimeout(() => { del.classList.remove("confirm"); del.textContent = "✕"; }, 3500); return; }
                    forget(d.id);
                    render();
                }, "Remove this graph from the browser");
                c.appendChild(del);
                grid.appendChild(c);
            });
            sec.appendChild(grid);
        }
        const actions = el("div", "welcome-actions");
        actions.appendChild(button("Open a file…", "wb-btn", () => { close(); document.getElementById("file-open-input").click(); }, ".jsonld .json · .ttl .nt .nq .trig · .rete"));
        sec.appendChild(actions);
        return sec;
    }

    function togetherSection() {
        const sec = el("section", "welcome-section");
        sec.appendChild(el("h3", "", "Edit together"));
        const collab = app.getCollab && app.getCollab();
        const ctrl = collab && collab.ctrl;
        if (ctrl && ctrl.doc()) {
            // In a shared session: the rooms, and who is in each.
            sec.appendChild(el("p", "welcome-note", `You are connected${ctrl.remote() ? ` to ${ctrl.remote()}` : ""} as ${ctrl.user() ? ctrl.user().name : "a guest"}. These are the rooms: a room is a shared graph.`));
            const grid = el("div", "welcome-grid");
            grid.appendChild(el("p", "welcome-empty", "Loading the rooms…"));
            sec.appendChild(grid);
            ctrl.listDocs().then(data => {
                grid.innerHTML = "";
                data.docs.forEach(d => {
                    const here = ctrl.doc() && ctrl.doc().id === d.id;
                    const people = (d.online || []).map(u => u.name);
                    const c = card(d.title || d.id, `${d.nodes === undefined ? "?" : d.nodes} node${d.nodes === 1 ? "" : "s"}${d.updatedAt ? ` · edited ${ago(d.updatedAt)}` : ""}`,
                        people.length ? `here now: ${people.slice(0, 5).join(", ")}${people.length > 5 ? "…" : ""}` : "nobody here now",
                        () => { close(); if (!here) ctrl.openDoc(d.id); });
                    if (here) c.classList.add("current");
                    grid.appendChild(c);
                });
            }, err => { grid.innerHTML = ""; grid.appendChild(el("p", "collab-error", err.message)); });
            const actions = el("div", "welcome-actions");
            actions.appendChild(button("Rooms and invitations", "wb-btn", () => { close(); app.ui.openDataTab("__team__"); }, "Who is editing where, a new room, invite people"));
            sec.appendChild(actions);
            return sec;
        }
        if (!window.CollabBoot || location.protocol === "file:" || document.querySelector('meta[name="jsonld-editor-collab"]')) {
            sec.appendChild(el("p", "welcome-note", "Several people can edit the same graph at once through a collaboration server."));
            return sec;
        }
        sec.appendChild(el("p", "welcome-note", "Several people can edit the same graph at once: everyone sees the others' changes, mouse and drawings as they happen. Paste the address of a collaboration server and its password; you choose your name next."));
        const form = el("form", "welcome-connect");
        const input = el("input", "wb-input");
        input.type = "text";
        input.inputMode = "url";
        input.spellcheck = false;
        input.placeholder = "https://you-relay.hf.space";
        input.value = window.CollabBoot.server() || "";
        input.setAttribute("aria-label", "Server address");
        const pw = el("input", "wb-input welcome-pw");
        pw.type = "password";
        pw.autocomplete = "current-password";
        pw.placeholder = "Password";
        pw.setAttribute("aria-label", "The server's password");
        const go = el("button", "wb-btn primary", "Connect");
        go.type = "submit";
        const err = el("div", "collab-error", window.CollabBoot.error() || "");
        form.append(input, pw, go);
        form.addEventListener("submit", async e => {
            e.preventDefault();
            err.textContent = "";
            go.disabled = true;
            go.textContent = "Connecting…";
            try { await window.CollabBoot.connect(input.value, pw.value); } catch (er) { err.textContent = er.message; go.disabled = false; go.textContent = "Connect"; }
        });
        sec.appendChild(form);
        sec.appendChild(err);
        return sec;
    }

    /** Everything the editor can do, each one click away. */
    function toolList() {
        const open = id => { const w = document.getElementById(id); return w && !w.classList.contains("collapsed"); };
        const click = id => { const b = document.getElementById(id); if (b) b.click(); };
        const dataTab = id => { document.getElementById("data-panel").classList.remove("collapsed"); app.ui.openDataTab(id); };
        const list = [
            ["🗺️", "Guided tour", "A short walk through the screen, one thing at a time", () => app.tour && app.tour.start(), () => Boolean(app.tour)],
            ["{ }", "Source editor", "The graph as JSON-LD or Turtle text: edit it and the picture follows", () => { app.setEditorSection(null); if (!open("jsonld-editor-wrapper")) click("jsonld-editor-toggle"); }],
            ["⌕", "Ontology workbench", "Find classes and properties to reuse in 15 vocabularies, create your own, add instances", () => { if (!open("workbench-wrapper")) click("workbench-toggle"); }],
            ["?", "SPARQL", "Ask questions of the graph; a CONSTRUCT result can be drawn as a graph", () => app.setEditorSection("sparql")],
            ["✓", "SHACL", "Write rules (or generate them) and see on the graph which nodes break them", () => app.setEditorSection("shacl")],
            ["⚠", "Problems", "IRIs that RDF tools drop, undefined prefixes, misspelled terms, with one-click fixes", () => dataTab("__problems__")],
            ["▦", "Classes and tables", "Every class with its colour; click one for its nodes as a table", () => dataTab("__classes__")],
            ["🧬", "Schema view", "The classes and how they relate, instead of every node", () => app.setView("schema")],
            ["▭", "Box diagram", "Nodes as cards joined by right-angled links; exports to Mermaid", () => app.setDiagram(true)],
            ["✳️", "Hive plot", "One axis per class, nodes ordered by how connected they are", () => { const b = document.querySelector('[data-layout="hive"]'); if (b) b.click(); }],
            ["✏️", "Draw on the canvas", "Sketch over the graph; right-click it to add nodes or change the mouse tool", () => app.getCanvas() && app.getCanvas().setTool("pen")],
            ["🤖", "AI agents (WebMCP)", "Let an agent in your browser read, search, edit, query and validate for you", () => dataTab("__agents__")],
            ["⬇", "Export", "JSON-LD, the ontology alone, Turtle, N-Triples, Mermaid, or a queryable .rete file", () => { const b = document.querySelector('[data-menu="menu-export"]'); if (b) setTimeout(() => b.click(), 0); }],
        ];
        if (app.isCollab && app.isCollab()) list.push(["👥", "Team", "Rooms and invitations, who changed what, versions, cast your view", () => dataTab("__team__")]);
        return list.filter(t => !t[4] || t[4]());
    }

    function toolsSection() {
        const sec = el("section", "welcome-section");
        sec.appendChild(el("h3", "", "Tools"));
        const grid = el("div", "welcome-tools");
        toolList().forEach(([icon, title, what, run]) => {
            const b = button("", "welcome-tool", () => { close(); run(); });
            b.appendChild(el("span", "welcome-tool-icon", icon));
            const t = el("span", "welcome-tool-text");
            t.appendChild(el("strong", "", title));
            t.appendChild(el("span", "", what));
            b.appendChild(t);
            grid.appendChild(b);
        });
        sec.appendChild(grid);
        return sec;
    }

    /** The switches of the editor in one place, under a few headings (each is kept in this browser). */
    function settingsSection() {
        const sec = el("section", "welcome-section settings");
        sec.appendChild(el("h3", "", "Settings"));
        const filter = el("input", "wb-input settings-filter");
        filter.type = "search";
        filter.id = "settings-filter";
        filter.placeholder = "Find a setting…";
        filter.autocomplete = "off";
        filter.spellcheck = false;
        filter.setAttribute("aria-label", "Find a setting");
        sec.appendChild(filter);
        const list = el("div", "welcome-settings");
        const rows = [];                // { label, cb, read, group, words }
        let group = null;               // the group the next rows go to

        /** A heading; the rows added after it belong to it. A group that gets no row is not shown. */
        const heading = title => {
            const box = el("div", "settings-group");
            box.setAttribute("role", "group");
            box.setAttribute("aria-label", title);
            box.appendChild(el("h4", "settings-group-title", title));
            group = { box, title, used: false };
        };
        // Other switches may follow the one that changed (curved and square links exclude each
        // other; a button may refuse): every row shows what is true now.
        const refresh = () => rows.forEach(r => { if (r.read) { try { r.cb.checked = Boolean(r.read()); } catch (_) { /* keep it */ } } });
        /** read: how to find the switch's state again after something changed. */
        const row = (title, hint, checked, onChange, disabled, read) => {
            const l = el("label", `welcome-setting${disabled ? " disabled" : ""}`);
            const cb = el("input");
            cb.type = "checkbox";
            cb.checked = Boolean(checked);
            cb.disabled = Boolean(disabled);
            cb.addEventListener("change", () => { onChange(cb.checked); refresh(); setTimeout(refresh, 200); });
            const t = el("span", "welcome-setting-text");
            t.appendChild(el("strong", "", title));
            if (hint) t.appendChild(el("span", "", hint));
            l.append(cb, t);
            if (!group.used) { group.used = true; list.appendChild(group.box); }
            group.box.appendChild(l);
            rows.push({ label: l, cb, read, group, words: `${title} ${hint || ""} ${group.title}`.toLowerCase() });
        };
        // A switch that is a (now hidden) button of the page: read its state, press it.
        const buttonRow = (title, hint, id) => {
            const b = document.getElementById(id);
            if (b) row(title, hint, b.classList.contains("active"), () => b.click(), false, () => b.classList.contains("active"));
        };
        const canvas = app.getCanvas && app.getCanvas();
        const c = canvas ? canvas.settings() : {};
        // A switch kept by the canvas (canvas.settings() / setSetting()).
        const canvasRow = (title, hint, key) => row(title, hint, c[key], on => canvas.setSetting(key, on), false, () => canvas.settings()[key]);

        if (canvas) {
            heading("Graph");
            canvasRow("Grid behind the graph", "Thin reference lines that move and zoom with the nodes", "grid");
            canvasRow("Minimap", "The whole graph in the bottom-left corner, with a frame for what is on screen; click or drag in it to move", "minimap");
            if ("areas" in c) canvasRow("Class areas", "A soft area behind each class and one band for the links between two classes (also in the layout menu ⊞)", "areas");
            canvasRow("Fewer labels when zoomed out", "As the graph gets small the type badges go first (the class areas name the classes), then the link labels, then the labels of the small nodes", "detail");
            canvasRow("Curved links", "Draw the links as arcs instead of straight lines; switches square links off (also in the layout menu ⊞)", "curved");
            canvasRow("Square links", "Draw the network's links with right angles, like the box diagram; switches curved links off (also in the layout menu ⊞)", "square");
            buttonRow("Show rdf:type links", "Draw a link from each instance to its class", "toggle-type-links");
            buttonRow("Tooltips on the graph", "A card with the type and values when the mouse is over a node or a link", "toggle-tooltip");

            heading("Canvas and collaboration");
            canvasRow("Pulse on selection", "A ring grows and comes back around a node when someone selects it", "pulse");
            canvasRow("Name tags on drawings", "In a shared session, who drew or wrote each thing on the canvas", "tags");
            canvasRow("Click sound on drag and drop", "A click when you pick a node up and put it down with the move tool ✋. Switching it on plays both clicks", "sound");
            row("Vibration on drag and drop", c.canVibrate ? "A short tick on phones and tablets with a vibration motor. A laptop trackpad's motor cannot be reached from a web page: use the click sound there" : "Not available in this browser. A laptop trackpad's motor cannot be reached from a web page: use the click sound", c.vibrate && c.canVibrate, on => canvas.setSetting("vibrate", on), !c.canVibrate);

            heading("Editor");
            buttonRow("Wrap long lines in the editor", "A long line continues below without becoming a new line", "jsonld-wrap-btn");
            buttonRow("Tables follow the selection", "Clicking a node opens its row in Data & tools", "toggle-sync");
            canvasRow("JSON-LD 1.2 annotations (draft)", "Off (default): standard JSON-LD 1.1, where a tag on a link is an rdf:Statement node. On: tags are written on the link itself as @annotation, the JSON-LD-star syntax proposed for 1.2, which 1.1 tools do not read. Both are always understood when a document is opened", "annotations");
        }
        const agents = window.jsonldEditor && window.jsonldEditor.agents;
        if (agents && agents.setSetting) {
            const s = agents.getStatus().settings;
            const agentRow = (title, hint, key) => row(title, hint, s[key], on => agents.setSetting(key, on), false, () => agents.getStatus().settings[key]);
            heading("Agents");
            agentRow("Follow the agent", "Show what an AI agent's calls do as they happen (a second or two slower)", "follow");
            agentRow("Quick agent", "With Follow the agent on: nothing opens and nothing is typed, calls run at full speed and only the graph shows what changed", "quick");
            agentRow("Let agents edit the document", "Off: agents can only read, search, query and validate", "allowEdits");
            agentRow("Agents propose, I approve", "An agent's edit waits for your Accept or Reject on a card on the graph (no answer in 2 minutes: rejected). Reading, searching and the canvas tools are not held", "propose");
        }
        heading("General");
        row("Show this page when the editor opens", "The welcome page; 🏠 next to the title brings it back at any time", wantsStart(), on => { try { localStorage.setItem(START_KEY, on ? "1" : "0"); } catch (_) { /* ignore */ } }, false, wantsStart);
        if (window.themeManager) row("Dark theme", "", window.themeManager.get() === "dark", on => { window.themeManager.set(on ? "dark" : "light"); window.themeManager.updateToggleButton(); }, false, () => window.themeManager.get() === "dark");

        // The box at the top: only the switches whose name, explanation or heading has every word typed.
        const none = el("p", "welcome-empty settings-none", "No setting matches.");
        none.hidden = true;
        filter.addEventListener("input", () => {
            const words = filter.value.toLowerCase().split(/\s+/).filter(Boolean);
            const shown = new Set();
            rows.forEach(r => {
                const ok = words.every(w => r.words.includes(w));
                r.label.hidden = !ok;
                if (ok) shown.add(r.group);
            });
            rows.forEach(r => { r.group.box.hidden = !shown.has(r.group); });
            none.hidden = shown.size > 0;
            list.scrollTop = 0;
        });
        list.appendChild(none);
        sec.appendChild(list);
        return sec;
    }

    /** The settings on their own (⚙ in the graph's buttons, and in the right-click menu). */
    let settingsOverlay = null;
    function closeSettings() {
        if (settingsOverlay) { settingsOverlay.remove(); settingsOverlay = null; document.removeEventListener("keydown", onSettingsKey, true); }
    }
    function onSettingsKey(e) {
        if (e.key !== "Escape" || !settingsOverlay) return;
        e.stopPropagation();
        // In the filter box Esc empties it first; the dialog closes on the next one.
        const filter = settingsOverlay.querySelector(".settings-filter");
        if (filter && filter.value && e.target === filter) { e.preventDefault(); filter.value = ""; filter.dispatchEvent(new Event("input")); return; }
        closeSettings();
    }
    function openSettings() {
        closeSettings();
        settingsOverlay = el("div", "modal-overlay settings-overlay");
        settingsOverlay.id = "settings-overlay";
        const box = el("div", "modal settings-modal");
        box.setAttribute("role", "dialog");
        box.setAttribute("aria-label", "Settings");
        box.appendChild(settingsSection());
        box.appendChild(el("p", "welcome-note", "Kept in this browser."));
        const actions = el("div", "wb-actions");
        actions.appendChild(button("Done", "wb-btn primary", closeSettings));
        box.appendChild(actions);
        settingsOverlay.appendChild(box);
        settingsOverlay.addEventListener("click", e => { if (e.target === settingsOverlay) closeSettings(); });
        document.addEventListener("keydown", onSettingsKey, true);
        document.body.appendChild(settingsOverlay);
        // With a keyboard at hand, typing finds a setting at once (on a touch screen this would only raise the keyboard).
        if (window.matchMedia && window.matchMedia("(hover: hover) and (pointer: fine)").matches) { const f = box.querySelector(".settings-filter"); if (f) f.focus({ preventScroll: true }); }
    }
    const controls = document.getElementById("controls");
    if (controls) {
        const gear = button("⚙️", "control-btn", openSettings, "Settings: the graph, the canvas, the editor, agents, theme…");
        gear.id = "settings-btn";
        controls.insertBefore(gear, document.getElementById("info-btn"));
    }

    function render() {
        if (!overlay) return;
        const box = overlay.firstChild;
        const scroll = box.scrollTop;
        box.innerHTML = "";
        const head = el("div", "welcome-head");
        const titles = el("div");
        titles.appendChild(el("h2", "", "JSON-LD Explorer"));
        titles.appendChild(el("p", "modal-subtitle", "Draw, edit and check linked-data graphs and ontologies in the browser. Pick a graph to start, or go straight to the editor."));
        head.appendChild(titles);
        const headActions = el("div", "welcome-head-actions");
        if (app.tour) {
            // Someone who has not taken the tour yet gets it as the main button.
            let taken = true;
            try { taken = Boolean(localStorage.getItem("jsonld-editor:tour")); } catch (_) { /* storage blocked */ }
            const tourBtn = button(taken ? "Take the tour" : "🗺️ New here? Take the tour", taken ? "wb-btn" : "wb-btn primary", () => { close(); app.tour.start(); }, "A short walk through the screen, one thing at a time");
            tourBtn.id = "welcome-tour-btn";
            headActions.appendChild(tourBtn);
            headActions.appendChild(button("Go to the editor →", taken ? "wb-btn primary" : "wb-btn", close));
        } else headActions.appendChild(button("Go to the editor →", "wb-btn primary", close));
        headActions.lastChild.id = "welcome-go-btn";
        head.appendChild(headActions);
        box.appendChild(head);
        const cols = el("div", "welcome-cols");
        const left = el("div", "welcome-col");
        left.append(examplesSection(), librarySection(), togetherSection());
        const right = el("div", "welcome-col");
        right.appendChild(toolsSection());
        const more = el("div", "welcome-actions");
        const gear = button("⚙️ Settings…", "wb-btn", openSettings, "Theme, grid, sounds, tooltips, links, the agent switches…");
        gear.id = "welcome-settings-btn";
        more.appendChild(gear);
        right.appendChild(more);
        cols.append(left, right);
        box.appendChild(cols);
        box.appendChild(el("p", "welcome-foot", "🏠 next to the title brings this page back. Settings are kept in this browser."));
        box.scrollTop = scroll;
    }

    function open() {
        if (overlay) { render(); return; }
        overlay = el("div", "modal-overlay welcome-overlay");
        overlay.id = "welcome-overlay";
        const box = el("div", "modal welcome");
        box.setAttribute("role", "dialog");
        box.setAttribute("aria-label", "Welcome");
        overlay.appendChild(box);
        overlay.addEventListener("click", e => { if (e.target === overlay) close(); });
        document.addEventListener("keydown", onKey, true);
        document.body.appendChild(overlay);
        render();
        setTimeout(() => { const b = box.querySelector(".welcome-head .primary"); if (b) b.focus(); }, 30);
    }

    function wantsStart() {
        try { return localStorage.getItem(START_KEY) !== "0"; } catch (_) { return true; }
    }

    // 🏠 next to the title brings the page back.
    const home = button("🏠", "welcome-home-btn", open, "Welcome page: examples, your graphs, edit together, all the tools");
    home.id = "welcome-home-btn";
    const titleBox = document.querySelector("#sidebar-header h1");
    if (titleBox) titleBox.appendChild(home);

    // ── The banner: the numbers of the open document, as one continuous line ──

    const RDF_TYPE_HINT = /(#|\/)(Class|ObjectProperty|DatatypeProperty|AnnotationProperty|Property|NamedIndividual|Ontology)$/;

    function namedGraphs(doc) {
        let n = 0;
        const walk = (v, top) => {
            if (Array.isArray(v)) { v.forEach(x => walk(x, false)); return; }
            if (!v || typeof v !== "object") return;
            // A named graph: an object that has both a name (@id) and a @graph.
            if (v["@graph"] !== undefined) { if (v["@id"]) n += 1; walk(v["@graph"], false); }
        };
        walk(doc, true);
        return n;
    }

    /** What the banner says about the document (also used by tests and agents). */
    function stats() {
        const model = state.model;
        if (!model) return null;
        let triples = 0;
        let links = 0;
        let literals = 0;
        let described = 0;
        let referenced = 0;
        const preds = new Set();
        const byType = new Map();
        model.nodes.forEach(node => {
            if (node.definitions === 0 && node.props.size === 0 && node.types.length === 0) { referenced += 1; return; }
            described += 1;
            triples += node.types.length;
            node.types.forEach(t => byType.set(t, (byType.get(t) || 0) + 1));
            if (!node.types.length) byType.set("", (byType.get("") || 0) + 1);
            node.props.forEach((values, pred) => {
                preds.add(pred);
                values.forEach(v => {
                    if (v.kind === "list") { triples += Math.max(1, v.items.length); links += 1; } else if (v.kind === "iri") { triples += 1; links += 1; } else { triples += 1; literals += 1; }
                });
            });
        });
        const label = iri => (iri ? JsonLd.compactIri(model.context, iri, { vocab: true }) : "untyped");
        const types = [...byType.entries()].sort((a, b) => b[1] - a[1]).map(([iri, n]) => ({ iri, label: label(iri), count: n }));
        const problems = state.problems || [];
        return {
            name: state.fileName,
            triples,
            graphs: namedGraphs(state.doc),
            nodes: described,
            references: referenced,
            properties: preds.size,
            links,
            literals,
            types,
            terms: types.filter(t => RDF_TYPE_HINT.test(t.iri)).reduce((s, t) => s + t.count, 0),
            errors: problems.filter(p => p.severity === "error").length,
            warnings: problems.filter(p => p.severity === "warning").length,
        };
    }

    const plural = (n, one, many) => `${n.toLocaleString()} ${n === 1 ? one : many || `${one}s`}`;

    function statParts(s) {
        const parts = [
            [s.name, "name"],
            [plural(s.triples, "triple"), "num"],
            [s.graphs ? `default graph + ${plural(s.graphs, "named graph")}` : "1 graph (no named graphs)", ""],
            [`${plural(s.nodes, "node")} described${s.references ? `, ${plural(s.references, "more")} only referenced` : ""}`, ""],
            [`${plural(s.properties, "property", "properties")}: ${plural(s.links, "link")}, ${plural(s.literals, "value")}`, ""],
        ];
        if (s.types.length) parts.push([`by type: ${s.types.slice(0, 10).map(t => `${t.label} ${t.count.toLocaleString()}`).join(" · ")}${s.types.length > 10 ? ` · +${s.types.length - 10} more types` : ""}`, "types"]);
        parts.push([s.errors || s.warnings ? `${plural(s.errors, "error")}, ${plural(s.warnings, "warning")}` : "no problems found", s.errors ? "bad" : ""]);
        const collab = app.getCollab && app.getCollab();
        if (collab && collab.ctrl && collab.ctrl.doc()) {
            const here = new Set(collab.ctrl.others().map(o => o.user.id)).size;
            parts.push([`shared room “${collab.ctrl.doc().title}”: ${plural(here, "person", "people")} here`, ""]);
        }
        return parts;
    }

    let lastLine = "";
    function updateBanner() {
        const s = stats();
        const banner = document.getElementById("marquee-banner");
        if (!s || !banner) return;
        const parts = statParts(s);
        const line = parts.map(p => p[0]).join("|");
        if (line === lastLine) return;
        lastLine = line;
        banner.querySelectorAll(".marquee-track").forEach(track => {
            const dark = track.classList.contains("marquee-dark");
            const sep = () => el("span", "marquee-sep", dark ? "::" : "◆");
            track.innerHTML = "";
            track.classList.add("marquee-stats");
            // The same message end to end, enough times to fill the banner twice over:
            // moving by half the track starts it again unseen, so the line never runs out.
            const makeRun = copy => {
                const run = el("span", "marquee-run");
                if (copy) run.setAttribute("aria-hidden", "true");
                run.appendChild(el("strong", "", dark ? ">_ JSON-LD Explorer" : "JSON-LD Explorer"));
                run.appendChild(sep());
                parts.forEach(([text, cls]) => {
                    run.appendChild(el("span", cls ? `marquee-stat ${cls}` : "marquee-stat", dark && cls === "name" ? `[${text}]` : text));
                    run.appendChild(sep());
                });
                run.appendChild(document.createTextNode("Built by "));
                const a = el("a", "marquee-link", "@caviri");
                a.href = "https://github.com/caviri";
                a.target = "_blank";
                a.rel = "noopener noreferrer";
                run.appendChild(a);
                run.appendChild(sep());
                return run;
            };
            const first = makeRun(0);
            track.appendChild(first);
            const width = first.offsetWidth;   // 0 while this theme's track is hidden
            const perHalf = width ? Math.max(1, Math.ceil(banner.clientWidth / width)) : Math.max(1, Math.ceil(260 / Math.max(40, line.length)));
            for (let copy = 1; copy < perHalf * 2; copy++) track.appendChild(makeRun(copy));
            // The same reading speed whatever the length.
            track.style.animationDuration = `${Math.max(20, Math.round((line.length * perHalf) / 6))}s`;
        });
    }

    return { openSettings, closeSettings, open, close, isOpen: () => Boolean(overlay), wantsStart, remember, library: readIndex, forget, stats, updateBanner, tools: () => toolList().map(t => ({ title: t[1], what: t[2] })) };
}
