/* ==============================================
   JSON-LD Graph Visualization — Canvas: the pen (drawings and text)
   ==============================================

   A part of the canvas tools (js/canvas.js builds `core` and calls this).

   The pen, the eraser, the lasso gesture and the text tool on the ink layer,
   and the items they make: strokes { pts } and texts { t: "text" }, in graph
   coordinates, in the one list of the canvas (core.strokes()). Also the
   shapes a script or an agent draws with the pen, and notes next to nodes.
*/

function createCanvasPen(core) {
    const { graph, sigma, notify, container, ink, ctx, settings, MAX_STROKES, NL } = core;
    const { view, toGraph, toView, round, strokes, shownItem, nodeRadius, localPoint, nodesInside, selectNodes, redraw, closeMenu } = core;
    const MAX_POINTS = 400;
    let textInput = null;
    let drawing = null;                // { pts: [viewport x, y, …] } while the pen is down
    let erasing = false;

    // ── Drawing ──

    function strokePath(points, color, width) {
        if (points.length < 4) {
            // A dot.
            ctx.fillStyle = color;
            ctx.beginPath();
            ctx.arc(points[0], points[1], width * 0.8, 0, Math.PI * 2);
            ctx.fill();
            return;
        }
        ctx.strokeStyle = color;
        ctx.lineWidth = width;
        ctx.lineCap = "round";
        ctx.lineJoin = "round";
        ctx.beginPath();
        ctx.moveTo(points[0], points[1]);
        for (let i = 2; i < points.length - 2; i += 2) {
            // Through the midpoints: a smooth line from few points.
            ctx.quadraticCurveTo(points[i], points[i + 1], (points[i] + points[i + 2]) / 2, (points[i + 1] + points[i + 3]) / 2);
        }
        ctx.lineTo(points[points.length - 2], points[points.length - 1]);
        ctx.stroke();
    }

    function viewportPoints(s) {
        const out = new Array(s.pts.length);
        for (let i = 0; i < s.pts.length; i += 2) {
            const p = toView(s.pts[i], s.pts[i + 1]);
            out[i] = p.x;
            out[i + 1] = p.y;
        }
        return out;
    }

    // ── Text on the canvas ──
    // Kept with the drawings (the same list, { t: "text" }), in graph coordinates.

    function textFont(s) { return `600 ${s.s || 15}px system-ui, -apple-system, "Segoe UI", sans-serif`; }

    function drawText(s) {
        const p = toView(s.x, s.y);
        const size = s.s || 15;
        ctx.font = textFont(s);
        ctx.textAlign = "left";
        ctx.textBaseline = "top";
        ctx.lineJoin = "round";
        // A halo in the background colour keeps it readable over links.
        ctx.strokeStyle = getComputedStyle(document.documentElement).getPropertyValue("--bg-graph").trim() || "#fff";
        ctx.lineWidth = 4;
        String(s.text || "").split(NL).forEach((line, i) => {
            ctx.strokeText(line, p.x, p.y + i * size * 1.25);
            ctx.fillStyle = s.c || "#111827";
            ctx.fillText(line, p.x, p.y + i * size * 1.25);
        });
    }

    function textBox(s) {
        const p = toView(s.x, s.y);
        const size = s.s || 15;
        ctx.font = textFont(s);
        const lines = String(s.text || "").split(NL);
        return { x: p.x, y: p.y, w: Math.max(...lines.map(l => ctx.measureText(l).width)), h: lines.length * size * 1.25 };
    }

    function closeTextInput(commit) {
        const t = textInput;
        if (!t) return;
        textInput = null;
        const text = t.el.value.replace(/[ \t]+$/gm, "").trim().slice(0, 400);
        t.el.remove();
        if (!commit || !text) return;
        const g = toGraph(t.x, t.y);
        const s = { id: Math.random().toString(36).slice(2, 10), v: view(), t: "text", x: round(g.x), y: round(g.y), text, c: core.penColor, s: 15 };
        if (strokes().length >= MAX_STROKES) { notify("The canvas is full: erase some drawings or texts first.", "warning"); return; }
        core.addItem(s);
        redraw();
    }

    /** Type on the canvas at this place (viewport pixels): Enter keeps it, Shift+Enter is a new line, Esc drops it. */
    function startText(x, y) {
        closeTextInput(true);
        const input = document.createElement("textarea");
        input.className = "canvas-text-input";
        input.rows = 1;
        input.maxLength = 400;
        input.placeholder = "Type, then Enter";
        input.setAttribute("aria-label", "Text on the canvas");
        input.style.left = `${x}px`;
        input.style.top = `${y - 3}px`;
        input.style.color = core.penColor;
        container.appendChild(input);
        textInput = { el: input, x, y };
        const fit = () => { input.style.height = "auto"; input.style.height = `${input.scrollHeight}px`; input.style.width = `${Math.max(140, Math.min(420, input.value.split(NL).reduce((m, l) => Math.max(m, l.length), 0) * 9 + 30))}px`; };
        input.addEventListener("input", fit);
        input.addEventListener("keydown", e => {
            e.stopPropagation();
            if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); closeTextInput(true); } else if (e.key === "Escape") { e.preventDefault(); closeTextInput(false); }
        });
        input.addEventListener("blur", () => setTimeout(() => { if (textInput && textInput.el === input) closeTextInput(true); }, 0));
        input.addEventListener("pointerdown", e => e.stopPropagation());
        fit();
        setTimeout(() => input.focus(), 0);
    }

    // ── Who drew it: a small tag in the drawing's colour, where it starts ──

    function nameTag(name, x, y, color) {
        ctx.font = "600 10px system-ui, -apple-system, 'Segoe UI', sans-serif";
        ctx.textAlign = "left";
        ctx.textBaseline = "middle";
        const w = ctx.measureText(name).width + 10;
        const h = 14;
        const left = x + 6;
        const top = y - h - 4;
        ctx.globalAlpha = 0.92;
        ctx.fillStyle = color;
        ctx.beginPath();
        if (ctx.roundRect) ctx.roundRect(left, top, w, h, 4); else ctx.rect(left, top, w, h);
        ctx.fill();
        ctx.globalAlpha = 1;
        ctx.fillStyle = "#fff";
        ctx.fillText(name, left + 5, top + h / 2 + 0.5);
    }

    /** The drawings (not texts) under a point of the screen. */
    function strokesAt(x, y) {
        const v = view();
        return strokes().filter(s => {
            if (s.v !== v || s.t === "text" || !s.pts) return false;
            const p = viewportPoints(s);
            for (let i = 0; i + 3 < p.length; i += 2) {
                const dx = p[i + 2] - p[i]; const dy = p[i + 3] - p[i + 1];
                const len = dx * dx + dy * dy;
                const t = len ? Math.max(0, Math.min(1, ((x - p[i]) * dx + (y - p[i + 1]) * dy) / len)) : 0;
                const ex = p[i] + t * dx - x; const ey = p[i + 1] + t * dy - y;
                if (ex * ex + ey * ey <= 144) return true;
            }
            return false;
        });
    }

    // ── Shapes an agent (or a script) draws with the pen ──

    /** A line through these points (graph coordinates, flat), kept like a pen stroke. Returns its id. */
    function addPath(pts, colour, width) {
        if (!pts || pts.length < 4 || strokes().length >= MAX_STROKES) return null;
        const s = { id: Math.random().toString(36).slice(2, 10), v: view(), c: colour || core.penColor, w: Math.max(1, Math.min(8, width || 3)), pts: pts.map(round) };
        core.addItem(s);
        redraw();
        return s.id;
    }

    /** circle { around: [ids] } · arrow { from, to } · underline { node } · path { points: flat graph coordinates }. */
    function drawShape(spec, colour) {
        const px = Math.abs(toGraph(1, 0).x - toGraph(0, 0).x) || 1;         // one screen pixel in graph units
        const at = id => { const a = graph.getNodeAttributes(id); return { x: a.x, y: a.y, r: nodeRadius(id) * px }; };
        if (spec.type === "circle") {
            const ids = (spec.around || []).filter(id => graph.hasNode(id));
            if (!ids.length) return null;
            const ps = ids.map(at);
            const cx = ps.reduce((s, p) => s + p.x, 0) / ps.length; const cy = ps.reduce((s, p) => s + p.y, 0) / ps.length;
            const rad = Math.max(...ps.map(p => Math.hypot(p.x - cx, p.y - cy) + p.r)) + 16 * px;
            const pts = [];
            // A little uneven, like a hand: it reads as a drawing, not as part of the graph.
            for (let i = 0; i <= 44; i++) { const t = (i / 42) * Math.PI * 2 + 0.3; const k = 1 + 0.035 * Math.sin(t * 3); pts.push(cx + rad * k * Math.cos(t), cy + rad * k * Math.sin(t)); }
            return addPath(pts, colour, spec.width);
        }
        if (spec.type === "arrow") {
            if (!graph.hasNode(spec.from) || !graph.hasNode(spec.to)) return null;
            const a = at(spec.from); const b = at(spec.to);
            const d = Math.hypot(b.x - a.x, b.y - a.y) || 1;
            const ux = (b.x - a.x) / d; const uy = (b.y - a.y) / d;
            const s = { x: a.x + ux * (a.r + 8 * px), y: a.y + uy * (a.r + 8 * px) };
            const e = { x: b.x - ux * (b.r + 8 * px), y: b.y - uy * (b.r + 8 * px) };
            // Bowed to one side, so it does not hide the link between the two.
            const bow = Math.min(d * 0.16, 60 * px);
            const c = { x: (s.x + e.x) / 2 - uy * bow, y: (s.y + e.y) / 2 + ux * bow };
            const pts = [];
            for (let i = 0; i <= 16; i++) { const t = i / 16; const u = 1 - t; pts.push(u * u * s.x + 2 * u * t * c.x + t * t * e.x, u * u * s.y + 2 * u * t * c.y + t * t * e.y); }
            const tx = e.x - c.x; const ty = e.y - c.y; const tl = Math.hypot(tx, ty) || 1;
            const hx = tx / tl; const hy = ty / tl; const head = 14 * px;
            pts.push(e.x - hx * head - hy * head * 0.6, e.y - hy * head + hx * head * 0.6, e.x, e.y, e.x - hx * head + hy * head * 0.6, e.y - hy * head - hx * head * 0.6);
            return addPath(pts, colour, spec.width);
        }
        if (spec.type === "underline") {
            if (!graph.hasNode(spec.node)) return null;
            const a = at(spec.node);
            const y = a.y - a.r - 24 * px;                                   // under the label (y grows upwards)
            const half = 46 * px;
            return addPath([a.x - half, y, a.x - half / 3, y - 2 * px, a.x + half / 3, y + 2 * px, a.x + half, y], colour, spec.width);
        }
        if (spec.type === "path") return addPath(spec.points, colour, spec.width);
        return null;
    }

    /** A closed outline kept on the canvas like a drawing (graph coordinates). Returns its id. */
    function addOutline(poly, colour) {
        if (strokes().length >= MAX_STROKES) return null;
        const s = { id: Math.random().toString(36).slice(2, 10), v: view(), c: colour || core.penColor, w: 2, pts: poly.concat(poly.slice(0, 2)).map(round) };
        core.addItem(s);
        redraw();
        return s.id;
    }

    /** Fewer points, the same line: drop the ones closer than `min` px, then thin out to MAX_POINTS. */
    function simplify(points, min) {
        const out = [points[0], points[1]];
        for (let i = 2; i < points.length; i += 2) {
            const dx = points[i] - out[out.length - 2];
            const dy = points[i + 1] - out[out.length - 1];
            if (dx * dx + dy * dy >= min * min || i === points.length - 2) out.push(points[i], points[i + 1]);
        }
        const n = out.length / 2;
        if (n <= MAX_POINTS) return out;
        const step = n / MAX_POINTS;
        const thin = [];
        for (let k = 0; k < MAX_POINTS; k++) { const i = Math.min(n - 1, Math.round(k * step)) * 2; thin.push(out[i], out[i + 1]); }
        thin.push(out[out.length - 2], out[out.length - 1]);
        return thin;
    }

    function addStroke(viewportPts) {
        const pts = simplify(viewportPts, 2);
        const g = [];
        for (let i = 0; i < pts.length; i += 2) { const p = toGraph(pts[i], pts[i + 1]); g.push(round(p.x), round(p.y)); }
        const s = { id: Math.random().toString(36).slice(2, 10), v: view(), c: core.penColor, w: 3, pts: g };
        if (strokes().length >= MAX_STROKES) { notify("The canvas is full of drawings: erase some first.", "warning"); return; }
        core.addItem(s);
        redraw();
    }

    function eraseAt(x, y) {
        const v = view();
        const hit = [];
        strokes().forEach(s => {
            if (s.v !== v) return;
            if (s.t === "text") { const b = textBox(s); if (x >= b.x - 6 && x <= b.x + b.w + 6 && y >= b.y - 6 && y <= b.y + b.h + 6) hit.push(s.id); return; }
            if (!s.pts) return;
            const p = viewportPoints(s);
            for (let i = 0; i < p.length; i += 2) {
                const ax = p[i]; const ay = p[i + 1];
                const bx = i + 2 < p.length ? p[i + 2] : ax; const by = i + 3 < p.length ? p[i + 3] : ay;
                // Distance from the pointer to this piece of the line.
                const dx = bx - ax; const dy = by - ay;
                const len = dx * dx + dy * dy;
                const t = len ? Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / len)) : 0;
                const ex = ax + t * dx - x; const ey = ay + t * dy - y;
                if (ex * ex + ey * ey <= 100) { hit.push(s.id); return; }
            }
        });
        if (!hit.length) return;
        core.dropItems(hit);
        redraw();
    }

    /** The pen lines and the texts of the current view: what "Clear drawings and text" names. */
    function drawingsAndTexts() {
        const v = view();
        return strokes().filter(s => s.v === v && (s.t === "text" || (!s.t && s.pts)));
    }

    /** Take the drawings and the texts of this view away. Regions and pictures stay: each has its own "remove". */
    function clearDrawings() {
        const ids = drawingsAndTexts().map(s => s.id);
        if (ids.length) core.undo.grouped(`clear drawings and text (${ids.length})`, () => core.dropItems(ids));
        redraw();
        return ids.length;
    }

    // ── The pen, the eraser, the lasso and the text tool on the ink layer ──

    ink.addEventListener("pointerdown", e => {
        if (e.button !== 0) return;
        closeMenu();
        const p = localPoint(e);
        if (core.tool === "text") { e.preventDefault(); startText(p.x, p.y); return; }
        ink.setPointerCapture(e.pointerId);
        if (core.tool === "pen") drawing = { pts: [p.x, p.y] };
        else if (core.tool === "lasso") drawing = { pts: [p.x, p.y], lasso: true };
        else if (core.tool === "eraser") { erasing = true; core.undo.begin(); eraseAt(p.x, p.y); }      // one stroke of the eraser is one step to undo
        e.preventDefault();
    });
    ink.addEventListener("pointermove", e => {
        const p = localPoint(e);
        if (drawing) {
            const n = drawing.pts.length;
            if (Math.abs(p.x - drawing.pts[n - 2]) + Math.abs(p.y - drawing.pts[n - 1]) >= 1.5) { drawing.pts.push(p.x, p.y); redraw(); }
        } else if (erasing) eraseAt(p.x, p.y);
    });
    const endStroke = () => {
        if (drawing && drawing.lasso) {
            // The line is only a gesture: select what it goes around.
            const pts = drawing.pts;
            drawing = null;
            const g = [];
            for (let i = 0; i < pts.length; i += 2) { const q = toGraph(pts[i], pts[i + 1]); g.push(q.x, q.y); }
            redraw();
            if (g.length >= 6) selectNodes(nodesInside(g), "the line you drew");
        } else if (drawing) { const pts = drawing.pts; drawing = null; addStroke(pts); }
        if (erasing) core.undo.end();
        erasing = false;
    };
    ink.addEventListener("pointerup", endStroke);
    ink.addEventListener("pointercancel", endStroke);
    // The drawing layer covers the graph while a pen is held: the wheel still zooms.
    ink.addEventListener("wheel", e => {
        e.preventDefault();
        const cam = sigma.getCamera();
        if (e.deltaY < 0) cam.animatedZoom({ duration: 120 }); else cam.animatedUnzoom({ duration: 120 });
    }, { passive: false });

    /** A text note next to a node (it stays with the graph; shared in a room). Returns its id, or null. */
    function addNote(nodeId, text, colour) {
        if (!graph.hasNode(nodeId) || strokes().length >= MAX_STROKES) return null;
        const a = graph.getNodeAttributes(nodeId);
        const p = toView(a.x, a.y);
        const g = toGraph(p.x + nodeRadius(nodeId) + 10, p.y + nodeRadius(nodeId) + 8);
        const s = { id: Math.random().toString(36).slice(2, 10), v: view(), t: "text", x: round(g.x), y: round(g.y), text: String(text).trim().slice(0, 400), c: colour || core.penColor, s: 15 };
        if (!s.text) return null;
        core.addItem(s);
        redraw();
        return s.id;
    }

    // ── What redraw() (js/canvas.js) asks of this part ──

    /** The drawings and texts of the current view, with who made them. */
    function drawItems() {
        const v = view();
        strokes().forEach(s => {
            if (s.v !== v) return;
            if (s.t === "text") drawText(shownItem(s));
            else if (s.pts && s.pts.length >= 2) strokePath(viewportPoints(s), s.c || "#e11d48", s.w || 3);
            // Who made it, next to where it starts (shared session).
            if (settings.tags && s.by) {
                if (s.t === "text") { const b = textBox(s); nameTag(s.by, b.x + b.w, b.y + 12, s.c || "#64748b"); } else if (s.pts && s.pts.length >= 2) { const p = toView(s.pts[0], s.pts[1]); nameTag(s.by, p.x, p.y, s.c || "#64748b"); }
            }
        });
    }

    /** The line that is being drawn right now (pen or lasso). */
    function drawGesture() {
        if (drawing && drawing.lasso) {
            ctx.setLineDash([6, 5]);
            strokePath(drawing.pts.concat(drawing.pts.slice(0, 2)), core.penColor, 2);
            ctx.setLineDash([]);
        } else if (drawing) strokePath(drawing.pts, core.penColor, 3);
    }

    /** Drop the line that is being drawn (the tool changed). */
    function cancelStroke() {
        drawing = null;
        if (erasing) core.undo.end();
        erasing = false;
    }

    return { textBox, nameTag, startText, closeTextInput, strokesAt, addPath, drawShape, addOutline, addNote, clearDrawings, drawingsAndTexts, drawItems, drawGesture, cancelStroke };
}
