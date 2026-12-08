// HTTP: the editor's static files, the collaboration API and the WebSocket
// endpoint (/ws/<document id>). Everything except the static files, the
// config and sign-in needs a token (Authorization: Bearer … or ?token=).
import http from "node:http";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { WebSocketServer } from "ws";
import { tokenFrom } from "./auth.js";
import { DOC_ID_RE, slugify } from "./storage.js";
import { model as M } from "./rooms.js";
import * as Y from "yjs";

const MIME = {
    ".html": "text/html; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".mjs": "text/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".jsonld": "application/ld+json; charset=utf-8",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".gif": "image/gif",
    ".ico": "image/x-icon",
    ".txt": "text/plain; charset=utf-8",
    ".md": "text/markdown; charset=utf-8",
    ".ttl": "text/turtle; charset=utf-8",
};
// Only these parts of the repository are served.
const STATIC_ROOTS = ["css/", "js/", "data/", "widgets/", "collab/"];
const STATIC_FILES = new Set(["index.html", "LICENSE"]);
const COLLAB_META = '<meta name="jsonld-editor-collab" content="api/collab/config">';

export function createHttp({ config, auth, storage, rooms, hfSync, vendor, version, templates, isReady }) {
    const started = Date.now();

    function ipOf(req) {
        if (config.trustProxy) {
            const f = req.headers["x-forwarded-for"];
            if (f) return String(f).split(",")[0].trim();
        }
        return req.socket.remoteAddress || "?";
    }

    function headers(extra = {}) {
        return Object.assign({
            "X-Content-Type-Options": "nosniff",
            "Referrer-Policy": "same-origin",
            "Content-Security-Policy": `frame-ancestors ${config.allowFraming}`,
        }, extra);
    }

    function json(res, status, body) {
        const data = Buffer.from(JSON.stringify(body));
        res.writeHead(status, headers({ "Content-Type": "application/json; charset=utf-8", "Content-Length": data.length, "Cache-Control": "no-store" }));
        res.end(data);
    }

    const fail = (res, status, error) => json(res, status, { ok: false, error });

    // ── Other sites (the static editor with this server's address pasted in) ──
    // Sign-in is a bearer token, never a cookie, so another site cannot act for
    // a signed-in person: it has to know the password itself.

    function sameSite(req, origin) {
        try { return new URL(origin).host === req.headers.host; } catch (_) { return false; }
    }

    function originAllowed(req) {
        const origin = req.headers.origin;
        if (!origin) return true; // not a browser page on another site
        if (sameSite(req, origin)) return true;
        return config.allowOrigins.includes("*") || config.allowOrigins.includes(origin.replace(/\/+$/, ""));
    }

    function cors(req, res) {
        const origin = req.headers.origin;
        if (!origin || !originAllowed(req)) return;
        res.setHeader("Access-Control-Allow-Origin", config.allowOrigins.includes("*") ? "*" : origin);
        res.setHeader("Vary", "Origin");
        res.setHeader("Access-Control-Allow-Headers", "Authorization, Content-Type");
        res.setHeader("Access-Control-Allow-Methods", "GET, POST, PATCH, DELETE, OPTIONS");
        res.setHeader("Access-Control-Max-Age", "600");
    }

    function publicUrl(req) {
        if (config.publicUrl) return config.publicUrl.replace(/\/*$/, "/");
        const proto = config.trustProxy && req.headers["x-forwarded-proto"] ? String(req.headers["x-forwarded-proto"]).split(",")[0].trim() : "http";
        return `${proto}://${req.headers.host}/`;
    }

    /** What a relay says about itself, to anyone: counts and sites, never names of rooms or people. */
    function relayInfo(req) {
        const services = new Map();
        let connections = 0;
        const people = new Set();
        rooms.all().forEach(r => r.conns.forEach((c, ws) => {
            connections += 1;
            people.add(c.user.id);
            const site = ws.site || "direct";
            services.set(site, (services.get(site) || 0) + 1);
        }));
        return {
            ok: true,
            title: config.title,
            version,
            ready: isReady(),
            uptime: Math.round((Date.now() - started) / 1000),
            address: publicUrl(req),
            password: config.authEnabled,
            rooms: storage.listDocIds().length,
            openRooms: rooms.all().filter(r => r.conns.size).length,
            people: people.size,
            connections,
            services: [...services.entries()].map(([site, n]) => ({ site, connections: n })).sort((a, b) => b.connections - a.connections),
            allowedSites: config.allowOrigins,
            storage: hfSync ? `Hugging Face dataset ${config.hf.repo}` : "this server's disk",
            editor: config.editorUrl,
        };
    }

    /** SERVE_APP=false: this server is a relay only; say what it is, who uses it and where the editor is. */
    function relayPage(req, res) {
        const esc = s => String(s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
        const me = publicUrl(req);
        let link = "";
        try { const u = new URL(config.editorUrl); u.searchParams.set("server", me); link = u.href; } catch (_) { /* no editor address */ }
        const html = Buffer.from(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${esc(config.title)} — relay</title>
<style>
:root{color-scheme:dark}
body{margin:0;background:#07090a;color:#7dfc9b;font:14px/1.55 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace}
main{max-width:46rem;margin:7vh auto;padding:0 1.2rem}
h1{font-size:15px;font-weight:400;margin:0 0 1.2rem;color:#c9a227}
h1 b{color:#7dfc9b}
h2{font-size:12px;font-weight:400;letter-spacing:.12em;text-transform:uppercase;color:#4c8f5f;margin:1.6rem 0 .4rem}
a{color:#c9a227}
dl{display:grid;grid-template-columns:11rem 1fr;gap:.1rem .8rem;margin:0}
dt{color:#4c8f5f}dd{margin:0;overflow-wrap:anywhere}
.on{color:#7dfc9b}.off{color:#f87171}.dim{color:#4c8f5f}
code{color:#e5e7eb;word-break:break-all}
table{border-collapse:collapse;width:100%}td{padding:.05rem 0}td.n{text-align:right;color:#e5e7eb}
.cur{display:inline-block;width:.55em;height:1em;background:#7dfc9b;vertical-align:-.15em;animation:b 1.1s steps(1) infinite}
@keyframes b{50%{opacity:0}}
@media (prefers-reduced-motion:reduce){.cur{animation:none}}
footer{margin-top:2.2rem;color:#4c8f5f;font-size:12px}
</style></head>
<body><main>
<h1>$ relay <b>${esc(config.title)}</b> <span class="cur"></span></h1>
<p>A collaboration relay for the JSON-LD editor: sign-in, rooms and live sync. The editor is not served here.</p>
<h2>status</h2>
<dl>
<dt>state</dt><dd id="state" class="dim">…</dd>
<dt>version</dt><dd id="version" class="dim">…</dd>
<dt>uptime</dt><dd id="uptime" class="dim">…</dd>
<dt>password</dt><dd>${config.authEnabled ? "required" : '<span class="off">none: anyone can edit</span>'}</dd>
<dt>rooms</dt><dd id="rooms" class="dim">…</dd>
<dt>people online</dt><dd id="people" class="dim">…</dd>
<dt>documents kept in</dt><dd id="storage" class="dim">…</dd>
</dl>
<h2>services connected to this relay</h2>
<table id="services"><tr><td class="dim">…</td></tr></table>
<h2>sites that may connect</h2>
<p id="allowed" class="dim">…</p>
<h2>use it</h2>
${link ? `<p>&gt; <a href="${esc(link)}">open the editor connected to this relay</a></p>` : ""}
<p>&gt; or open the editor, choose <b>👥 Together</b> and paste: <code>${esc(me)}</code></p>
<footer>part of <a href="https://h4ck1ng.science" rel="noopener">h4ck1ng.science</a> · <a href="https://github.com/caviri/jsonld-editor" rel="noopener">source</a> · <a href="api/relay">json</a></footer>
</main>
<script>
(function () {
  var $ = function (id) { return document.getElementById(id); };
  function set(id, text, cls) { var e = $(id); e.textContent = text; e.className = cls || ""; }
  function span(s) { var d = Math.floor(s / 86400), h = Math.floor(s % 86400 / 3600), m = Math.floor(s % 3600 / 60); return (d ? d + "d " : "") + (h ? h + "h " : "") + m + "m " + (s % 60) + "s"; }
  function tick() {
    fetch("api/relay", { cache: "no-store" }).then(function (r) { return r.json(); }).then(function (j) {
      set("state", j.ready ? "online" : "starting", j.ready ? "on" : "off");
      set("version", j.version);
      set("uptime", span(j.uptime));
      set("rooms", j.rooms + " (" + j.openRooms + " open now)");
      set("people", j.people + " (" + j.connections + " connection" + (j.connections === 1 ? "" : "s") + ")");
      set("storage", j.storage);
      set("allowed", j.allowedSites.indexOf("*") >= 0 ? "any site (the password is the lock)" : j.allowedSites.join("  "));
      var t = $("services");
      t.textContent = "";
      if (!j.services.length) { var r0 = t.insertRow(), c0 = r0.insertCell(); c0.textContent = "nobody is connected right now"; c0.className = "dim"; }
      j.services.forEach(function (s) { var r = t.insertRow(); r.insertCell().textContent = s.site; var c = r.insertCell(); c.textContent = s.connections + " connection" + (s.connections === 1 ? "" : "s"); c.className = "n"; });
    }).catch(function () { set("state", "unreachable", "off"); });
  }
  tick();
  setInterval(tick, 10000);
})();
</script></body></html>`);
        res.writeHead(200, headers({ "Content-Type": MIME[".html"], "Content-Length": html.length, "Cache-Control": "no-store" }));
        res.end(req.method === "HEAD" ? undefined : html);
    }

    async function body(req, limit = config.maxDocBytes + 65536) {
        const chunks = [];
        let size = 0;
        for await (const c of req) {
            size += c.length;
            if (size > limit) throw Object.assign(new Error("Request too large."), { status: 413 });
            chunks.push(c);
        }
        if (!size) return {};
        try { return JSON.parse(Buffer.concat(chunks).toString("utf8")); } catch (_) { throw Object.assign(new Error("Invalid JSON body."), { status: 400 }); }
    }

    function userOf(req, url) {
        return auth.verify(tokenFrom(req, url));
    }

    async function docSummary(id) {
        const meta = await storage.readMeta(id);
        if (!meta) return null;
        const room = rooms.loaded(id);
        return Object.assign({}, meta, { online: room ? room.online() : [] });
    }

    async function listDocs(only) {
        const out = [];
        for (const id of storage.listDocIds()) {
            if (only && id !== only) continue;
            const s = await docSummary(id);
            if (s) out.push(s);
        }
        return out.sort((a, b) => ((a.updatedAt || "") < (b.updatedAt || "") ? 1 : -1));
    }

    function uniqueId(base) {
        let id = slugify(base);
        if (!DOC_ID_RE.test(id)) id = "document";
        let n = 2;
        let candidate = id;
        while (storage.exists(candidate)) candidate = `${id}-${n++}`.slice(0, 63);
        return candidate;
    }

    // ── Static files ──

    async function serveStatic(req, res, pathname) {
        let rel = decodeURIComponent(pathname).replace(/^\/+/, "");
        if (rel === "") rel = "index.html";
        if (!config.serveApp) return rel === "index.html" ? relayPage(req, res) : fail(res, 404, "Not found.");
        // The Yjs bundle: built here from the lockfile, so page and server use the same version
        // (collab/vendor/collab-deps.mjs in the repository is the same build, for static hosts).
        if (rel === "vendor/collab-deps.mjs" || rel === "collab/vendor/collab-deps.mjs") {
            const v = await vendor;
            if (!v) return fail(res, 503, "The collaboration bundle could not be built (see the server log).");
            if (req.headers["if-none-match"] === v.etag) { res.writeHead(304, headers({ ETag: v.etag })); return res.end(); }
            res.writeHead(200, headers({ "Content-Type": MIME[".mjs"], "Content-Length": v.body.length, ETag: v.etag, "Cache-Control": "no-cache" }));
            return res.end(req.method === "HEAD" ? undefined : v.body);
        }
        if (rel.includes("\0") || rel.split("/").some(seg => seg === ".." || seg.startsWith("."))) return fail(res, 404, "Not found.");
        if (!STATIC_FILES.has(rel) && !STATIC_ROOTS.some(r => rel.startsWith(r))) return fail(res, 404, "Not found.");
        if (rel.endsWith("package.json")) return fail(res, 404, "Not found.");
        const file = path.join(config.staticDir, ...rel.split("/"));
        if (!file.startsWith(config.staticDir)) return fail(res, 404, "Not found.");
        let st;
        try { st = await fsp.stat(file); } catch (_) { return fail(res, 404, "Not found."); }
        if (!st.isFile()) return fail(res, 404, "Not found.");
        const etag = `"${st.size.toString(16)}-${Math.floor(st.mtimeMs).toString(16)}${rel === "index.html" ? "-c" : ""}"`;
        if (req.headers["if-none-match"] === etag) { res.writeHead(304, headers({ ETag: etag })); return res.end(); }
        if (rel === "index.html") {
            // Tell js/collab-boot.js that this page has a collaboration server (static hosts never probe).
            const html = Buffer.from((await fsp.readFile(file, "utf8")).replace(/<head>/i, `<head>
    ${COLLAB_META}`));
            res.writeHead(200, headers({ "Content-Type": MIME[".html"], "Content-Length": html.length, ETag: etag, "Cache-Control": "no-cache" }));
            return res.end(req.method === "HEAD" ? undefined : html);
        }
        res.writeHead(200, headers({
            "Content-Type": MIME[path.extname(file).toLowerCase()] || "application/octet-stream",
            "Content-Length": st.size,
            ETag: etag,
            "Cache-Control": "no-cache",
        }));
        if (req.method === "HEAD") return res.end();
        fs.createReadStream(file).pipe(res);
    }

    // ── API ──

    async function api(req, res, url) {
        const parts = url.pathname.split("/").filter(Boolean); // ["api", …]
        const method = req.method;

        if (parts[1] === "collab" && parts[2] === "config" && method === "GET") {
            return json(res, 200, {
                collab: true,
                version,
                title: config.title,
                auth: config.authEnabled,
                defaultDoc: config.defaultDoc || null,
                hf: hfSync ? { repo: config.hf.repo, url: hfSync.status().url, nodeFiles: config.hf.nodeFiles, minutes: config.hf.minutes } : null,
                autoVersionMinutes: config.autoVersionMinutes,
                space: config.spaceId || null,
            });
        }
        if (parts[1] === "relay" && method === "GET") return json(res, 200, relayInfo(req));
        if (parts[1] === "status" && method === "GET") {
            return json(res, 200, { ok: true, version, ready: isReady(), uptime: Math.round((Date.now() - started) / 1000) });
        }
        if (parts[1] === "login" && method === "POST") {
            const b = await body(req, 8192);
            const r = auth.login(b, ipOf(req));
            if (r.error) return fail(res, r.status, r.error);
            return json(res, 200, { ok: true, token: r.token, user: r.user });
        }

        const user = userOf(req, url);
        if (!user) return fail(res, 401, "Sign in first.");
        if (!isReady()) return fail(res, 503, "The server is still restoring documents. Try again in a moment.");

        if (parts[1] === "me" && method === "GET") return json(res, 200, { ok: true, user });

        // "Can only look" (a guest link made with that role): every route that changes
        // something is refused, whatever it is. Only GET reads; a new route that changes
        // something with another method is covered without being named here.
        if (user.role === "read" && method !== "GET") return fail(res, 403, "You can look, not edit: your guest link is read-only.");

        // A guest (signed in with a guest link) reads and edits one room, and nothing else.
        if (user.scope) {
            const inRoom = parts[1] === "docs" && parts[2] === user.scope;
            const allowed = (parts[1] === "docs" && parts.length === 2 && method === "GET")
                || (inRoom && method === "GET")
                || (inRoom && method === "POST" && (parts[3] === "versions" || parts[3] === "invite") && parts.length === 4);
            if (!allowed) return fail(res, 403, "You joined with a guest link: it gives access to one room only.");
        }

        if (parts[1] === "sync" && method === "GET") {
            return json(res, 200, { ok: true, hf: hfSync ? hfSync.status() : null, rooms: rooms.all().map(r => ({ id: r.id, online: r.online().length })) });
        }
        if (parts[1] === "sync" && method === "POST") {
            if (!hfSync) return fail(res, 400, "Hugging Face sync is not configured (HF_TOKEN and HF_DATASET).");
            try {
                const url2 = await hfSync.commit();
                return json(res, 200, { ok: true, commit: url2, hf: hfSync.status() });
            } catch (err) {
                return fail(res, 502, `Commit failed: ${err.message}`);
            }
        }

        if (parts[1] !== "docs") return fail(res, 404, "Unknown API.");

        // /api/docs
        if (parts.length === 2) {
            if (method === "GET") return json(res, 200, { ok: true, docs: await listDocs(user.scope), templates: Object.entries(templates).map(([k, t]) => ({ id: k, title: t.title, description: t.description })) });
            if (method === "POST") {
                const b = await body(req);
                const title = String(b.title || "").trim().slice(0, 120);
                if (!title) return fail(res, 400, "Give the document a name.");
                if (storage.listDocIds().length >= config.maxDocs) return fail(res, 409, `This server keeps at most ${config.maxDocs} documents (MAX_DOCS).`);
                let id;
                if (b.id) {
                    if (!DOC_ID_RE.test(b.id)) return fail(res, 400, "Invalid document id.");
                    if (storage.exists(b.id)) return fail(res, 409, "A document with that id already exists.");
                    id = b.id;
                } else id = uniqueId(title);
                let jsonDoc;
                let state = null;
                if (b.state) {
                    try { state = new Uint8Array(Buffer.from(String(b.state), "base64")); const probe = new Y.Doc(); Y.applyUpdate(probe, state); probe.destroy(); } catch (_) { return fail(res, 400, "The document state could not be read."); }
                } else if (b.content !== undefined) {
                    try { jsonDoc = typeof b.content === "string" ? JSON.parse(b.content) : b.content; } catch (err) { return fail(res, 400, `The content is not valid JSON: ${err.message}`); }
                } else {
                    const t = templates[b.template || "empty"] || templates.empty;
                    jsonDoc = JSON.parse(JSON.stringify(t.doc));
                }
                await rooms.create(id, { title, json: jsonDoc, state, user });
                if (hfSync) hfSync.noteActivity(id, user.name, title);
                return json(res, 201, { ok: true, doc: await docSummary(id) });
            }
            return fail(res, 405, "Method not allowed.");
        }

        const id = parts[2];
        if (!DOC_ID_RE.test(id) || !storage.exists(id)) return fail(res, 404, "No such document.");

        if (parts.length === 3) {
            if (method === "GET") return json(res, 200, { ok: true, doc: await docSummary(id) });
            if (method === "PATCH") {
                const b = await body(req, 8192);
                const title = String(b.title || "").trim().slice(0, 120);
                if (!title) return fail(res, 400, "Give the document a name.");
                const room = await rooms.get(id);
                room.doc.transact(() => M.parts(room.doc).info.set("title", title));
                room.meta = Object.assign({}, room.meta, { title });
                await room.save();
                await storage.writeMeta(id, room.meta);
                if (hfSync) hfSync.noteActivity(id, user.name, title);
                return json(res, 200, { ok: true, doc: await docSummary(id) });
            }
            if (method === "DELETE") {
                const where = await rooms.remove(id);
                console.log(`[docs] ${user.name} deleted ${id} (kept in ${where})`);
                if (hfSync) hfSync.noteActivity(id, user.name);
                return json(res, 200, { ok: true });
            }
            return fail(res, 405, "Method not allowed.");
        }

        const sub = parts[3];
        // A guest link: no password, this room only, until it expires.
        if (sub === "invites" && parts.length === 4 && method === "POST") {
            if (!config.authEnabled) return fail(res, 400, "This server has no password: the plain link is enough.");
            const b = await body(req, 8192);
            if (b.role !== undefined && b.role !== "edit" && b.role !== "read") return fail(res, 400, "The role of a guest link is \"edit\" or \"read\".");
            const inv = auth.createInvite({ doc: id, hours: b.hours, by: user.name, role: b.role });
            console.log(`[invite] ${user.name} made a guest link for ${id} (${inv.role === "read" ? "can only look" : "can edit"}), valid until ${new Date(inv.exp).toISOString()}`);
            return json(res, 201, { ok: true, invite: inv.token, role: inv.role, expiresAt: new Date(inv.exp).toISOString() });
        }
        // Ask people who are online in other rooms to come to this one.
        if (sub === "invite" && parts.length === 4 && method === "POST") {
            const b = await body(req, 16384);
            const to = (Array.isArray(b.to) ? b.to : []).map(String).filter(x => x && x !== user.id).slice(0, 50);
            if (!to.length) return fail(res, 400, "Choose who to invite.");
            const meta = await storage.readMeta(id);
            const notice = { type: "invite", doc: { id, title: (meta && meta.title) || id }, from: { name: user.name, color: user.color }, at: new Date().toISOString() };
            const reached = new Set();
            // Guests of another room cannot come: they are not asked.
            rooms.all().forEach(r => { if (r.id !== id) r.notify(to, notice, u => !u.scope || u.scope === id).forEach(x => reached.add(x)); });
            return json(res, 200, { ok: true, sent: reached.size });
        }
        if (sub === "jsonld" && method === "GET") {
            const room = rooms.loaded(id);
            const text = room ? JSON.stringify(M.toJson(room.doc), null, 2) + "\n" : await storage.readDocument(id);
            const data = Buffer.from(text || "null\n");
            res.writeHead(200, headers({ "Content-Type": MIME[".jsonld"], "Content-Length": data.length, "Content-Disposition": `attachment; filename="${id}.jsonld"`, "Cache-Control": "no-store" }));
            return res.end(data);
        }
        if (sub === "history" && method === "GET") {
            const r = await storage.readHistory(id, {
                limit: Number(url.searchParams.get("limit")) || 200,
                before: url.searchParams.get("before"),
                node: url.searchParams.get("node"),
                user: url.searchParams.get("user"),
            });
            return json(res, 200, Object.assign({ ok: true }, r));
        }
        if (sub === "versions") {
            if (parts.length === 4 && method === "GET") return json(res, 200, { ok: true, versions: await storage.listVersions(id) });
            if (parts.length === 4 && method === "POST") {
                const b = await body(req, 16384);
                const room = await rooms.get(id);
                const v = await room.saveVersion({ label: b.label, note: b.note, user });
                if (hfSync) {
                    hfSync.noteActivity(id, user.name);
                    hfSync.commit(`Version “${v.label}” of ${room.meta ? room.meta.title : id} by ${user.name}`).catch(() => {});
                }
                return json(res, 201, { ok: true, version: v });
            }
            if (parts.length === 5 && method === "GET") {
                const v = await storage.readVersion(id, parts[4]);
                return v ? json(res, 200, { ok: true, version: v }) : fail(res, 404, "No such version.");
            }
        }
        return fail(res, 404, "Unknown API.");
    }

    const server = http.createServer(async (req, res) => {
        const url = new URL(req.url, "http://localhost");
        try {
            if (url.pathname.startsWith("/api/")) {
                if (!originAllowed(req)) return fail(res, 403, "This site may not use this server (ALLOW_ORIGINS).");
                cors(req, res);
                if (req.method === "OPTIONS") { res.writeHead(204, headers({ "Content-Length": 0 })); return res.end(); }
                return await api(req, res, url);
            }
            if (req.method !== "GET" && req.method !== "HEAD") return fail(res, 405, "Method not allowed.");
            return await serveStatic(req, res, url.pathname);
        } catch (err) {
            if (!res.headersSent) fail(res, err.status || 500, err.status ? err.message : "Server error.");
            if (!err.status) console.error(`[http] ${req.method} ${url.pathname}: ${err.stack || err.message}`);
        }
    });

    // ── WebSocket: /ws/<document id>?token=… ──
    const wss = new WebSocketServer({ noServer: true, maxPayload: config.maxDocBytes + 1024 * 1024 });
    server.on("upgrade", (req, socket, head) => {
        const url = new URL(req.url, "http://localhost");
        const m = /^\/ws\/([a-z0-9][a-z0-9-]{0,62})$/.exec(url.pathname);
        if (!m || !originAllowed(req)) { socket.destroy(); return; }
        wss.handleUpgrade(req, socket, head, async ws => {
            // The client speaks first: keep its messages until the room is ready.
            const early = [];
            const queue = data => early.push(data);
            ws.on("message", queue);
            const user = userOf(req, url);
            // 44xx codes tell the client not to retry.
            if (!user) { ws.close(4401, "unauthorized"); return; }
            if (!isReady()) { ws.close(1013, "restoring"); return; }
            const id = m[1];
            if (user.scope && user.scope !== id) { ws.close(4403, "guest link for another room"); return; }
            if (!storage.exists(id)) { ws.close(4404, "no such document"); return; }
            try {
                const room = await rooms.get(id);
                if (room.conns.size >= config.maxUsersPerDoc) { ws.close(4429, "too many people in this document"); return; }
                ws.isAlive = true;
                ws.on("pong", () => { ws.isAlive = true; });
                // The site this person's page is on (shown, as a count, on the relay's page).
                try { ws.site = req.headers.origin ? new URL(req.headers.origin).host : "direct"; } catch (_) { ws.site = "direct"; }
                room.join(ws, user);
                ws.off("message", queue);
                early.forEach(data => room.onMessage(ws, data));
            } catch (err) {
                console.error(`[ws] ${id}: ${err.message}`);
                ws.close(1011, "server error");
            }
        });
    });
    const ping = setInterval(() => {
        wss.clients.forEach(ws => {
            if (!ws.isAlive) { ws.terminate(); return; }
            ws.isAlive = false;
            try { ws.ping(); } catch (_) { /* closed */ }
        });
    }, 30000);
    ping.unref();
    server.on("close", () => clearInterval(ping));

    return { server, wss };
}
