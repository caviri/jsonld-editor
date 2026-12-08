/* ==============================================
   JSON-LD Graph Visualization — Focus on a part of the graph
   ==============================================

   Finding your way in a big graph: show only a part of it.

     neighbourhood   the selected node(s) and what is 1, 2 or 3 links away
                     (the direction of a link does not count);
     path            the shortest path between two nodes, again whatever the
                     direction of the links. When several paths are as short,
                     all of them (up to MAX_PATHS).

   A bar on the graph says what is shown and brings the whole graph back.

   This is a view over the sidebar's checkboxes, not a second way of hiding:
   it is a view filter of js/ui.js (ui.addViewFilter), so a type or a named
   graph that is unchecked stays hidden, and the focus is worked out inside
   what the checkboxes leave (a path does not go through a hidden node). It is
   worked out again when a checkbox or the document changes. Nothing here
   changes the document.

   Labels of nodes are only inserted with textContent.
*/

function createGraphFocus(app, deps) {
    const { ui, graph, sigma, notify } = deps;
    const container = document.getElementById("graph-container");
    const MAX_DEPTH = 3;
    const MAX_PATHS = 12;

    let focus = null;          // { kind: "neighbourhood", seeds, depth } | { kind: "path", ends: [a, b] }
    let shown = null;          // what it gives now: { nodes: Set, edges: Set | null, … }
    let cameraBefore = null;   // where the view was before the focus
    let refreshing = false;
    let offered = null;        // what the right-click menu offered last: { node, seeds, pair }

    const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;
    const labelOf = id => {
        const text = String((graph.hasNode(id) && graph.getNodeAttribute(id, "label")) || id);
        return text.length > 40 ? `${text.slice(0, 39)}…` : text;
    };

    // ── What a focus shows ──

    /** Who is next to whom among the nodes the checkboxes leave, whatever the direction of the links. */
    function adjacency() {
        const next = new Map();
        graph.forEachNode(id => { if (!ui.isFilteredOut(id)) next.set(id, new Set()); });
        graph.forEachEdge((edge, attrs, source, target) => {
            if (source === target || !next.has(source) || !next.has(target)) return;
            next.get(source).add(target);
            next.get(target).add(source);
        });
        return next;
    }

    /** How many links away every reachable node is from the start nodes (at most `limit` links). */
    function distances(next, starts, limit = Infinity) {
        const dist = new Map();
        let frontier = [];
        starts.forEach(id => { if (next.has(id) && !dist.has(id)) { dist.set(id, 0); frontier.push(id); } });
        for (let d = 1; frontier.length && d <= limit; d++) {
            const reached = [];
            frontier.forEach(id => next.get(id).forEach(other => { if (!dist.has(other)) { dist.set(other, d); reached.push(other); } }));
            frontier = reached;
        }
        return dist;
    }

    function neighbourhoodOf(f) {
        const seeds = f.seeds.filter(id => graph.hasNode(id));
        if (!seeds.length) return null;
        const next = adjacency();
        const dist = distances(next, seeds, f.depth);
        return { nodes: new Set(dist.keys()), edges: null, seeds, seedsOut: seeds.filter(id => !next.has(id)).length };
    }

    function pathOf(f) {
        const [a, b] = f.ends;
        if (!graph.hasNode(a) || !graph.hasNode(b)) return null;
        const next = adjacency();
        const ends = new Set([a, b].filter(id => next.has(id)));
        const none = { nodes: ends, edges: new Set(), none: true, endsOut: 2 - ends.size };
        if (ends.size < 2) return none;
        const fromA = distances(next, [a]);
        if (!fromA.has(b)) return none;
        const length = fromA.get(b);
        const fromB = distances(next, [b]);
        // A node is on a shortest path when its two distances add up to the path's length.
        const on = id => fromA.has(id) && fromB.has(id) && fromA.get(id) + fromB.get(id) === length;
        const layers = [];
        fromA.forEach((d, id) => { if (on(id)) (layers[d] = layers[d] || []).push(id); });
        // How many shortest paths there are (counted layer by layer).
        const count = new Map([[a, 1]]);
        for (let d = 1; d <= length; d++) {
            layers[d].forEach(id => {
                let n = 0;
                next.get(id).forEach(other => { if (on(other) && fromA.get(other) === d - 1) n += count.get(other) || 0; });
                count.set(id, n);
            });
        }
        const paths = count.get(b);
        let nodes = new Set();
        let steps = null;      // the pairs "from to" that are shown, when not every shortest path is
        if (paths <= MAX_PATHS) {
            layers.forEach(layer => layer.forEach(id => nodes.add(id)));
        } else {
            steps = new Set();
            let taken = 0;
            const walk = trail => {
                if (taken >= MAX_PATHS) return;
                const last = trail[trail.length - 1];
                if (last === b) {
                    taken += 1;
                    trail.forEach((id, i) => { nodes.add(id); if (i) { steps.add(`${trail[i - 1]} ${id}`); steps.add(`${id} ${trail[i - 1]}`); } });
                    return;
                }
                next.get(last).forEach(other => { if (on(other) && fromA.get(other) === fromA.get(last) + 1) walk(trail.concat(other)); });
            };
            walk([a]);
        }
        const edges = new Set();
        graph.forEachEdge((edge, attrs, source, target) => {
            if (!nodes.has(source) || !nodes.has(target) || Math.abs(fromA.get(source) - fromA.get(target)) !== 1) return;
            if (steps && !steps.has(`${source} ${target}`)) return;
            edges.add(edge);
        });
        return { nodes, edges, length, paths, pathsShown: Math.min(paths, MAX_PATHS) };
    }

    const compute = f => (f.kind === "path" ? pathOf(f) : neighbourhoodOf(f));

    const sameSet = (p, q) => (!p && !q) || (Boolean(p) && Boolean(q) && p.size === q.size && [...p].every(x => q.has(x)));

    // ── The view filter (js/ui.js) ──

    ui.addViewFilter({
        node: id => Boolean(shown) && !shown.nodes.has(id),
        edge: id => Boolean(shown && shown.edges) && !shown.edges.has(id),
    });

    function refresh() {
        refreshing = true;
        try { ui.refreshVisibility(); } finally { refreshing = false; }
    }

    // ── The bar on the graph ──

    const bar = document.createElement("div");
    bar.id = "graph-focus-bar";
    bar.setAttribute("role", "status");
    bar.hidden = true;
    const barText = document.createElement("span");
    barText.className = "graph-focus-text";
    const barDepth = document.createElement("span");
    barDepth.className = "graph-focus-depth";
    barDepth.setAttribute("role", "group");
    barDepth.setAttribute("aria-label", "How many links away");
    const depthButtons = [];
    for (let d = 1; d <= MAX_DEPTH; d++) {
        const b = document.createElement("button");
        b.type = "button";
        b.textContent = String(d);
        b.title = d === 1 ? "What is one link away" : `What is up to ${d} links away`;
        b.setAttribute("aria-label", b.title);
        b.addEventListener("click", () => { if (focus && focus.kind === "neighbourhood") neighbourhood(focus.seeds, d); });
        barDepth.appendChild(b);
        depthButtons.push(b);
    }
    const barBack = document.createElement("button");
    barBack.type = "button";
    barBack.className = "graph-focus-back";
    barBack.textContent = "✕ Whole graph";
    barBack.title = "Show the whole graph again (the checkboxes on the left stay as they are)";
    barBack.addEventListener("click", () => clear());
    bar.append(barText, barDepth, barBack);
    if (container) container.appendChild(bar);

    /** What is shown, in words (the bar; the agent tool's answer). */
    function describe() {
        if (!focus || !shown) return "";
        const visible = shown.nodes.size;
        if (focus.kind === "path") {
            const [a, b] = focus.ends;
            if (shown.none) return `No path between ${labelOf(a)} and ${labelOf(b)} with the filters as they are`;
            const many = shown.paths > 1 ? ` · ${shown.paths > shown.pathsShown ? `${shown.pathsShown} of ${shown.paths}` : shown.paths} shortest paths` : "";
            return `Path between ${labelOf(a)} and ${labelOf(b)} · ${plural(shown.length, "link")} · ${plural(visible, "node")}${many}`;
        }
        const of = shown.seeds.length === 1 ? labelOf(shown.seeds[0]) : plural(shown.seeds.length, "node");
        const out = shown.seedsOut ? (shown.seedsOut === shown.seeds.length ? " · hidden by the filters on the left" : ` · ${shown.seedsOut} of them hidden by the filters`) : "";
        return `Neighbourhood of ${of} · ${plural(focus.depth, "link")} · ${plural(visible, "node")}${out}`;
    }

    function renderBar() {
        bar.hidden = !focus;
        if (container) container.classList.toggle("graph-focused", Boolean(focus));
        if (!focus) return;
        barText.textContent = describe();
        const hood = focus.kind === "neighbourhood";
        barDepth.hidden = !hood;
        depthButtons.forEach((b, i) => {
            const on = hood && focus.depth === i + 1;
            b.classList.toggle("active", on);
            b.setAttribute("aria-pressed", on ? "true" : "false");
        });
    }

    // ── The camera: over what is shown, and back ──

    function frame() {
        if (!shown || !shown.nodes.size || app.isDiagram() || typeof sigma.viewportToFramedGraph !== "function") return;
        const { width, height } = sigma.getDimensions();
        if (!(width > 0 && height > 0)) return;
        let x0 = Infinity; let y0 = Infinity; let x1 = -Infinity; let y1 = -Infinity;
        shown.nodes.forEach(id => {
            if (!graph.hasNode(id)) return;
            const a = graph.getNodeAttributes(id);
            const p = sigma.graphToViewport({ x: a.x, y: a.y });
            if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) return;
            x0 = Math.min(x0, p.x); x1 = Math.max(x1, p.x); y0 = Math.min(y0, p.y); y1 = Math.max(y1, p.y);
        });
        if (!Number.isFinite(x0)) return;
        const camera = sigma.getCamera();
        const state = camera.getState();
        const centre = sigma.viewportToFramedGraph({ x: (x0 + x1) / 2, y: (y0 + y1) / 2 });
        // Room for the labels and the bar around the nodes.
        // (fit: the part of the window they take now; above 1 they do not fit.)
        const fit = Math.max((x1 - x0) / Math.max(60, width - 220), (y1 - y0) / Math.max(60, height - 200));
        const ratio = Math.max(0.25, Math.min(1.5, state.ratio * fit));
        camera.animate({ x: centre.x, y: centre.y, ratio }, { duration: 400 });
    }

    // ── Setting, changing and leaving the focus ──

    function apply(next, result) {
        if (!focus) cameraBefore = sigma.getCamera().getState();
        focus = next;
        shown = result;
        // A selection greys what is not next to it: what is shown now keeps its colours.
        ui.setDimming(false);
        refresh();
        renderBar();
        frame();
    }

    /**
     * Show only these nodes and what is up to `depth` links away from them.
     * → { ok, nodes, depth, seeds, text } or { ok: false, error }.
     */
    function neighbourhood(ids, depth = 1) {
        const seeds = [...new Set((Array.isArray(ids) ? ids : [ids]).filter(id => id && graph.hasNode(id)))];
        if (!seeds.length) return { ok: false, error: "None of these nodes is in the graph on screen." };
        const d = Math.round(Number(depth));
        if (!(d >= 1 && d <= MAX_DEPTH)) return { ok: false, error: `The depth is 1, 2 or ${MAX_DEPTH} links.` };
        const next = { kind: "neighbourhood", seeds, depth: d };
        const result = neighbourhoodOf(next);
        if (!result.nodes.size) return { ok: false, error: `${seeds.length === 1 ? `${labelOf(seeds[0])} is` : "These nodes are"} hidden by the filters on the left (types, named graphs): check them again first.` };
        apply(next, result);
        return { ok: true, kind: "neighbourhood", seeds, depth: d, nodes: [...result.nodes], text: describe() };
    }

    /**
     * Show only the shortest path(s) between two nodes, whatever the direction of the links.
     * → { ok, length, paths, pathsShown, nodes, text } or { ok: false, error } (the same node twice, not on screen, not connected).
     */
    function path(a, b) {
        if (!a || !b || !graph.hasNode(a) || !graph.hasNode(b)) return { ok: false, error: "Both nodes must be in the graph on screen." };
        if (a === b) return { ok: false, error: "A path needs two different nodes." };
        const next = { kind: "path", ends: [a, b] };
        const result = pathOf(next);
        if (result.none) {
            const error = result.endsOut
                ? `${labelOf(ui.isFilteredOut(a) ? a : b)} is hidden by the filters on the left (types, named graphs): check them again first.`
                : `There is no path between ${labelOf(a)} and ${labelOf(b)}: no chain of links joins them${anyFilteredOut() ? " in what the filters on the left leave" : ""}.`;
            return { ok: false, error, connected: false };
        }
        apply(next, result);
        return { ok: true, kind: "path", ends: [a, b], length: result.length, paths: result.paths, pathsShown: result.pathsShown, nodes: [...result.nodes], text: describe() };
    }

    function anyFilteredOut() {
        return graph.someNode ? graph.someNode(id => ui.isFilteredOut(id)) : graph.nodes().some(id => ui.isFilteredOut(id));
    }

    /** Back to the whole graph. Returns whether there was a focus. */
    function clear(opts = {}) {
        if (!focus) return false;
        focus = null;
        shown = null;
        const camera = cameraBefore;
        cameraBefore = null;
        ui.setDimming(true);
        refresh();
        renderBar();
        if (camera && opts.camera !== false && !app.isDiagram()) sigma.getCamera().animate(camera, { duration: 400 });
        return true;
    }

    /** The checkboxes or the document changed: work the focus out again. */
    function update() {
        if (!focus) return;
        const result = compute(focus);
        if (!result) { clear({ camera: false }); return; }      // its nodes are not in this graph any more
        const changed = !sameSet(result.nodes, shown.nodes) || !sameSet(result.edges, shown.edges);
        shown = result;
        if (changed) refresh();
        renderBar();
    }

    ui.onFiltersChange(() => { if (!refreshing) update(); });

    // "Reset view" (js/ui.js) checks every type again and lays the graph out: the whole graph too.
    const reset = document.getElementById("reset-view");
    if (reset) reset.addEventListener("click", () => clear({ camera: false }));

    // ── Where a person finds it ──

    function say(result) {
        if (!result.ok) notify(result.error, result.connected === false ? "info" : "warning");
        return result;
    }

    // Next to the buttons of the selected node(s), in the details panel.
    ui.addActionExtension((ids, box) => {
        const nodes = ids.filter(id => graph.hasNode(id));
        if (!nodes.length) return;
        const group = document.createElement("span");
        group.className = "graph-focus-actions dynamic";
        const label = document.createElement("span");
        label.className = "graph-focus-actions-label";
        label.textContent = "Show only the neighbourhood";
        label.title = nodes.length === 1
            ? "Hide everything except this node and what is 1, 2 or 3 links away from it"
            : `Hide everything except these ${nodes.length} nodes and what is 1, 2 or 3 links away from them`;
        group.appendChild(label);
        for (let d = 1; d <= MAX_DEPTH; d++) {
            const b = document.createElement("button");
            b.type = "button";
            b.className = "node-action-btn graph-focus-depth-btn";
            b.textContent = String(d);
            b.title = d === 1 ? "What is one link away" : `What is up to ${d} links away`;
            b.setAttribute("aria-label", `Show only the neighbourhood: ${plural(d, "link")}`);
            b.addEventListener("click", () => say(neighbourhood(nodes, d)));
            group.appendChild(b);
        }
        box.appendChild(group);
        if (nodes.length === 2) {
            const p = document.createElement("button");
            p.type = "button";
            p.className = "node-action-btn dynamic graph-focus-path-btn";
            p.textContent = "Show the path between them";
            p.title = "The shortest chain of links from one to the other, whatever their direction; everything else is hidden";
            p.addEventListener("click", () => say(path(nodes[0], nodes[1])));
            box.appendChild(p);
        }
    });

    // In the right-click menu of a node (js/canvas.js reads ui.nodeActions()). The menu selects the
    // node before it runs the action, so what was selected when the menu opened is kept here.
    ui.addNodeActions((nodeId) => {
        const selected = ui.getSelectedNodes().filter(id => graph.hasNode(id));
        const others = selected.filter(id => id !== nodeId);
        const seeds = selected.length > 1 && selected.includes(nodeId) ? selected : [nodeId];
        const pair = others.length === 1 ? [others[0], nodeId] : null;
        offered = { node: nodeId, seeds, pair };
        const of = seeds.length > 1 ? `the ${seeds.length} selected nodes` : "this node";
        const actions = [];
        for (let d = 1; d <= MAX_DEPTH; d++) {
            actions.push({ id: `graph-focus:${d}`, label: `Show only the neighbourhood · ${plural(d, "link")}`, title: `Hide everything except ${of} and what is ${d === 1 ? "one link" : `up to ${d} links`} away` });
        }
        if (pair) actions.push({ id: "graph-focus:path", label: `Show the path from ${labelOf(pair[0])}`, title: "The shortest chain of links between the selected node and this one, whatever their direction; everything else is hidden" });
        if (focus) actions.push({ id: "graph-focus:clear", label: "Show the whole graph again", title: "Leave the neighbourhood or the path" });
        return actions;
    }, (actionId, nodeId) => {
        if (!/^graph-focus:/.test(actionId)) return false;
        const what = actionId.slice("graph-focus:".length);
        const mine = offered && offered.node === nodeId ? offered : { node: nodeId, seeds: [nodeId], pair: null };
        if (what === "clear") clear();
        else if (what === "path") { if (mine.pair) say(path(mine.pair[0], mine.pair[1])); }
        else say(neighbourhood(mine.seeds, Number(what)));
        return true;
    });

    return {
        neighbourhood,
        path,
        clear,
        /** After every render (js/app.js): the graph may have other nodes and links now. */
        update,
        /** What is shown now: null, or { kind, seeds | ends, depth | length, paths, nodes: [ids], text }. */
        current: () => {
            if (!focus || !shown) return null;
            const base = { kind: focus.kind, nodes: [...shown.nodes], text: describe() };
            return focus.kind === "path"
                ? Object.assign(base, { ends: focus.ends.slice(), connected: !shown.none, length: shown.none ? null : shown.length, paths: shown.paths || 0, pathsShown: shown.pathsShown || 0 })
                : Object.assign(base, { seeds: focus.seeds.slice(), depth: focus.depth });
        },
        isActive: () => Boolean(focus),
        MAX_DEPTH,
        MAX_PATHS,
    };
}
