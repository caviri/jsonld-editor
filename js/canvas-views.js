/* ==============================================
   JSON-LD Graph Visualization — Canvas: saved views and the workspace
   ==============================================

   A part of the canvas tools (js/canvas.js builds `core` and calls this).

   What a person made on the canvas that is not the document, and where it is kept:

     saved views    named ways of arranging the nodes, listed at the end of the
                    layout menu (#saved-views). In a room they live in the room
                    (Yjs map "canvas-views": the same list for everyone, live);
                    alone, in this browser for each document name
                    (localStorage "jsonld-editor:saved-views").
     kept canvas    alone, the drawings, notes, regions and pictures and the
                    places of the nodes are kept in this browser for each
                    document name (localStorage "jsonld-editor:workspace:<name>")
                    and come back when that document is opened again. In a room
                    the room keeps them ("canvas-ink", "canvas-pos").
     workspace      one JSON file with all of it for the open document (format
                    "jsonld-editor-workspace", version 1): Export ▾ → Workspace,
                    Open ▾ → Workspace file…. Opening one merges it in.

   Nothing read from a file, from localStorage or from the room is used as it
   comes: cleanItem / cleanView copy the fields they know, with their types,
   lengths and counts checked, and drop the rest. Text from there reaches the
   page only through canvas fillText or textContent.
*/

function createCanvasViews(core) {
    const { app, graph, sigma, ui, state, notify, settings, saveSettings, view, visible, round, MAX_STROKES } = core;

    const FORMAT = "jsonld-editor-workspace";
    const VERSION = 1;
    const MAX_VIEWS = 30;                  // saved views of one document
    const MAX_PLACES = 20000;              // node places in one view
    const MAX_ID = 2000;                   // characters of a node id
    const MAX_FILE = 40000000;             // characters of a workspace file
    const ROOM_VIEW = 1000000;             // characters of one saved view in a room
    const ROOM_MEDIA = 900000;             // characters of a picture in a room (as in js/canvas-media.js)
    const KEEP_ITEM = 200000;              // a larger item is not kept in this browser
    const KEEP_DOC = 4000000;              // characters kept for one document
    const KEEP_DOCS = 20;                  // documents whose canvas is kept; the oldest go first
    // The switches that change how the graph looks (not the sounds and the like, which belong to the person).
    const LOOK = ["grid", "tags", "square", "curved", "areas", "detail", "minimap", "annotations"];

    const VIEWS_KEY = "jsonld-editor:saved-views";
    const STORE = "jsonld-editor:workspace:";
    const STORE_INDEX = "jsonld-editor:workspace-index";

    const docName = () => state.fileName || "document";
    const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
    const plain = o => Boolean(o) && typeof o === "object" && !Array.isArray(o);
    const num = n => typeof n === "number" && Number.isFinite(n) && Math.abs(n) < 1e9;
    const many = (n, one, more) => `${n} ${n === 1 ? one : more || `${one}s`}`;

    // ── Checking what comes from outside ──

    const ITEM_ID = /^[\w-]{1,40}$/;
    const VIEW_ID = /^[a-z][a-z0-9-]{0,19}$/;
    const COLOUR = /^(#[0-9a-f]{3,8}|[a-z]{3,20})$/i;

    /** One thing on the canvas, copied field by field; null when it is not one. */
    function cleanItem(raw) {
        if (!plain(raw) || typeof raw.id !== "string" || !ITEM_ID.test(raw.id) || typeof raw.v !== "string" || !VIEW_ID.test(raw.v)) return null;
        const out = { id: raw.id, v: raw.v };
        if (typeof raw.c === "string" && COLOUR.test(raw.c)) out.c = raw.c;
        if (typeof raw.by === "string" && raw.by.trim()) out.by = raw.by.trim().slice(0, 60);
        if (raw.t === "text") {
            if (!num(raw.x) || !num(raw.y) || typeof raw.text !== "string" || !raw.text.trim()) return null;
            return Object.assign(out, { t: "text", x: raw.x, y: raw.y, text: raw.text.slice(0, 400), s: num(raw.s) ? Math.max(8, Math.min(72, raw.s)) : 15 });
        }
        if (raw.t === "region") {
            if (!Array.isArray(raw.ids)) return null;
            const ids = raw.ids.filter(id => typeof id === "string" && id && id.length <= MAX_ID).slice(0, 400);
            if (!ids.length) return null;
            return Object.assign(out, { t: "region", ids, label: (typeof raw.label === "string" && raw.label.trim().slice(0, 60)) || "Region" });
        }
        if (raw.t === "media") {
            // The same check as when a picture is added (MEDIA_OK in js/canvas-media.js): https or an image / video data: address.
            if (!num(raw.x) || !num(raw.y) || typeof raw.src !== "string" || raw.src.length > 6000000 || !core.media.okSrc(raw.src)) return null;
            Object.assign(out, { t: "media", src: raw.src, x: raw.x, y: raw.y, w: num(raw.w) && raw.w > 0 ? raw.w : 1, cap: typeof raw.cap === "string" ? raw.cap.slice(0, 120) : "" });
            if (raw.kind === "video" || raw.kind === "image") out.kind = raw.kind;
            return out;
        }
        if (raw.t !== undefined) return null;
        if (!Array.isArray(raw.pts) || raw.pts.length < 2 || raw.pts.length > 2000 || raw.pts.length % 2 || !raw.pts.every(num)) return null;
        return Object.assign(out, { pts: raw.pts.slice(), w: num(raw.w) ? Math.max(1, Math.min(8, raw.w)) : 3 });
    }

    /** Node places { id: [x, y] }, checked; at most MAX_PLACES of them. */
    function cleanPlaces(raw) {
        const out = {};
        if (!plain(raw)) return out;
        let n = 0;
        for (const id of Object.keys(raw)) {
            if (n >= MAX_PLACES) break;
            const p = raw[id];
            if (id === "__proto__" || !id || id.length > MAX_ID || !Array.isArray(p) || p.length !== 2 || !num(p[0]) || !num(p[1])) continue;
            out[id] = [p[0], p[1]];
            n += 1;
        }
        return out;
    }

    /** Places for each graph view { instances: { id: [x, y] }, schema: … }; views without places are left out. */
    function cleanAllPlaces(raw) {
        const out = {};
        if (!plain(raw)) return out;
        Object.keys(raw).slice(0, 8).forEach(v => {
            if (!VIEW_ID.test(v)) return;
            const p = cleanPlaces(raw[v]);
            if (Object.keys(p).length) out[v] = p;
        });
        return out;
    }

    /** A saved view, copied field by field; null when it is not one. */
    function cleanView(raw) {
        if (!plain(raw) || typeof raw.name !== "string") return null;
        const name = raw.name.trim().slice(0, 40);
        if (!name) return null;
        const c = raw.camera;
        const out = {
            name,
            view: typeof raw.view === "string" && VIEW_ID.test(raw.view) ? raw.view : "",
            layout: typeof raw.layout === "string" && /^[\w-]{1,40}$/.test(raw.layout) ? raw.layout : "",
            square: raw.square === true,
            curved: raw.curved === true && raw.square !== true,
            camera: plain(c) && num(c.x) && num(c.y) && num(c.ratio) && c.ratio > 0 ? { x: c.x, y: c.y, ratio: Math.max(0.001, Math.min(1000, c.ratio)), angle: num(c.angle) ? c.angle : 0 } : null,
            pos: cleanPlaces(raw.pos),
            savedAt: typeof raw.savedAt === "string" ? raw.savedAt.slice(0, 40) : "",
        };
        if (typeof raw.by === "string" && raw.by.trim()) out.by = raw.by.trim().slice(0, 60);
        return out;
    }

    /** A list of views: checked, one for each name (whatever its capitals), MAX_VIEWS at most. */
    function cleanViews(list, clean = cleanView) {
        const out = [];
        const names = new Set();
        if (!Array.isArray(list)) return out;
        for (const raw of list) {
            if (out.length >= MAX_VIEWS) break;
            const v = clean(raw);
            if (!v || names.has(v.name.toLowerCase())) continue;
            names.add(v.name.toLowerCase());
            out.push(v);
        }
        return out;
    }

    // What the room holds is read again with every frame: each object is checked once.
    const checked = new WeakMap();
    function once(raw, clean) {
        if (!raw || typeof raw !== "object") return null;
        if (!checked.has(raw)) checked.set(raw, clean(raw));
        return checked.get(raw);
    }

    /** The room's items as they may be used: checked, the last one of each id, MAX_STROKES at most. */
    function roomItems(list) {
        const out = [];
        const at = new Map();
        for (const raw of list) {
            const s = once(raw, cleanItem);
            if (!s) continue;
            if (at.has(s.id)) { out[at.get(s.id)] = s; continue; }
            if (out.length >= MAX_STROKES) break;
            at.set(s.id, out.length);
            out.push(s);
        }
        return out;
    }

    // ── Saved views: named ways of arranging the nodes (places, graph view, link style, zoom).
    //    In a room: the room's. Alone: kept in this browser for each document. ──

    const inRoom = () => Boolean(core.shared && core.shared.views);
    function allViews() { try { const all = JSON.parse(localStorage.getItem(VIEWS_KEY) || "{}"); return plain(all) ? all : {}; } catch (_) { return {}; } }
    function savedViews() {
        // The newest first, as in the list kept in this browser.
        if (inRoom()) return cleanViews(core.shared.views().slice().sort((a, b) => String((b && b.savedAt) || "").localeCompare(String((a && a.savedAt) || ""))), raw => once(raw, cleanView));
        const all = allViews();
        return cleanViews(own(all, docName()) ? all[docName()] : []);
    }
    function storeViews(list) {
        const all = allViews();
        if (list.length) all[docName()] = list; else delete all[docName()];
        try { localStorage.setItem(VIEWS_KEY, JSON.stringify(all)); return true; } catch (_) { notify("This browser's storage is full: the view was not saved.", "error"); return false; }
    }

    function saveView(name) {
        const title = String(name || "").trim().slice(0, 40);
        if (!title || !visible()) return null;
        const pos = {};
        graph.forEachNode((id, a) => { if (Number.isFinite(a.x) && Number.isFinite(a.y)) pos[id] = [round(a.x), round(a.y)]; });
        const entry = { name: title, view: view(), layout: app.getLayout(), square: settings.square, curved: settings.curved, camera: sigma.getCamera().getState(), pos, savedAt: new Date().toISOString() };
        const others = savedViews().filter(v => v.name.toLowerCase() !== title.toLowerCase());
        if (inRoom()) {
            if (others.length >= MAX_VIEWS) { notify(`This room already has ${MAX_VIEWS} saved views: forget one first.`, "warning"); return null; }
            if (JSON.stringify(entry).length > ROOM_VIEW) { notify("This graph has too many nodes for a view saved in a room.", "warning"); return null; }
            core.shared.setView(entry);
        } else if (!storeViews([entry].concat(others).slice(0, MAX_VIEWS))) return null;
        renderViews();
        return entry;
    }

    function applyView(name) {
        const entry = savedViews().find(v => v.name.toLowerCase() === String(name || "").trim().toLowerCase());
        if (!entry) return false;
        if (entry.view && entry.view !== view() && app.setView) app.setView(entry.view);
        // After the page has drawn that graph view (its own layout runs first).
        setTimeout(() => {
            if (ui.stopLayout) ui.stopLayout();
            settings.square = Boolean(entry.square);
            settings.curved = Boolean(entry.curved) && !entry.square;
            saveSettings();
            core.links.applyEdgeLook();
            let placed = 0;
            // The places are one step to undo (js/canvas-undo.js); the link style and the zoom are not part of it.
            core.undo.positions(`saved view “${entry.name.slice(0, 24)}”`, () => {
                graph.forEachNode(id => { if (!own(entry.pos, id)) return; const p = entry.pos[id]; graph.setNodeAttribute(id, "x", p[0]); graph.setNodeAttribute(id, "y", p[1]); placed += 1; });
            });
            if (entry.camera) sigma.getCamera().animate(entry.camera, { duration: 350 });
            // Mine: in a room the others get these places, alone they are the ones kept.
            core.sharing.layoutIsMine();
            core.sharing.publish();
            sigma.refresh();
            const missing = graph.order - placed;
            notify(`View “${entry.name}”${missing > 0 ? `: ${missing} node${missing === 1 ? " is" : "s are"} newer than the view and kept their place` : ""}.`, "info");
        }, 80);
        return true;
    }

    /** Forget a view. The name is matched as saveView and applyView match it: whatever its capitals. */
    function deleteView(name) {
        const key = String(name || "").trim().toLowerCase();
        const list = savedViews();
        const keep = list.filter(v => v.name.toLowerCase() !== key);
        if (!key || keep.length === list.length) return false;
        if (inRoom()) core.shared.deleteView(key); else storeViews(keep);
        renderViews();
        return true;
    }

    let viewsBox = null;
    function renderViews() {
        if (!viewsBox) return;
        viewsBox.innerHTML = "";
        const title = document.createElement("div");
        title.className = "layout-menu-title";
        title.textContent = inRoom() ? "Saved views · this room" : "Saved views";
        if (inRoom()) title.title = "Everyone in the room has the same list";
        viewsBox.appendChild(title);
        savedViews().forEach(v => {
            const row = document.createElement("div");
            row.className = "saved-view";
            const go = document.createElement("button");
            go.type = "button";
            go.className = "saved-view-name";
            go.textContent = v.name;
            go.title = `Arrange the graph as it was when “${v.name}” was saved${v.by ? ` by ${v.by}` : ""}`;
            go.addEventListener("click", e => { e.stopPropagation(); applyView(v.name); });
            const del = document.createElement("button");
            del.type = "button";
            del.className = "saved-view-del";
            del.textContent = "✕";
            del.title = inRoom() ? "Forget this view (for everyone)" : "Forget this view";
            del.addEventListener("click", e => { e.stopPropagation(); deleteView(v.name); });
            row.append(go, del);
            viewsBox.appendChild(row);
        });
        const form = document.createElement("form");
        form.className = "saved-view-new";
        const input = document.createElement("input");
        input.type = "text";
        input.className = "wb-input";
        input.placeholder = "Name this arrangement…";
        input.maxLength = 40;
        const add = document.createElement("button");
        add.type = "submit";
        add.className = "wb-mini-btn";
        add.textContent = "Save";
        form.append(input, add);
        ["click", "mousedown", "keydown"].forEach(t => form.addEventListener(t, e => e.stopPropagation()));
        form.addEventListener("submit", e => { e.preventDefault(); if (saveView(input.value)) notify(`Saved the view “${input.value.trim()}”${inRoom() ? " for everyone in the room" : ""}.`, "success"); });
        viewsBox.appendChild(form);
    }

    // The list sits at the end of the layout menu, after the link switches (js/canvas-links.js).
    const layoutMenu = document.getElementById("layout-menu");
    if (layoutMenu) {
        viewsBox = document.createElement("div");
        viewsBox.id = "saved-views";
        layoutMenu.appendChild(viewsBox);
        renderViews();
        // Another document has its own views: show them when the menu opens.
        const layoutToggle = document.getElementById("layout-toggle");
        if (layoutToggle) layoutToggle.addEventListener("click", renderViews);
    }

    // ── Alone: the canvas of each document is kept in this browser ──
    //    { v: 1, items: […], pos: { instances: { id: [x, y] }, … }, savedAt } under STORE + the document's name.

    let loadedFor = null;                  // the document the list and the places in memory belong to
    let places = {};                       // graph view → { node id: [x, y] }
    let saveTimer = null;
    const toldBig = new Set();             // items the person was told are too large to keep
    let toldFull = false;

    function readIndex() { try { const i = JSON.parse(localStorage.getItem(STORE_INDEX) || "{}"); return plain(i) ? i : {}; } catch (_) { return {}; } }
    function writeIndex(index) { try { localStorage.setItem(STORE_INDEX, JSON.stringify(index)); } catch (_) { /* storage blocked or full */ } }

    function readKept(name) {
        let raw = null;
        try { raw = JSON.parse(localStorage.getItem(STORE + name) || "null"); } catch (_) { raw = null; }
        if (!plain(raw)) return { items: [], places: {} };
        const items = [];
        const ids = new Set();
        (Array.isArray(raw.items) ? raw.items : []).forEach(r => {
            const s = cleanItem(r);
            if (s && !ids.has(s.id) && items.length < MAX_STROKES) { ids.add(s.id); items.push(s); }
        });
        return { items, places: cleanAllPlaces(raw.pos) };
    }

    /** Write the canvas in memory under the document it belongs to. */
    function writeKept() {
        const name = loadedFor;
        if (name === null) return;
        const keep = [];
        let big = 0;
        core.local.get().forEach(s => {
            if (s.t === "media" && s.src.length > KEEP_ITEM) { if (!toldBig.has(s.id)) { toldBig.add(s.id); big += 1; } return; }
            keep.push(s);
        });
        if (big) notify(`${big === 1 ? "A picture on the canvas is" : `${big} pictures on the canvas are`} larger than 200 KB: ${big === 1 ? "it stays" : "they stay"} until this page closes, but ${big === 1 ? "is" : "are"} not kept in this browser. Export ▾ → Workspace (.json) saves ${big === 1 ? "it" : "them"} in a file.`, "warning");
        const index = readIndex();
        try {
            if (!keep.length && !Object.keys(places).length) {
                localStorage.removeItem(STORE + name);
                if (own(index, name)) { delete index[name]; writeIndex(index); }
                return;
            }
            const savedAt = new Date().toISOString();
            let text = JSON.stringify({ v: 1, items: keep, pos: places, savedAt });
            // Too much for one document: the places of the nodes go first (a layout brings them back).
            if (text.length > KEEP_DOC) text = JSON.stringify({ v: 1, items: keep, pos: {}, savedAt });
            if (text.length > KEEP_DOC) throw new Error("too large");
            // The canvases of the documents opened longest ago make room.
            const old = Object.keys(index).filter(n => n !== name).sort((a, b) => (Number(index[b]) || 0) - (Number(index[a]) || 0));
            while (old.length >= KEEP_DOCS) { const gone = old.pop(); localStorage.removeItem(STORE + gone); delete index[gone]; }
            for (;;) {
                try { localStorage.setItem(STORE + name, text); break; } catch (err) {
                    if (!old.length) throw err;
                    const gone = old.pop(); localStorage.removeItem(STORE + gone); delete index[gone];
                }
            }
            index[name] = Date.now();
            writeIndex(index);
            toldFull = false;
        } catch (_) {
            if (!toldFull) notify("The drawings and notes of this document could not be kept in this browser (its storage is full or blocked): they stay until this page closes. Export ▾ → Workspace (.json) saves them in a file.", "warning");
            toldFull = true;
        }
    }

    /** Write now what was waiting to be written. */
    function flush() {
        if (!saveTimer) return;
        clearTimeout(saveTimer);
        saveTimer = null;
        writeKept();
    }

    /** The local list or the places changed: write them soon. */
    function touch() {
        if (core.shared || loadedFor === null) return;
        clearTimeout(saveTimer);
        saveTimer = setTimeout(() => { saveTimer = null; writeKept(); }, 500);
    }

    /** Alone: make the list and the places in memory those of the open document. Cheap: called whenever they are read. */
    function syncDoc() {
        // Not in a room (the room keeps them), and not before every part exists (pictures are checked by core.media).
        if (core.shared || !core.sharing) return;
        const name = docName();
        if (name === loadedFor) return;
        flush();                           // what was waiting belongs to the document before
        loadedFor = name;
        const kept = readKept(name);
        core.local.set(kept.items);
        places = kept.places;
    }

    /** Where this node was (alone, kept for this document and graph view): [x, y] or null. */
    function place(v, id) {
        syncDoc();
        return own(places, v) && own(places[v], id) ? places[v][id] : null;
    }

    function hasPlaces(v) {
        syncDoc();
        return own(places, v);
    }

    /** Alone: remember where these nodes are now (all of them without ids: nodes that are gone are forgotten). */
    function keepPlaces(ids) {
        if (core.shared || !visible()) return;
        syncDoc();
        const v = view();
        // Some nodes moved: the others keep the place they had. Nothing kept yet for this view: all of them.
        const some = ids && own(places, v) ? ids : null;
        const map = some ? places[v] : {};
        let n = Object.keys(map).length;
        (some || graph.nodes()).forEach(id => {
            if (!graph.hasNode(id) || id === "__proto__" || id.length > MAX_ID) return;
            const a = graph.getNodeAttributes(id);
            if (!Number.isFinite(a.x) || !Number.isFinite(a.y)) return;
            if (!own(map, id)) { if (n >= MAX_PLACES) return; n += 1; }
            map[id] = [round(a.x), round(a.y)];
        });
        if (n) places[v] = map; else delete places[v];
        touch();
    }

    window.addEventListener("pagehide", flush);
    document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") flush(); });

    // ── The workspace file: the views, the canvas, the places and the look of the open document ──

    const isWorkspace = data => plain(data) && data.format === FORMAT;

    function workspaceData() {
        syncDoc();
        const positions = {};
        // The graph views that are not on screen: alone their places are kept; in a room the room has them.
        if (!core.shared) Object.keys(places).forEach(v => { positions[v] = Object.assign({}, places[v]); });
        if (!app.isPreview()) {
            const now = {};
            let n = 0;
            graph.forEachNode((id, a) => { if (n < MAX_PLACES && id !== "__proto__" && Number.isFinite(a.x) && Number.isFinite(a.y)) { now[id] = [round(a.x), round(a.y)]; n += 1; } });
            if (n) positions[view()] = now;
        }
        const look = {};
        LOOK.forEach(k => { look[k] = Boolean(settings[k]); });
        return { format: FORMAT, version: VERSION, document: docName(), exportedAt: new Date().toISOString(), view: view(), layout: app.getLayout(), settings: look, views: savedViews(), items: core.strokes().map(s => Object.assign({}, s)), positions };
    }

    /** Download the workspace of the open document as one JSON file. */
    function exportWorkspace() {
        const data = workspaceData();
        const file = `${docName().replace(/\.(jsonld|json|ttl|nt|nq|trig|rete)$/i, "")}.workspace.json`;
        app.download(JSON.stringify(data), file, "application/json");
        const n = Object.keys(data.positions).reduce((sum, v) => sum + Object.keys(data.positions[v]).length, 0);
        notify(`Exported ${file}: ${many(data.views.length, "saved view")}, ${many(data.items.length, "canvas item")} (drawings, notes, regions, pictures) and ${many(n, "node place")}. Open ▾ → Workspace file… brings them back, here or in another browser.`, "success");
        return data;
    }

    /**
     * Merge a workspace (the text of a file, or the object read from it) into what is here:
     * a view with a name that exists replaces it, items are added unless their id is here
     * already, the nodes go to their places, the look is taken over. In a room all of it
     * is written into the room. Says what was done in a notice and returns the same as
     * { ok, views, replaced, items, already, places, settings, invalid, full } or { ok: false, error }.
     */
    function importWorkspace(input, fileName) {
        const refuse = why => { const error = `${fileName ? `${String(fileName).slice(0, 80)} was not imported` : "The workspace was not imported"}: ${why}`; notify(error, "error"); return { ok: false, error }; };
        let data = input;
        if (typeof input === "string") {
            if (input.length > MAX_FILE) return refuse("the file is too large (40 MB at most).");
            try { data = JSON.parse(input); } catch (_) { return refuse("it is not valid JSON."); }
        }
        if (!isWorkspace(data)) return refuse(`it is not a workspace file (its "format" should be "${FORMAT}").`);
        if (!Number.isInteger(data.version) || data.version < 1) return refuse('it has no "version" number.');
        if (data.version > VERSION) return refuse(`it was written by a newer editor (workspace version ${data.version}; this one reads version ${VERSION}).`);
        const wrong = [["views", Array.isArray], ["items", Array.isArray], ["positions", plain], ["settings", plain]].filter(([k, is]) => data[k] !== undefined && data[k] !== null && !is(data[k])).map(([k]) => k);
        if (wrong.length) return refuse(`${wrong.map(k => `"${k}"`).join(", ")} ${wrong.length === 1 ? "is" : "are"} not what a workspace file holds (views and items are lists, positions and settings are objects).`);
        if (app.isDiagram() || app.isPreview()) return refuse("show the network graph of the document first (leave the box diagram or the CONSTRUCT result).");
        syncDoc();
        const room = Boolean(core.shared);
        const res = { ok: true, views: 0, replaced: 0, items: 0, already: 0, places: 0, settings: 0, invalid: 0, full: 0 };

        // Saved views: the same name replaces, the others are added while there is room.
        const rawViews = data.views || [];
        const fileViews = [];
        const inFile = new Set();
        rawViews.slice(0, 1000).forEach(raw => {
            const v = cleanView(raw);
            if (!v || inFile.has(v.name.toLowerCase())) { res.invalid += 1; return; }
            inFile.add(v.name.toLowerCase());
            fileViews.push(v);
        });
        res.full += Math.max(0, rawViews.length - 1000);
        if (fileViews.length && (!room || inRoom())) {
            const have = savedViews();
            const names = new Set(have.map(v => v.name.toLowerCase()));
            const take = [];
            fileViews.forEach(v => {
                const k = v.name.toLowerCase();
                if (names.has(k)) res.replaced += 1;
                else if (names.size >= MAX_VIEWS || (room && JSON.stringify(v).length > ROOM_VIEW)) { res.full += 1; return; }
                else { names.add(k); res.views += 1; }
                take.push(v);
            });
            if (room) take.forEach(v => core.shared.setView(v));
            else if (take.length) {
                const taken = new Set(take.map(v => v.name.toLowerCase()));
                if (!storeViews(take.concat(have.filter(v => !taken.has(v.name.toLowerCase()))))) { res.views = 0; res.replaced = 0; }
            }
        }

        // Canvas items: added, unless one with the same id is here.
        const rawItems = data.items || [];
        const ids = new Set(core.strokes().map(s => s.id));
        const add = [];
        rawItems.forEach(raw => {
            const s = cleanItem(raw);
            if (!s) { res.invalid += 1; return; }
            if (ids.has(s.id)) { res.already += 1; return; }
            if (ids.size >= MAX_STROKES || (room && s.t === "media" && s.src.length > ROOM_MEDIA)) { res.full += 1; return; }
            ids.add(s.id);
            add.push(s);
        });
        // The items and the places that come from the file are one step to undo (js/canvas-undo.js).
        core.undo.begin("import a workspace");
        if (add.length) {
            if (room && core.shared.addStrokes) { core.shared.addStrokes(add); core.undo.added(add); } else add.forEach(s => core.addItem(s));
            res.items = add.length;
        }

        // The places of the nodes: the graph view on screen moves now, the other one is kept for when it is shown.
        const filePlaces = cleanAllPlaces(data.positions);
        const moved = [];
        core.undo.positions(null, () => Object.keys(filePlaces).forEach(v => {
            const p = filePlaces[v];
            if (v === view()) {
                graph.forEachNode(id => { if (!own(p, id)) return; graph.setNodeAttribute(id, "x", p[id][0]); graph.setNodeAttribute(id, "y", p[id][1]); moved.push(id); });
            } else if (room) {
                core.shared.setPos(v, new Map(Object.keys(p).map(id => [id, p[id]])));
            } else {
                places[v] = Object.assign(own(places, v) ? places[v] : {}, p);
                touch();
            }
        }));
        core.undo.end();
        if (moved.length) {
            if (ui.stopLayout) ui.stopLayout();
            core.sharing.layoutIsMine();
            core.sharing.publish(moved);
            res.places = moved.length;
        }

        // The look: only the switches that are known, as true or false.
        const look = data.settings || {};
        LOOK.forEach(k => {
            if (typeof look[k] !== "boolean" || !own(look, k)) return;
            const on = k === "curved" ? look[k] && look.square !== true : look[k];
            if (settings[k] !== on) { settings[k] = on; res.settings += 1; }
        });
        if (res.settings) { saveSettings(); core.links.applyEdgeLook(); core.updateGrid(); }

        renderViews();
        sigma.refresh();
        core.redraw();

        const parts = [];
        if (res.views || res.replaced) parts.push([res.views ? `${many(res.views, "saved view")} added` : "", res.replaced ? `${many(res.replaced, "saved view")} replaced` : ""].filter(Boolean).join(", "));
        if (res.items || res.already) parts.push(`${many(res.items, "canvas item")} added${res.already ? ` (${res.already} ${res.already === 1 ? "was" : "were"} already here)` : ""}`);
        if (res.places) parts.push(`${many(res.places, "node")} put in ${res.places === 1 ? "its place" : "their places"}`);
        if (res.settings) parts.push(`${many(res.settings, "display setting")} changed`);
        const left = [];
        if (res.invalid) left.push(`${many(res.invalid, "entry", "entries")} that ${res.invalid === 1 ? "is" : "are"} not valid`);
        if (res.full) left.push(`${many(res.full, "entry", "entries")} for which there is no room (${room ? "a room" : "the canvas"} holds ${MAX_STROKES} items and ${MAX_VIEWS} views${room ? ", pictures up to about 650 KB" : ""})`);
        const from = typeof data.document === "string" && data.document && data.document !== docName() ? ` (made for ${data.document.slice(0, 60)})` : "";
        res.message = `${parts.length ? `Workspace imported${room ? " into the room" : ""}${from}: ${parts.join("; ")}.` : `Nothing new in the workspace${from}.`}${left.length ? ` Left out: ${left.join("; ")}.` : ""}`;
        notify(res.message, left.length ? "warning" : parts.length ? "success" : "info");
        return res;
    }

    return { saveView, applyView, deleteView, savedViews, renderViews, roomItems, syncDoc, touch, flush, place, hasPlaces, keepPlaces, isWorkspace, workspaceData, exportWorkspace, importWorkspace };
}
