/* ==============================================
   JSON-LD Graph Visualization — Canvas: the layer under the nodes
   ==============================================

   A part of the canvas tools (js/canvas.js builds `core` and calls this).

   What is drawn on #square-links-layer with every frame of the graph, and
   how the links look: the class areas and the bands between them, square
   links (right angles) and curved links (arcs) in place of Sigma's straight
   ones, fewer labels as the graph gets small, and the tags on links (drawn
   here, written into the document with app.mutate). The regions and the
   minimap are other parts, asked from drawSquareLinks().
*/

function createCanvasLinks(core) {
    const { app, graph, sigma, state, container, edgeLayer, ectx, settings, saveSettings, visible, toView, nodeRadius } = core;

    // ── Square links: the network's links with right angles, like the box diagram ──
    // Drawn on a layer under the nodes; the straight links are hidden meanwhile.

    const hideEdge = (edge, data) => Object.assign({}, data, { hidden: true });
    // With areas on, a link between two classes is drawn pale (the band between the
    // areas carries it); a link the page has highlighted or dimmed keeps its own look.
    const paleEdge = (edge, data) => {
        if (data.hidden || data.color !== data.originalColor || !areaLinksPale) return data;
        const ends = graph.extremities(edge);
        if (graph.getNodeAttribute(ends[0], "nodeType") === graph.getNodeAttribute(ends[1], "nodeType")) return data;
        return Object.assign({}, data, { color: /^#[0-9a-f]{6}$/i.test(data.color) ? `${data.color}3d` : data.color, size: 1 });
    };
    let areaLinksPale = false;
    let layoutBeforeSquare = null;

    function applyEdgeLook() {
        sigma.setSetting("edgeReducer", settings.square || settings.curved ? hideEdge : settings.areas ? paleEdge : null);
        const cv = document.getElementById("toggle-curved-links");
        if (cv) { cv.classList.toggle("active", settings.curved); cv.textContent = settings.curved ? "⌒ Curved links ✓" : "⌒ Curved links"; }
        const b = document.getElementById("toggle-square-links");
        if (b) { b.classList.toggle("active", settings.square); b.textContent = settings.square ? "┘ Square links ✓" : "┘ Square links"; }
        const a = document.getElementById("toggle-class-areas");
        if (a) { a.classList.toggle("active", settings.areas); a.textContent = settings.areas ? "◯ Class areas ✓" : "◯ Class areas"; }
        sigma.refresh();
    }

    /** Curved links: arcs instead of straight lines (the layout stays as it is). */
    function setCurved(on) {
        if (Boolean(on) === settings.curved) return;
        if (on && settings.square) setSquare(false);
        settings.curved = Boolean(on);
        saveSettings();
        applyEdgeLook();
    }

    // ── Fewer labels as the graph gets small: zoomed out, the type badges go (the class
    //    areas name the classes), then the link labels, then the labels of the small nodes. ──

    function applyDetail() {
        const ratio = sigma.getCamera().getState().ratio;
        const level = !settings.detail ? 0 : ratio > 2.4 ? 2 : ratio > 1.35 ? 1 : 0;
        const big = graph.order > 250;
        window.GraphDetail = { level, hideTypePills: settings.detail && (level > 0 || areaLinksPale) };
        const size = Math.max(big ? 9 : 0, level === 2 ? 9 : level === 1 ? 5 : 0);
        const edgeLabels = level === 0 && !areaLinksPale ? (state.view === "schema" && !big) || graph.size <= 30 : level === 0 && graph.size <= 30;
        if (sigma.getSetting("labelRenderedSizeThreshold") !== size) sigma.setSetting("labelRenderedSizeThreshold", size);
        if (sigma.getSetting("renderEdgeLabels") !== edgeLabels) sigma.setSetting("renderEdgeLabels", edgeLabels);
    }

    /** The arc of a link on screen: start, control point, end. */
    function arcOf(sa, ta) {
        const a = toView(sa.x, sa.y);
        const b = toView(ta.x, ta.y);
        const dx = b.x - a.x; const dy = b.y - a.y;
        return { a, b, c: { x: (a.x + b.x) / 2 - dy * 0.18, y: (a.y + b.y) / 2 + dx * 0.18 } };
    }

    function drawCurvedLinks(r) {
        const labels = sigma.getSetting("renderEdgeLabels");
        const bg = getComputedStyle(document.documentElement).getPropertyValue("--bg-graph").trim() || "#fff";
        graph.forEachEdge((edge, attrs, source, target, sa, ta) => {
            if (attrs.hidden || sa.hidden || ta.hidden || source === target) return;
            const { a, b, c } = arcOf(sa, ta);
            if (Math.max(a.x, b.x, c.x) < 0 || Math.min(a.x, b.x, c.x) > r.width || Math.max(a.y, b.y, c.y) < 0 || Math.min(a.y, b.y, c.y) > r.height) return;
            // Stop at the edge of the target node, along the arc's own direction there.
            const tx = b.x - c.x; const ty = b.y - c.y;
            const tl = Math.hypot(tx, ty) || 1;
            const ux = tx / tl; const uy = ty / tl;
            const stop = nodeRadius(target) + 3;
            const end = { x: b.x - ux * stop, y: b.y - uy * stop };
            const own = attrs.color === attrs.originalColor;
            const pale = own && areaLinksPale && sa.nodeType !== ta.nodeType;
            const width = Math.max(1, (attrs.size || 2) * 0.7);
            ectx.globalAlpha = pale ? 0.22 : 1;
            ectx.strokeStyle = attrs.color || "#94a3b8";
            ectx.fillStyle = attrs.color || "#94a3b8";
            ectx.lineWidth = pale ? 1 : width;
            ectx.beginPath();
            ectx.moveTo(a.x, a.y);
            ectx.quadraticCurveTo(c.x, c.y, end.x, end.y);
            ectx.stroke();
            const head = 5 + width;
            ectx.beginPath();
            ectx.moveTo(end.x + ux * 1.5, end.y + uy * 1.5);
            ectx.lineTo(end.x - ux * head - uy * head * 0.55, end.y - uy * head + ux * head * 0.55);
            ectx.lineTo(end.x - ux * head + uy * head * 0.55, end.y - uy * head - ux * head * 0.55);
            ectx.closePath();
            ectx.fill();
            ectx.globalAlpha = 1;
            if (labels && attrs.label && !pale) {
                // The label lies along the arc, at its middle.
                const mx = (a.x + 2 * c.x + b.x) / 4; const my = (a.y + 2 * c.y + b.y) / 4;
                let angle = Math.atan2(b.y - a.y, b.x - a.x);
                if (angle > Math.PI / 2 || angle < -Math.PI / 2) angle += Math.PI;
                ectx.save();
                ectx.translate(mx, my);
                ectx.rotate(angle);
                ectx.font = "10px sans-serif";
                ectx.textAlign = "center";
                ectx.textBaseline = "middle";
                const tw = ectx.measureText(attrs.label).width + 6;
                ectx.fillStyle = bg;
                ectx.fillRect(-tw / 2, -7, tw, 14);
                ectx.fillStyle = attrs.color || "#64748b";
                ectx.fillText(attrs.label, 0, 0);
                ectx.restore();
            }
        });
    }

    /** Square links read best on rows and columns: lay the graph out in layers, and back when they go. */
    function setSquare(on) {
        if (Boolean(on) === settings.square) return;
        if (on) settings.curved = false;
        settings.square = Boolean(on);
        saveSettings();
        core.sharing.layoutIsMine();                // my layout: the others get it
        if (settings.square) { layoutBeforeSquare = app.getLayout(); app.applyLayout("layered"); } else if (layoutBeforeSquare) { app.applyLayout(layoutBeforeSquare); layoutBeforeSquare = null; }
        applyEdgeLook();
    }

    // ── Class areas: a soft round area behind the nodes of each class, and one band for
    //    all the links between two classes. Computed from where the nodes are now, so it
    //    follows a drag; it reads best with the "Areas by class" layout. ──

    function drawAreas(r) {
        areaLinksPale = false;
        if (!settings.areas || !(visible() || app.isPreview())) return;
        const groups = new Map();
        graph.forEachNode((id, a) => {
            if (a.hidden) return;
            const key = a.nodeType || "Untyped";
            let g = groups.get(key);
            if (!g) { g = { type: key, color: a.originalColor || a.color || "#94a3b8", ids: [], sx: 0, sy: 0 }; groups.set(key, g); }
            const p = toView(a.x, a.y);
            g.ids.push([id, p.x, p.y]);
            g.sx += p.x; g.sy += p.y;
        });
        if (groups.size < 2) return;
        const list = [...groups.values()];
        list.forEach(g => {
            g.x = g.sx / g.ids.length; g.y = g.sy / g.ids.length;
            g.r = g.ids.reduce((m, n) => Math.max(m, Math.hypot(n[1] - g.x, n[2] - g.y)), 0) + 30;
        });
        // Only when the classes really are apart: areas that overlap a lot say nothing.
        let overlap = 0; let pairs = 0;
        for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) { pairs += 1; if (Math.hypot(list[i].x - list[j].x, list[i].y - list[j].y) < Math.max(list[i].r, list[j].r) * 0.9) overlap += 1; }
        if (pairs && overlap / pairs > 0.34) return;
        areaLinksPale = true;
        const dark = document.documentElement.getAttribute("data-theme") === "dark";
        // The connections between areas: one band per pair of classes, as wide as its links are many.
        const of = new Map();
        list.forEach((g, i) => g.ids.forEach(n => of.set(n[0], i)));
        const bands = new Map();
        graph.forEachEdge((edge, attrs, s, t) => {
            const i = of.get(s); const j = of.get(t);
            if (i === undefined || j === undefined || i === j || attrs.hidden) return;
            const key = `${i}|${j}`;
            let b = bands.get(key);
            if (!b) { b = { i, j, n: 0, labels: new Map() }; bands.set(key, b); }
            b.n += 1;
            if (attrs.label) b.labels.set(attrs.label, (b.labels.get(attrs.label) || 0) + 1);
        });
        bands.forEach(b => {
            const a = list[b.i]; const c = list[b.j];
            const dx = c.x - a.x; const dy = c.y - a.y;
            const d = Math.hypot(dx, dy) || 1;
            if (d <= a.r + c.r + 8) return;
            const ux = dx / d; const uy = dy / d;
            // The two directions between a pair run side by side.
            const side = bands.has(`${b.j}|${b.i}`) ? 7 : 0;
            const x1 = a.x + ux * a.r - uy * side; const y1 = a.y + uy * a.r + ux * side;
            const x2 = c.x - ux * (c.r + 9) - uy * side; const y2 = c.y - uy * (c.r + 9) + ux * side;
            const width = Math.min(16, 2 + 3 * Math.log2(1 + b.n));
            ectx.strokeStyle = dark ? "rgba(226, 232, 240, 0.22)" : "rgba(51, 65, 85, 0.2)";
            ectx.fillStyle = ectx.strokeStyle;
            ectx.lineWidth = width;
            ectx.lineCap = "butt";
            ectx.beginPath();
            ectx.moveTo(x1, y1);
            ectx.lineTo(x2, y2);
            ectx.stroke();
            const head = width * 0.9 + 6;
            ectx.beginPath();
            ectx.moveTo(x2 + ux * 9, y2 + uy * 9);
            ectx.lineTo(x2 - ux * (head - 9) - uy * head * 0.7, y2 - uy * (head - 9) + ux * head * 0.7);
            ectx.lineTo(x2 - ux * (head - 9) + uy * head * 0.7, y2 - uy * (head - 9) - ux * head * 0.7);
            ectx.closePath();
            ectx.fill();
            if (d - a.r - c.r > 70) {
                const top = [...b.labels.entries()].sort((p, q) => q[1] - p[1])[0];
                const text = `${b.n} × ${top ? top[0] : "link"}${b.labels.size > 1 ? ` +${b.labels.size - 1}` : ""}`;
                const mx = (x1 + x2) / 2; const my = (y1 + y2) / 2;
                ectx.font = "600 10px system-ui, -apple-system, 'Segoe UI', sans-serif";
                ectx.textAlign = "center";
                ectx.textBaseline = "middle";
                const tw = ectx.measureText(text).width + 10;
                ectx.fillStyle = getComputedStyle(document.documentElement).getPropertyValue("--bg-graph").trim() || "#fff";
                ectx.globalAlpha = 0.9;
                ectx.fillRect(mx - tw / 2, my - 8, tw, 16);
                ectx.globalAlpha = 1;
                ectx.fillStyle = dark ? "rgba(226, 232, 240, 0.8)" : "rgba(51, 65, 85, 0.85)";
                ectx.fillText(text, mx, my);
            }
        });
        list.forEach(g => {
            if (g.x + g.r < 0 || g.x - g.r > r.width || g.y + g.r < 0 || g.y - g.r > r.height) return;
            const hex = /^#[0-9a-f]{6}$/i.test(g.color) ? g.color : "#94a3b8";
            ectx.beginPath();
            ectx.arc(g.x, g.y, g.r, 0, Math.PI * 2);
            ectx.fillStyle = `${hex}${dark ? "1f" : "14"}`;
            ectx.fill();
            ectx.strokeStyle = `${hex}66`;
            ectx.lineWidth = 1.5;
            ectx.stroke();
            ectx.font = "700 12px system-ui, -apple-system, 'Segoe UI', sans-serif";
            ectx.textAlign = "center";
            ectx.textBaseline = "bottom";
            ectx.fillStyle = hex;
            ectx.fillText(`${g.type} · ${g.ids.length}`, g.x, g.y - g.r - 5);
        });
    }

    function drawSquareLinks() {
        const r = container.getBoundingClientRect();
        const dpr = window.devicePixelRatio || 1;
        const w = Math.max(1, Math.round(r.width * dpr)); const h = Math.max(1, Math.round(r.height * dpr));
        if (edgeLayer.width !== w || edgeLayer.height !== h) { edgeLayer.width = w; edgeLayer.height = h; }
        ectx.setTransform(dpr, 0, 0, dpr, 0, 0);
        ectx.clearRect(0, 0, r.width, r.height);
        const paleBefore = areaLinksPale;
        drawAreas(r);
        core.minimap.queueMinimap();
        core.regions.drawRegions(r);
        applyDetail();
        drawLinkTags(r);
        // The links between areas turn pale (or back) with the next frame.
        if (paleBefore !== areaLinksPale && !settings.square) requestAnimationFrame(() => sigma.refresh());
        if (settings.curved && (visible() || app.isPreview())) { drawCurvedLinks(r); return; }
        if (!settings.square || !visible() && !app.isPreview()) return;
        const labels = sigma.getSetting("renderEdgeLabels");
        const bg = getComputedStyle(document.documentElement).getPropertyValue("--bg-graph").trim() || "#fff";
        graph.forEachEdge((edge, attrs, source, target, sa, ta) => {
            if (attrs.hidden || sa.hidden || ta.hidden || source === target) return;
            const a = toView(sa.x, sa.y);
            const b = toView(ta.x, ta.y);
            if (Math.max(a.x, b.x) < 0 || Math.min(a.x, b.x) > r.width || Math.max(a.y, b.y) < 0 || Math.min(a.y, b.y) > r.height) return;
            const dx = b.x - a.x; const dy = b.y - a.y;
            // Out sideways, across, in sideways; or the same turned, when the nodes are above one another.
            const horizontal = Math.abs(dx) >= Math.abs(dy);
            const pts = horizontal
                ? [[a.x, a.y], [a.x + dx / 2, a.y], [a.x + dx / 2, b.y], [b.x, b.y]]
                : [[a.x, a.y], [a.x, a.y + dy / 2], [b.x, a.y + dy / 2], [b.x, b.y]];
            // Stop at the edge of the target node, where the arrow head goes.
            const last = pts[3]; const prev = pts[2];
            const seg = Math.hypot(last[0] - prev[0], last[1] - prev[1]) || 1;
            const ux = (last[0] - prev[0]) / seg; const uy = (last[1] - prev[1]) / seg;
            const stop = Math.min(seg, nodeRadius(target) + 3);
            const end = [last[0] - ux * stop, last[1] - uy * stop];
            const width = Math.max(1, (attrs.size || 2) * 0.7);
            ectx.strokeStyle = attrs.color || "#94a3b8";
            ectx.fillStyle = attrs.color || "#94a3b8";
            ectx.lineWidth = width;
            ectx.lineJoin = "round";
            ectx.beginPath();
            ectx.moveTo(pts[0][0], pts[0][1]);
            const rad = Math.min(9, Math.abs(horizontal ? dx : dy) / 4, Math.abs(horizontal ? dy : dx) / 2);
            ectx.arcTo(pts[1][0], pts[1][1], pts[2][0], pts[2][1], rad);
            ectx.arcTo(pts[2][0], pts[2][1], end[0], end[1], rad);
            ectx.lineTo(end[0], end[1]);
            ectx.stroke();
            if (seg > 10) {
                const head = 5 + width;
                ectx.beginPath();
                ectx.moveTo(end[0] + ux * 1.5, end[1] + uy * 1.5);
                ectx.lineTo(end[0] - ux * head - uy * head * 0.55, end[1] - uy * head + ux * head * 0.55);
                ectx.lineTo(end[0] - ux * head + uy * head * 0.55, end[1] - uy * head - ux * head * 0.55);
                ectx.closePath();
                ectx.fill();
            }
            if (labels && attrs.label) {
                const mx = (pts[1][0] + pts[2][0]) / 2; const my = (pts[1][1] + pts[2][1]) / 2;
                ectx.font = "10px sans-serif";
                ectx.textAlign = "center";
                ectx.textBaseline = "middle";
                const tw = ectx.measureText(attrs.label).width + 6;
                ectx.fillStyle = bg;
                ectx.fillRect(mx - tw / 2, my - 7, tw, 14);
                ectx.fillStyle = attrs.color || "#64748b";
                ectx.fillText(attrs.label, mx, my);
            }
        });
    }

    // ── Tags on links: a small label that lies along the link, so it tilts with it ──

    /** The line of a link on screen: straight, or with right angles when square links are on. */
    function linkPath(sa, ta) {
        const a = toView(sa.x, sa.y);
        const b = toView(ta.x, ta.y);
        if (settings.curved) {
            // The arc as a few straight pieces (an even number, so one of them holds the middle).
            const arc = arcOf(sa, ta);
            const pts = [];
            for (let i = 0; i <= 9; i++) { const t = i / 9; const u = 1 - t; pts.push([u * u * arc.a.x + 2 * u * t * arc.c.x + t * t * arc.b.x, u * u * arc.a.y + 2 * u * t * arc.c.y + t * t * arc.b.y]); }
            return pts;
        }
        if (!settings.square) return [[a.x, a.y], [b.x, b.y]];
        const dx = b.x - a.x; const dy = b.y - a.y;
        return Math.abs(dx) >= Math.abs(dy)
            ? [[a.x, a.y], [a.x + dx / 2, a.y], [a.x + dx / 2, b.y], [b.x, b.y]]
            : [[a.x, a.y], [a.x, a.y + dy / 2], [b.x, a.y + dy / 2], [b.x, b.y]];
    }

    function drawLinkTags(r) {
        if (!(visible() || app.isPreview())) return;
        const bg = getComputedStyle(document.documentElement).getPropertyValue("--bg-graph").trim() || "#fff";
        graph.forEachEdge((edge, attrs, source, target, sa, ta) => {
            if (!attrs.tags || attrs.hidden || sa.hidden || ta.hidden) return;
            const path = linkPath(sa, ta);
            // The longest piece carries the tags.
            let best = 0; let len = -1;
            if (settings.curved) { best = 4; len = Math.hypot(path[9][0] - path[0][0], path[9][1] - path[0][1]); }
            else for (let i = 0; i + 1 < path.length; i++) { const l = Math.hypot(path[i + 1][0] - path[i][0], path[i + 1][1] - path[i][1]); if (l > len) { len = l; best = i; } }
            const p = path[best]; const q = path[best + 1];
            const mx = (p[0] + q[0]) / 2; const my = (p[1] + q[1]) / 2;
            if (mx < -60 || mx > r.width + 60 || my < -60 || my > r.height + 60) return;
            let angle = Math.atan2(q[1] - p[1], q[0] - p[0]);
            if (angle > Math.PI / 2 || angle < -Math.PI / 2) angle += Math.PI;      // never upside down
            const text = attrs.tags.map(t => t.text).join(" · ");
            ectx.save();
            ectx.translate(mx, my);
            ectx.rotate(angle);
            ectx.font = "600 10px system-ui, -apple-system, 'Segoe UI', sans-serif";
            ectx.textAlign = "center";
            ectx.textBaseline = "middle";
            let shown = text;
            const room = Math.max(40, len - 30);
            while (shown.length > 4 && ectx.measureText(shown).width + 12 > room) shown = `${shown.slice(0, -2).trimEnd()}…`.replace(/……$/, "…");
            const w = ectx.measureText(shown).width + 12;
            const h = 15;
            const off = 12;                               // beside the line: the property's own label sits on it
            ectx.fillStyle = bg;
            ectx.strokeStyle = attrs.originalColor || attrs.color || "#64748b";
            ectx.lineWidth = 1;
            ectx.beginPath();
            if (ectx.roundRect) ectx.roundRect(-w / 2, off - h / 2, w, h, 7); else ectx.rect(-w / 2, off - h / 2, w, h);
            ectx.fill();
            ectx.stroke();
            ectx.fillStyle = attrs.originalColor || attrs.color || "#64748b";
            ectx.fillText(shown, 0, off + 0.5);
            ectx.restore();
        });
    }

    /** The link under a point of the screen (within a few pixels), or null. */
    function linkAt(x, y) {
        let found = null; let bestD = 64;
        graph.forEachEdge((edge, attrs, source, target, sa, ta) => {
            if (attrs.hidden || sa.hidden || ta.hidden || source === target) return;
            const path = linkPath(sa, ta);
            for (let i = 0; i + 1 < path.length; i++) {
                const ax = path[i][0]; const ay = path[i][1];
                const dx = path[i + 1][0] - ax; const dy = path[i + 1][1] - ay;
                const l = dx * dx + dy * dy;
                const t = l ? Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / l)) : 0;
                const ex = ax + t * dx - x; const ey = ay + t * dy - y;
                const d = ex * ex + ey * ey;
                if (d < bestD) { bestD = d; found = { edge, source, target, attrs }; }
            }
        });
        return found;
    }

    /** Add a tag to a link: an rdf:Statement about the triple, with the tag as its rdfs:label. */
    function tagLink(source, predicate, target, text) {
        const tag = String(text || "").trim().slice(0, 80);
        if (!tag || !predicate) return false;
        const RDF = "http://www.w3.org/1999/02/22-rdf-syntax-ns#";
        return app.mutate(w => {
            if (settings.annotations) {
                // On the link's own value: { "@id": target, "@annotation": { "rdfs:label": tag } }.
                const ctx = w.context();
                const same = (s, iri) => typeof s === "string" && JsonLd.expandIri(ctx, s, { documentRelative: true }) === iri;
                const node = w.graph().find(n => n && typeof n === "object" && same(n["@id"], source));
                const key = node && Object.keys(node).find(k => !k.startsWith("@") && JsonLd.expandIri(ctx, k, { vocab: true }) === predicate);
                if (key) {
                    const list = [].concat(node[key]);
                    const i = list.findIndex(v => (v && typeof v === "object" ? same(v["@id"], target) : same(v, target)));
                    if (i >= 0) {
                        const v = list[i] && typeof list[i] === "object" ? list[i] : { "@id": list[i] };
                        const ann = {};
                        ann[w.key("http://www.w3.org/2000/01/rdf-schema#label")] = tag;
                        v["@annotation"] = v["@annotation"] === undefined ? ann : [].concat(v["@annotation"], [ann]);
                        list[i] = v;
                        node[key] = Array.isArray(node[key]) ? list : list[0];
                        return true;
                    }
                }
                // The link is written in a way this cannot reach (nested, reversed): a statement instead.
            }
            const n = { "@id": `_:tag-${Math.random().toString(36).slice(2, 9)}`, "@type": w.key(`${RDF}Statement`) };
            n[w.key(`${RDF}subject`)] = { "@id": w.id(source) };
            n[w.key(`${RDF}predicate`)] = { "@id": w.id(predicate) };
            n[w.key(`${RDF}object`)] = { "@id": w.id(target) };
            n[w.key("http://www.w3.org/2000/01/rdf-schema#label")] = tag;
            w.graph().push(n);
            return true;
        }, { reason: `Tagged a link: ${tag}` });
    }

    function untagLink(tag, link) {
        return app.mutate(w => {
            const g = w.graph();
            const i = g.findIndex(n => n && (n["@id"] === tag.raw || n["@id"] === tag.statement));
            if (i >= 0) { g.splice(i, 1); return true; }
            if (!link) return false;
            // Written as an annotation on the link's value: take that label out.
            const ctx = w.context();
            const same = (s, iri) => typeof s === "string" && JsonLd.expandIri(ctx, s, { documentRelative: true }) === iri;
            const node = g.find(n => n && typeof n === "object" && same(n["@id"], link.source));
            if (!node) return false;
            let done = false;
            Object.keys(node).forEach(key => {
                if (done || key.startsWith("@") || JsonLd.expandIri(ctx, key, { vocab: true }) !== link.attrs.edgeType) return;
                [].concat(node[key]).forEach(v => {
                    if (done || !v || typeof v !== "object" || v["@annotation"] === undefined || !same(v["@id"], link.target)) return;
                    const keep = [].concat(v["@annotation"]).filter(a => !(a && Object.keys(a).some(k => [].concat(a[k]).some(x => (x && typeof x === "object" ? x["@value"] : x) === tag.text))) || done || !(done = true));
                    if (!done) return;
                    if (keep.length) v["@annotation"] = keep.length === 1 ? keep[0] : keep; else delete v["@annotation"];
                });
            });
            return done;
        }, { reason: `Removed the tag ${tag.text}` });
    }

    /** A one-line box at a place of the screen to type a tag. */
    function askTag(x, y, link) {
        const box = document.createElement("input");
        box.type = "text";
        box.className = "canvas-tag-input";
        box.placeholder = "Tag for this link, then Enter";
        box.maxLength = 80;
        box.style.left = `${Math.max(6, x - 90)}px`;
        box.style.top = `${Math.max(6, y - 14)}px`;
        let done = false;
        const end = keep => {
            if (done) return;
            done = true;
            const v = box.value;
            box.remove();
            if (keep && v.trim()) tagLink(link.source, link.attrs.edgeType, link.target, v);
        };
        box.addEventListener("keydown", e => { e.stopPropagation(); if (e.key === "Enter") end(true); else if (e.key === "Escape") end(false); });
        box.addEventListener("blur", () => end(true));
        container.appendChild(box);
        setTimeout(() => box.focus(), 20);
    }

    // ── Switches at the end of the layout menu: class areas, curved links, square links ──

    const layoutMenu = document.getElementById("layout-menu");
    if (layoutMenu) {
        const sq = document.createElement("button");
        sq.type = "button";
        sq.id = "toggle-square-links";
        sq.className = "layout-menu-toggle";
        sq.title = "Draw the links with right angles, like the box diagram";
        sq.addEventListener("click", e => { e.stopPropagation(); setSquare(!settings.square); });
        const ar = document.createElement("button");
        ar.type = "button";
        ar.id = "toggle-class-areas";
        ar.className = "layout-menu-toggle";
        ar.title = "A soft area behind each class and one band for the links between two classes (when the classes are apart)";
        ar.addEventListener("click", e => { e.stopPropagation(); settings.areas = !settings.areas; saveSettings(); applyEdgeLook(); });
        const cu = document.createElement("button");
        cu.type = "button";
        cu.id = "toggle-curved-links";
        cu.className = "layout-menu-toggle";
        cu.title = "Draw the links as arcs: links between the same nodes separate, and crossings are easier to follow";
        cu.addEventListener("click", e => { e.stopPropagation(); setCurved(!settings.curved); });
        layoutMenu.appendChild(ar);
        layoutMenu.appendChild(cu);
        layoutMenu.appendChild(sq);
        // Coming back from the box diagram: draw the network's own minimap and layers again.
        const diagramToggle = document.getElementById("toggle-diagram");
        if (diagramToggle) diagramToggle.addEventListener("click", () => setTimeout(() => sigma.refresh(), 80));
    }

    return { applyEdgeLook, setCurved, setSquare, drawSquareLinks, linkAt, tagLink, untagLink, askTag };
}
