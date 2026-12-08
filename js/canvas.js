/* ==============================================
   JSON-LD Graph Visualization — Canvas tools
   ==============================================

   What the mouse does on the network graph, beyond selecting:

     tools        select & pan (default) · move nodes · draw · erase drawings.
                  Changed with the ✏️ / ✋ buttons or the right-click menu.
     drawing      freehand strokes over the graph, kept in graph coordinates:
                  they move and zoom with the nodes.
     menu         right-click: add a class / instance / property where the
                  mouse is, the actions of the node under it, the tools, the
                  pen colour, clear the drawings, cast my view.
     pulse        a ring that grows and comes back around a node when someone
                  selects it.

   In a shared session (collab/client.js gives a `shared` adapter) the node
   positions, the drawings, everyone's mouse and "cast my view" are shared:
   positions have to be, or a stroke or a mouse would point at different
   things on each screen. So are the saved views and what the agent of one
   person does. Alone, the drawings, notes, regions and pictures and the node
   places are kept in this browser for each document (js/canvas-views.js),
   and a workspace file carries all of it to another browser.

   Names and labels of other people are only inserted with textContent.

   This file is the centre of the canvas tools: the layers, the settings, the
   grid, the mouse tools, dragging texts and pictures, the middle-button pan,
   the right-click menu, the rings (pulses, SHACL), and the object the rest of
   the page calls. The rest lives in parts, each a factory that is given the
   same `core` object (built below) and returns what the others may call:

     js/canvas-links.js     core.links     the layer under the nodes: class areas and bands,
                                           square / curved links, fewer labels when small, link tags
     js/canvas-minimap.js   core.minimap   the whole graph in a corner
     js/canvas-pen.js       core.pen       pen, eraser, lasso, text; shapes drawn by a script
     js/canvas-views.js     core.views     saved views, the canvas kept for each document, the workspace file
     js/canvas-media.js     core.media     pictures and video
     js/canvas-regions.js   core.regions   named regions, arranging nodes inside a shape
     js/canvas-agent.js     core.agent     the agent's cursor, marks and chip
     js/canvas-sharing.js   core.sharing   node places for everyone, everyone's mouse, cast my view
     js/canvas-undo.js      core.undo      undo and redo of what this person did on the canvas

   A part may take the constants, DOM nodes and functions of `core` apart once
   (`const { graph, toView } = core`). What changes — core.shared, core.tool,
   core.penColor — and what another part gives (core.pen.…, core.sharing.…)
   is read from `core` at the moment it is used, never copied. A part's name
   must not be a key `core` already has (core.ink is the ink canvas itself:
   that is why the pen's part is core.pen).
*/

function createCanvasTools(deps) {
    const { app, graph, sigma, ui, state, notify } = deps;
    const container = document.getElementById("graph-container");
    const sigmaContainer = document.getElementById("sigma-container");
    const PEN_COLORS = ["#e11d48", "#2563eb", "#059669", "#d97706", "#7c3aed", "#111827"];
    const MAX_STROKES = 600;
    const TOOLS = [
        ["select", "🖱️", "Select and pan", "Click selects a node, drag moves the view"],
        ["move", "✋", "Move nodes", "Drag a node to put it somewhere else"],
        ["pen", "✏️", "Draw", "Draw on the canvas; the drawing stays with the graph"],
        ["lasso", "➰", "Select by drawing", "Draw around nodes to select them (the line is not kept)"],
        ["text", "🔤", "Write text", "Click the canvas and type; the text stays with the graph"],
        ["eraser", "🧽", "Erase drawings", "Drag over a drawing or a text to remove it"],
    ];
    const NL = String.fromCharCode(10);
    const SETTINGS_KEY = "jsonld-editor:canvas";
    // grid: thin reference lines behind the graph · pulse: the ring on selection ·
    // vibrate: a tick when a node is picked up and dropped (devices that can) · sound: the same as a soft click.
    // tags: who drew what (shared session) · square: links with right angles instead of straight lines.
    // areas: a round area behind each class, with the connections between classes drawn as one band.
    // curved: links drawn as arcs. detail: fewer labels as the graph gets small.
    const settings = Object.assign({ grid: true, pulse: true, vibrate: true, sound: true, tags: true, square: false, curved: false, areas: true, detail: true, minimap: true, annotations: false }, (() => { try { return JSON.parse(localStorage.getItem(SETTINGS_KEY) || "{}"); } catch (_) { return {}; } })());

    let localStrokes = [];             // the items when alone: those of the open document (core.views keeps them in this browser)
    let penColorChosen = false;
    let hovered = null;
    let menu = null;
    let moving = null;                 // a text or picture being dragged: { item: a copy with the new place, pointer, last, moved }
    let panning = null;                // the middle button is dragging the canvas: { id, last }
    let highlights = [];               // rings that stay: [{ id, color, notes }] (SHACL results)
    const pulses = [];                 // { id, color, start }
    let pulseFrame = null;

    // ── Layers over the graph ──

    const ink = document.createElement("canvas");
    ink.id = "ink-layer";
    const cursorLayer = document.createElement("div");
    cursorLayer.id = "cursor-layer";
    container.insertBefore(cursorLayer, sigmaContainer.nextSibling);
    container.insertBefore(ink, cursorLayer);
    const ctx = ink.getContext("2d");
    const castBox = document.createElement("div");
    castBox.id = "cast-notice";
    castBox.hidden = true;
    container.appendChild(castBox);

    // The layer under the nodes: class areas and bands, regions, square or curved links, link tags (js/canvas-links.js).
    const edgeLayer = document.createElement("canvas");
    edgeLayer.id = "square-links-layer";
    sigmaContainer.insertBefore(edgeLayer, sigmaContainer.firstChild);
    const ectx = edgeLayer.getContext("2d");

    const view = () => state.view;
    // Not over the box diagram, and not over a CONSTRUCT result (it is mine alone: nothing of it is shared).
    const visible = () => !app.isDiagram() && !app.isPreview();
    const toGraph = (x, y) => sigma.viewportToGraph({ x, y });
    const toView = (x, y) => sigma.graphToViewport({ x, y });
    const round = n => Math.round(n * 10) / 10;

    // ── The items on the canvas: strokes, texts, pictures, regions (one list; in a room, everyone's) ──

    function strokes() {
        // The room's items are checked before they are used (once each). Alone: the list of the open document.
        if (core.shared) return core.views.roomItems(core.shared.strokes());
        if (core.views) core.views.syncDoc();
        return localStrokes;
    }

    /** Keep a new item. */
    function addItem(s) {
        if (core.shared) core.shared.addStroke(s); else { strokes().push(s); core.views.touch(); }
        if (core.undo) core.undo.added([s]);            // a step that can be undone (js/canvas-undo.js)
    }

    /** Take the items with these ids away. */
    function dropItems(ids) {
        const gone = core.undo ? core.undo.entries(ids) : null;      // as they were, for undo
        if (core.shared) core.shared.removeStrokes(ids); else { localStrokes = strokes().filter(s => !ids.includes(s.id)); core.views.touch(); }
        if (gone) core.undo.removed(gone);
    }

    function removeItem(id) {
        dropItems([id]);
        sigma.refresh();
    }

    /** An item as it is shown now: at its new place while it is being dragged. */
    function shownItem(s) {
        return moving && moving.item.id === s.id ? moving.item : s;
    }

    function resize() {
        const r = container.getBoundingClientRect();
        const dpr = window.devicePixelRatio || 1;
        const w = Math.max(1, Math.round(r.width * dpr));
        const h = Math.max(1, Math.round(r.height * dpr));
        if (ink.width !== w || ink.height !== h) { ink.width = w; ink.height = h; }
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }

    function nodeRadius(id) {
        const size = graph.getNodeAttribute(id, "size") || 8;
        return typeof sigma.scaleSize === "function" ? sigma.scaleSize(size) : size;
    }

    function localPoint(e) {
        const r = container.getBoundingClientRect();
        return { x: e.clientX - r.left, y: e.clientY - r.top };
    }

    function el(tag, className, text) {
        const e = document.createElement(tag);
        if (className) e.className = className;
        if (text !== undefined) e.textContent = text;
        return e;
    }

    function saveSettings() {
        try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings)); } catch (_) { /* storage blocked */ }
    }

    // ── What the parts share ──

    const core = {
        app, graph, sigma, ui, state, notify,
        container, sigmaContainer, ink, ctx, edgeLayer, ectx, cursorLayer, castBox,
        PEN_COLORS, MAX_STROKES, NL, settings, saveSettings,
        view, visible, toGraph, toView, round, localPoint, el, nodeRadius,
        strokes, addItem, dropItems, removeItem, shownItem,
        insidePolygon, nodesInside, selectNodes,
        redraw, pulse, tick, updateGrid, closeMenu,
        // The list of items when alone, for the part that keeps it in this browser (js/canvas-views.js).
        local: { get: () => localStrokes, set(list) { localStrokes = list; } },
        // These change: read them from core when they are used.
        shared: null,                  // the shared session's adapter, or null when editing alone
        tool: "select",
        penColor: PEN_COLORS[0],
    };
    core.links = createCanvasLinks(core);
    core.minimap = createCanvasMinimap(core);
    core.pen = createCanvasPen(core);
    core.views = createCanvasViews(core);
    core.media = createCanvasMedia(core);
    core.regions = createCanvasRegions(core);
    core.agent = createCanvasAgent(core);
    core.sharing = createCanvasSharing(core);
    core.undo = createCanvasUndo(core);

    // ── The grid behind the graph: thin lines that move and zoom with it ──

    // The grid is redrawn with every frame of the graph: nothing may ease it into place,
    // or it trails behind the nodes (the page animates `background` when the theme changes).
    sigmaContainer.style.transition = "background-color 0.3s";
    function updateGrid() {
        if (!settings.grid || !visible()) { sigmaContainer.style.backgroundImage = ""; return; }
        const a = toView(0, 0);
        const b = toView(100, 0);
        const scale = Math.abs(b.x - a.x) / 100;          // pixels per graph unit
        if (!Number.isFinite(scale) || scale <= 0) return;
        // A cell between about 22 and 44 px, in steps of two, with a stronger line every fifth.
        let cell = 25;
        while (cell * scale < 22) cell *= 2;
        while (cell * scale > 44) cell /= 2;
        const px = cell * scale;
        const dark = document.documentElement.getAttribute("data-theme") === "dark";
        const minor = dark ? "rgba(212, 175, 55, 0.07)" : "rgba(15, 23, 42, 0.055)";
        const major = dark ? "rgba(212, 175, 55, 0.14)" : "rgba(15, 23, 42, 0.11)";
        const line = (dir, color) => `linear-gradient(${dir}, ${color} 1px, transparent 1px)`;
        sigmaContainer.style.backgroundImage = [line("to right", major), line("to bottom", major), line("to right", minor), line("to bottom", minor)].join(", ");
        const big = px * 5;
        sigmaContainer.style.backgroundSize = `${big}px ${big}px, ${big}px ${big}px, ${px}px ${px}px, ${px}px ${px}px`;
        const ox = ((a.x % big) + big) % big;
        const oy = ((a.y % big) + big) % big;
        sigmaContainer.style.backgroundPosition = `${ox}px ${oy}px, ${ox}px ${oy}px, ${ox}px ${oy}px, ${ox}px ${oy}px`;
    }

    // ── A tick when a node is picked up and dropped ──
    // Vibration where the device has it (phones; browsers give web pages no way to
    // reach a laptop trackpad's motor), and optionally a soft click through the speakers.

    let audio = null;
    function tick(kind) {
        if (settings.vibrate && typeof navigator.vibrate === "function") { try { navigator.vibrate(kind === "drop" ? [6, 40, 10] : 8); } catch (_) { /* not allowed */ } }
        if (!settings.sound) return;
        try {
            audio = audio || new (window.AudioContext || window.webkitAudioContext)();
            // A page's sound is asleep until a gesture wakes it (Safari, and Chrome after a reload).
            if (audio.state === "suspended") audio.resume();
            const now = audio.currentTime + 0.005;
            const out = audio.createGain();
            out.gain.value = kind === "drop" ? 0.5 : 0.38;
            out.connect(audio.destination);
            // A short blip in the range small speakers play well…
            const osc = audio.createOscillator();
            const g = audio.createGain();
            osc.type = "sine";
            osc.frequency.setValueAtTime(kind === "drop" ? 1250 : 1900, now);
            osc.frequency.exponentialRampToValueAtTime(kind === "drop" ? 520 : 900, now + 0.045);
            g.gain.setValueAtTime(0.0001, now);
            g.gain.exponentialRampToValueAtTime(0.9, now + 0.003);
            g.gain.exponentialRampToValueAtTime(0.0001, now + 0.07);
            osc.connect(g).connect(out);
            osc.start(now);
            osc.stop(now + 0.08);
            // …with a tap of noise in front, which is what makes it a click.
            const len = Math.floor(audio.sampleRate * 0.012);
            const buf = audio.createBuffer(1, len, audio.sampleRate);
            const data = buf.getChannelData(0);
            for (let i = 0; i < len; i++) data[i] = (Math.random() * 2 - 1) * (1 - i / len);
            const noise = audio.createBufferSource();
            noise.buffer = buf;
            const hp = audio.createBiquadFilter();
            hp.type = "highpass";
            hp.frequency.value = 1800;
            const ng = audio.createGain();
            ng.gain.value = 0.55;
            noise.connect(hp).connect(ng).connect(out);
            noise.start(now);
        } catch (_) { /* no audio */ }
    }

    // ── Selecting with a drawing: the nodes inside a closed line ──

    function insidePolygon(x, y, poly) {
        let inside = false;
        for (let i = 0, j = poly.length - 2; i < poly.length; j = i, i += 2) {
            const xi = poly[i]; const yi = poly[i + 1]; const xj = poly[j]; const yj = poly[j + 1];
            if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
        }
        return inside;
    }

    /** The nodes inside a line given in graph coordinates (it is closed from its end to its start). */
    function nodesInside(graphPts) {
        if (!graphPts || graphPts.length < 6) return [];
        const out = [];
        graph.forEachNode((id, a) => { if (!a.hidden && insidePolygon(a.x, a.y, graphPts)) out.push(id); });
        return out;
    }

    function selectNodes(ids, what) {
        if (!ids.length) { notify(`No node inside ${what}.`, "info"); return 0; }
        ui.selectNode(ids[0]);
        ids.slice(1, 300).forEach(id => ui.selectNode(id, { additive: true }));
        ids.slice(0, 60).forEach(id => pulse(id, core.penColor));
        notify(`Selected ${ids.length} node${ids.length === 1 ? "" : "s"} inside ${what}.`, "success");
        return ids.length;
    }

    // ── The ink layer, drawn again: drawings and texts, the agent, rings ──

    function redraw() {
        resize();
        const r = container.getBoundingClientRect();
        ctx.clearRect(0, 0, r.width, r.height);
        if (!visible()) return;
        core.pen.drawItems();
        core.agent.drawAgent();
        core.pen.drawGesture();

        // Rings that stay (SHACL): the node, and under it the properties at fault.
        highlights.forEach(h => {
            if (!graph.hasNode(h.id) || graph.getNodeAttribute(h.id, "hidden")) return;
            const a = graph.getNodeAttributes(h.id);
            const c = toView(a.x, a.y);
            const rad = nodeRadius(h.id) + 5;
            ctx.beginPath();
            ctx.arc(c.x, c.y, rad, 0, Math.PI * 2);
            ctx.strokeStyle = h.color;
            ctx.lineWidth = 3;
            ctx.globalAlpha = 0.9;
            ctx.stroke();
            ctx.beginPath();
            ctx.arc(c.x, c.y, rad + 5, 0, Math.PI * 2);
            ctx.lineWidth = 5;
            ctx.globalAlpha = 0.22;
            ctx.stroke();
            ctx.globalAlpha = 1;
            if (h.notes && h.notes.length) {
                ctx.font = "600 10px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace";
                ctx.textAlign = "center";
                ctx.textBaseline = "top";
                h.notes.forEach((note, i) => {
                    const y = c.y + rad + 22 + i * 13;
                    const w = ctx.measureText(note).width + 8;
                    ctx.fillStyle = h.color;
                    ctx.globalAlpha = 0.92;
                    ctx.fillRect(c.x - w / 2, y - 1, w, 13);
                    ctx.globalAlpha = 1;
                    ctx.fillStyle = "#fff";
                    ctx.fillText(note, c.x, y);
                });
            }
        });

        // Selection pulses: a ring that grows, then comes back to the node.
        const now = performance.now();
        for (let i = pulses.length - 1; i >= 0; i--) {
            const p = pulses[i];
            const t = (now - p.start) / 650;
            if (t >= 1 || !graph.hasNode(p.id)) { pulses.splice(i, 1); continue; }
            const a = graph.getNodeAttributes(p.id);
            const c = toView(a.x, a.y);
            const base = nodeRadius(p.id) + 3;
            const grow = Math.sin(Math.PI * t);          // 0 → 1 → 0
            ctx.beginPath();
            ctx.arc(c.x, c.y, base + grow * Math.max(14, base * 1.6), 0, Math.PI * 2);
            ctx.strokeStyle = p.color;
            ctx.globalAlpha = 0.85 - 0.45 * grow;
            ctx.lineWidth = 2 + 2 * grow;
            ctx.stroke();
            ctx.globalAlpha = 1;
        }
        if (pulses.length && !pulseFrame) pulseFrame = requestAnimationFrame(() => { pulseFrame = null; redraw(); });
    }

    /** A ring grows around the node and comes back: someone selected it. */
    function pulse(id, colour) {
        if (!settings.pulse || !id || !graph.hasNode(id) || !visible()) return;
        if (window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
        // The colour that is drawn is the one compared: a ring of the same colour on the same node starts again.
        const color = colour || "#2563eb";
        for (let i = pulses.length - 1; i >= 0; i--) if (pulses[i].id === id && pulses[i].color === color) pulses.splice(i, 1);
        pulses.push({ id, color, start: performance.now() });
        redraw();
    }

    // ── Tools ──

    const drawBtn = document.getElementById("toggle-draw");
    const dragBtn = document.getElementById("toggle-drag");

    function setTool(next) {
        if (!TOOLS.some(t => t[0] === next)) return;
        // Someone who can only look does not pick up the pen: the room would drop what they draw.
        if (core.shared && core.shared.readOnly && (next === "pen" || next === "eraser" || next === "text")) {
            notify("You can look, not edit: drawing and writing on the canvas are for the editors of this room.", "info");
            next = "select";
        }
        core.tool = next;
        core.pen.cancelStroke();
        ui.setDragMode(core.tool === "move");
        container.dataset.tool = core.tool;
        if (core.tool !== "text") core.pen.closeTextInput(true);
        if (drawBtn) drawBtn.classList.toggle("active", core.tool === "pen" || core.tool === "eraser" || core.tool === "text" || core.tool === "lasso");
        if (drawBtn) drawBtn.textContent = core.tool === "eraser" ? "🧽" : core.tool === "text" ? "🔤" : core.tool === "lasso" ? "➰" : "✏️";
        if (core.shared && !penColorChosen) core.penColor = core.shared.user().color || core.penColor;
    }

    if (drawBtn) drawBtn.addEventListener("click", () => setTool(core.tool === "pen" || core.tool === "eraser" || core.tool === "text" || core.tool === "lasso" ? "select" : "pen"));

    // Texts and pictures can be dragged to another place (select and move tools), like a node.
    function itemAt(x, y) {
        const v = view();
        const media = core.media.mediaAt(x, y);
        if (media) return media;
        return strokes().filter(s => s.t === "text" && s.v === v).reverse().find(s => { const b = core.pen.textBox(s); return x >= b.x - 4 && x <= b.x + b.w + 4 && y >= b.y - 4 && y <= b.y + b.h + 4; }) || null;
    }
    container.addEventListener("pointerdown", e => {
        if (e.button !== 0 || (core.tool !== "select" && core.tool !== "move") || !visible()) return;
        if (!(e.target === ink || sigmaContainer.contains(e.target) || core.media.layer.contains(e.target))) return;
        if (e.target.tagName === "VIDEO") return;                       // its own controls
        if (hovered && graph.hasNode(hovered)) return;                   // a node is under the mouse: that is what moves
        const p = localPoint(e);
        const item = itemAt(p.x, p.y);
        if (!item) return;
        e.preventDefault();
        e.stopPropagation();
        closeMenu();
        moving = { item: Object.assign({}, item), pointer: e.pointerId, last: p, moved: false };
        container.setPointerCapture(e.pointerId);
        container.classList.add("moving-item");
    }, true);
    container.addEventListener("pointermove", e => {
        if (!moving || e.pointerId !== moving.pointer) {
            // A hint that this can be picked up.
            if (!moving && !panning && (core.tool === "select" || core.tool === "move") && e.buttons === 0) { const p = localPoint(e); container.classList.toggle("over-item", !(hovered && graph.hasNode(hovered)) && Boolean(itemAt(p.x, p.y))); }
            return;
        }
        e.stopPropagation();
        const p = localPoint(e);
        const a = toGraph(moving.last.x, moving.last.y);
        const b = toGraph(p.x, p.y);
        moving.item.x += b.x - a.x;
        moving.item.y += b.y - a.y;
        moving.last = p;
        moving.moved = true;
        core.media.placeMedia();
        redraw();
    }, true);
    const endMove = e => {
        if (!moving || (e && e.pointerId !== moving.pointer)) return;
        if (e) e.stopPropagation();
        try { container.releasePointerCapture(moving.pointer); } catch (_) { /* released */ }
        const m = moving;
        container.classList.remove("moving-item");
        if (m.moved) {
            // The same item at its new place (for everyone, in a room).
            const next = Object.assign({}, m.item, { x: round(m.item.x), y: round(m.item.y) });
            delete next.by;
            const before = core.undo.entry(m.item.id);                  // for undo: the move is one step
            if (core.shared) { core.shared.removeStrokes([m.item.id]); core.shared.addStroke(next); } else { const i = localStrokes.findIndex(s => s.id === m.item.id); if (i >= 0) localStrokes[i] = next; core.views.touch(); }
            core.undo.moved(before, core.undo.entry(m.item.id));
            tick("drop");
        }
        moving = null;
        core.media.placeMedia();
        redraw();
    };
    container.addEventListener("pointerup", endMove, true);
    container.addEventListener("pointercancel", endMove, true);

    // The middle button drags the canvas, whatever the tool.
    container.addEventListener("mousedown", e => { if (e.button === 1 && (e.target === ink || sigmaContainer.contains(e.target))) e.preventDefault(); }, true);
    container.addEventListener("pointerdown", e => {
        if (e.button !== 1 || !(e.target === ink || sigmaContainer.contains(e.target)) || !visible()) return;
        e.preventDefault();
        e.stopPropagation();
        closeMenu();
        panning = { id: e.pointerId, last: localPoint(e) };
        container.setPointerCapture(e.pointerId);
        container.classList.add("panning");
    }, true);
    container.addEventListener("pointermove", e => {
        if (!panning || e.pointerId !== panning.id) return;
        const p = localPoint(e);
        const a = sigma.viewportToFramedGraph(panning.last);
        const b = sigma.viewportToFramedGraph(p);
        const cam = sigma.getCamera();
        const st = cam.getState();
        cam.setState({ x: st.x + a.x - b.x, y: st.y + a.y - b.y });
        panning.last = p;
    }, true);
    const endPan = e => {
        if (!panning || (e && e.pointerId !== panning.id)) return;
        try { container.releasePointerCapture(panning.id); } catch (_) { /* released */ }
        panning = null;
        container.classList.remove("panning");
    };
    container.addEventListener("pointerup", endPan, true);
    container.addEventListener("pointercancel", endPan, true);
    container.addEventListener("auxclick", e => { if (e.button === 1) e.preventDefault(); });
    // The ✋ button keeps working: it is the "move nodes" tool.
    if (dragBtn) dragBtn.addEventListener("click", () => setTimeout(() => { core.tool = ui.isDragMode() ? "move" : "select"; container.dataset.tool = core.tool; if (drawBtn) { drawBtn.classList.remove("active"); drawBtn.textContent = "✏️"; } }, 0));
    document.addEventListener("keydown", e => {
        if (e.key !== "Escape") return;
        if (menu) { closeMenu(); return; }
        if (core.tool !== "select" && !document.querySelector(".modal-overlay:not(.hidden)")) setTool("select");
    });

    // ── Right-click menu ──

    function closeMenu() {
        if (menu) { menu.remove(); menu = null; }
    }

    function addHere(kind, at, node) {
        // The new node lands where the menu was opened.
        core.sharing.placeNext(at);
        const spec = { kind };
        if (node && kind === "C") spec.super = [node];
        if (node && kind === "I") spec.type = [node];
        app.newTerm(spec);
        notify("Fill in the name in the workbench and click Create: the node appears where you clicked.", "info");
    }

    function openMenu(e) {
        closeMenu();
        const p = localPoint(e);
        const at = toGraph(p.x, p.y);
        const node = hovered && graph.hasNode(hovered) ? hovered : null;
        menu = el("div", "canvas-menu");
        const item = (icon, title, fn, opts = {}) => {
            const b = el("button", `canvas-menu-item${opts.active ? " active" : ""}${opts.danger ? " danger" : ""}`);
            b.type = "button";
            b.appendChild(el("span", "canvas-menu-icon", icon));
            b.appendChild(el("span", "canvas-menu-label", title));
            if (opts.hint) b.title = opts.hint;
            b.addEventListener("click", ev => { ev.stopPropagation(); if (opts.keep) fn(b); else { closeMenu(); fn(); } });
            menu.appendChild(b);
            return b;
        };
        const section = text => menu.appendChild(el("div", "canvas-menu-title", text));

        const region = node ? null : core.regions.regionAt(p.x, p.y);
        if (region) {
            section(`Region: ${String(region.label || "").slice(0, 40)}`);
            item("➰", "Select its nodes", () => selectNodes((region.ids || []).filter(id => graph.hasNode(id)), "the region"));
            item("🧽", "Remove this region", () => removeItem(region.id), { hint: "Only the shading goes: the nodes stay" });
        }
        const link = node ? null : core.links.linkAt(p.x, p.y);
        if (link && link.attrs.edgeType && !app.isPreview()) {
            section(`Link: ${String(link.attrs.label || "").slice(0, 40)}`);
            item("🏷️", "Tag this link…", () => core.links.askTag(p.x, p.y, link), { hint: "A short label on the link itself (kept in the document as a statement about it)" });
            (link.attrs.tags || []).slice(0, 6).forEach(t => item("✕", `Remove the tag “${String(t.text).slice(0, 30)}”`, () => core.links.untagLink(t, link)));
        }
        const under = core.pen.strokesAt(p.x, p.y)[0];
        if (under) {
            // A drawing under the mouse: select with it, or remove it.
            const inside = nodesInside(under.pts);
            section(under.by ? `Drawing by ${String(under.by).slice(0, 30)}` : "This drawing");
            item("➰", `Select the ${inside.length} node${inside.length === 1 ? "" : "s"} inside`, () => selectNodes(inside, "the drawing"), { hint: "The drawing is closed from its end to its start" });
            { const chosen = app.getSelectedNodes ? app.getSelectedNodes() : []; if (chosen.length) item("🧲", `Move the ${chosen.length} selected node${chosen.length === 1 ? "" : "s"} inside`, () => { const n = core.regions.arrangeInPolygon(chosen, under.pts); notify(n ? `Arranged ${n} node${n === 1 ? "" : "s"} inside the drawing.` : "Draw a closed shape first.", n ? "success" : "info"); }, { hint: "The selected nodes are spread evenly inside this shape" }); }
            item("🧽", "Erase this drawing", () => { dropItems([under.id]); redraw(); });
        }
        if (node) {
            const attrs = graph.getNodeAttributes(node);
            section(String(attrs.label || node).slice(0, 48));
            item("◎", "Select", () => ui.selectNode(node));
            ui.nodeActions(node).forEach(a => item("›", a.label, () => { ui.selectNode(node); ui.runNodeAction(a.id, node); }, { hint: a.title }));
        }
        section("Add here");
        const isClass = node && ((state.model && state.model.nodes.get(node) && state.model.nodes.get(node).types.some(t => t.endsWith("#Class"))) || view() === "schema");
        item("◆", isClass ? "New subclass…" : "New class…", () => addHere("C", at, isClass ? node : null));
        item("●", isClass ? "New instance of this class…" : "New instance…", () => addHere("I", at, isClass ? node : null));
        item("→", "New property…", () => addHere("O", at, null));
        item("🔤", "Write text here…", () => core.pen.startText(p.x, p.y), { hint: "Type on the canvas; it stays with the graph. Not part of the document." });

        section("Mouse tool");
        TOOLS.forEach(([id, icon, title, hint]) => item(icon, title, () => setTool(id), { active: core.tool === id, hint }));
        const colors = el("div", "canvas-menu-colors");
        PEN_COLORS.concat(core.shared && !PEN_COLORS.includes(core.shared.user().color) ? [core.shared.user().color] : []).forEach(c => {
            const sw = el("button", `canvas-swatch${c === core.penColor ? " active" : ""}`);
            sw.type = "button";
            sw.style.background = c;
            sw.title = "Pen colour";
            sw.addEventListener("click", ev => { ev.stopPropagation(); core.penColor = c; penColorChosen = true; closeMenu(); setTool("pen"); });
            colors.appendChild(sw);
        });
        menu.appendChild(colors);

        // What "Clear drawings and text" takes away: the pen lines and the texts of this view (not regions or pictures).
        const clearable = core.pen.drawingsAndTexts();
        const mine = clearable.length;
        const texts = clearable.filter(s => s.t === "text").length;
        const what = [mine - texts ? `${mine - texts} drawing${mine - texts === 1 ? "" : "s"}` : "", texts ? `${texts} text${texts === 1 ? "" : "s"}` : ""].filter(Boolean).join(" and ");
        const media = node ? null : core.media.mediaAt(p.x, p.y);
        if (media) {
            section(media.kind === "video" ? "Video" : "Picture");
            item("🧽", "Remove it from the canvas", () => removeItem(media.id));
        }
        section("Canvas");
        {
            // Undo and redo of the canvas (not of the document: that is Ctrl+Z in the source editor).
            const h = core.undo.hints();
            const u = item("↶", h.undo, () => core.undo.act("undo"), { hint: `Ctrl+Z on the graph. ${h.note}` });
            const r = item("↷", h.redo, () => core.undo.act("redo"), { hint: `Ctrl+Shift+Z or Ctrl+Y on the graph. ${h.note}` });
            u.disabled = !h.canUndo;
            r.disabled = !h.canRedo;
            u.dataset.canvasUndo = "undo";
            r.dataset.canvasUndo = "redo";
        }
        item("🖼️", "Picture or video here…", () => core.media.askMedia(p.x, p.y), { hint: "A link or a file: image, GIF or video. It stays with the graph" });
        if (mine) {
            item("🗑", core.shared ? "Clear drawings and text (for everyone)" : "Clear drawings and text", b => {
                if (!b.classList.contains("confirm")) { b.classList.add("confirm"); b.querySelector(".canvas-menu-label").textContent = `Really clear ${what}?`; return; }
                closeMenu();
                core.pen.clearDrawings();
            }, { danger: true, keep: true });
        }
        if (core.shared) item("📡", "Cast my view to everyone…", core.sharing.castView, { hint: "The others see the graph as you do: same view, zoom and place" });
        if (app.welcome) item("⚙️", "Settings…", () => app.welcome.openSettings(), { hint: "Grid, sounds, tooltips, theme and the other switches" });

        container.appendChild(menu);
        // Keep it inside the graph area.
        const r = container.getBoundingClientRect();
        const m = menu.getBoundingClientRect();
        menu.style.left = `${Math.max(4, Math.min(p.x, r.width - m.width - 4))}px`;
        menu.style.top = `${Math.max(4, Math.min(p.y, r.height - m.height - 4))}px`;
    }

    container.addEventListener("contextmenu", e => {
        // Only over the graph itself, not over its buttons or panels.
        if (!visible() || !(e.target === ink || sigmaContainer.contains(e.target))) return;
        e.preventDefault();
        openMenu(e);
    });
    document.addEventListener("pointerdown", e => { if (menu && !menu.contains(e.target)) closeMenu(); }, true);
    sigma.on("enterNode", ({ node }) => { hovered = node; });
    sigma.on("leaveNode", () => { hovered = null; });
    sigma.getCamera().on("updated", closeMenu);

    // ── Wiring ──

    sigma.on("afterRender", () => { updateGrid(); core.links.drawSquareLinks(); core.media.placeMedia(); core.sharing.placeCursors(); redraw(); });
    window.addEventListener("theme-changed", updateGrid);
    // Picking a node up and putting it down (move tool).
    sigma.on("downNode", () => { if (ui.isDragMode()) tick("pick"); });
    ui.onNodeMoved(() => tick("drop"));
    window.addEventListener("resize", redraw);
    // My own selection pulses in the accent colour; the others' in theirs (shared session).
    ui.onSelectionChange((id, ids) => { if (id && (!ids || ids.length <= 1 || ids[ids.length - 1] === id)) pulse(id, core.shared ? core.shared.user().color : "#2563eb"); });
    setTool("select");
    core.links.applyEdgeLook();
    redraw();

    return {
        setTool,
        getTool: () => core.tool,
        tools: () => TOOLS.map(t => ({ id: t[0], title: t[2] })),
        pulse,
        /** The pick-up or drop click ("pick" | "drop"), as the settings allow. */
        tick,
        nodesInside,
        saveView: core.views.saveView,
        applyView: core.views.applyView,
        deleteView: core.views.deleteView,
        views: () => core.views.savedViews().map(v => ({ name: v.name, view: v.view, layout: v.layout, nodes: Object.keys(v.pos || {}).length, savedAt: v.savedAt })),
        /** The workspace of the open document (saved views, canvas items, node places, look) as one JSON file; import merges one in. */
        exportWorkspace: core.views.exportWorkspace,
        importWorkspace: core.views.importWorkspace,
        isWorkspace: core.views.isWorkspace,
        workspace: core.views.workspaceData,
        addMedia: core.media.addMedia,
        drawShape: core.pen.drawShape,
        removeItem: id => { const s = strokes().find(x => x.id === id); if (s) removeItem(id); return Boolean(s); },
        arrangeInPolygon: core.regions.arrangeInPolygon,
        addOutline: core.pen.addOutline,
        addRegion: core.regions.addRegion,
        removeRegion: id => { const s = strokes().find(x => x.id === id && x.t === "region"); if (s) removeItem(id); return Boolean(s); },
        regions: () => strokes().filter(s => s.t === "region" && s.v === view()).map(s => ({ id: s.id, label: s.label, by: s.by || null, colour: s.c || null, nodes: (s.ids || []).filter(id => graph.hasNode(id)) })),
        agentTouched: core.agent.agentTouched,
        agentAt: core.agent.agentAt,
        agentMarks: core.agent.marks,
        /** The agents of the other people in the room, as shown here: [{ via, marks, added, changed, removed, at }]. */
        agentOthers: core.agent.others,
        tagLink: core.links.tagLink,
        linkAt: core.links.linkAt,
        /** A text note next to a node (it stays with the graph; shared in a room). Returns its id, or null. */
        addNote: core.pen.addNote,
        /** Rings that stay around nodes, with notes under them (SHACL results); [] clears them. */
        setHighlights(list) { highlights = Array.isArray(list) ? list : []; redraw(); },
        highlights: () => highlights.slice(),
        castView: core.sharing.castView,
        clearDrawings: core.pen.clearDrawings,
        /**
         * Undo and redo of what this person (or their agent) did on the canvas: items added, removed or moved, nodes
         * dragged, and layouts, gathered regions, shapes and saved views as one step each. Not the document's undo.
         * undo() / redo() return the label of the step, or null; history() the labels, the next one first.
         */
        undo: core.undo.undo,
        redo: core.undo.redo,
        history: core.undo.history,
        drawings: () => strokes().filter(s => s.v === view()).length,
        /** Drawings and texts of the current view, as stored (graph coordinates). */
        items: () => strokes().filter(s => s.v === view()).map(s => Object.assign({}, s)),
        texts: () => strokes().filter(s => s.v === view() && s.t === "text").map(s => s.text),
        startText: core.pen.startText,
        /** grid, pulse, vibrate, sound (kept in this browser). */
        settings: () => Object.assign({}, settings, { canVibrate: typeof navigator.vibrate === "function" }),
        setSetting(key, value) {
            if (!(key in settings)) return;
            // Square and curved links are more than a switch (the layout goes with square links): setSquare / setCurved
            // compare with the setting as it is, so asking for what is already there does nothing.
            if (key === "square") { core.links.setSquare(Boolean(value)); return; }
            if (key === "curved") { core.links.setCurved(Boolean(value)); return; }
            settings[key] = Boolean(value);
            saveSettings();
            updateGrid();
            if (key === "areas") core.links.applyEdgeLook();
            if (key === "detail" || key === "minimap") sigma.refresh();
            redraw();
            if (key === "sound" && value) { tick("pick"); setTimeout(() => tick("drop"), 260); }
        },
        afterRender(opts) { core.undo.noteRender(); core.sharing.afterRender(opts); },
        onDiagram: () => { closeMenu(); core.sharing.placeCursors(); core.undo.refresh(); redraw(); },
        /** The shared session's adapter (collab/client.js), or null when it ends. */
        setShared(adapter) {
            // What was waiting to be kept in this browser is written before the room takes over.
            core.views.flush();
            core.shared = adapter || null;
            core.undo.reset();                 // the steps were those of the canvas before
            core.sharing.resetCast();
            if (core.shared && !penColorChosen) core.penColor = core.shared.user().color || core.penColor;
            core.sharing.placeCursors();
            core.views.renderViews();
            core.agent.sharedSet();
            redraw();
            if (core.shared) core.sharing.adoptPositions();
        },
        /** Something in the shared session changed: "ink", "pos", "views", "cursors", "agent", "select", or a cast ("cast", data). */
        sharedChanged(kind, data) {
            if (kind === "ink") { core.media.placeMedia(); redraw(); }
            else if (kind === "pos") core.sharing.adoptPositions();
            else if (kind === "views") core.views.renderViews();
            else if (kind === "cursors") core.sharing.placeCursors();
            else if (kind === "agent") core.agent.remoteChanged();
            else if (kind === "cast") core.sharing.receiveCast(data);
            else if (kind === "select") pulse(data.id, data.color);
        },
    };
}
