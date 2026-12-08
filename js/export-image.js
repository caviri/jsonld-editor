/* ==============================================
   JSON-LD Graph Visualization — Export the picture
   ==============================================

   Export ▾ → Image (.png) / Image (.svg): the graph view as the person sees
   it now (same zoom, same place, same filters), without the buttons, the
   minimap and the chips.

     network view, PNG   the layers of the page put on one canvas, in their
                         order: background, grid, the layer under the nodes
                         (class areas, regions, square / curved links), Sigma's
                         own canvases (links, link labels, nodes, labels,
                         hovers), pictures, then the ink layer (drawings,
                         notes, rings). Sigma's WebGL canvases keep their
                         pixels only until the browser has shown the frame:
                         sigma.refresh() draws a frame at once (Sigma 2.4), and
                         the canvases are read right after it, in the same task.
     network view, SVG   a real vector drawing made from the graph itself:
                         regions, class areas and their bands, links (straight,
                         with arrowheads, with labels when the page shows
                         them), nodes and their labels, drawings and notes.
     box diagram         it already is an SVG: a copy with its styles written
                         into it, so the file stands alone; the PNG is that
                         copy drawn on a canvas.

   A picture from another site can only be put on a canvas when that site
   allows it (CORS): otherwise it is left out, and the notice says so.

   All text (labels, notes, captions) is escaped in the SVG.
*/

function createImageExport(app, deps) {
    const { graph, sigma, notify } = deps;
    const SVG_NS = "http://www.w3.org/2000/svg";
    const UI_FONT = "system-ui, -apple-system, 'Segoe UI', sans-serif";

    const sigmaContainer = () => document.getElementById("sigma-container");
    const cssVar = (name, fallback) => getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback;
    const background = () => cssVar("--bg-graph", "#ffffff");
    const isDark = () => document.documentElement.getAttribute("data-theme") === "dark";
    const round = n => Math.round(n * 100) / 100;

    /** Text for an XML text node or attribute value; characters XML 1.0 does not allow are dropped. */
    function xml(value) {
        return String(value === undefined || value === null ? "" : value)
            .replace(/[^\u0009\u000A\u000D -퟿-�\u{10000}-\u{10FFFF}]/gu, "")
            .replace(/&/g, "&amp;")
            .replace(/</g, "&lt;")
            .replace(/>/g, "&gt;")
            .replace(/"/g, "&quot;")
            .replace(/'/g, "&#39;");
    }

    /** A colour as the SVG can take it: only what looks like one (it is written into an attribute). */
    function colour(value, fallback) {
        const s = String(value || "").trim();
        return /^(#[0-9a-f]{3,8}|rgba?\([\d\s.,%/]+\)|hsla?\([\d\s.,%/a-z]+\)|[a-z]{3,24})$/i.test(s) ? s : fallback;
    }

    /** "#rrggbbaa" → { color: "#rrggbb", opacity }: not every SVG reader knows eight-digit colours. */
    function solid(value, fallback) {
        const c = colour(value, fallback);
        const m = /^#([0-9a-f]{6})([0-9a-f]{2})$/i.exec(c);
        return m ? { color: `#${m[1]}`, opacity: round(parseInt(m[2], 16) / 255) } : { color: c, opacity: 1 };
    }

    const hex6 = (value, fallback) => (/^#[0-9a-f]{6}$/i.test(String(value || "")) ? value : fallback);

    function baseName() {
        const name = app.io && app.io.baseName ? app.io.baseName() : String(app.getFileName() || "graph").replace(/\.[a-z0-9]+$/i, "");
        return String(name || "graph").replace(/[\\/:*?"<>|]+/g, "-");
    }

    // ══ The network view as SVG ══

    function networkSvg() {
        const { width, height } = sigma.getDimensions();
        if (!(width > 0 && height > 0)) return { ok: false, error: "The graph is not on screen: there is nothing to draw." };
        const toView = (x, y) => sigma.graphToViewport({ x, y });
        const scale = size => (typeof sigma.scaleSize === "function" ? sigma.scaleSize(size) : size);
        const canvas = app.getCanvas && app.getCanvas();
        const settings = canvas && canvas.settings ? canvas.settings() : {};
        const dark = isDark();
        const bg = colour(background(), "#ffffff");
        const textColour = colour(cssVar("--text-primary", "#1e293b"), "#1e293b");
        const labelSize = Number(sigma.getSetting("labelSize")) || 11;
        const view = app.getView();
        const items = canvas && canvas.items && !app.isPreview() ? canvas.items().filter(s => !s.v || s.v === view) : [];
        const out = [];

        // The nodes that are shown, with where they are on screen.
        const nodes = new Map();
        graph.forEachNode((id, a) => {
            if (a.hidden || !Number.isFinite(a.x) || !Number.isFinite(a.y)) return;
            const p = toView(a.x, a.y);
            nodes.set(id, { id, x: p.x, y: p.y, r: Math.max(1, scale(a.size || 8)), a });
        });

        // Regions: a shaded, named box around their nodes (js/canvas-regions.js).
        const regions = [];
        items.forEach(s => {
            if (s.t !== "region") return;
            let x0 = Infinity; let y0 = Infinity; let x1 = -Infinity; let y1 = -Infinity; let n = 0;
            (s.ids || []).forEach(id => {
                const node = nodes.get(id);
                if (!node) return;
                const rad = node.r + 26;
                x0 = Math.min(x0, node.x - rad); x1 = Math.max(x1, node.x + rad); y0 = Math.min(y0, node.y - rad - 6); y1 = Math.max(y1, node.y + rad + 10);
                n += 1;
            });
            if (!n) return;
            const hex = hex6(s.c, "#7c3aed");
            const text = `${String(s.label || "Region").slice(0, 60)} · ${n}${s.by ? ` — ${s.by}` : ""}`;
            regions.push(`<g class="region"><rect x="${round(x0)}" y="${round(y0)}" width="${round(x1 - x0)}" height="${round(y1 - y0)}" rx="18" fill="${hex}" fill-opacity="0.11" stroke="${hex}" stroke-opacity="0.6" stroke-width="1.5" stroke-dasharray="7 5"/>`
                + `<text x="${round(x0 + 12)}" y="${round(y0 - 6)}" font-family="${UI_FONT}" font-size="12" font-weight="700" fill="${hex}">${xml(text)}</text></g>`);
        });

        // Class areas and the bands between them (js/canvas-links.js: the same rules).
        const areas = [];
        let pale = false;
        if (settings.areas) {
            const groups = new Map();
            nodes.forEach(node => {
                const key = node.a.nodeType || "Untyped";
                let g = groups.get(key);
                if (!g) { g = { type: key, color: node.a.originalColor || node.a.color || "#94a3b8", members: [], sx: 0, sy: 0 }; groups.set(key, g); }
                g.members.push(node);
                g.sx += node.x; g.sy += node.y;
            });
            const list = [...groups.values()];
            list.forEach(g => {
                g.x = g.sx / g.members.length; g.y = g.sy / g.members.length;
                g.r = g.members.reduce((m, n) => Math.max(m, Math.hypot(n.x - g.x, n.y - g.y)), 0) + 30;
            });
            let overlap = 0; let pairs = 0;
            for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) { pairs += 1; if (Math.hypot(list[i].x - list[j].x, list[i].y - list[j].y) < Math.max(list[i].r, list[j].r) * 0.9) overlap += 1; }
            if (list.length >= 2 && !(pairs && overlap / pairs > 0.34)) {
                pale = true;
                const of = new Map();
                list.forEach((g, i) => g.members.forEach(n => of.set(n.id, i)));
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
                const bandColour = dark ? "#e2e8f0" : "#334155";
                const bandOpacity = dark ? 0.22 : 0.2;
                bands.forEach(b => {
                    const a = list[b.i]; const c = list[b.j];
                    const dx = c.x - a.x; const dy = c.y - a.y;
                    const d = Math.hypot(dx, dy) || 1;
                    if (d <= a.r + c.r + 8) return;
                    const ux = dx / d; const uy = dy / d;
                    const side = bands.has(`${b.j}|${b.i}`) ? 7 : 0;
                    const x1 = a.x + ux * a.r - uy * side; const y1 = a.y + uy * a.r + ux * side;
                    const x2 = c.x - ux * (c.r + 9) - uy * side; const y2 = c.y - uy * (c.r + 9) + ux * side;
                    const w = Math.min(16, 2 + 3 * Math.log2(1 + b.n));
                    const head = w * 0.9 + 6;
                    const tip = [x2 + ux * 9, y2 + uy * 9, x2 - ux * (head - 9) - uy * head * 0.7, y2 - uy * (head - 9) + ux * head * 0.7, x2 - ux * (head - 9) + uy * head * 0.7, y2 - uy * (head - 9) - ux * head * 0.7].map(round);
                    let label = "";
                    if (d - a.r - c.r > 70) {
                        const top = [...b.labels.entries()].sort((p, q) => q[1] - p[1])[0];
                        const text = `${b.n} × ${top ? top[0] : "link"}${b.labels.size > 1 ? ` +${b.labels.size - 1}` : ""}`;
                        label = `<text x="${round((x1 + x2) / 2)}" y="${round((y1 + y2) / 2 + 3.5)}" text-anchor="middle" font-family="${UI_FONT}" font-size="10" font-weight="600" fill="${bandColour}" fill-opacity="0.85" stroke="${bg}" stroke-width="4" stroke-linejoin="round" paint-order="stroke">${xml(text)}</text>`;
                    }
                    areas.push(`<g class="band"><line x1="${round(x1)}" y1="${round(y1)}" x2="${round(x2)}" y2="${round(y2)}" stroke="${bandColour}" stroke-opacity="${bandOpacity}" stroke-width="${round(w)}"/>`
                        + `<polygon points="${tip.join(" ")}" fill="${bandColour}" fill-opacity="${bandOpacity}"/>${label}</g>`);
                });
                list.forEach(g => {
                    const hex = hex6(g.color, "#94a3b8");
                    areas.push(`<g class="area"><circle cx="${round(g.x)}" cy="${round(g.y)}" r="${round(g.r)}" fill="${hex}" fill-opacity="${dark ? 0.12 : 0.08}" stroke="${hex}" stroke-opacity="0.4" stroke-width="1.5"/>`
                        + `<text x="${round(g.x)}" y="${round(g.y - g.r - 7)}" text-anchor="middle" font-family="${UI_FONT}" font-size="12" font-weight="700" fill="${hex}">${xml(`${g.type} · ${g.members.length}`)}</text></g>`);
                });
            }
        }

        // Links: straight, with an arrowhead at the node they point to.
        const links = [];
        const linkLabels = [];
        const showLinkLabels = Boolean(sigma.getSetting("renderEdgeLabels"));
        graph.forEachEdge((edge, attrs, source, target) => {
            if (attrs.hidden || source === target) return;
            const s = nodes.get(source); const t = nodes.get(target);
            if (!s || !t) return;
            const dx = t.x - s.x; const dy = t.y - s.y;
            const d = Math.hypot(dx, dy);
            if (!(d > 0)) return;
            const ux = dx / d; const uy = dy / d;
            // As the page draws it: a link between two class areas is pale, unless it is highlighted or dimmed.
            const faint = pale && attrs.color === attrs.originalColor && s.a.nodeType !== t.a.nodeType;
            const paint = solid(attrs.color, "#94a3b8");
            const opacity = round(paint.opacity * (faint ? 0.24 : 1));
            const w = Math.max(0.6, scale(faint ? 1 : attrs.size || 2));
            const head = Math.min(Math.max(5, w * 2.5), Math.max(0, d - t.r));
            const tipX = t.x - ux * t.r; const tipY = t.y - uy * t.r;
            const baseX = tipX - ux * head; const baseY = tipY - uy * head;
            const half = Math.max(2.2, w);
            const o = opacity < 1 ? ` opacity="${opacity}"` : "";
            links.push(`<g class="link"${o}><line x1="${round(s.x)}" y1="${round(s.y)}" x2="${round(baseX)}" y2="${round(baseY)}" stroke="${paint.color}" stroke-width="${round(w)}"/>`
                + `<polygon points="${[tipX, tipY, baseX - uy * half, baseY + ux * half, baseX + uy * half, baseY - ux * half].map(round).join(" ")}" fill="${paint.color}"/></g>`);
            if (showLinkLabels && attrs.label && !faint) {
                let angle = Math.atan2(dy, dx) * 180 / Math.PI;
                if (angle > 90 || angle < -90) angle += 180;
                const mx = round((s.x + t.x) / 2); const my = round((s.y + t.y) / 2);
                linkLabels.push(`<text class="link-label" x="${mx}" y="${my}" dy="-3" transform="rotate(${round(angle)} ${mx} ${my})" text-anchor="middle" font-family="sans-serif" font-size="10" fill="${paint.color}" stroke="${bg}" stroke-width="3" stroke-linejoin="round" paint-order="stroke">${xml(attrs.label)}</text>`);
            }
        });

        // Nodes, then their labels (the labels the page shows now, when Sigma says which).
        const circles = [];
        const labels = [];
        const shownLabels = sigma.displayedLabels instanceof Set && sigma.displayedLabels.size ? sigma.displayedLabels : null;
        const ordered = [...nodes.values()].sort((p, q) => (p.a.zIndex || 0) - (q.a.zIndex || 0));
        ordered.forEach(node => {
            const a = node.a;
            const fill = solid(a.color, "#64748b");
            const x = round(node.x); const y = round(node.y); const r = round(node.r);
            const ring = a.external ? `<circle class="external" cx="${x}" cy="${y}" r="${round(node.r + 3)}" fill="none" stroke="${fill.color}" stroke-width="1.5" stroke-dasharray="3 3"/>` : "";
            circles.push(`${ring}<circle class="node" cx="${x}" cy="${y}" r="${r}" fill="${fill.color}"${fill.opacity < 1 ? ` fill-opacity="${fill.opacity}"` : ""}><title>${xml(a.label || node.id)}${a.nodeType ? ` (${xml(a.nodeType)})` : ""}</title></circle>`);
            if (!a.label || (shownLabels && !shownLabels.has(node.id))) return;
            const text = String(a.label).length > 28 ? `${String(a.label).slice(0, 27)}…` : String(a.label);
            labels.push(`<text class="node-label" x="${x}" y="${round(node.y + node.r + 5 + labelSize * 0.82)}" text-anchor="middle" font-family="sans-serif" font-size="${labelSize}" fill="${textColour}" stroke="${bg}" stroke-width="3" stroke-linejoin="round" paint-order="stroke">${xml(text)}</text>`);
        });

        // Drawings and notes (graph coordinates, like the nodes); pictures as links to where they are.
        const ink = [];
        const MEDIA_OK = /^(https:\/\/[^\s"'<>]+|data:image\/(png|jpeg|gif|webp|avif);base64,[A-Za-z0-9+/=]+)$/i;
        items.forEach(s => {
            if (s.t === "region") return;
            if (s.t === "text") {
                const p = toView(s.x, s.y);
                const size = Number(s.s) || 15;
                const lines = String(s.text || "").split("\n");
                const spans = lines.map((line, i) => `<tspan x="${round(p.x)}" y="${round(p.y + size * 0.85 + i * size * 1.25)}">${xml(line)}</tspan>`).join("");
                ink.push(`<text class="note" font-family="${UI_FONT}" font-size="${size}" font-weight="600" fill="${colour(s.c, "#111827")}" stroke="${bg}" stroke-width="4" stroke-linejoin="round" paint-order="stroke" xml:space="preserve">${spans}</text>`);
                return;
            }
            if (s.t === "media") {
                if (s.kind === "video" || !MEDIA_OK.test(String(s.src || ""))) return;
                const a = toView(s.x, s.y);
                const b = toView(s.x + (Number(s.w) || 1), s.y);
                const w = Math.max(24, Math.abs(b.x - a.x));
                // The height is not kept with the item: the picture on the page tells it.
                let h = w * 0.75;
                document.querySelectorAll("#media-layer .canvas-media img").forEach(img => { if (img.src === s.src && img.naturalWidth) h = w * img.naturalHeight / img.naturalWidth; });
                ink.push(`<image class="picture" x="${round(a.x)}" y="${round(a.y)}" width="${round(w)}" height="${round(h)}" href="${xml(s.src)}" preserveAspectRatio="xMidYMid meet"/>`);
                if (s.cap) ink.push(`<text class="caption" x="${round(a.x)}" y="${round(a.y + h + 14)}" font-family="${UI_FONT}" font-size="11" font-weight="600" fill="${colour(cssVar("--text-secondary", "#64748b"), "#64748b")}">${xml(s.cap)}</text>`);
                return;
            }
            if (!Array.isArray(s.pts) || s.pts.length < 2) return;
            const stroke = colour(s.c, "#e11d48");
            const w = Number(s.w) || 3;
            const pts = [];
            for (let i = 0; i + 1 < s.pts.length; i += 2) { const p = toView(s.pts[i], s.pts[i + 1]); pts.push(`${round(p.x)},${round(p.y)}`); }
            if (pts.length === 1) { const [x, y] = pts[0].split(","); ink.push(`<circle class="drawing" cx="${x}" cy="${y}" r="${round(w * 0.8)}" fill="${stroke}"/>`); return; }
            ink.push(`<polyline class="drawing" points="${pts.join(" ")}" fill="none" stroke="${stroke}" stroke-width="${round(w)}" stroke-linecap="round" stroke-linejoin="round"/>`);
        });

        out.push(`<?xml version="1.0" encoding="UTF-8"?>`);
        out.push(`<svg xmlns="${SVG_NS}" width="${round(width)}" height="${round(height)}" viewBox="0 0 ${round(width)} ${round(height)}">`);
        out.push(`<title>${xml(app.getFileName())}</title>`);
        out.push(`<rect class="background" width="100%" height="100%" fill="${bg}"/>`);
        const group = (id, parts) => { if (parts.length) out.push(`<g id="${id}">`, ...parts, "</g>"); };
        group("regions", regions);
        group("areas", areas);
        group("links", links);
        group("link-labels", linkLabels);
        group("nodes", circles);
        group("labels", labels);
        group("drawings", ink);
        out.push("</svg>");
        return { ok: true, text: out.join("\n") + "\n", width: Math.round(width), height: Math.round(height), view: "network", nodes: circles.length, links: links.length };
    }

    // ══ The box diagram as SVG: a copy that carries its own styles ══

    const SVG_STYLE = ["fill", "fill-opacity", "stroke", "stroke-width", "stroke-opacity", "stroke-dasharray", "stroke-linecap", "stroke-linejoin",
        "opacity", "font-family", "font-size", "font-weight", "font-style", "text-anchor", "dominant-baseline", "letter-spacing", "text-decoration",
        "paint-order", "visibility", "display"];

    function diagramSvg() {
        const svg = document.getElementById("diagram-svg");
        const box = svg && svg.getBoundingClientRect();
        if (!svg || !(box.width > 0 && box.height > 0)) return { ok: false, error: "The box diagram is not on screen: there is nothing to draw." };
        const copy = svg.cloneNode(true);
        const from = [svg, ...svg.querySelectorAll("*")];
        const to = [copy, ...copy.querySelectorAll("*")];
        from.forEach((el, i) => {
            const target = to[i];
            if (!target || el.namespaceURI !== SVG_NS) return;
            const tag = el.localName;
            if (tag === "defs" || tag === "title" || tag === "desc" || tag === "style") return;
            const cs = getComputedStyle(el);
            const style = SVG_STYLE.map(p => `${p}:${cs.getPropertyValue(p)}`).filter(d => !/:$/.test(d)).join(";");
            target.setAttribute("style", style);
        });
        const width = Math.round(box.width);
        const height = Math.round(box.height);
        copy.setAttribute("xmlns", SVG_NS);
        copy.setAttribute("width", width);
        copy.setAttribute("height", height);
        copy.setAttribute("viewBox", `0 0 ${width} ${height}`);
        copy.removeAttribute("id");
        copy.removeAttribute("aria-label");
        copy.style.display = "block";
        const holder = document.getElementById("diagram-container");
        let bg = holder ? getComputedStyle(holder).backgroundColor : "";
        if (!bg || /rgba\([^)]*,\s*0\)|transparent/.test(bg)) bg = background();
        const back = document.createElementNS(SVG_NS, "rect");
        back.setAttribute("width", "100%");
        back.setAttribute("height", "100%");
        back.setAttribute("fill", bg);
        copy.insertBefore(back, copy.firstChild);
        const text = `<?xml version="1.0" encoding="UTF-8"?>\n${new XMLSerializer().serializeToString(copy)}\n`;
        return { ok: true, text, width, height, view: "diagram", nodes: svg.querySelectorAll(".dg-node, .diagram-node, [data-node-id]").length };
    }

    /** The current view as SVG text: { ok, text, width, height, view } or { ok: false, error }. */
    function svg() {
        return app.isDiagram() ? diagramSvg() : networkSvg();
    }

    // ══ PNG ══

    const toBlob = canvas => new Promise((resolve, reject) => {
        try { canvas.toBlob(b => (b ? resolve(b) : reject(new Error("The browser could not make the image."))), "image/png"); } catch (err) { reject(err); }
    });

    function loadImage(src, cors) {
        return new Promise(resolve => {
            const img = new Image();
            let done = false;
            const end = value => { if (!done) { done = true; resolve(value); } };
            if (cors) img.crossOrigin = "anonymous";
            img.referrerPolicy = "no-referrer";
            img.onload = () => end(img);
            img.onerror = () => end(null);
            setTimeout(() => end(null), 6000);
            img.src = src;
        });
    }

    /** May this picture be drawn on a canvas that is then read? (A picture from a site that does not allow it taints the canvas.) */
    function readable(source) {
        try {
            const probe = document.createElement("canvas");
            probe.width = 1; probe.height = 1;
            const c = probe.getContext("2d");
            c.drawImage(source, 0, 0, 1, 1);
            c.getImageData(0, 0, 1, 1);
            return true;
        } catch (_) {
            return false;
        }
    }

    /** The pictures and videos on the canvas that can be drawn, with where they are; and how many cannot. */
    async function collectMedia(origin) {
        const found = [];
        let skipped = 0;
        const figures = [...document.querySelectorAll("#media-layer .canvas-media")];
        for (const figure of figures) {
            const el = figure.querySelector("img, video");
            if (!el) continue;
            const r = el.getBoundingClientRect();
            if (!(r.width > 0 && r.height > 0)) continue;
            let source = null;
            const loaded = el.tagName === "VIDEO" ? el.readyState >= 2 : el.complete && el.naturalWidth > 0;
            if (loaded && readable(el)) source = el;
            else if (el.tagName === "IMG" && el.src) {
                // Ask the picture's site again, this time for a copy a canvas may read.
                const again = await loadImage(el.src, true);
                if (again && readable(again)) source = again;
            }
            if (!source) { skipped += 1; continue; }
            const cap = figure.querySelector("figcaption");
            const cr = cap ? cap.getBoundingClientRect() : null;
            found.push({
                source, x: r.left - origin.left, y: r.top - origin.top, w: r.width, h: r.height,
                caption: cap ? { text: cap.textContent, x: cr.left - origin.left, y: cr.top - origin.top, w: cr.width, color: getComputedStyle(cap).color } : null,
            });
        }
        return { found, skipped };
    }

    /** The grid of the page (a CSS background of #sigma-container, js/canvas.js) drawn as lines. */
    function drawGrid(ctx, el, width, height) {
        const image = el.style.backgroundImage;
        if (!image) return;
        const colours = image.match(/rgba?\([^)]*\)/g) || [];
        const sizes = el.style.backgroundSize.split(",").map(s => parseFloat(s));
        const offsets = el.style.backgroundPosition.split(",")[0].trim().split(/\s+/).map(parseFloat);
        const major = colours[0]; const minor = colours[2];
        const big = sizes[0]; const small = sizes[2];
        const ox = offsets[0] || 0; const oy = offsets[1] || 0;
        const lines = (step, color) => {
            if (!(step > 2) || !color) return;
            ctx.fillStyle = color;
            for (let x = ox - Math.ceil(ox / step) * step; x < width; x += step) ctx.fillRect(x, 0, 1, height);
            for (let y = oy - Math.ceil(oy / step) * step; y < height; y += step) ctx.fillRect(0, y, width, 1);
        };
        lines(small, minor);
        lines(big, major);
    }

    async function networkPng() {
        const holder = sigmaContainer();
        const box = holder && holder.getBoundingClientRect();
        if (!holder || !(box.width > 0 && box.height > 0)) return { ok: false, error: "The graph is not on screen: there is nothing to draw." };
        const dpr = window.devicePixelRatio || 1;
        const width = Math.max(1, Math.round(box.width * dpr));
        const height = Math.max(1, Math.round(box.height * dpr));
        const media = await collectMedia(box);
        const canvas = document.createElement("canvas");
        canvas.width = width; canvas.height = height;
        const ctx = canvas.getContext("2d");
        ctx.fillStyle = background();
        ctx.fillRect(0, 0, width, height);
        ctx.save();
        ctx.scale(dpr, dpr);
        drawGrid(ctx, holder, box.width, box.height);
        ctx.restore();
        const put = layer => {
            if (!layer || !layer.width || !layer.height) return;
            const style = getComputedStyle(layer);
            if (style.display === "none" || style.visibility === "hidden") return;
            const r = layer.getBoundingClientRect();
            if (!(r.width > 0 && r.height > 0)) return;
            ctx.drawImage(layer, (r.left - box.left) * dpr, (r.top - box.top) * dpr, r.width * dpr, r.height * dpr);
        };
        // A WebGL canvas keeps what it drew only until the browser has shown the frame. refresh()
        // draws one now (and the page's own layers with it, on "afterRender"); from here to the end
        // of the layers nothing may wait, or the node layer would be read empty.
        sigma.refresh();
        holder.querySelectorAll("canvas").forEach(put);          // the layer under the nodes, then Sigma's own, in their order
        ctx.save();
        ctx.scale(dpr, dpr);
        media.found.forEach(m => {
            ctx.save();
            ctx.beginPath();
            if (ctx.roundRect) ctx.roundRect(m.x, m.y, m.w, m.h, 8); else ctx.rect(m.x, m.y, m.w, m.h);
            ctx.clip();
            try { ctx.drawImage(m.source, m.x, m.y, m.w, m.h); } catch (_) { /* a video without a frame yet */ }
            ctx.restore();
            if (m.caption && m.caption.text) {
                ctx.font = `600 11px ${UI_FONT}`;
                ctx.textBaseline = "top";
                ctx.fillStyle = m.caption.color || "#64748b";
                ctx.fillText(m.caption.text, m.caption.x, m.caption.y, Math.max(24, m.caption.w));
            }
        });
        ctx.restore();
        put(document.getElementById("ink-layer"));               // drawings, notes, rings
        const blob = await toBlob(canvas);
        return { ok: true, blob, width, height, view: "network", skippedMedia: media.skipped };
    }

    async function diagramPng() {
        const drawn = diagramSvg();
        if (!drawn.ok) return drawn;
        const dpr = window.devicePixelRatio || 1;
        const img = await loadImage(`data:image/svg+xml;charset=utf-8,${encodeURIComponent(drawn.text)}`, false);
        if (!img) return { ok: false, error: "The browser could not draw the diagram as an image." };
        const canvas = document.createElement("canvas");
        canvas.width = Math.max(1, Math.round(drawn.width * dpr));
        canvas.height = Math.max(1, Math.round(drawn.height * dpr));
        canvas.getContext("2d").drawImage(img, 0, 0, canvas.width, canvas.height);
        const blob = await toBlob(canvas);
        return { ok: true, blob, width: canvas.width, height: canvas.height, view: "diagram", skippedMedia: 0 };
    }

    /** The current view as a PNG: { ok, blob, width, height, view, skippedMedia } or { ok: false, error }. */
    async function png() {
        try {
            return await (app.isDiagram() ? diagramPng() : networkPng());
        } catch (err) {
            return { ok: false, error: `The image could not be made: ${err && err.message ? err.message : err}` };
        }
    }

    /**
     * Download the picture of the current view. → { ok, file, format, bytes, width, height, view, skippedMedia } or { ok: false, error }.
     * `quiet`: no notice (the caller says it).
     */
    async function download(format, opts = {}) {
        const kind = String(format || "").toLowerCase();
        if (kind !== "png" && kind !== "svg") return { ok: false, error: 'The format is "png" or "svg".' };
        const name = `${String(opts.filename || baseName()).replace(/[\\/:*?"<>|]+/g, "-")}.${kind}`;
        let result;
        let blob;
        if (kind === "svg") {
            result = svg();
            if (result.ok) blob = new Blob([result.text], { type: "image/svg+xml;charset=utf-8" });
        } else {
            result = await png();
            if (result.ok) blob = result.blob;
        }
        if (!result.ok) { if (!opts.quiet) notify(result.error, "warning"); return result; }
        app.download(blob, name, kind === "svg" ? "image/svg+xml" : "image/png");
        const skipped = result.skippedMedia || 0;
        const left = skipped ? ` ${skipped === 1 ? "1 picture or video is" : `${skipped} pictures or videos are`} not in it: the site ${skipped === 1 ? "it comes" : "they come"} from does not let a page copy ${skipped === 1 ? "it" : "them"}.` : "";
        if (!opts.quiet) notify(`Downloaded ${name} (${result.width} × ${result.height}${kind === "svg" ? ", vector" : " px"}).${left}`, skipped ? "warning" : "success");
        return { ok: true, file: name, format: kind, bytes: blob.size, width: result.width, height: result.height, view: result.view, skippedMedia: skipped };
    }

    // Export ▾ → Image (.png) / Image (.svg). These two buttons are this file's own
    // (data-export-image, not data-action: js/io.js does not handle them).
    document.querySelectorAll("[data-export-image]").forEach(item => {
        item.addEventListener("click", e => {
            e.stopPropagation();
            document.querySelectorAll(".file-menu.open").forEach(m => m.classList.remove("open"));
            download(item.dataset.exportImage);
        });
    });

    return { svg, png, download };
}
