/* ==============================================
   JSON-LD Graph Visualization — Canvas: saved views
   ==============================================

   A part of the canvas tools (js/canvas.js builds `core` and calls this).

   Named ways of arranging the nodes, kept in this browser for each document,
   and their list at the end of the layout menu (#saved-views).
*/

function createCanvasViews(core) {
    const { app, graph, sigma, ui, state, notify, settings, saveSettings, view, visible, round } = core;

    // ── Saved views: named ways of arranging the nodes (places, graph view, link style, zoom),
    //    kept in this browser for each document. ──

    const VIEWS_KEY = "jsonld-editor:saved-views";
    function allViews() { try { return JSON.parse(localStorage.getItem(VIEWS_KEY) || "{}") || {}; } catch (_) { return {}; } }
    function savedViews() { const list = allViews()[state.fileName || "document"]; return Array.isArray(list) ? list : []; }
    function storeViews(list) {
        const all = allViews();
        if (list.length) all[state.fileName || "document"] = list; else delete all[state.fileName || "document"];
        try { localStorage.setItem(VIEWS_KEY, JSON.stringify(all)); return true; } catch (_) { notify("This browser's storage is full: the view was not saved.", "error"); return false; }
    }

    function saveView(name) {
        const title = String(name || "").trim().slice(0, 40);
        if (!title || !visible()) return null;
        const pos = {};
        graph.forEachNode((id, a) => { if (Number.isFinite(a.x) && Number.isFinite(a.y)) pos[id] = [round(a.x), round(a.y)]; });
        const entry = { name: title, view: view(), layout: app.getLayout(), square: settings.square, curved: settings.curved, camera: sigma.getCamera().getState(), pos, savedAt: new Date().toISOString() };
        const list = savedViews().filter(v => v.name.toLowerCase() !== title.toLowerCase());
        list.unshift(entry);
        if (!storeViews(list.slice(0, 30))) return null;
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
            graph.forEachNode(id => { const p = entry.pos[id]; if (!p) return; graph.setNodeAttribute(id, "x", p[0]); graph.setNodeAttribute(id, "y", p[1]); placed += 1; });
            if (entry.camera) sigma.getCamera().animate(entry.camera, { duration: 350 });
            core.sharing.layoutIsMine();
            core.sharing.publish();
            sigma.refresh();
            const missing = graph.order - placed;
            notify(`View “${entry.name}”${missing > 0 ? `: ${missing} node${missing === 1 ? " is" : "s are"} newer than the view and kept their place` : ""}.`, "info");
        }, 80);
        return true;
    }

    function deleteView(name) {
        const list = savedViews();
        const keep = list.filter(v => v.name !== name);
        if (keep.length === list.length) return false;
        storeViews(keep);
        renderViews();
        return true;
    }

    let viewsBox = null;
    function renderViews() {
        if (!viewsBox) return;
        viewsBox.innerHTML = "";
        const title = document.createElement("div");
        title.className = "layout-menu-title";
        title.textContent = "Saved views";
        viewsBox.appendChild(title);
        savedViews().forEach(v => {
            const row = document.createElement("div");
            row.className = "saved-view";
            const go = document.createElement("button");
            go.type = "button";
            go.className = "saved-view-name";
            go.textContent = v.name;
            go.title = `Arrange the graph as it was when “${v.name}” was saved`;
            go.addEventListener("click", e => { e.stopPropagation(); applyView(v.name); });
            const del = document.createElement("button");
            del.type = "button";
            del.className = "saved-view-del";
            del.textContent = "✕";
            del.title = "Forget this view";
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
        form.addEventListener("submit", e => { e.preventDefault(); if (saveView(input.value)) notify(`Saved the view “${input.value.trim()}”.`, "success"); });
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

    return { saveView, applyView, deleteView, savedViews, renderViews };
}
