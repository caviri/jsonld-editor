/* ==============================================
   JSON-LD Graph Visualization — Canvas: undo and redo
   ==============================================

   A part of the canvas tools (js/canvas.js builds `core` and calls this).

   What a person (or their AI agent, through the same canvas API) did on the
   canvas can be taken back and done again: adding an item (a drawing, a
   text, a region, a picture), removing items, moving a text or a picture,
   dragging a node, and the changes of many node places at once (a layout, a
   region gathered, nodes arranged in a shape, a saved view applied), each as
   one step. This is NOT the undo of the document (Ctrl+Z in the source
   editor, or collab/client.js in a room): the two never touch each other.

   A step is a list of operations, each with what it needs to be reversed:

     add      the items as they were added, each with the id of the item before it
     remove   the items as they were, each with the id of the item before it
     move     an item before and after (a text or picture dragged)
     pos      node places: [id, from x, from y, to x, to y]

   There is one pair of stacks for each graph view (instances, schema), of
   this person only, kept in memory: they are emptied when another document
   is opened alone, and when a room is joined or left. Nothing is taken from
   a Yjs UndoManager: in a room a step is undone by writing its reverse, and
   only where the canvas is still as this person left it:

     an item I added          removed if it is still there, else nothing
     items I removed          put back unless something with that id is there
     an item I moved          put back only if it is still where I put it
     a node I moved           put back only if it is still where I put it
                              (someone else's later move stays)

   A step of which nothing could be reversed is dropped without a word and
   the one before it is tried.

   Labels of steps can hold text of the document (a node's label) or of the
   person (a region's name): they reach the page only through textContent
   and the title attribute.
*/

function createCanvasUndo(core) {
    const { app, graph, sigma, ui, state, notify, container, view, visible, el, MAX_STROKES } = core;
    const MAX_STEPS = 100;
    const NEAR = 0.15;                 // graph units: "still where I left it" (places are shared rounded to 0.1)
    const MOVED = 0.05;                // less than this is not a move
    const NOTE = "Canvas only: the document has its own undo (Ctrl+Z in the source editor)";

    let stacks = new Map();            // graph view → { undo: [step], redo: [step] }; a step: { label, ops }
    let context = null;                // the room, or the document these stacks belong to
    let busy = false;                  // a step is being undone or redone: nothing is recorded
    let group = null;                  // steps being gathered into one: { label, ops, depth }
    let base = new Map();              // where the nodes were when the canvas last looked: id → [x, y]
    let inRender = false;              // the graph is being built again in this turn: its layout is not a step
    let skipSettle = false;            // a layout the page started by itself is still running
    let skipLayout = "";
    let dragStart = null;              // { id, x, y, running }
    let onGraph = false;               // the last click or focus was in the graph area

    const layoutRunning = () => { const b = document.getElementById("stop-layout"); return Boolean(b && b.style.display !== "none"); };
    const near = (a, b) => Math.abs(a - b) <= NEAR;
    const many = (n, one, more) => `${n} ${n === 1 ? one : more || `${one}s`}`;
    const short = (text, n) => { const t = String(text || ""); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };
    const copy = s => { const c = Object.assign({}, s); if (Array.isArray(c.pts)) c.pts = c.pts.slice(); if (Array.isArray(c.ids)) c.ids = c.ids.slice(); return c; };

    // ── The stacks ──

    function stack() {
        const key = core.shared ? "room" : `doc:${state.fileName || "document"}`;
        if (key !== context) { context = key; stacks = new Map(); }
        const v = view();
        if (!stacks.has(v)) stacks.set(v, { undo: [], redo: [] });
        return stacks.get(v);
    }

    /** Forget every step (a room was joined or left). */
    function reset() {
        stacks = new Map();
        context = null;
        group = null;
        rebase();
        refresh();
    }

    function kindOf(s) { return s.t === "text" ? "text" : s.t === "region" ? "region" : s.t === "media" ? (s.kind === "video" ? "video" : "picture") : "drawing"; }

    function nameItems(entries) {
        if (entries.length === 1) {
            const s = entries[0].s;
            if (s.t === "text") return `text “${short(String(s.text).split(core.NL)[0], 24)}”`;
            if (s.t === "region") return `region “${short(s.label, 24)}”`;
            return `a ${kindOf(s)}`;
        }
        const kinds = new Set(entries.map(e => kindOf(e.s)));
        return kinds.size === 1 ? many(entries.length, [...kinds][0]) : many(entries.length, "item");
    }

    function nameNodes(moves) {
        if (moves.length === 1 && graph.hasNode(moves[0][0])) return `node “${short(graph.getNodeAttribute(moves[0][0], "label") || moves[0][0], 24)}”`;
        return many(moves.length, "node");
    }

    function describe(ops) {
        const first = ops[0];
        const more = ops.length > 1 ? " and more" : "";
        if (first.k === "add") return `${first.entries.length === 1 && first.entries[0].s.t === "text" ? "write" : first.entries.length === 1 && !first.entries[0].s.t ? "draw" : "add"} ${nameItems(first.entries)}${more}`;
        if (first.k === "remove") return `remove ${nameItems(first.entries)}${more}`;
        if (first.k === "move") return `move a ${kindOf(first.after.s)}${more}`;
        return `move ${nameNodes(first.moves)}${more}`;
    }

    function commit(label, ops) {
        if (!ops.length) return;
        const st = stack();
        st.undo.push({ label: short(typeof label === "function" ? label(ops) : label || describe(ops), 80), ops });
        if (st.undo.length > MAX_STEPS) st.undo.splice(0, st.undo.length - MAX_STEPS);
        st.redo = [];
        refresh();
    }

    function record(op, label) {
        if (core.shared && core.shared.readOnly) return;          // nothing of a reader's reaches the room
        if (busy) return;
        if (group) { group.ops.push(op); return; }
        commit(label, [op]);
    }

    /** What is recorded until end() is one step. `label` (a text, or a function of the operations) names it. */
    function begin(label) {
        if (busy) return;
        if (group) { group.depth += 1; return; }
        group = { label, ops: [], depth: 1 };
    }

    function end() {
        if (busy || !group) return;
        group.depth -= 1;
        if (group.depth > 0) return;
        const g = group;
        group = null;
        // The places first: a region that gathered its nodes is undone by taking the region away, then the places.
        g.ops.sort((a, b) => (a.k === "pos" ? 0 : 1) - (b.k === "pos" ? 0 : 1));
        commit(g.label, mergePlaces(g.ops));
    }

    function mergePlaces(ops) {
        const pos = ops.filter(o => o.k === "pos");
        if (pos.length < 2) return ops;
        const at = new Map();
        pos.forEach(o => o.moves.forEach(m => { if (at.has(m[0])) { const a = at.get(m[0]); a[3] = m[3]; a[4] = m[4]; } else at.set(m[0], m.slice()); }));
        return [{ k: "pos", moves: [...at.values()] }].concat(ops.filter(o => o.k !== "pos"));
    }

    function grouped(label, fn) {
        begin(label);
        try { return fn(); } finally { end(); }
    }

    // ── Items ──

    /** An item as it is in the list now, with the id of the one before it; null when it is not there. */
    function entry(id) {
        const list = core.strokes();
        const i = list.findIndex(s => s.id === id);
        return i < 0 ? null : { s: copy(list[i]), prev: i > 0 ? list[i - 1].id : null };
    }

    /** These ids as they are in the list now (asked before they are taken away). */
    function entries(ids) {
        if (busy) return [];
        const list = core.strokes();
        const out = [];
        list.forEach((s, i) => { if (ids.includes(s.id)) out.push({ s: copy(s), prev: i > 0 ? list[i - 1].id : null }); });
        return out;
    }

    /** Items were added (told by core.addItem, after it). */
    function added(items) {
        if (busy) return;
        const list = items.map(s => entry(s.id)).filter(Boolean);
        if (list.length) record({ k: "add", entries: list });
    }

    /** Items were taken away: what entries() gave before. */
    function removed(list) {
        if (busy || !list || !list.length) return;
        record({ k: "remove", entries: list });
    }

    /** An item was put somewhere else: what entry() gave before and gives now. */
    function moved(before, after) {
        if (busy || !before || !after) return;
        record({ k: "move", before, after });
    }

    /** Put items back where they were (after the item that was before them, else at the end). Returns how many. */
    function putBack(list) {
        const have = new Set(core.strokes().map(s => s.id));
        const back = [];
        list.forEach(e => { if (!have.has(e.s.id) && have.size < MAX_STROKES) { have.add(e.s.id); back.push({ s: copy(e.s), prev: e.prev }); } });
        if (!back.length) return 0;
        if (core.shared) {
            if (core.shared.restoreStrokes) core.shared.restoreStrokes(back); else back.forEach(e => core.shared.addStroke(e.s));
            return back.length;
        }
        const items = core.local.get();
        back.forEach(e => {
            const i = e.prev === null ? 0 : items.findIndex(s => s.id === e.prev) + 1;
            items.splice(e.prev !== null && i === 0 ? items.length : i, 0, e.s);
        });
        core.views.touch();
        return back.length;
    }

    /** Take away those of these items that are there. Returns how many. */
    function takeAway(ids) {
        const here = core.strokes().filter(s => ids.includes(s.id)).map(s => s.id);
        if (here.length) core.dropItems(here);
        return here.length;
    }

    // ── Node places ──

    function snapshot() {
        const out = new Map();
        graph.forEachNode((id, a) => { if (Number.isFinite(a.x) && Number.isFinite(a.y)) out.set(id, [a.x, a.y]); });
        return out;
    }

    /** The nodes are where they are for a reason that is not a step: steps are measured from here. */
    function rebase() {
        base = snapshot();
    }

    /** The nodes that are somewhere else than in `before`: [[id, from x, from y, to x, to y]]. */
    function changes(before) {
        const moves = [];
        before.forEach((p, id) => {
            if (!graph.hasNode(id)) return;
            const a = graph.getNodeAttributes(id);
            if (!Number.isFinite(a.x) || !Number.isFinite(a.y)) return;
            if (Math.abs(a.x - p[0]) > MOVED || Math.abs(a.y - p[1]) > MOVED) moves.push([id, p[0], p[1], a.x, a.y]);
        });
        return moves;
    }

    const layoutLabel = moves => `layout “${app.getLayout()}” (${many(moves.length, "node")})`;

    /** A layout of this person is still moving the nodes and something else is about to: what it did so far is a step. */
    function flushLayout(override) {
        if (busy || inRender || skipSettle || !(override || layoutRunning())) return;
        const moves = changes(base);
        if (override) moves.forEach(m => { if (m[0] === override.id) { m[3] = override.x; m[4] = override.y; } });
        const real = moves.filter(m => Math.abs(m[3] - m[1]) > MOVED || Math.abs(m[4] - m[2]) > MOVED);
        if (real.length) commit(layoutLabel(real), [{ k: "pos", moves: real }]);
        rebase();
    }

    /** Whatever `fn` does to the places of the nodes (and to the items) is one step. Returns what `fn` returns. */
    function positions(label, fn) {
        if (busy || !visible()) return fn();
        flushLayout();
        const before = snapshot();
        begin(label);
        try { return fn(); } finally {
            const moves = changes(before);
            if (moves.length) record({ k: "pos", moves });
            end();
            if (!layoutRunning()) skipSettle = false;
            rebase();
        }
    }

    /** Where a node is for everyone (in a room), else here. */
    function placeNow(id) {
        const s = core.shared ? core.shared.pos(view(), id) : null;
        if (s) return s;
        const a = graph.getNodeAttributes(id);
        return [a.x, a.y];
    }

    /** Put nodes at one end of their move, those that are still at the other end. Returns how many. */
    function place(moves, back) {
        const ids = [];
        const todo = [];
        moves.forEach(m => {
            if (!graph.hasNode(m[0])) return;
            const now = placeNow(m[0]);
            const here = back ? [m[3], m[4]] : [m[1], m[2]];
            if (near(now[0], here[0]) && near(now[1], here[1])) todo.push(m);
        });
        if (!todo.length) return 0;
        if (layoutRunning()) { ui.stopLayout(); skipSettle = false; }
        todo.forEach(m => {
            graph.setNodeAttribute(m[0], "x", back ? m[1] : m[3]);
            graph.setNodeAttribute(m[0], "y", back ? m[2] : m[4]);
            ids.push(m[0]);
        });
        core.sharing.publish(ids);
        rebase();
        sigma.refresh();
        return ids.length;
    }

    // ── Undo, redo ──

    function applyOp(op, back) {
        if (op.k === "add") return back ? takeAway(op.entries.map(e => e.s.id)) : putBack(op.entries);
        if (op.k === "remove") return back ? putBack(op.entries) : takeAway(op.entries.map(e => e.s.id));
        if (op.k === "move") {
            const from = back ? op.after : op.before;
            const to = back ? op.before : op.after;
            const now = core.strokes().find(s => s.id === from.s.id);
            if (!now || !near(now.x, from.s.x) || !near(now.y, from.s.y)) return 0;
            takeAway([from.s.id]);
            return putBack([to]);
        }
        if (op.k === "pos") return place(op.moves, back);
        return 0;
    }

    function run(kind) {
        if (!visible() || group) return null;
        flushLayout();
        const st = stack();
        const from = kind === "undo" ? st.undo : st.redo;
        const to = kind === "undo" ? st.redo : st.undo;
        let done = null;
        while (from.length && !done) {
            const step = from.pop();
            let n = 0;
            busy = true;
            try {
                const ops = kind === "undo" ? step.ops.slice().reverse() : step.ops;
                ops.forEach(op => { n += applyOp(op, kind === "undo"); });
            } finally { busy = false; }
            // Nothing of it could be done (others changed the same things since): the step is dropped.
            if (n) { to.push(step); done = step.label; }
        }
        core.media.placeMedia();
        core.redraw();
        sigma.refresh();
        refresh();
        return done;
    }

    /** Take back the last step of this person on the canvas. Returns its label, or null when there was nothing to undo. */
    const undo = () => run("undo");
    /** Do the step that was undone last again. Returns its label, or null. */
    const redo = () => run("redo");

    /** The labels of the steps, the next one to be undone (or redone) first. */
    function history() {
        const st = stack();
        return { undo: st.undo.map(s => s.label).reverse(), redo: st.redo.map(s => s.label).reverse() };
    }

    /** From the keyboard, the buttons and the menu: do it and say what was done. */
    function act(kind) {
        if (!visible()) { notify("Undo on the canvas works in the network graph.", "info"); return; }
        const label = run(kind);
        if (label) notify(`${kind === "undo" ? "Undid" : "Redid"} on the canvas: ${label}.`, "info");
        else notify(kind === "undo" ? "Nothing to undo on the canvas. The document has its own undo: Ctrl+Z in the source editor." : "Nothing to redo on the canvas.", "info");
    }

    // ── What moves the nodes without telling: dragging (js/ui.js) and layouts (js/layouts.js) ──

    sigma.on("downNode", ({ node }) => {
        if (!ui.isDragMode() || !graph.hasNode(node)) { dragStart = null; return; }
        const a = graph.getNodeAttributes(node);
        dragStart = { id: node, x: a.x, y: a.y, running: layoutRunning() && !skipSettle };
    });
    ui.onNodeMoved(id => {
        const start = dragStart && dragStart.id === id ? dragStart : null;
        dragStart = null;
        if (busy || !visible() || !graph.hasNode(id)) return;
        const a = graph.getNodeAttributes(id);
        const from = start ? [start.x, start.y] : base.get(id);
        // The drag stopped a layout of mine: what the layout had done until then is its own step.
        if (start && start.running) flushLayout(start);
        skipSettle = false;
        if (from && (Math.abs(a.x - from[0]) > MOVED || Math.abs(a.y - from[1]) > MOVED)) record({ k: "pos", moves: [[id, from[0], from[1], a.x, a.y]] });
        rebase();
    });

    // The graph was built again (the document changed, another view): the layout that comes with it is not a step.
    function noteRender() {
        if (inRender) return;
        inRender = true;
        Promise.resolve().then(() => {
            inRender = false;
            skipSettle = layoutRunning();
            skipLayout = skipSettle ? app.getLayout() : "";
            rebase();
            refresh();
        });
    }
    graph.on("cleared", noteRender);
    graph.on("nodeAdded", noteRender);
    graph.on("nodeDropped", noteRender);

    // A layout has put the nodes somewhere else, and nothing was drawn again in this turn: someone asked
    // for it (the layout menu, ↺, an agent's arrange_graph, square links).
    ui.onLayoutSettled(() => {
        if (busy || inRender) return;
        if (skipSettle && app.getLayout() === skipLayout) { skipSettle = false; rebase(); return; }
        skipSettle = false;
        if (!visible()) { rebase(); return; }
        const moves = changes(base);
        if (moves.length) record({ k: "pos", moves }, layoutLabel(moves));
        rebase();
    });
    // Choosing a layout while the page's own is still running: the step starts from where the nodes are now.
    ["layout-menu", "reset-view"].forEach(id => {
        const b = document.getElementById(id);
        if (b) b.addEventListener("click", e => { if (skipSettle && (id === "reset-view" || (e.target.closest && e.target.closest(".layout-menu-item")))) { skipSettle = false; rebase(); } }, true);
    });

    // ── The two buttons, next to the drawing tools ──

    const box = el("div", "canvas-undo");
    box.id = "canvas-undo-box";
    const button = (kind, sign) => {
        const b = el("button", "canvas-undo-btn", sign);
        b.type = "button";
        b.id = `canvas-${kind}`;
        b.addEventListener("click", e => { e.stopPropagation(); act(kind); });
        box.appendChild(b);
        return b;
    };
    const undoBtn = button("undo", "↶");
    const redoBtn = button("redo", "↷");
    const drawBtn = document.getElementById("toggle-draw");
    if (drawBtn && drawBtn.parentNode) drawBtn.parentNode.insertBefore(box, drawBtn.nextSibling); else container.appendChild(box);

    /** What the tooltip of a button says: { undo, redo } texts and whether there is a step. */
    function hints() {
        const st = stack();
        const u = st.undo[st.undo.length - 1];
        const r = st.redo[st.redo.length - 1];
        return {
            canUndo: Boolean(u), canRedo: Boolean(r),
            undo: u ? `Undo: ${u.label}` : "Nothing to undo on the canvas",
            redo: r ? `Redo: ${r.label}` : "Nothing to redo on the canvas",
            note: NOTE,
        };
    }

    function refresh() {
        const h = hints();
        // Not over the box diagram or a CONSTRUCT result: the canvas is not shown there.
        undoBtn.disabled = !h.canUndo || !visible();
        redoBtn.disabled = !h.canRedo || !visible();
        undoBtn.title = `${h.undo} (Ctrl+Z on the graph). ${NOTE}.`;
        redoBtn.title = `${h.redo} (Ctrl+Shift+Z or Ctrl+Y on the graph). ${NOTE}.`;
        undoBtn.setAttribute("aria-label", h.undo);
        redoBtn.setAttribute("aria-label", h.redo);
    }

    // ── The keyboard: Ctrl/Cmd+Z, Ctrl/Cmd+Shift+Z, Ctrl+Y, when the graph area was used last and the
    //    keys are not typed into a field or the source editor (those keep their own undo). ──

    document.addEventListener("pointerdown", e => {
        onGraph = container.contains(e.target);
        // The pen and the eraser keep the click from moving the focus: a source editor or a field elsewhere on the
        // page would still get the keys (and Ctrl+Z would undo the document). Working on the graph takes the focus.
        const a = document.activeElement;
        if (onGraph && (e.target === core.ink || core.sigmaContainer.contains(e.target)) && a && a !== document.body && !container.contains(a) && typeof a.blur === "function") a.blur();
    }, true);
    document.addEventListener("focusin", e => { if (e.target !== document.body) onGraph = container.contains(e.target); }, true);
    document.addEventListener("keydown", e => {
        if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
        const k = String(e.key || "").toLowerCase();
        if (k !== "z" && k !== "y") return;
        const t = e.target;
        if (t && t.closest && t.closest(".CodeMirror, input, textarea, select, [contenteditable='true'], [contenteditable='']")) return;
        if (!onGraph || !visible() || document.querySelector(".modal-overlay:not(.hidden)")) return;
        const kind = k === "y" || e.shiftKey ? "redo" : "undo";
        // In a room these keys, outside a field, undo my changes of the document (collab/client.js). That stays
        // so while the canvas has no step of mine to undo (or redo); with one, the key is the canvas's alone.
        if (core.shared && !stack()[kind].length) return;
        e.preventDefault();
        e.stopPropagation();
        act(kind);
    }, true);

    rebase();
    refresh();

    return { undo, redo, history, hints, act, reset, refresh, begin, end, grouped, positions, entry, entries, added, removed, moved, rebase, flushLayout, noteRender };
}
