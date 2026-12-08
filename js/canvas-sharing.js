/* ==============================================
   JSON-LD Graph Visualization — Canvas: the same canvas for everyone
   ==============================================

   A part of the canvas tools (js/canvas.js builds `core` and calls this).

   Where the nodes are (a new one where the right-click menu was opened; in a
   shared session the same places for everyone), everyone's mouse, and "cast
   my view". core.shared is the session's adapter (collab/client.js), or null
   when editing alone: it changes, so it is read from `core` every time.

   Names of other people are only inserted with textContent.
*/

function createCanvasSharing(core) {
    const { app, graph, sigma, ui, notify, container, cursorLayer, castBox, view, visible, toGraph, toView, round, localPoint, el, redraw } = core;
    let pending = null;                // where the next new node goes: { x, y, v, at }
    let placed = [];
    let lastCast = null;               // my view before someone cast theirs

    // ── Where nodes are: new ones where the menu was, and the same for everyone ──

    ui.setPlacementProvider(id => {
        const v = view();
        noticeDocument();
        // In a room: where the others have it. Alone: where it was when this document was open before.
        const s = core.shared ? core.shared.pos(v, id) : core.views.place(v, id);
        if (s) return { x: s[0], y: s[1] };
        if (pending && pending.v === v && Date.now() - pending.at < 300000) {
            const p = pending;
            pending = null;
            placed.push(id);
            return { x: p.x, y: p.y };
        }
        return null;
    });

    function positions(ids) {
        const out = new Map();
        (ids || graph.nodes()).forEach(id => {
            if (!graph.hasNode(id)) return;
            const a = graph.getNodeAttributes(id);
            if (Number.isFinite(a.x) && Number.isFinite(a.y)) out.set(id, [round(a.x), round(a.y)]);
        });
        return out;
    }

    /** Tell the others where my nodes are (after a layout, a drag, a placed node). Alone: keep the places for this document. */
    function publish(ids) {
        if (!visible()) return;
        if (core.shared) core.shared.setPos(view(), positions(ids)); else core.views.keepPlaces(ids);
    }

    // ── Alone: the nodes come back to where they were when this document (and graph view) was shown before.
    //    Opening a document or changing the graph view lays the graph out again: the kept places are put
    //    back once that is over, unless the person chose the layout themselves in the meantime. ──

    let shownKey = null;               // the document and graph view the places on screen belong to
    let restoring = 0;                 // 1: the page is still drawing what was opened · 2: its force layout is still running
    const layoutRunning = () => { const b = document.getElementById("stop-layout"); return Boolean(b && b.style.display !== "none"); };

    function adoptKept() {
        const v = view();
        let moved = 0;
        graph.forEachNode((id, a) => {
            const s = core.views.place(v, id);
            if (s && (Math.abs(s[0] - a.x) > 0.05 || Math.abs(s[1] - a.y) > 0.05)) { graph.setNodeAttribute(id, "x", s[0]); graph.setNodeAttribute(id, "y", s[1]); moved += 1; }
        });
        if (moved) sigma.refresh();
        if (moved && core.undo) core.undo.rebase();        // not a step to undo
    }

    /** Another document or graph view is being drawn: are there places kept for it? */
    function noticeDocument() {
        if (core.shared) { shownKey = null; restoring = 0; return; }
        const key = `${core.state.fileName || "document"}${core.NL}${view()}`;
        if (key === shownKey) return;
        shownKey = key;
        restoring = !app.isPreview() && core.views.hasPlaces(view()) ? 1 : 0;
        if (!restoring) return;
        // After the page has finished drawing it (its own layout runs first, in the same turn).
        setTimeout(() => {
            if (restoring !== 1 || core.shared || key !== shownKey) return;
            const v = view();
            const all = graph.nodes().every(id => Boolean(core.views.place(v, id)));
            if (layoutRunning() && !all) { restoring = 2; return; }   // nodes that are new since then are still finding a place
            if (layoutRunning()) ui.stopLayout();
            restoring = 0;
            if (!visible()) return;
            adoptKept();
            core.views.keepPlaces();
        }, 0);
    }

    /** The others moved nodes: put mine in the same places. */
    function adoptPositions() {
        if (!core.shared) return;
        if (core.undo) core.undo.flushLayout();            // a layout of mine they are about to stop: what it did is a step
        const v = view();
        let moved = 0;
        graph.forEachNode((id, a) => {
            if (id === ui.draggedNode()) return;
            const s = core.shared.pos(v, id);
            if (s && (Math.abs(s[0] - a.x) > 0.05 || Math.abs(s[1] - a.y) > 0.05)) {
                graph.setNodeAttribute(id, "x", s[0]);
                graph.setNodeAttribute(id, "y", s[1]);
                moved += 1;
            }
        });
        if (moved) { ui.stopLayout(); sigma.refresh(); if (core.undo) core.undo.rebase(); }   // their moves are not mine to undo
    }

    // A layout I caused is sent to the others. One caused by someone else's edit is not:
    // their places arrive and mine follow; only nodes nobody placed are filled in.
    let remoteRender = false;
    let gapTimer = null;
    function fillGaps() {
        if (!core.shared || !visible()) return;
        const v = view();
        const ids = graph.nodes().filter(id => !core.shared.pos(v, id));
        if (ids.length) publish(ids);
    }
    ui.onLayoutSettled(() => {
        if (!core.shared) {
            // Alone: a layout of the page's own (a document was opened) gives way to the kept places;
            // any other is where the nodes are from now on.
            if (!visible()) return;
            if (restoring) adoptKept();
            if (restoring === 1) return;
            restoring = 0;
            core.views.keepPlaces();
            return;
        }
        if (!remoteRender) { publish(); return; }
        adoptPositions();
        clearTimeout(gapTimer);
        gapTimer = setTimeout(fillGaps, 600);
    });
    // Choosing a layout, stopping it or resetting the view is mine again.
    ["layout-menu", "stop-layout", "reset-view"].forEach(id => {
        const b = document.getElementById(id);
        if (b) b.addEventListener("click", () => { remoteRender = false; restoring = 0; }, true);
    });
    ui.onNodeMoved(id => publish([id]));

    function afterRender(opts = {}) {
        remoteRender = Boolean(opts.remote);
        noticeDocument();
        if (placed.length) { const ids = placed; placed = []; publish(ids); }
        placeCursors();
        redraw();
    }

    // ── Everyone's mouse ──

    const cursorEls = new Map();
    let lastSent = 0;
    let sendTimer = null;

    function sendCursor(c) {
        if (!core.shared) return;
        clearTimeout(sendTimer);
        const wait = 50 - (Date.now() - lastSent);
        const go = () => { lastSent = Date.now(); if (core.shared) core.shared.setCursor(c); };
        if (wait <= 0 || !c) go(); else sendTimer = setTimeout(go, wait);
    }

    container.addEventListener("pointermove", e => {
        if (!core.shared || !visible()) return;
        const p = localPoint(e);
        const g = toGraph(p.x, p.y);
        sendCursor({ x: round(g.x), y: round(g.y), v: view() });
    });
    container.addEventListener("pointerleave", () => sendCursor(null));

    function placeCursors() {
        const list = core.shared && visible() ? core.shared.cursors().filter(c => c.v === view()) : [];
        const seen = new Set();
        const r = container.getBoundingClientRect();
        list.forEach(c => {
            seen.add(c.key);
            let node = cursorEls.get(c.key);
            if (!node) {
                node = el("div", "remote-cursor");
                node.appendChild(el("span", "remote-cursor-arrow"));
                node.appendChild(el("span", "remote-cursor-name"));
                cursorLayer.appendChild(node);
                cursorEls.set(c.key, node);
            }
            node.style.setProperty("--cursor-color", c.user.color || "#64748b");
            node.lastChild.textContent = c.user.name;
            const p = toView(c.x, c.y);
            const inside = p.x >= -20 && p.y >= -20 && p.x <= r.width + 20 && p.y <= r.height + 20;
            node.style.display = inside ? "" : "none";
            node.style.transform = `translate(${p.x}px, ${p.y}px)`;
        });
        cursorEls.forEach((node, key) => { if (!seen.has(key)) { node.remove(); cursorEls.delete(key); } });
    }

    // ── Cast my view ──

    function modal(build) {
        const overlay = el("div", "modal-overlay");
        const box = el("div", "modal canvas-cast-modal");
        overlay.appendChild(box);
        const close = () => { overlay.remove(); document.removeEventListener("keydown", onKey, true); };
        const onKey = e => { if (e.key === "Escape") { e.stopPropagation(); close(); } };
        document.addEventListener("keydown", onKey, true);
        overlay.addEventListener("click", e => { if (e.target === overlay) close(); });
        build(box, close);
        document.body.appendChild(overlay);
    }

    /** Ask first, then show everyone in the room the graph as I see it. */
    function castView() {
        if (!core.shared) { notify("Casting a view needs a shared session.", "info"); return; }
        if (!visible()) { notify("Casting works in the network view: leave the box diagram first.", "info"); return; }
        const others = core.shared.people();
        if (!others.length) { notify("Nobody else is in this room right now.", "info"); return; }
        modal((box, close) => {
            box.appendChild(el("h2", "", "You are going to cast your view"));
            const names = others.map(o => o.name);
            box.appendChild(el("p", "modal-subtitle", `${names.length === 1 ? names[0] : `${names.length} people (${names.slice(0, 6).join(", ")}${names.length > 6 ? "…" : ""})`} will see the graph as you see it now: the same view (${view() === "schema" ? "schema" : "instances"}), zoom and place, with the nodes where you have them.`));
            box.appendChild(el("p", "modal-subtitle", "Their view moves once. They can go back to their own with one click, and nothing in the document changes."));
            const actions = el("div", "wb-actions");
            const go = el("button", "wb-btn primary", "Cast my view");
            go.type = "button";
            go.id = "cast-confirm";
            go.addEventListener("click", () => {
                close();
                publish();
                core.shared.cast({ v: view(), cam: sigma.getCamera().getState() });
                notify(`Your view was cast to ${names.length === 1 ? names[0] : `${names.length} people`}.`, "success");
            });
            const cancel = el("button", "wb-btn", "Cancel");
            cancel.type = "button";
            cancel.addEventListener("click", close);
            actions.appendChild(go);
            actions.appendChild(cancel);
            box.appendChild(actions);
            setTimeout(() => go.focus(), 30);
        });
    }

    /** Someone cast their view: go there, and offer the way back. */
    function receiveCast(cast) {
        if (!cast || !cast.cam) return;
        const before = { v: view(), cam: sigma.getCamera().getState(), diagram: app.isDiagram() };
        if (!lastCast) lastCast = before;
        if (app.isDiagram()) app.setDiagram(false);
        if (cast.v && cast.v !== view()) app.setView(cast.v);
        // After a change of view the graph is laid out again: wait for it.
        setTimeout(() => {
            adoptPositions();
            sigma.getCamera().animate({ x: cast.cam.x, y: cast.cam.y, ratio: cast.cam.ratio, angle: cast.cam.angle || 0 }, { duration: 500 });
        }, cast.v && cast.v !== before.v ? 350 : 0);
        castBox.innerHTML = "";
        castBox.hidden = false;
        castBox.appendChild(el("span", "", `${cast.user.name} cast their view to you.`));
        const back = el("button", "tool-btn", "Back to my view");
        back.type = "button";
        back.addEventListener("click", () => {
            const mine = lastCast;
            lastCast = null;
            castBox.hidden = true;
            if (!mine) return;
            if (mine.v !== view()) app.setView(mine.v);
            if (mine.diagram) app.setDiagram(true);
            setTimeout(() => sigma.getCamera().animate(mine.cam, { duration: 400 }), mine.v !== cast.v ? 350 : 0);
        });
        castBox.appendChild(back);
        const hide = el("button", "tool-btn", "✕");
        hide.type = "button";
        hide.title = "Stay here";
        hide.addEventListener("click", () => { castBox.hidden = true; lastCast = null; });
        castBox.appendChild(hide);
        clearTimeout(receiveCast.timer);
        receiveCast.timer = setTimeout(() => { castBox.hidden = true; lastCast = null; }, 20000);
    }

    // ── What the other parts ask ──

    /** The next new node goes here (graph coordinates): "Add here" in the right-click menu. */
    function placeNext(at) {
        pending = { x: at.x, y: at.y, v: view(), at: Date.now() };
    }

    /** The layout that comes next is my own doing: the others get it. */
    function layoutIsMine() {
        remoteRender = false;
        restoring = 0;
    }

    /** Forget a cast that was received (the session started or ended). */
    function resetCast() {
        lastCast = null;
        castBox.hidden = true;
    }

    return { publish, adoptPositions, afterRender, placeCursors, castView, receiveCast, placeNext, layoutIsMine, resetCast };
}
