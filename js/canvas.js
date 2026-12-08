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
   things on each screen. Alone, drawings live in memory until the page closes.

   Names and labels of other people are only inserted with textContent.
*/

function createCanvasTools(deps) {
    const { app, graph, sigma, ui, state, notify } = deps;
    const container = document.getElementById("graph-container");
    const sigmaContainer = document.getElementById("sigma-container");
    const PEN_COLORS = ["#e11d48", "#2563eb", "#059669", "#d97706", "#7c3aed", "#111827"];
    const MAX_POINTS = 400;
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
    let textInput = null;

    let tool = "select";
    let penColor = PEN_COLORS[0];
    let penColorChosen = false;
    let shared = null;                 // the shared session's adapter, or null when editing alone
    let localStrokes = [];             // drawings when alone
    let drawing = null;                // { pts: [viewport x, y, …] } while the pen is down
    let erasing = false;
    let hovered = null;
    let pending = null;                // where the next new node goes: { x, y, v, at }
    let placed = [];
    let menu = null;
    let lastCast = null;               // my view before someone cast theirs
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

    const view = () => state.view;
    // Not over the box diagram, and not over a CONSTRUCT result (it is mine alone: nothing of it is shared).
    const visible = () => !app.isDiagram() && !app.isPreview();
    let highlights = [];              // rings that stay: [{ id, color, notes }] (SHACL results)
    const toGraph = (x, y) => sigma.viewportToGraph({ x, y });
    const toView = (x, y) => sigma.graphToViewport({ x, y });
    const round = n => Math.round(n * 10) / 10;

    function strokes() {
        return shared ? shared.strokes() : localStrokes;
    }

    function resize() {
        const r = container.getBoundingClientRect();
        const dpr = window.devicePixelRatio || 1;
        const w = Math.max(1, Math.round(r.width * dpr));
        const h = Math.max(1, Math.round(r.height * dpr));
        if (ink.width !== w || ink.height !== h) { ink.width = w; ink.height = h; }
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }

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

    function nodeRadius(id) {
        const size = graph.getNodeAttribute(id, "size") || 8;
        return typeof sigma.scaleSize === "function" ? sigma.scaleSize(size) : size;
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
        const s = { id: Math.random().toString(36).slice(2, 10), v: view(), t: "text", x: round(g.x), y: round(g.y), text, c: penColor, s: 15 };
        if (strokes().length >= MAX_STROKES) { notify("The canvas is full: erase some drawings or texts first.", "warning"); return; }
        if (shared) shared.addStroke(s);
        else localStrokes.push(s);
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
        input.style.color = penColor;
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
        ids.slice(0, 60).forEach(id => pulse(id, penColor));
        notify(`Selected ${ids.length} node${ids.length === 1 ? "" : "s"} inside ${what}.`, "success");
        return ids.length;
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

    // ── Square links: the network's links with right angles, like the box diagram ──
    // Drawn on a layer under the nodes; the straight links are hidden meanwhile.

    const edgeLayer = document.createElement("canvas");
    edgeLayer.id = "square-links-layer";
    sigmaContainer.insertBefore(edgeLayer, sigmaContainer.firstChild);
    const ectx = edgeLayer.getContext("2d");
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
    const applySquare = applyEdgeLook;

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
        remoteRender = false;                       // my layout: the others get it
        if (settings.square) { layoutBeforeSquare = app.getLayout(); app.applyLayout("layered"); } else if (layoutBeforeSquare) { app.applyLayout(layoutBeforeSquare); layoutBeforeSquare = null; }
        applyEdgeLook();
    }

    function saveSettings() {
        try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings)); } catch (_) { /* storage blocked */ }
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
        queueMinimap();
        drawRegions(r);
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

    // ── Saved views: named ways of arranging the nodes (places, graph view, link style, zoom),
    //    kept in this browser for each document. ──

    const VIEWS_KEY = "jsonld-editor:saved-views";
    function allViews() { try { return JSON.parse(localStorage.getItem(VIEWS_KEY) || "{}") || {}; } catch (_) { return {}; } }
    function savedViews() { const list = allViews()[state.fileName || "document"]; return Array.isArray(list) ? list : []; }
    function storeViews(list) {
        const all = allViews();
        if (list.length) all[state.fileName || "document"] = list; else delete all[state.fileName || "document"];
        try { localStorage.setItem(VIEWS_KEY, JSON.stringify(all)); return true; } catch (_) { notify("This browser's storage is full: the view was not saved.", "error"); return false; }
    }

    function saveView(name) {
        const title = String(name || "").trim().slice(0, 40);
        if (!title || !visible()) return null;
        const pos = {};
        graph.forEachNode((id, a) => { if (Number.isFinite(a.x) && Number.isFinite(a.y)) pos[id] = [round(a.x), round(a.y)]; });
        const entry = { name: title, view: view(), layout: app.getLayout(), square: settings.square, curved: settings.curved, camera: sigma.getCamera().getState(), pos, savedAt: new Date().toISOString() };
        const list = savedViews().filter(v => v.name.toLowerCase() !== title.toLowerCase());
        list.unshift(entry);
        if (!storeViews(list.slice(0, 30))) return null;
        renderViews();
        return entry;
    }

    function applyView(name) {
        const entry = savedViews().find(v => v.name.toLowerCase() === String(name || "").trim().toLowerCase());
        if (!entry) return false;
        if (entry.view && entry.view !== view() && app.setView) app.setView(entry.view);
        // After the page has drawn that graph view (its own layout runs first).
        setTimeout(() => {
            if (ui.stopLayout) ui.stopLayout();
            settings.square = Boolean(entry.square);
            settings.curved = Boolean(entry.curved) && !entry.square;
            saveSettings();
            applyEdgeLook();
            let placed = 0;
            graph.forEachNode(id => { const p = entry.pos[id]; if (!p) return; graph.setNodeAttribute(id, "x", p[0]); graph.setNodeAttribute(id, "y", p[1]); placed += 1; });
            if (entry.camera) sigma.getCamera().animate(entry.camera, { duration: 350 });
            remoteRender = false;
            publish();
            sigma.refresh();
            const missing = graph.order - placed;
            notify(`View “${entry.name}”${missing > 0 ? `: ${missing} node${missing === 1 ? " is" : "s are"} newer than the view and kept their place` : ""}.`, "info");
        }, 80);
        return true;
    }

    function deleteView(name) {
        const list = savedViews();
        const keep = list.filter(v => v.name !== name);
        if (keep.length === list.length) return false;
        storeViews(keep);
        renderViews();
        return true;
    }

    let viewsBox = null;
    function renderViews() {
        if (!viewsBox) return;
        viewsBox.innerHTML = "";
        const title = document.createElement("div");
        title.className = "layout-menu-title";
        title.textContent = "Saved views";
        viewsBox.appendChild(title);
        savedViews().forEach(v => {
            const row = document.createElement("div");
            row.className = "saved-view";
            const go = document.createElement("button");
            go.type = "button";
            go.className = "saved-view-name";
            go.textContent = v.name;
            go.title = `Arrange the graph as it was when “${v.name}” was saved`;
            go.addEventListener("click", e => { e.stopPropagation(); applyView(v.name); });
            const del = document.createElement("button");
            del.type = "button";
            del.className = "saved-view-del";
            del.textContent = "✕";
            del.title = "Forget this view";
            del.addEventListener("click", e => { e.stopPropagation(); deleteView(v.name); });
            row.append(go, del);
            viewsBox.appendChild(row);
        });
        const form = document.createElement("form");
        form.className = "saved-view-new";
        const input = document.createElement("input");
        input.type = "text";
        input.className = "wb-input";
        input.placeholder = "Name this arrangement…";
        input.maxLength = 40;
        const add = document.createElement("button");
        add.type = "submit";
        add.className = "wb-mini-btn";
        add.textContent = "Save";
        form.append(input, add);
        ["click", "mousedown", "keydown"].forEach(t => form.addEventListener(t, e => e.stopPropagation()));
        form.addEventListener("submit", e => { e.preventDefault(); if (saveView(input.value)) notify(`Saved the view “${input.value.trim()}”.`, "success"); });
        viewsBox.appendChild(form);
    }

    // ── Pictures and video on the canvas: kept with the drawings ({ t: "media" }), in graph
    //    coordinates, so they stay with the graph and are shared in a room. ──

    const mediaLayer = document.createElement("div");
    mediaLayer.id = "media-layer";
    container.insertBefore(mediaLayer, ink);
    const mediaEls = new Map();
    const MEDIA_OK = /^(https:\/\/[^\s"'<>]+|data:(image\/(png|jpeg|gif|webp|avif)|video\/(mp4|webm));base64,[A-Za-z0-9+/=]+)$/i;
    const isVideo = src => /^data:video\//i.test(src) || /\.(mp4|webm|ogv|mov)([?#].*)?$/i.test(src);

    function placeMedia() {
        const v = view();
        const show = visible() || app.isPreview();
        const live = new Set();
        strokes().forEach(s => {
            if (s.t !== "media" || s.v !== v || !show || !MEDIA_OK.test(String(s.src || ""))) return;
            live.add(s.id);
            let box = mediaEls.get(s.id);
            if (!box) {
                box = document.createElement("figure");
                box.className = "canvas-media";
                const video = s.kind === "video" || isVideo(s.src);
                const m = document.createElement(video ? "video" : "img");
                if (video) { m.controls = true; m.muted = true; m.loop = true; m.playsInline = true; m.preload = "metadata"; } else { m.alt = ""; m.draggable = false; m.referrerPolicy = "no-referrer"; }
                m.src = s.src;
                box.appendChild(m);
                if (s.cap || s.by) { const c = document.createElement("figcaption"); c.textContent = [s.cap, s.by ? `— ${s.by}` : ""].filter(Boolean).join(" "); box.appendChild(c); }
                mediaLayer.appendChild(box);
                mediaEls.set(s.id, box);
            }
            const m = moving && moving.item.id === s.id ? moving.item : s;
            const a = toView(m.x, m.y);
            const b = toView(m.x + (s.w || 1), m.y);
            box.style.left = `${a.x}px`;
            box.style.top = `${a.y}px`;
            box.style.width = `${Math.max(24, Math.abs(b.x - a.x))}px`;
        });
        mediaEls.forEach((box, id) => { if (!live.has(id)) { box.remove(); mediaEls.delete(id); } });
    }

    function mediaAt(x, y) {
        const r = container.getBoundingClientRect();
        for (const [id, box] of mediaEls) {
            const b = box.getBoundingClientRect();
            if (x >= b.left - r.left && x <= b.right - r.left && y >= b.top - r.top && y <= b.bottom - r.top) return strokes().find(s => s.id === id) || null;
        }
        return null;
    }

    /** Put a picture or a video on the canvas at a place of the screen. Returns its id, or null with a reason in `why`. */
    function addMedia({ src, x, y, width = 240, caption, kind }) {
        const out = { id: null, why: "" };
        const url = String(src || "").trim();
        if (!MEDIA_OK.test(url)) { out.why = "Give an https:// address, or an image (PNG, JPEG, GIF, WebP) or video (MP4, WebM) file."; return out; }
        if (shared && url.length > 900000) { out.why = "In a shared room a file can be up to about 650 KB: use a link (https://…) for larger ones."; return out; }
        if (url.length > 6000000) { out.why = "The file is too large (4 MB at most): use a link (https://…)."; return out; }
        if (strokes().length >= MAX_STROKES) { out.why = "The canvas is full: remove something first."; return out; }
        const g = toGraph(x, y);
        const g2 = toGraph(x + Math.max(40, Math.min(1200, width)), y);
        const s = { id: Math.random().toString(36).slice(2, 10), v: view(), t: "media", kind: kind || (isVideo(url) ? "video" : "image"), src: url, x: round(g.x), y: round(g.y), w: round(Math.abs(g2.x - g.x)), cap: String(caption || "").slice(0, 120) };
        if (shared) shared.addStroke(s); else localStrokes.push(s);
        sigma.refresh();
        out.id = s.id;
        return out;
    }

    /** Ask for a link or a file, then put it at this place of the screen. */
    function askMedia(x, y) {
        const overlay = document.createElement("div");
        overlay.className = "modal-overlay";
        overlay.id = "media-overlay";
        const box = document.createElement("form");
        box.className = "modal small";
        const h = document.createElement("h2"); h.textContent = "Picture or video on the canvas";
        const p = document.createElement("p"); p.className = "modal-subtitle"; p.textContent = "Paste a link (https://…) to an image, a GIF or a video, or choose a file. It stays with the graph and is shared in a room; it is not part of the document.";
        const url = document.createElement("input"); url.className = "wb-input"; url.type = "url"; url.placeholder = "https://example.org/picture.png";
        const cap = document.createElement("input"); cap.className = "wb-input"; cap.type = "text"; cap.placeholder = "Caption (optional)"; cap.maxLength = 120;
        const file = document.createElement("input"); file.type = "file"; file.accept = "image/png,image/jpeg,image/gif,image/webp,video/mp4,video/webm"; file.hidden = true;
        const status = document.createElement("p"); status.className = "source-status";
        const actions = document.createElement("div"); actions.className = "wb-actions";
        const btn = (label, cls, fn, type) => { const b = document.createElement("button"); b.type = type || "button"; b.className = cls; b.textContent = label; if (fn) b.addEventListener("click", fn); actions.appendChild(b); return b; };
        const close = () => overlay.remove();
        const put = src => { const r = addMedia({ src, x, y, caption: cap.value }); if (r.id) close(); else { status.className = "source-status error"; status.textContent = r.why; } };
        btn("Add", "wb-btn primary", null, "submit");
        btn("Choose a file…", "wb-btn", () => file.click());
        btn("Cancel", "wb-btn", close);
        file.addEventListener("change", () => {
            const f = file.files[0];
            if (!f) return;
            if (f.size > 4 * 1024 * 1024) { status.className = "source-status error"; status.textContent = "The file is too large (4 MB at most): use a link instead."; return; }
            const reader = new FileReader();
            reader.onload = () => put(String(reader.result));
            reader.onerror = () => { status.className = "source-status error"; status.textContent = "The file could not be read."; };
            reader.readAsDataURL(f);
        });
        box.addEventListener("submit", e => { e.preventDefault(); put(url.value); });
        box.append(h, p, url, cap, file, status, actions);
        overlay.appendChild(box);
        overlay.addEventListener("click", e => { if (e.target === overlay) close(); });
        document.body.appendChild(overlay);
        setTimeout(() => url.focus(), 40);
    }

    // ── Shapes an agent (or a script) draws with the pen ──

    /** A line through these points (graph coordinates, flat), kept like a pen stroke. Returns its id. */
    function addPath(pts, colour, width) {
        if (!pts || pts.length < 4 || strokes().length >= MAX_STROKES) return null;
        const s = { id: Math.random().toString(36).slice(2, 10), v: view(), c: colour || penColor, w: Math.max(1, Math.min(8, width || 3)), pts: pts.map(round) };
        if (shared) shared.addStroke(s); else localStrokes.push(s);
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

    // ── Move a group of nodes into a shape and spread them evenly inside it ──

    /**
     * Put these nodes inside the polygon (graph coordinates, flat [x, y, x, y…]; it is
     * closed from its end to its start), evenly spaced on a honeycomb, the most connected
     * nearest the middle. Returns how many were placed.
     */
    function arrangeInPolygon(ids, poly) {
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
        publish(members);
        members.slice(0, 60).forEach(id => pulse(id, penColor));
        sigma.refresh();
        return members.length;
    }

    /** A closed outline kept on the canvas like a drawing (graph coordinates). Returns its id. */
    function addOutline(poly, colour) {
        if (strokes().length >= MAX_STROKES) return null;
        const s = { id: Math.random().toString(36).slice(2, 10), v: view(), c: colour || penColor, w: 2, pts: poly.concat(poly.slice(0, 2)).map(round) };
        if (shared) shared.addStroke(s); else localStrokes.push(s);
        redraw();
        return s.id;
    }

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

    function removeItem(id) {
        if (shared) shared.removeStrokes([id]); else localStrokes = localStrokes.filter(s => s.id !== id);
        sigma.refresh();
    }

    /** Shade a part of the canvas around these nodes; gather pulls them together first. Returns the region's id. */
    function addRegion({ label, ids, colour, gather }) {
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
            publish(members);
        }
        const s = { id: Math.random().toString(36).slice(2, 10), v: view(), t: "region", ids: members, label: String(label || "Region").trim().slice(0, 60), c: colour || penColor };
        if (shared) shared.addStroke(s); else localStrokes.push(s);
        sigma.refresh();
        return s.id;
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

    // ── The agent as one more person on the graph: a cursor with its name where it works,
    //    a ring on what it added or changed, and a chip that counts its contributions ──

    const AGENT_COLOR = "#7c3aed";
    const agentMarks = new Map();          // node id → "added" | "changed"
    let agentCursor = null;                // { id, until }
    let agentRemoved = 0;
    let agentChip = null;
    let agentTimer = null;

    function agentChipUpdate() {
        const n = agentMarks.size;
        if (!n && !agentRemoved && !agentCursor) { if (agentChip) agentChip.hidden = true; return; }
        if (!agentChip) {
            agentChip = document.createElement("div");
            agentChip.id = "agent-chip";
            const face = document.createElement("span");
            face.className = "agent-chip-face";
            face.textContent = "🤖";
            const text = document.createElement("button");
            text.type = "button";
            text.className = "agent-chip-text";
            text.title = "Show everything the agent added or changed";
            text.addEventListener("click", () => { const ids = [...agentMarks.keys()].filter(id => graph.hasNode(id)); if (ids.length) app.showOnGraph(ids); });
            const x = document.createElement("button");
            x.type = "button";
            x.className = "agent-chip-clear";
            x.textContent = "✕";
            x.title = "Clear the agent's marks (the edits stay)";
            x.addEventListener("click", () => { agentMarks.clear(); agentRemoved = 0; agentCursor = null; agentChipUpdate(); redraw(); });
            agentChip.append(face, text, x);
            container.appendChild(agentChip);
        }
        agentChip.hidden = false;
        const added = [...agentMarks.values()].filter(k => k === "added").length;
        const parts = [];
        if (added) parts.push(`${added} added`);
        if (n - added) parts.push(`${n - added} changed`);
        if (agentRemoved) parts.push(`${agentRemoved} removed`);
        agentChip.classList.toggle("working", Boolean(agentCursor && agentCursor.until > Date.now()));
        agentChip.querySelector(".agent-chip-text").textContent = `Agent${parts.length ? ` · ${parts.join(", ")}` : " · looking"}`;
    }

    /** The agent touched these nodes (after one of its calls). */
    function agentTouched(changes) {
        const added = (changes && changes.added) || [];
        const changed = (changes && changes.changed) || [];
        added.forEach(id => agentMarks.set(id, "added"));
        changed.forEach(id => { if (!agentMarks.has(id)) agentMarks.set(id, "changed"); });
        ((changes && changes.removed) || []).forEach(id => { if (agentMarks.delete(id)) return; agentRemoved += 1; });
        const at = added.concat(changed).find(id => graph.hasNode(id));
        if (at) agentAt(at);
        added.concat(changed).slice(0, 40).forEach(id => pulse(id, AGENT_COLOR));
        agentChipUpdate();
        redraw();
    }

    /** The agent is at this node now: its cursor goes there for a few seconds. */
    function agentAt(id) {
        if (!graph.hasNode(id)) return;
        agentCursor = { id, until: Date.now() + 6000 };
        clearTimeout(agentTimer);
        agentTimer = setTimeout(() => { agentChipUpdate(); redraw(); }, 6100);
        agentChipUpdate();
        redraw();
    }

    function drawAgent() {
        if (!agentMarks.size && !agentCursor) return;
        ctx.save();
        ctx.strokeStyle = AGENT_COLOR;
        ctx.lineWidth = 2;
        agentMarks.forEach((kind, id) => {
            if (!graph.hasNode(id)) return;
            const a = graph.getNodeAttributes(id);
            if (a.hidden) return;
            const p = toView(a.x, a.y);
            ctx.setLineDash(kind === "added" ? [] : [4, 4]);
            ctx.globalAlpha = 0.85;
            ctx.beginPath();
            ctx.arc(p.x, p.y, nodeRadius(id) + 5, 0, Math.PI * 2);
            ctx.stroke();
        });
        ctx.setLineDash([]);
        ctx.globalAlpha = 1;
        if (agentCursor && agentCursor.until > Date.now() && graph.hasNode(agentCursor.id)) {
            const a = graph.getNodeAttributes(agentCursor.id);
            const p = toView(a.x, a.y);
            const r = nodeRadius(agentCursor.id);
            const x = p.x + r * 0.7; const y = p.y + r * 0.7;
            // A pointer like the other people's, in the agent's colour.
            ctx.fillStyle = AGENT_COLOR;
            ctx.strokeStyle = "#fff";
            ctx.lineWidth = 1.5;
            ctx.beginPath();
            ctx.moveTo(x, y);
            ctx.lineTo(x + 4, y + 15);
            ctx.lineTo(x + 7.5, y + 9.5);
            ctx.lineTo(x + 14, y + 9);
            ctx.closePath();
            ctx.fill();
            ctx.stroke();
            nameTag("🤖 Agent", x + 8, y + 32, AGENT_COLOR);
        }
        ctx.restore();
    }

    function redraw() {
        resize();
        const r = container.getBoundingClientRect();
        ctx.clearRect(0, 0, r.width, r.height);
        if (!visible()) return;
        const v = view();
        strokes().forEach(s => {
            if (s.v !== v) return;
            if (s.t === "text") drawText(moving && moving.item.id === s.id ? moving.item : s);
            else if (s.pts && s.pts.length >= 2) strokePath(viewportPoints(s), s.c || "#e11d48", s.w || 3);
            // Who made it, next to where it starts (shared session).
            if (settings.tags && s.by) {
                if (s.t === "text") { const b = textBox(s); nameTag(s.by, b.x + b.w, b.y + 12, s.c || "#64748b"); } else if (s.pts && s.pts.length >= 2) { const p = toView(s.pts[0], s.pts[1]); nameTag(s.by, p.x, p.y, s.c || "#64748b"); }
            }
        });
        drawAgent();
        if (drawing && drawing.lasso) {
            ctx.setLineDash([6, 5]);
            strokePath(drawing.pts.concat(drawing.pts.slice(0, 2)), penColor, 2);
            ctx.setLineDash([]);
        } else if (drawing) strokePath(drawing.pts, penColor, 3);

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
    function pulse(id, color) {
        if (!settings.pulse || !id || !graph.hasNode(id) || !visible()) return;
        if (window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
        for (let i = pulses.length - 1; i >= 0; i--) if (pulses[i].id === id && pulses[i].color === color) pulses.splice(i, 1);
        pulses.push({ id, color: color || "#2563eb", start: performance.now() });
        redraw();
    }

    function localPoint(e) {
        const r = container.getBoundingClientRect();
        return { x: e.clientX - r.left, y: e.clientY - r.top };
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
        const s = { id: Math.random().toString(36).slice(2, 10), v: view(), c: penColor, w: 3, pts: g };
        if (strokes().length >= MAX_STROKES) { notify("The canvas is full of drawings: erase some first.", "warning"); return; }
        if (shared) shared.addStroke(s);
        else localStrokes.push(s);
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
        if (shared) shared.removeStrokes(hit);
        else localStrokes = localStrokes.filter(s => !hit.includes(s.id));
        redraw();
    }

    function clearDrawings() {
        const v = view();
        if (shared) shared.removeStrokes(strokes().filter(s => s.v === v).map(s => s.id));
        else localStrokes = localStrokes.filter(s => s.v !== v);
        redraw();
    }

    ink.addEventListener("pointerdown", e => {
        if (e.button !== 0) return;
        closeMenu();
        const p = localPoint(e);
        if (tool === "text") { e.preventDefault(); startText(p.x, p.y); return; }
        ink.setPointerCapture(e.pointerId);
        if (tool === "pen") drawing = { pts: [p.x, p.y] };
        else if (tool === "lasso") drawing = { pts: [p.x, p.y], lasso: true };
        else if (tool === "eraser") { erasing = true; eraseAt(p.x, p.y); }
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

    // ── Tools ──

    const drawBtn = document.getElementById("toggle-draw");
    const dragBtn = document.getElementById("toggle-drag");

    function setTool(next) {
        if (!TOOLS.some(t => t[0] === next)) return;
        tool = next;
        drawing = null;
        erasing = false;
        ui.setDragMode(tool === "move");
        container.dataset.tool = tool;
        if (tool !== "text") closeTextInput(true);
        if (drawBtn) drawBtn.classList.toggle("active", tool === "pen" || tool === "eraser" || tool === "text" || tool === "lasso");
        if (drawBtn) drawBtn.textContent = tool === "eraser" ? "🧽" : tool === "text" ? "🔤" : tool === "lasso" ? "➰" : "✏️";
        if (shared && !penColorChosen) penColor = shared.user().color || penColor;
    }

    if (drawBtn) drawBtn.addEventListener("click", () => setTool(tool === "pen" || tool === "eraser" || tool === "text" || tool === "lasso" ? "select" : "pen"));

    // Square links: a switch at the end of the layout menu.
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
        viewsBox = document.createElement("div");
        viewsBox.id = "saved-views";
        layoutMenu.appendChild(viewsBox);
        renderViews();
        // Another document has its own views: show them when the menu opens.
        const layoutToggle = document.getElementById("layout-toggle");
        if (layoutToggle) layoutToggle.addEventListener("click", renderViews);
        // Coming back from the box diagram: draw the network's own minimap and layers again.
        const diagramToggle = document.getElementById("toggle-diagram");
        if (diagramToggle) diagramToggle.addEventListener("click", () => setTimeout(() => sigma.refresh(), 80));
    }

    // Texts and pictures can be dragged to another place (select and move tools), like a node.
    let moving = null;                 // { item: a copy with the new place, id, last, moved }
    function itemAt(x, y) {
        const v = view();
        const media = mediaAt(x, y);
        if (media) return media;
        return strokes().filter(s => s.t === "text" && s.v === v).reverse().find(s => { const b = textBox(s); return x >= b.x - 4 && x <= b.x + b.w + 4 && y >= b.y - 4 && y <= b.y + b.h + 4; }) || null;
    }
    container.addEventListener("pointerdown", e => {
        if (e.button !== 0 || (tool !== "select" && tool !== "move") || !visible()) return;
        if (!(e.target === ink || sigmaContainer.contains(e.target) || mediaLayer.contains(e.target))) return;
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
            if (!moving && !panning && (tool === "select" || tool === "move") && e.buttons === 0) { const p = localPoint(e); container.classList.toggle("over-item", !(hovered && graph.hasNode(hovered)) && Boolean(itemAt(p.x, p.y))); }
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
        placeMedia();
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
            if (shared) { shared.removeStrokes([m.item.id]); shared.addStroke(next); } else { const i = localStrokes.findIndex(s => s.id === m.item.id); if (i >= 0) localStrokes[i] = next; }
            tick("drop");
        }
        moving = null;
        placeMedia();
        redraw();
    };
    container.addEventListener("pointerup", endMove, true);
    container.addEventListener("pointercancel", endMove, true);

    // The middle button drags the canvas, whatever the tool.
    let panning = null;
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
    if (dragBtn) dragBtn.addEventListener("click", () => setTimeout(() => { tool = ui.isDragMode() ? "move" : "select"; container.dataset.tool = tool; if (drawBtn) { drawBtn.classList.remove("active"); drawBtn.textContent = "✏️"; } }, 0));
    document.addEventListener("keydown", e => {
        if (e.key !== "Escape") return;
        if (menu) { closeMenu(); return; }
        if (tool !== "select" && !document.querySelector(".modal-overlay:not(.hidden)")) setTool("select");
    });

    // ── Right-click menu ──

    function el(tag, className, text) {
        const e = document.createElement(tag);
        if (className) e.className = className;
        if (text !== undefined) e.textContent = text;
        return e;
    }

    function closeMenu() {
        if (menu) { menu.remove(); menu = null; }
    }

    function addHere(kind, at, node) {
        // The new node lands where the menu was opened.
        pending = { x: at.x, y: at.y, v: view(), at: Date.now() };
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

        const region = node ? null : regionAt(p.x, p.y);
        if (region) {
            section(`Region: ${String(region.label || "").slice(0, 40)}`);
            item("➰", "Select its nodes", () => selectNodes((region.ids || []).filter(id => graph.hasNode(id)), "the region"));
            item("🧽", "Remove this region", () => removeItem(region.id), { hint: "Only the shading goes: the nodes stay" });
        }
        const link = node ? null : linkAt(p.x, p.y);
        if (link && link.attrs.edgeType && !app.isPreview()) {
            section(`Link: ${String(link.attrs.label || "").slice(0, 40)}`);
            item("🏷️", "Tag this link…", () => askTag(p.x, p.y, link), { hint: "A short label on the link itself (kept in the document as a statement about it)" });
            (link.attrs.tags || []).slice(0, 6).forEach(t => item("✕", `Remove the tag “${String(t.text).slice(0, 30)}”`, () => untagLink(t, link)));
        }
        const under = strokesAt(p.x, p.y)[0];
        if (under) {
            // A drawing under the mouse: select with it, or remove it.
            const inside = nodesInside(under.pts);
            section(under.by ? `Drawing by ${String(under.by).slice(0, 30)}` : "This drawing");
            item("➰", `Select the ${inside.length} node${inside.length === 1 ? "" : "s"} inside`, () => selectNodes(inside, "the drawing"), { hint: "The drawing is closed from its end to its start" });
            { const chosen = app.getSelectedNodes ? app.getSelectedNodes() : []; if (chosen.length) item("🧲", `Move the ${chosen.length} selected node${chosen.length === 1 ? "" : "s"} inside`, () => { const n = arrangeInPolygon(chosen, under.pts); notify(n ? `Arranged ${n} node${n === 1 ? "" : "s"} inside the drawing.` : "Draw a closed shape first.", n ? "success" : "info"); }, { hint: "The selected nodes are spread evenly inside this shape" }); }
            item("🧽", "Erase this drawing", () => { if (shared) shared.removeStrokes([under.id]); else localStrokes = localStrokes.filter(s => s.id !== under.id); redraw(); });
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
        item("🔤", "Write text here…", () => startText(p.x, p.y), { hint: "Type on the canvas; it stays with the graph. Not part of the document." });

        section("Mouse tool");
        TOOLS.forEach(([id, icon, title, hint]) => item(icon, title, () => setTool(id), { active: tool === id, hint }));
        const colors = el("div", "canvas-menu-colors");
        PEN_COLORS.concat(shared && !PEN_COLORS.includes(shared.user().color) ? [shared.user().color] : []).forEach(c => {
            const sw = el("button", `canvas-swatch${c === penColor ? " active" : ""}`);
            sw.type = "button";
            sw.style.background = c;
            sw.title = "Pen colour";
            sw.addEventListener("click", ev => { ev.stopPropagation(); penColor = c; penColorChosen = true; closeMenu(); setTool("pen"); });
            colors.appendChild(sw);
        });
        menu.appendChild(colors);

        const mine = strokes().filter(s => s.v === view()).length;
        const media = node ? null : mediaAt(p.x, p.y);
        if (media) {
            section(media.kind === "video" ? "Video" : "Picture");
            item("🧽", "Remove it from the canvas", () => removeItem(media.id));
        }
        section("Canvas");
        item("🖼️", "Picture or video here…", () => askMedia(p.x, p.y), { hint: "A link or a file: image, GIF or video. It stays with the graph" });
        if (mine) {
            item("🗑", shared ? "Clear drawings and text (for everyone)" : "Clear drawings and text", b => {
                if (!b.classList.contains("confirm")) { b.classList.add("confirm"); b.querySelector(".canvas-menu-label").textContent = `Really clear ${mine} item${mine === 1 ? "" : "s"}?`; return; }
                closeMenu();
                clearDrawings();
            }, { danger: true, keep: true });
        }
        if (shared) item("📡", "Cast my view to everyone…", castView, { hint: "The others see the graph as you do: same view, zoom and place" });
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

    // ── Where nodes are: new ones where the menu was, and the same for everyone ──

    ui.setPlacementProvider(id => {
        const v = view();
        const s = shared && shared.pos(v, id);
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

    /** Tell the others where my nodes are (after a layout, a drag, a placed node). */
    function publish(ids) {
        if (shared && visible()) shared.setPos(view(), positions(ids));
    }

    /** The others moved nodes: put mine in the same places. */
    function adoptPositions() {
        if (!shared) return;
        const v = view();
        let moved = 0;
        graph.forEachNode((id, a) => {
            if (id === ui.draggedNode()) return;
            const s = shared.pos(v, id);
            if (s && (Math.abs(s[0] - a.x) > 0.05 || Math.abs(s[1] - a.y) > 0.05)) {
                graph.setNodeAttribute(id, "x", s[0]);
                graph.setNodeAttribute(id, "y", s[1]);
                moved += 1;
            }
        });
        if (moved) { ui.stopLayout(); sigma.refresh(); }
    }

    // A layout I caused is sent to the others. One caused by someone else's edit is not:
    // their places arrive and mine follow; only nodes nobody placed are filled in.
    let remoteRender = false;
    let gapTimer = null;
    function fillGaps() {
        if (!shared || !visible()) return;
        const v = view();
        const ids = graph.nodes().filter(id => !shared.pos(v, id));
        if (ids.length) publish(ids);
    }
    ui.onLayoutSettled(() => {
        if (!shared) return;
        if (!remoteRender) { publish(); return; }
        adoptPositions();
        clearTimeout(gapTimer);
        gapTimer = setTimeout(fillGaps, 600);
    });
    // Choosing a layout, stopping it or resetting the view is mine again.
    ["layout-menu", "stop-layout", "reset-view"].forEach(id => {
        const b = document.getElementById(id);
        if (b) b.addEventListener("click", () => { remoteRender = false; }, true);
    });
    ui.onNodeMoved(id => publish([id]));

    function afterRender(opts = {}) {
        remoteRender = Boolean(opts.remote);
        if (placed.length) { const ids = placed; placed = []; publish(ids); }
        placeCursors();
        redraw();
    }

    // ── Everyone's mouse ──

    const cursorEls = new Map();
    let lastSent = 0;
    let sendTimer = null;

    function sendCursor(c) {
        if (!shared) return;
        clearTimeout(sendTimer);
        const wait = 50 - (Date.now() - lastSent);
        const go = () => { lastSent = Date.now(); if (shared) shared.setCursor(c); };
        if (wait <= 0 || !c) go(); else sendTimer = setTimeout(go, wait);
    }

    container.addEventListener("pointermove", e => {
        if (!shared || !visible()) return;
        const p = localPoint(e);
        const g = toGraph(p.x, p.y);
        sendCursor({ x: round(g.x), y: round(g.y), v: view() });
    });
    container.addEventListener("pointerleave", () => sendCursor(null));

    function placeCursors() {
        const list = shared && visible() ? shared.cursors().filter(c => c.v === view()) : [];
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
        if (!shared) { notify("Casting a view needs a shared session.", "info"); return; }
        if (!visible()) { notify("Casting works in the network view: leave the box diagram first.", "info"); return; }
        const others = shared.people();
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
                shared.cast({ v: view(), cam: sigma.getCamera().getState() });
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

    // ── Wiring ──

    sigma.on("afterRender", () => { updateGrid(); drawSquareLinks(); placeMedia(); placeCursors(); redraw(); });
    window.addEventListener("theme-changed", updateGrid);
    // Picking a node up and putting it down (move tool).
    sigma.on("downNode", () => { if (ui.isDragMode()) tick("pick"); });
    ui.onNodeMoved(() => tick("drop"));
    window.addEventListener("resize", redraw);
    // My own selection pulses in the accent colour; the others' in theirs (shared session).
    ui.onSelectionChange((id, ids) => { if (id && (!ids || ids.length <= 1 || ids[ids.length - 1] === id)) pulse(id, shared ? shared.user().color : "#2563eb"); });
    setTool("select");
    applySquare();
    redraw();

    return {
        setTool,
        getTool: () => tool,
        tools: () => TOOLS.map(t => ({ id: t[0], title: t[2] })),
        pulse,
        /** Rings that stay around nodes, with notes under them (SHACL results); [] clears them. */
        /** The pick-up or drop click ("pick" | "drop"), as the settings allow. */
        tick,
        nodesInside,
        saveView,
        applyView,
        deleteView,
        views: () => savedViews().map(v => ({ name: v.name, view: v.view, layout: v.layout, nodes: Object.keys(v.pos || {}).length, savedAt: v.savedAt })),
        addMedia,
        drawShape,
        removeItem: id => { const s = strokes().find(x => x.id === id); if (s) removeItem(id); return Boolean(s); },
        arrangeInPolygon,
        addOutline,
        addRegion,
        removeRegion: id => { const s = strokes().find(x => x.id === id && x.t === "region"); if (s) removeItem(id); return Boolean(s); },
        regions: () => strokes().filter(s => s.t === "region" && s.v === view()).map(s => ({ id: s.id, label: s.label, by: s.by || null, colour: s.c || null, nodes: (s.ids || []).filter(id => graph.hasNode(id)) })),
        agentTouched,
        agentAt,
        agentMarks: () => Object.fromEntries(agentMarks),
        tagLink,
        linkAt,
        /** A text note next to a node (it stays with the graph; shared in a room). Returns its id, or null. */
        addNote(nodeId, text, colour) {
            if (!graph.hasNode(nodeId) || strokes().length >= MAX_STROKES) return null;
            const a = graph.getNodeAttributes(nodeId);
            const p = toView(a.x, a.y);
            const g = toGraph(p.x + nodeRadius(nodeId) + 10, p.y + nodeRadius(nodeId) + 8);
            const s = { id: Math.random().toString(36).slice(2, 10), v: view(), t: "text", x: round(g.x), y: round(g.y), text: String(text).trim().slice(0, 400), c: colour || penColor, s: 15 };
            if (!s.text) return null;
            if (shared) shared.addStroke(s); else localStrokes.push(s);
            redraw();
            return s.id;
        },
        setHighlights(list) { highlights = Array.isArray(list) ? list : []; redraw(); },
        highlights: () => highlights.slice(),
        castView,
        clearDrawings,
        drawings: () => strokes().filter(s => s.v === view()).length,
        /** Drawings and texts of the current view, as stored (graph coordinates). */
        items: () => strokes().filter(s => s.v === view()).map(s => Object.assign({}, s)),
        texts: () => strokes().filter(s => s.v === view() && s.t === "text").map(s => s.text),
        startText,
        /** grid, pulse, vibrate, sound (kept in this browser). */
        settings: () => Object.assign({}, settings, { canVibrate: typeof navigator.vibrate === "function" }),
        setSetting(key, value) {
            if (!(key in settings)) return;
            settings[key] = Boolean(value);
            try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings)); } catch (_) { /* storage blocked */ }
            updateGrid();
            if (key === "square") { settings.square = !settings.square; setSquare(!settings.square); }
            if (key === "areas") applyEdgeLook();
            if (key === "curved") { settings.curved = !settings.curved; setCurved(!settings.curved); }
            if (key === "detail" || key === "minimap") sigma.refresh();
            redraw();
            if (key === "sound" && value) { tick("pick"); setTimeout(() => tick("drop"), 260); }
        },
        afterRender,
        onDiagram: () => { closeMenu(); placeCursors(); redraw(); },
        /** The shared session's adapter (collab/client.js), or null when it ends. */
        setShared(adapter) {
            shared = adapter || null;
            lastCast = null;
            castBox.hidden = true;
            if (shared && !penColorChosen) penColor = shared.user().color || penColor;
            placeCursors();
            redraw();
            if (shared) adoptPositions();
        },
        /** Something in the shared session changed: "ink", "pos", "cursors", or a cast ("cast", data). */
        sharedChanged(kind, data) {
            if (kind === "ink") redraw();
            else if (kind === "pos") adoptPositions();
            else if (kind === "cursors") placeCursors();
            else if (kind === "cast") receiveCast(data);
            else if (kind === "select") pulse(data.id, data.color);
        },
    };
}
