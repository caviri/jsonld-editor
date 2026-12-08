/* ==============================================
   JSON-LD Graph Visualization — Layouts
   ============================================== */

/**
 * Create layout functions.
 * @param {object} graph - graphology Graph instance
 * @param {object} sigmaInstance - Sigma renderer instance
 * @returns {object} Layout functions and helpers
 */
function createLayouts(graph, sigmaInstance) {
    let forceAnimationId = null;
    let forceIterations = 0;
    let layoutRunning = false;
    let currentLayout = "areas";
    const stopLayoutBtn = document.getElementById("stop-layout");
    // Told when a layout has put the nodes where they stay (a shared session sends the places to the others).
    const settledListeners = new Set();
    const settled = () => settledListeners.forEach(fn => { try { fn(); } catch (err) { console.error(err); } });

    function stopForceAnimation() {
        if (forceAnimationId) {
            cancelAnimationFrame(forceAnimationId);
            forceAnimationId = null;
        }
        stopLayoutBtn.style.display = "none";
        layoutRunning = false;
    }

    /** Node ids grouped by display type, biggest groups first (ring order respected). */
    function groupsByType() {
        const groups = new Map();
        graph.forEachNode((nodeId, attrs) => {
            const type = attrs.nodeType || "Untyped";
            if (!groups.has(type)) groups.set(type, { ids: [], external: Boolean(attrs.external) });
            groups.get(type).ids.push(nodeId);
        });
        return [...groups.entries()].sort((a, b) =>
            (a[1].external - b[1].external) || b[1].ids.length - a[1].ids.length || a[0].localeCompare(b[0]));
    }

    const layouts = {
        force(opts = {}) {
            stopForceAnimation();
            forceIterations = 0;
            const count = graph.order;
            const maxIterations = opts.warm ? 80 : (count > 1500 ? 120 : count > 400 ? 200 : 300);
            stopLayoutBtn.style.display = "flex";
            layoutRunning = true;

            const nodes = [];
            const nodeIndex = {};
            graph.forEachNode((nodeId, attrs) => {
                nodeIndex[nodeId] = nodes.length;
                nodes.push({
                    id: nodeId,
                    x: Number.isFinite(attrs.x) && attrs.x !== 0 ? attrs.x : Math.random() * 500 - 250,
                    y: Number.isFinite(attrs.y) && attrs.y !== 0 ? attrs.y : Math.random() * 500 - 250,
                    vx: 0,
                    vy: 0,
                });
            });
            const edges = [];
            graph.forEachEdge((edgeId, attrs, source, target) => {
                if (source !== target) edges.push({ source: nodeIndex[source], target: nodeIndex[target] });
            });

            const repulsion = 5000;
            const attraction = 0.01;
            const gravity = 0.1;
            const damping = 0.9;
            const exact = nodes.length <= 400;
            const cellSize = 220;

            function repulse(a, b) {
                const dx = b.x - a.x;
                const dy = b.y - a.y;
                const dist2 = dx * dx + dy * dy || 1;
                const dist = Math.sqrt(dist2);
                const force = repulsion / dist2;
                const fx = (dx / dist) * force;
                const fy = (dy / dist) * force;
                a.vx -= fx; a.vy -= fy;
                b.vx += fx; b.vy += fy;
            }

            function simulateStep() {
                nodes.forEach(node => { node.vx *= damping; node.vy *= damping; });
                if (exact) {
                    for (let i = 0; i < nodes.length; i++) {
                        for (let j = i + 1; j < nodes.length; j++) repulse(nodes[i], nodes[j]);
                    }
                } else {
                    // Grid buckets: repulsion only between nearby nodes (O(n) per step).
                    const grid = new Map();
                    nodes.forEach(node => {
                        const key = `${Math.floor(node.x / cellSize)}|${Math.floor(node.y / cellSize)}`;
                        if (!grid.has(key)) grid.set(key, []);
                        grid.get(key).push(node);
                    });
                    grid.forEach((cell, key) => {
                        const [cx, cy] = key.split("|").map(Number);
                        for (let ox = 0; ox <= 1; ox++) {
                            for (let oy = -1; oy <= 1; oy++) {
                                if (ox === 0 && oy < 0) continue;
                                const other = ox === 0 && oy === 0 ? cell : grid.get(`${cx + ox}|${cy + oy}`);
                                if (!other) continue;
                                for (let i = 0; i < cell.length; i++) {
                                    for (let j = other === cell ? i + 1 : 0; j < other.length; j++) repulse(cell[i], other[j]);
                                }
                            }
                        }
                    });
                }
                edges.forEach(edge => {
                    const source = nodes[edge.source];
                    const target = nodes[edge.target];
                    const dx = target.x - source.x;
                    const dy = target.y - source.y;
                    const dist = Math.sqrt(dx * dx + dy * dy) || 1;
                    const force = dist * attraction;
                    const fx = (dx / dist) * force;
                    const fy = (dy / dist) * force;
                    source.vx += fx; source.vy += fy;
                    target.vx -= fx; target.vy -= fy;
                });
                nodes.forEach(node => {
                    node.vx -= node.x * gravity * 0.01;
                    node.vy -= node.y * gravity * 0.01;
                    // Clamp to keep the simulation stable on dense graphs.
                    const speed = Math.hypot(node.vx, node.vy);
                    if (speed > 60) { node.vx *= 60 / speed; node.vy *= 60 / speed; }
                    node.x += node.vx;
                    node.y += node.vy;
                });
            }

            function animateForce() {
                const iterationsPerFrame = nodes.length > 1500 ? 1 : 3;
                for (let k = 0; k < iterationsPerFrame && forceIterations < maxIterations; k++) {
                    simulateStep();
                    forceIterations++;
                }
                nodes.forEach(node => {
                    if (!graph.hasNode(node.id)) return;
                    graph.setNodeAttribute(node.id, "x", node.x);
                    graph.setNodeAttribute(node.id, "y", node.y);
                });
                sigmaInstance.refresh();
                if (forceIterations < maxIterations && layoutRunning) {
                    forceAnimationId = requestAnimationFrame(animateForce);
                } else {
                    stopLayoutBtn.style.display = "none";
                    layoutRunning = false;
                    settled();
                }
            }
            forceAnimationId = requestAnimationFrame(animateForce);
        },

        circular() {
            stopForceAnimation();
            const groups = groupsByType();
            const totalNodes = graph.order || 1;
            const radius = Math.max(200, totalNodes * 15);
            const anglePerNode = (2 * Math.PI) / totalNodes;
            let currentAngle = 0;
            groups.forEach(([, group]) => {
                group.ids.forEach(nodeId => {
                    graph.setNodeAttribute(nodeId, "x", radius * Math.cos(currentAngle));
                    graph.setNodeAttribute(nodeId, "y", radius * Math.sin(currentAngle));
                    currentAngle += anglePerNode;
                });
            });
        },

        radial() {
            stopForceAnimation();
            const groups = groupsByType();
            // The type with the most connections per node goes in the middle.
            const degreeOf = ids => ids.reduce((sum, id) => sum + graph.degree(id), 0) / Math.max(1, ids.length);
            const ordered = groups.filter(([, g]) => !g.external).sort((a, b) => degreeOf(b[1].ids) - degreeOf(a[1].ids))
                .concat(groups.filter(([, g]) => g.external));
            ordered.forEach(([, group], ring) => {
                const count = group.ids.length;
                const radius = ring === 0 ? (count > 1 ? 60 + count * 4 : 0) : 120 + ring * 140 + count * 2;
                group.ids.forEach((nodeId, i) => {
                    const angle = (2 * Math.PI * i) / count - Math.PI / 2 + ring * 0.3;
                    const jitter = ring === 0 ? 0 : (Math.random() - 0.5) * 30;
                    graph.setNodeAttribute(nodeId, "x", (radius + jitter) * Math.cos(angle));
                    graph.setNodeAttribute(nodeId, "y", (radius + jitter) * Math.sin(angle));
                });
            });
        },

        /**
         * Areas by class: every class gets its own round area, with its nodes packed
         * inside (the most connected in the middle). The areas are placed so that
         * classes with many links between them sit next to each other, and never
         * overlap. js/canvas.js draws the areas and the connections between them.
         */
        areas() {
            stopForceAnimation();
            const gap = 46;                      // distance between neighbours inside an area
            const groups = groupsByType().map(([type, g]) => {
                const ids = g.ids.slice().sort((a, b) => graph.degree(b) - graph.degree(a) || String(a).localeCompare(String(b)));
                return { type, ids, r: gap * 0.62 * Math.sqrt(ids.length) + 44, x: 0, y: 0 };
            });
            if (!groups.length) return;
            const of = new Map();
            groups.forEach((g, i) => g.ids.forEach(id => of.set(id, i)));
            const weight = new Map();
            graph.forEachEdge((edge, attrs, s, t) => {
                const i = of.get(s); const j = of.get(t);
                if (i === undefined || j === undefined || i === j) return;
                const key = i < j ? `${i}|${j}` : `${j}|${i}`;
                weight.set(key, (weight.get(key) || 0) + 1);
            });
            // Start on a ring (the biggest classes first), then let linked areas pull
            // together and touching areas push apart.
            const ring = groups.reduce((s, g) => s + g.r, 0) / Math.PI + 60;
            groups.forEach((g, i) => { const a = (2 * Math.PI * i) / groups.length - Math.PI / 2; g.x = ring * Math.cos(a); g.y = ring * Math.sin(a); });
            const room = 70;
            for (let it = 0; it < 500; it++) {
                const pull = 0.03 * (1 - it / 500);
                weight.forEach((w, key) => {
                    const [i, j] = key.split("|").map(Number);
                    const a = groups[i]; const b = groups[j];
                    const dx = b.x - a.x; const dy = b.y - a.y;
                    const d = Math.hypot(dx, dy) || 1;
                    const want = a.r + b.r + room;
                    const f = ((d - want) / d) * pull * Math.min(3, Math.log2(1 + w));
                    a.x += dx * f; a.y += dy * f; b.x -= dx * f; b.y -= dy * f;
                });
                groups.forEach(g => { g.x *= 0.995; g.y *= 0.995; });
                for (let i = 0; i < groups.length; i++) {
                    for (let j = i + 1; j < groups.length; j++) {
                        const a = groups[i]; const b = groups[j];
                        let dx = b.x - a.x; let dy = b.y - a.y;
                        let d = Math.hypot(dx, dy);
                        if (!d) { dx = 1; dy = 0; d = 1; }
                        const min = a.r + b.r + room;
                        if (d >= min) continue;
                        const push = (min - d) / 2 / d;
                        a.x -= dx * push; a.y -= dy * push; b.x += dx * push; b.y += dy * push;
                    }
                }
            }
            groups.forEach(g => {
                g.ids.forEach((id, k) => {
                    // A sunflower: even spacing, the first (most connected) in the middle.
                    const rr = g.ids.length === 1 ? 0 : gap * 0.62 * Math.sqrt(k + 0.5);
                    const th = k * 2.399963;
                    graph.setNodeAttribute(id, "x", g.x + rr * Math.cos(th));
                    graph.setNodeAttribute(id, "y", g.y + rr * Math.sin(th));
                });
            });
        },

        /**
         * Layers: what a node points to is above it (a class above its subclasses,
         * an organisation above its members), so the links all run the same way.
         * Inside a layer, nodes sit under the ones they point to.
         */
        layered() {
            stopForceAnimation();
            const ids = graph.nodes();
            if (ids.length > 4000) { layouts.grid(); return; }
            const rank = new Map();
            const busy = new Set();
            const rankOf = start => {
                // Longest way up, without recursion (deep chains) and without following a loop twice.
                const stack = [[start, null]];
                while (stack.length) {
                    const top = stack[stack.length - 1];
                    const id = top[0];
                    if (rank.has(id)) { stack.pop(); continue; }
                    if (!top[1]) { busy.add(id); top[1] = graph.outNeighbors(id).filter(n => n !== id); top[2] = 0; top[3] = 0; }
                    if (top[2] < top[1].length) {
                        const n = top[1][top[2]++];
                        if (rank.has(n)) top[3] = Math.max(top[3], rank.get(n) + 1);
                        else if (!busy.has(n)) stack.push([n, null]);
                        continue;
                    }
                    // Children pushed after their first look have a rank now.
                    top[1].forEach(n => { if (rank.has(n)) top[3] = Math.max(top[3], rank.get(n) + 1); });
                    rank.set(id, top[3]);
                    busy.delete(id);
                    stack.pop();
                }
            };
            ids.forEach(rankOf);
            const layers = [];
            ids.forEach(id => { const r = rank.get(id) || 0; (layers[r] = layers[r] || []).push(id); });
            const pos = new Map();
            const place = () => layers.forEach(layer => layer && layer.forEach((id, k) => pos.set(id, k - (layer.length - 1) / 2)));
            layers.forEach(layer => layer && layer.sort((a, b) => String(graph.getNodeAttribute(a, "nodeType")).localeCompare(String(graph.getNodeAttribute(b, "nodeType"))) || String(graph.getNodeAttribute(a, "label")).localeCompare(String(graph.getNodeAttribute(b, "label")))));
            place();
            const mean = (id, list) => (list.length ? list.reduce((s, n) => s + pos.get(n), 0) / list.length : pos.get(id));
            for (let sweep = 0; sweep < 4; sweep++) {
                // Down: under what I point to. Up: over what points to me.
                for (let r = 1; r < layers.length; r++) if (layers[r]) { layers[r].sort((a, b) => mean(a, graph.outNeighbors(a)) - mean(b, graph.outNeighbors(b))); place(); }
                for (let r = layers.length - 2; r >= 0; r--) if (layers[r]) { layers[r].sort((a, b) => mean(a, graph.inNeighbors(a)) - mean(b, graph.inNeighbors(b))); place(); }
            }
            const stepX = 150; const stepY = 150;
            let y = 0;
            layers.forEach(layer => {
                if (!layer) return;
                // A very wide layer is folded into rows, so the picture keeps a readable shape.
                const perRow = Math.max(10, Math.ceil(Math.sqrt(layer.length) * 2.4));
                const rows = Math.ceil(layer.length / perRow);
                layer.forEach((id, k) => {
                    const row = Math.floor(k / perRow);
                    const inRow = Math.min(perRow, layer.length - row * perRow);
                    graph.setNodeAttribute(id, "x", ((k % perRow) - (inRow - 1) / 2) * stepX + (row % 2 ? stepX / 2 : 0));
                    graph.setNodeAttribute(id, "y", y - row * 80);     // Sigma draws y upwards: the first layer is on top
                });
                y -= stepY + (rows - 1) * 80;
            });
        },

        /**
         * Hive plot: one straight axis per class, spread around the centre. On its
         * axis a node sits by how connected it is (the most connected farthest
         * out), so the links between two classes fan out between their two axes and
         * links inside a class run along its own axis.
         */
        hive() {
            stopForceAnimation();
            const groups = groupsByType();
            const axes = Math.max(1, groups.length);
            const longest = groups.reduce((m, [, g]) => Math.max(m, g.ids.length), 1);
            const inner = 80 + axes * 6;
            const step = Math.max(26, Math.min(60, 900 / longest));
            groups.forEach(([, group], i) => {
                const angle = (2 * Math.PI * i) / axes - Math.PI / 2;
                const ids = group.ids.slice().sort((a, b) => graph.degree(a) - graph.degree(b) || String(graph.getNodeAttribute(a, "label") || a).localeCompare(String(graph.getNodeAttribute(b, "label") || b)));
                ids.forEach((nodeId, k) => {
                    const r = inner + k * step;
                    graph.setNodeAttribute(nodeId, "x", r * Math.cos(angle));
                    // Sigma draws y upwards.
                    graph.setNodeAttribute(nodeId, "y", -r * Math.sin(angle));
                });
            });
        },

        grid() {
            stopForceAnimation();
            const nodes = [];
            graph.forEachNode(nodeId => nodes.push(nodeId));
            nodes.sort((a, b) => {
                const typeA = String(graph.getNodeAttribute(a, "nodeType") || "");
                const typeB = String(graph.getNodeAttribute(b, "nodeType") || "");
                if (typeA !== typeB) return typeA.localeCompare(typeB);
                return String(graph.getNodeAttribute(a, "label") || "").localeCompare(String(graph.getNodeAttribute(b, "label") || ""));
            });
            const cols = Math.ceil(Math.sqrt(nodes.length)) || 1;
            const spacing = 150;
            nodes.forEach((nodeId, i) => {
                const col = i % cols;
                const row = Math.floor(i / cols);
                graph.setNodeAttribute(nodeId, "x", col * spacing - (cols * spacing) / 2);
                graph.setNodeAttribute(nodeId, "y", row * spacing - (Math.ceil(nodes.length / cols) * spacing) / 2);
            });
        },
    };

    function applyLayout(layoutName, opts = {}) {
        currentLayout = layoutName;
        if (layouts[layoutName]) {
            layouts[layoutName](opts);
            sigmaInstance.refresh();
            if (layoutName !== "force") settled();
        }
        document.querySelectorAll(".layout-menu-item").forEach(btn => {
            btn.classList.toggle("active", btn.dataset.layout === layoutName);
        });
    }

    function getCurrentLayout() {
        return currentLayout;
    }

    stopLayoutBtn.addEventListener("click", () => { stopForceAnimation(); settled(); });

    return {
        applyLayout,
        stopForceAnimation,
        getCurrentLayout,
        onSettled: fn => settledListeners.add(fn),
    };
}
