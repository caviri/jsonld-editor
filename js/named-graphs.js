/* ==============================================
   JSON-LD Graph Visualization — Named graphs
   ==============================================

   JSON-LD 1.1 writes an RDF named graph as a node object that has a @graph
   (and usually an @id: the graph's name). JsonLd.buildModel records, for every
   node, the graphs it is described in (`node.graphs`: a name, or null for the
   default graph) and the document's graph names (`model.graphs`).

   This module shows them: a "Named graphs" section in the sidebar (one row per
   graph and one for the default graph, with a node count and a checkbox that
   shows or hides its nodes) and the node's graph in the details panel. The
   section does not exist for a document without named graphs.

   Nothing here changes the document: hiding a graph is a view filter, like
   the type filters (ui.setVisibilityFilter).
*/

function createNamedGraphs(app, deps) {
    const { ui, graph } = deps;
    const section = document.getElementById("named-graphs-section");
    const list = document.getElementById("named-graphs");

    const DEFAULT = "";                 // the default graph's key (a graph name is never empty)
    const hidden = new Set();           // keys of the graphs whose nodes are hidden
    let lastFile = null;
    let indexed = null;                 // the model the index was made from
    let index = { graphs: [], byNode: new Map(), named: 0 };

    const keyOf = id => (id === null || id === undefined || id === "default" ? DEFAULT : String(id));
    const described = node => !(node.definitions === 0 && node.props.size === 0 && node.types.length === 0);

    /** The graphs of the current document and where each node is, from the model (made once per model). */
    function current() {
        const model = app.getModel();
        if (model === indexed) return index;
        indexed = model;
        const names = (model && model.graphs) || [];
        const byKey = new Map([[DEFAULT, { id: null, key: DEFAULT, label: "default graph", nodeIds: [] }]]);
        names.forEach(name => {
            byKey.set(name, { id: name, key: name, label: JsonLd.isBlankId(name) ? name : JsonLd.compactIri(model.context, name), nodeIds: [] });
        });
        const byNode = new Map();
        if (model) {
            model.order.forEach(id => {
                const node = model.nodes.get(id);
                if (!node || !described(node)) return;
                const keys = (node.graphs && node.graphs.length ? node.graphs : [null]).map(keyOf).filter(k => byKey.has(k));
                if (!keys.length) keys.push(DEFAULT);
                byNode.set(id, keys);
                keys.forEach(k => byKey.get(k).nodeIds.push(id));
            });
        }
        // A graph that is no longer in the document is no longer hidden.
        [...hidden].forEach(k => { if (!byKey.has(k) || !names.length) hidden.delete(k); });
        index = { graphs: [...byKey.values()], byNode, named: names.length };
        return index;
    }

    const active = () => current().named > 0 && !(app.isPreview && app.isPreview());

    /** The view filter: a node is hidden when every graph it is described in is hidden. */
    function isHidden(nodeId) {
        if (!hidden.size || !active()) return false;
        const byNode = index.byNode;
        const off = keys => keys.every(k => hidden.has(k));
        const keys = byNode.get(nodeId);
        if (keys) return off(keys);
        // Not described in the document (an external IRI, a class that is only used):
        // it goes when everything it is linked to has gone.
        let any = false;
        let allOff = true;
        graph.forEachNeighbor(nodeId, other => {
            const k = byNode.get(other);
            if (!k) return;
            any = true;
            if (!off(k)) allOff = false;
        });
        return any && allOff;
    }

    function el(tag, cls, text) {
        const e = document.createElement(tag);
        if (cls) e.className = cls;
        if (text !== undefined) e.textContent = text;
        return e;
    }

    function renderList() {
        if (!section || !list) return;
        const show = active();
        section.hidden = !show;
        list.textContent = "";
        if (!show) return;
        current().graphs.forEach(g => {
            const row = el("label", "filter-item named-graph-item");
            if (g.id === null) row.classList.add("named-graph-default");
            row.title = g.id === null
                ? "What is said outside any named graph"
                : g.id;
            const box = el("input", "filter-checkbox");
            box.type = "checkbox";
            box.checked = !hidden.has(g.key);
            box.dataset.graph = g.key;
            box.setAttribute("aria-label", `Show the nodes of ${g.label}`);
            const count = el("span", "filter-count", String(g.nodeIds.length));
            count.title = `${g.nodeIds.length} node${g.nodeIds.length === 1 ? "" : "s"} described in this graph`;
            const find = el("button", "named-graph-find", "◎");
            find.type = "button";
            find.title = "Select this graph's nodes and zoom to them";
            find.setAttribute("aria-label", `Select the nodes of ${g.label}`);
            find.disabled = hidden.has(g.key) || !g.nodeIds.length;
            find.addEventListener("click", e => { e.preventDefault(); e.stopPropagation(); app.showOnGraph(g.nodeIds); });
            row.appendChild(box);
            row.appendChild(el("span", "filter-label named-graph-label", g.label));
            row.appendChild(count);
            row.appendChild(find);
            list.appendChild(row);
        });
    }

    function setVisible(id, visible) {
        const key = keyOf(id);
        if (!active() || !current().graphs.some(g => g.key === key)) return false;
        if (visible === false) hidden.add(key); else hidden.delete(key);
        renderList();
        ui.refreshVisibility();
        return true;
    }

    function showAll() {
        if (!hidden.size) return;
        hidden.clear();
        renderList();
        ui.refreshVisibility();
    }

    if (list) {
        list.addEventListener("change", e => {
            const box = e.target;
            if (!box.classList || !box.classList.contains("filter-checkbox")) return;
            setVisible(box.dataset.graph, box.checked);
        });
    }
    // "Reset view" shows every type again (js/ui.js): every graph too.
    const reset = document.getElementById("reset-view");
    if (reset) reset.addEventListener("click", showAll);

    ui.setVisibilityFilter(isHidden);

    // The node's graph in its details panel (only in a document that has named graphs).
    ui.addDetailsExtension((nodeId, container) => {
        if (!active()) return;
        const keys = index.byNode.get(nodeId);
        if (!keys) return;
        const graphs = index.graphs.filter(g => keys.includes(g.key));
        const item = el("div", "property-item named-graph-detail");
        item.appendChild(el("div", "property-key", graphs.length > 1 ? "Named graphs" : "Named graph"));
        const value = el("div", "property-value");
        graphs.forEach((g, i) => {
            if (i) value.appendChild(document.createTextNode(", "));
            const chip = el("span", g.id === null ? "named-graph-chip named-graph-chip-default" : "named-graph-chip", g.label);
            if (g.id !== null) chip.title = g.id;
            value.appendChild(chip);
        });
        item.appendChild(value);
        container.appendChild(item);
    });

    return {
        /** After every render: the document may have other graphs now. */
        update() {
            // Another document starts with everything shown, also when it has a graph of the same name.
            const name = app.getFileName ? app.getFileName() : null;
            if (name !== lastFile) { const had = hidden.size > 0; lastFile = name; hidden.clear(); if (had && ui.refreshVisibility) ui.refreshVisibility(); }
            current();
            renderList();
        },
        /** [{ id, label, nodes, visible }] — id is the graph's IRI (or blank node label), null for the default graph. Empty without named graphs. */
        list: () => (current().named ? index.graphs.map(g => ({ id: g.id, label: g.label, nodes: g.nodeIds.length, visible: !hidden.has(g.key) })) : []),
        /** The ids of the nodes described in a graph (null or "default": the default graph). */
        nodesOf: id => { const g = current().graphs.find(x => x.key === keyOf(id)); return g ? g.nodeIds.slice() : []; },
        /** The graphs a node is described in: IRIs, null for the default graph. */
        graphsOf: nodeId => (current().byNode.get(nodeId) || []).map(k => (k === DEFAULT ? null : k)),
        /** Show or hide a graph's nodes; false when the document has no such graph. */
        setVisible,
        showAll,
        isActive: active,
    };
}
