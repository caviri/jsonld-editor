/* ==============================================
   JSON-LD Graph Visualization — Canvas: regions and shapes that hold nodes
   ==============================================

   A part of the canvas tools (js/canvas.js builds `core` and calls this).

   Regions (a shaded, named part of the canvas that follows its nodes: items
   { t: "region" } in the one list of the canvas, drawn on the layer under the
   nodes) and moving a group of nodes into a drawn shape.
*/

function createCanvasRegions(core) {
    const { app, graph, sigma, ui, ectx, MAX_STROKES, view, visible, toView, strokes, nodeRadius, insidePolygon, pulse } = core;

    // ── Move a group of nodes into a shape and spread them evenly inside it ──

    /**
     * Put these nodes inside the polygon (graph coordinates, flat [x, y, x, y…]; it is
     * closed from its end to its start), evenly spaced on a honeycomb, the most connected
     * nearest the middle. Returns how many were placed.
     */
    function arrangeInPolygon(ids, poly) {
        // One step to undo (js/canvas-undo.js).
        return core.undo.positions(ops => `arrange ${ops[0].moves.length} node${ops[0].moves.length === 1 ? "" : "s"} in a shape`, () => arrangeNow(ids, poly));
    }

    function arrangeNow(ids, poly) {
        const members = [...new Set(ids || [])].filter(id => graph.hasNode(id));
        if (!members.length || !poly || poly.length < 6) return 0;
        let x0 = Infinity; let y0 = Infinity; let x1 = -Infinity; let y1 = -Infinity; let cx = 0; let cy = 0;
        for (let i = 0; i < poly.length; i += 2) { x0 = Math.min(x0, poly[i]); x1 = Math.max(x1, poly[i]); y0 = Math.min(y0, poly[i + 1]); y1 = Math.max(y1, poly[i + 1]); cx += poly[i]; cy += poly[i + 1]; }
        cx /= poly.length / 2; cy /= poly.length / 2;
        if (!(x1 > x0) || !(y1 > y0)) return 0;
        const spots = step => {
            const out = [];
            let row = 0;
            for (let y = y0 + step / 2; y < y1; y += step * 0.866, row += 1) {
                for (let x = x0 + step / 2 + (row % 2 ? step / 2 : 0); x < x1; x += step) { const m = step * 0.3; if (insidePolygon(x, y, poly) && insidePolygon(x - m, y, poly) && insidePolygon(x + m, y, poly) && insidePolygon(x, y - m, poly) && insidePolygon(x, y + m, poly)) out.push([x, y]); }
            }
            return out;
        };
        // The widest spacing that still gives every node a place.
        let lo = 0; let hi = Math.max(x1 - x0, y1 - y0);
        let best = null;
        for (let i = 0; i < 28; i++) {
            const mid = (lo + hi) / 2;
            const s = spots(mid);
            if (s.length >= members.length) { best = s; lo = mid; } else hi = mid;
        }
        if (!best) best = [[cx, cy]];
        // Keep the places nearest the middle of the shape; the busiest nodes get the most central.
        best.sort((a, b) => Math.hypot(a[0] - cx, a[1] - cy) - Math.hypot(b[0] - cx, b[1] - cy));
        const order = members.slice().sort((a, b) => graph.degree(b) - graph.degree(a));
        order.forEach((id, k) => {
            const p = best[Math.min(k, best.length - 1)];
            graph.setNodeAttribute(id, "x", p[0]);
            graph.setNodeAttribute(id, "y", p[1]);
        });
        if (ui.stopLayout) ui.stopLayout();
        core.sharing.publish(members);
        members.slice(0, 60).forEach(id => pulse(id, core.penColor));
        sigma.refresh();
        return members.length;
    }

    // ── Regions: a shaded part of the canvas around a set of nodes, with a name. Kept with
    //    the drawings ({ t: "region", ids, label }); it follows its nodes wherever they go. ──

    /** The box of a region on screen (around the nodes it holds that are visible), or null. */
    function regionBox(s) {
        let x0 = Infinity; let y0 = Infinity; let x1 = -Infinity; let y1 = -Infinity; let n = 0;
        (s.ids || []).forEach(id => {
            if (!graph.hasNode(id)) return;
            const a = graph.getNodeAttributes(id);
            if (a.hidden) return;
            const p = toView(a.x, a.y);
            const rad = nodeRadius(id) + 26;
            x0 = Math.min(x0, p.x - rad); x1 = Math.max(x1, p.x + rad); y0 = Math.min(y0, p.y - rad - 6); y1 = Math.max(y1, p.y + rad + 10);
            n += 1;
        });
        return n ? { x: x0, y: y0, w: x1 - x0, h: y1 - y0, n } : null;
    }

    function drawRegions(r) {
        if (!(visible() || app.isPreview())) return;
        const v = view();
        strokes().forEach(s => {
            if (s.t !== "region" || s.v !== v) return;
            const b = regionBox(s);
            if (!b || b.x > r.width || b.y > r.height || b.x + b.w < 0 || b.y + b.h < 0) return;
            const hex = /^#[0-9a-f]{6}$/i.test(s.c || "") ? s.c : "#7c3aed";
            ectx.save();
            ectx.beginPath();
            if (ectx.roundRect) ectx.roundRect(b.x, b.y, b.w, b.h, 18); else ectx.rect(b.x, b.y, b.w, b.h);
            ectx.fillStyle = `${hex}1c`;
            ectx.fill();
            ectx.setLineDash([7, 5]);
            ectx.strokeStyle = `${hex}99`;
            ectx.lineWidth = 1.5;
            ectx.stroke();
            ectx.setLineDash([]);
            const text = `${String(s.label || "Region").slice(0, 60)} · ${b.n}${s.by ? ` — ${s.by}` : ""}`;
            ectx.font = "700 12px system-ui, -apple-system, 'Segoe UI', sans-serif";
            ectx.textAlign = "left";
            ectx.textBaseline = "bottom";
            ectx.fillStyle = hex;
            ectx.fillText(text, b.x + 12, b.y - 4);
            ectx.restore();
        });
    }

    function regionAt(x, y) {
        const v = view();
        return strokes().filter(s => s.t === "region" && s.v === v).find(s => { const b = regionBox(s); return b && x >= b.x && x <= b.x + b.w && y >= b.y - 18 && y <= b.y + b.h; }) || null;
    }

    /** Shade a part of the canvas around these nodes; gather pulls them together first. Returns the region's id. */
    function addRegion(spec) {
        // Gathering the nodes and shading the region are one step to undo (js/canvas-undo.js).
        return core.undo.positions(ops => `${ops[0].k === "pos" ? `gather ${ops[0].moves.length} nodes into` : "add"} region “${String((spec && spec.label) || "Region").trim().slice(0, 24)}”`, () => regionNow(spec || {}));
    }

    function regionNow({ label, ids, colour, gather }) {
        const members = [...new Set(ids || [])].filter(id => graph.hasNode(id)).slice(0, 400);
        if (!members.length || strokes().length >= MAX_STROKES) return null;
        if (gather && members.length > 1) {
            // Together around their own middle, the most connected in the centre, at the spacing the rest of the graph has.
            let x0 = Infinity; let y0 = Infinity; let x1 = -Infinity; let y1 = -Infinity;
            graph.forEachNode((id, a) => { if (a.hidden) return; x0 = Math.min(x0, a.x); x1 = Math.max(x1, a.x); y0 = Math.min(y0, a.y); y1 = Math.max(y1, a.y); });
            const gap = Math.max(1e-6, Math.hypot(x1 - x0, y1 - y0) / Math.sqrt(Math.max(4, graph.order)) * 0.42);
            let cx = 0; let cy = 0;
            members.forEach(id => { const a = graph.getNodeAttributes(id); cx += a.x; cy += a.y; });
            cx /= members.length; cy /= members.length;
            members.slice().sort((a, b) => graph.degree(b) - graph.degree(a)).forEach((id, k) => {
                const rr = gap * 0.62 * Math.sqrt(k + 0.5);
                graph.setNodeAttribute(id, "x", cx + rr * Math.cos(k * 2.399963));
                graph.setNodeAttribute(id, "y", cy + rr * Math.sin(k * 2.399963));
            });
            core.sharing.publish(members);
        }
        const s = { id: Math.random().toString(36).slice(2, 10), v: view(), t: "region", ids: members, label: String(label || "Region").trim().slice(0, 60), c: colour || core.penColor };
        core.addItem(s);
        sigma.refresh();
        return s.id;
    }

    return { arrangeInPolygon, regionBox, drawRegions, regionAt, addRegion };
}
