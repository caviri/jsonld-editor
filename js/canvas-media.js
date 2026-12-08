/* ==============================================
   JSON-LD Graph Visualization — Canvas: pictures and video
   ==============================================

   A part of the canvas tools (js/canvas.js builds `core` and calls this).

   Pictures and video put on the canvas (#media-layer): items { t: "media" }
   in the one list of the canvas, placed again with every frame of the graph.
   Dragging one to another place is in js/canvas.js, with the texts.
*/

function createCanvasMedia(core) {
    const { app, sigma, container, ink, MAX_STROKES, view, visible, toGraph, toView, round, strokes, shownItem } = core;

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
            const m = shownItem(s);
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
        if (core.shared && url.length > 900000) { out.why = "In a shared room a file can be up to about 650 KB: use a link (https://…) for larger ones."; return out; }
        if (url.length > 6000000) { out.why = "The file is too large (4 MB at most): use a link (https://…)."; return out; }
        if (strokes().length >= MAX_STROKES) { out.why = "The canvas is full: remove something first."; return out; }
        const g = toGraph(x, y);
        const g2 = toGraph(x + Math.max(40, Math.min(1200, width)), y);
        const s = { id: Math.random().toString(36).slice(2, 10), v: view(), t: "media", kind: kind || (isVideo(url) ? "video" : "image"), src: url, x: round(g.x), y: round(g.y), w: round(Math.abs(g2.x - g.x)), cap: String(caption || "").slice(0, 120) };
        core.addItem(s);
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

    /** May this address be shown as a picture or a video? (Also asked of everything read from a file, this browser or the room.) */
    const okSrc = src => typeof src === "string" && MEDIA_OK.test(src);

    return { layer: mediaLayer, placeMedia, mediaAt, addMedia, askMedia, okSrc };
}
