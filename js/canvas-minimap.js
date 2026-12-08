/* ==============================================
   JSON-LD Graph Visualization — Canvas: minimap
   ==============================================

   A part of the canvas tools (js/canvas.js builds `core` and calls this).
*/

function createCanvasMinimap(core) {
    const { app, graph, sigma, container, settings, visible } = core;

    // ── Minimap: the whole graph in the bottom-left corner, with a frame for what is on
    //    screen. Click or drag in it to go there. ──

    const MAP_W = 190; const MAP_H = 124;
    const map = document.createElement("canvas");
    map.id = "graph-minimap";
    map.width = MAP_W * 2; map.height = MAP_H * 2;
    map.title = "The whole graph. Click or drag to move the view";
    container.appendChild(map);
    const mctx = map.getContext("2d");
    let mapFit = null;                    // { x0, y1, k, ox, oy }: graph → minimap
    let mapQueued = false;

    function drawMinimap() {
        mapQueued = false;
        const show = settings.minimap && (visible() || app.isPreview()) && graph.order > 0;
        map.hidden = !show;
        if (!show) return;
        let x0 = Infinity; let y0 = Infinity; let x1 = -Infinity; let y1 = -Infinity;
        graph.forEachNode((id, a) => { if (a.hidden) return; x0 = Math.min(x0, a.x); x1 = Math.max(x1, a.x); y0 = Math.min(y0, a.y); y1 = Math.max(y1, a.y); });
        if (!Number.isFinite(x0)) { map.hidden = true; return; }
        const pad = 10;
        const k = Math.min((MAP_W - pad * 2) / Math.max(1e-9, x1 - x0), (MAP_H - pad * 2) / Math.max(1e-9, y1 - y0));
        const ox = (MAP_W - (x1 - x0) * k) / 2; const oy = (MAP_H - (y1 - y0) * k) / 2;
        mapFit = { x0, y1, k, ox, oy };
        const mx = x => ox + (x - x0) * k; const my = y => oy + (y1 - y) * k;
        mctx.setTransform(2, 0, 0, 2, 0, 0);
        mctx.clearRect(0, 0, MAP_W, MAP_H);
        if (graph.size <= 3000) {
            mctx.strokeStyle = "rgba(100, 116, 139, 0.3)";
            mctx.lineWidth = 0.5;
            mctx.beginPath();
            graph.forEachEdge((e, attrs, s, t, sa, ta) => { if (attrs.hidden || sa.hidden || ta.hidden) return; mctx.moveTo(mx(sa.x), my(sa.y)); mctx.lineTo(mx(ta.x), my(ta.y)); });
            mctx.stroke();
        }
        const rad = Math.max(1.2, Math.min(3.2, 22 / Math.sqrt(graph.order)));
        graph.forEachNode((id, a) => { if (a.hidden) return; mctx.fillStyle = a.originalColor || a.color || "#94a3b8"; mctx.beginPath(); mctx.arc(mx(a.x), my(a.y), rad, 0, Math.PI * 2); mctx.fill(); });
        // What is on screen now.
        const r = container.getBoundingClientRect();
        const a = sigma.viewportToGraph({ x: 0, y: 0 });
        const b = sigma.viewportToGraph({ x: r.width, y: r.height });
        const fx = Math.max(1, Math.min(mx(a.x), mx(b.x))); const fy = Math.max(1, Math.min(my(a.y), my(b.y)));
        const fw = Math.min(MAP_W - 1, Math.max(mx(a.x), mx(b.x))) - fx; const fh = Math.min(MAP_H - 1, Math.max(my(a.y), my(b.y))) - fy;
        if (fw > 2 && fh > 2) {
            mctx.fillStyle = "rgba(59, 130, 246, 0.1)";
            mctx.strokeStyle = "rgba(59, 130, 246, 0.9)";
            mctx.lineWidth = 1.2;
            mctx.fillRect(fx, fy, fw, fh);
            mctx.strokeRect(fx, fy, fw, fh);
        }
    }
    function queueMinimap() { if (!mapQueued) { mapQueued = true; requestAnimationFrame(drawMinimap); } }

    /** Put this point of the graph in the middle of the screen. */
    function centreOn(gx, gy) {
        const r = container.getBoundingClientRect();
        const from = sigma.viewportToFramedGraph(sigma.graphToViewport({ x: gx, y: gy }));
        const to = sigma.viewportToFramedGraph({ x: r.width / 2, y: r.height / 2 });
        const cam = sigma.getCamera();
        const st = cam.getState();
        cam.setState({ x: st.x + from.x - to.x, y: st.y + from.y - to.y });
    }
    let mapDrag = false;
    const mapGo = e => {
        if (!mapFit) return;
        const b = map.getBoundingClientRect();
        const px = (e.clientX - b.left) * (MAP_W / b.width); const py = (e.clientY - b.top) * (MAP_H / b.height);
        centreOn(mapFit.x0 + (px - mapFit.ox) / mapFit.k, mapFit.y1 - (py - mapFit.oy) / mapFit.k);
    };
    map.addEventListener("pointerdown", e => { if (e.button !== 0) return; e.preventDefault(); e.stopPropagation(); mapDrag = true; map.setPointerCapture(e.pointerId); mapGo(e); });
    map.addEventListener("pointermove", e => { if (mapDrag) mapGo(e); });
    const mapEnd = () => { mapDrag = false; };
    map.addEventListener("pointerup", mapEnd);
    map.addEventListener("pointercancel", mapEnd);
    ["mousedown", "click", "wheel", "contextmenu"].forEach(t => map.addEventListener(t, e => e.stopPropagation()));

    return { queueMinimap, centreOn };
}
